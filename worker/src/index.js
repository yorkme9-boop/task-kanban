// Cloudflare Worker: Task Kanban -> macOS Calendar (ICS subscription)
// Zero external runtime dependencies. Pure ES Module.

const MAX_BODY_BYTES = 256 * 1024;
const MAX_STATE_BODY_BYTES = 1536 * 1024; // ~1.5 MB for full kanban state JSON
const MAX_SNAPSHOTS = 20;
const SNAPSHOT_MIN_INTERVAL_MS = 10 * 60 * 1000; // Save at most 1 periodic snapshot per 10 minutes
const SNAPSHOT_TASK_DROP_COUNT = 5;              // Or when task count drops by >= 5
const SNAPSHOT_TASK_DROP_RATIO = 0.2;            // Or when task count drops by >= 20%
const KANBAN_DO_NAME = 'default';
const MAX_EVENTS = 2000;
const MAX_TITLE_LEN = 200;
const MAX_NOTE_LEN = 2000;
const MAX_UID_LEN = 160;
const MAX_CAL_NAME_LEN = 80;
const DEFAULT_TZ = 'Asia/Shanghai';
const DEFAULT_CAL_NAME = '任务看板';

const FEED_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const encoder = new TextEncoder();

// ---------------- Security & CORS ----------------
function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (origin === 'https://task-kanban-8ey.pages.dev') return true;
  if (/^https:\/\/[a-z0-9-]+\.task-kanban-8ey\.pages\.dev$/.test(origin)) return true;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origin)) return true;
  return false;
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const headers = new Headers({ Vary: 'Origin' });
  if (isAllowedOrigin(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Methods', 'GET, PUT, POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    headers.set('Access-Control-Max-Age', '86400');
  }
  return headers;
}

function jsonResponse(request, data, status = 200) {
  const headers = corsHeaders(request);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(data), { status, headers });
}

function timingSafeEqualStr(a, b) {
  const ba = encoder.encode(String(a || ''));
  const bb = encoder.encode(String(b || ''));
  const maxLen = Math.max(ba.length, bb.length);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ba[i] || 0) ^ (bb[i] || 0);
  }
  return diff === 0;
}

function checkWriteAuth(request, env) {
  const configured = env && typeof env.WRITE_KEY === 'string' ? env.WRITE_KEY : '';
  if (!configured) return { ok: false, status: 500, error: 'WRITE_KEY not configured' };
  const auth = request.headers.get('Authorization') || '';
  const prefix = 'Bearer ';
  if (!auth.startsWith(prefix)) return { ok: false, status: 401, error: 'Unauthorized' };
  const supplied = auth.slice(prefix.length);
  if (!timingSafeEqualStr(supplied, configured)) return { ok: false, status: 401, error: 'Unauthorized' };
  return { ok: true };
}

function generateReadToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function buildSubscriptionUrls(requestUrl, readToken) {
  const u = new URL(requestUrl);
  const path = `/cal/${readToken}.ics`;
  const icsUrl = `${u.origin}${path}`;
  const webcalUrl = `webcal://${u.host}${path}`;
  return { icsUrl, webcalUrl };
}

// ---------------- Payload Validation ----------------
function isValidCalendarDate(ymd) {
  if (typeof ymd !== 'string' || !DATE_RE.test(ymd)) return false;
  const [y, m, d] = ymd.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && (dt.getUTCMonth() + 1) === m && dt.getUTCDate() === d;
}

export function validateFeedPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'Invalid payload object' };
  }
  if (!Array.isArray(payload.events)) {
    return { ok: false, error: 'events must be an array' };
  }
  if (payload.events.length > MAX_EVENTS) {
    return { ok: false, error: `events exceeds limit (${MAX_EVENTS})` };
  }

  const calName = typeof payload.calName === 'string' && payload.calName.trim()
    ? payload.calName.trim().slice(0, MAX_CAL_NAME_LEN)
    : DEFAULT_CAL_NAME;

  const tz = typeof payload.tz === 'string' && /^[A-Za-z0-9_/+:-]{1,64}$/.test(payload.tz)
    ? payload.tz
    : DEFAULT_TZ;

  let updatedAt = new Date().toISOString();
  if (typeof payload.updatedAt === 'string' && payload.updatedAt.length <= 40) {
    const parsed = new Date(payload.updatedAt);
    if (!Number.isNaN(parsed.getTime())) updatedAt = parsed.toISOString();
  }

  const normalized = [];
  const seenUids = new Set();
  for (let i = 0; i < payload.events.length; i++) {
    const ev = payload.events[i];
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) {
      return { ok: false, error: `events[${i}] must be an object` };
    }
    if (typeof ev.uid !== 'string' || !ev.uid.trim() || ev.uid.length > MAX_UID_LEN || /[\r\n]/.test(ev.uid)) {
      return { ok: false, error: `events[${i}].uid is invalid` };
    }
    const uid = ev.uid.trim();
    if (seenUids.has(uid)) {
      return { ok: false, error: `duplicate uid at events[${i}]` };
    }
    seenUids.add(uid);

    if (typeof ev.title !== 'string' || ev.title.length > MAX_TITLE_LEN) {
      return { ok: false, error: `events[${i}].title is invalid` };
    }
    if (!isValidCalendarDate(ev.date)) {
      return { ok: false, error: `events[${i}].date is invalid` };
    }

    const start = ev.start === null || ev.start === undefined ? null : ev.start;
    const end = ev.end === null || ev.end === undefined ? null : ev.end;
    if (start === null) {
      if (end !== null) return { ok: false, error: `events[${i}].end must be null for all-day event` };
    } else {
      if (typeof start !== 'string' || !TIME_RE.test(start)) {
        return { ok: false, error: `events[${i}].start is invalid` };
      }
      if (typeof end !== 'string' || !TIME_RE.test(end)) {
        return { ok: false, error: `events[${i}].end is invalid` };
      }
    }

    let alarmMin = null;
    if (ev.alarmMin !== null && ev.alarmMin !== undefined) {
      if (typeof ev.alarmMin !== 'number' || !Number.isInteger(ev.alarmMin) || ev.alarmMin < 0 || ev.alarmMin > 1440) {
        return { ok: false, error: `events[${i}].alarmMin is invalid` };
      }
      alarmMin = ev.alarmMin;
    }

    const outEv = { uid, title: ev.title, date: ev.date, start, end, alarmMin };
    if (ev.note !== undefined && ev.note !== null) {
      if (typeof ev.note !== 'string' || ev.note.length > MAX_NOTE_LEN) {
        return { ok: false, error: `events[${i}].note is invalid` };
      }
      if (ev.note.trim()) outEv.note = ev.note;
    }
    normalized.push(outEv);
  }

  return {
    ok: true,
    feed: {
      v: 1,
      updatedAt,
      tz,
      calName,
      events: normalized
    }
  };
}

// ---------------- RFC 5545 ICS Serialization ----------------
export function escapeIcsText(str) {
  return String(str ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

export function foldIcsLine(line) {
  const maxFirst = 75;
  if (encoder.encode(line).length <= maxFirst) return line;

  const chunks = [];
  let current = '';
  let currentBytes = 0;
  const limit = maxFirst;

  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    if (currentBytes + chBytes > limit && current.length > 0) {
      chunks.push(current);
      current = ' ' + ch;
      currentBytes = 1 + chBytes;
      if (currentBytes > maxFirst) {
        chunks.push(current);
        current = '';
        currentBytes = 0;
      }
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current) chunks.push(current);
  return chunks.join('\r\n');
}

export function formatIcsDateTimeUTC(isoString) {
  const dt = new Date(isoString || Date.now());
  const d = Number.isNaN(dt.getTime()) ? new Date() : dt;
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  const h = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  const s = String(d.getUTCSeconds()).padStart(2, '0');
  return `${y}${mo}${da}T${h}${mi}${s}Z`;
}

function addDaysYMD(ymd, delta) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  const ry = dt.getUTCFullYear();
  const rm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const rd = String(dt.getUTCDate()).padStart(2, '0');
  return `${ry}-${rm}-${rd}`;
}

function compactDate(ymd) {
  return ymd.replace(/-/g, '');
}

function compactDateTime(ymd, hhmm) {
  return `${compactDate(ymd)}T${hhmm.replace(':', '')}00`;
}

function formatDurationAbs(minutes) {
  const total = Math.max(0, Math.round(minutes));
  if (total === 0) return 'PT0M';
  const h = Math.floor(total / 60);
  const m = total % 60;
  let out = 'PT';
  if (h > 0) out += `${h}H`;
  if (m > 0) out += `${m}M`;
  return out;
}

export function buildICS(feed) {
  const tz = DEFAULT_TZ;
  const calName = feed && feed.calName ? feed.calName : DEFAULT_CAL_NAME;
  const stamp = formatIcsDateTimeUTC(feed && feed.updatedAt);
  const events = feed && Array.isArray(feed.events) ? feed.events : [];

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//task-kanban//CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
    `X-WR-TIMEZONE:${tz}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT5M',
    'X-PUBLISHED-TTL:PT5M',
    'BEGIN:VTIMEZONE',
    `TZID:${tz}`,
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0800',
    'TZOFFSETTO:+0800',
    'TZNAME:CST',
    'DTSTART:19700101T000000',
    'END:STANDARD',
    'END:VTIMEZONE'
  ];

  for (const ev of events) {
    const safeTitle = escapeIcsText(ev.title || '');
    const safeUid = String(ev.uid || '').replace(/[\r\n]/g, '');
    const isAllDay = ev.start === null || ev.start === undefined;

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${safeUid}`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`LAST-MODIFIED:${stamp}`);
    lines.push(`SUMMARY:${safeTitle}`);

    if (isAllDay) {
      lines.push(`DTSTART;VALUE=DATE:${compactDate(ev.date)}`);
      lines.push(`DTEND;VALUE=DATE:${compactDate(addDaysYMD(ev.date, 1))}`);
    } else {
      lines.push(`DTSTART;TZID=${tz}:${compactDateTime(ev.date, ev.start)}`);
      const endDate = ev.end < ev.start ? addDaysYMD(ev.date, 1) : ev.date;
      lines.push(`DTEND;TZID=${tz}:${compactDateTime(endDate, ev.end)}`);
    }

    if (typeof ev.note === 'string' && ev.note.trim().length > 0) {
      lines.push(`DESCRIPTION:${escapeIcsText(ev.note)}`);
    }

    if (ev.alarmMin !== null && ev.alarmMin !== undefined) {
      const trigger = isAllDay
        ? formatDurationAbs(ev.alarmMin)
        : (ev.alarmMin === 0 ? 'PT0M' : `-${formatDurationAbs(ev.alarmMin)}`);
      lines.push('BEGIN:VALARM');
      lines.push('ACTION:DISPLAY');
      lines.push(`DESCRIPTION:${safeTitle}`);
      lines.push(`TRIGGER:${trigger}`);
      lines.push('END:VALARM');
    }

    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

// ---------------- Request Handler ----------------
async function readBoundedText(request, maxBytes) {
  const clHeader = request.headers.get('Content-Length');
  if (clHeader !== null) {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > maxBytes) {
      return { ok: false, error: 'Payload too large' };
    }
  }
  const buf = await request.arrayBuffer();
  if (buf.byteLength > maxBytes) {
    return { ok: false, error: 'Payload too large' };
  }
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(buf) };
  } catch {
    return { ok: false, error: 'Invalid UTF-8 body' };
  }
}

// ---------------- Cloud State Sync Validation & Durable Object ----------------
function isPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function validateEntityArray(arr, name, { requireName = false } = {}) {
  if (!Array.isArray(arr)) {
    return { ok: false, error: `${name} must be an array` };
  }
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i];
    if (!isPlainObject(item)) {
      return { ok: false, error: `${name}[${i}] must be an object` };
    }
    if (typeof item.id !== 'string' || !item.id.trim() || item.id.length > 160) {
      return { ok: false, error: `${name}[${i}].id is invalid` };
    }
    if (requireName && typeof item.name !== 'string') {
      return { ok: false, error: `${name}[${i}].name is invalid` };
    }
  }
  return { ok: true };
}

function normalizeTombstoneGroup(raw) {
  const out = Object.create(null);
  if (!isPlainObject(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (typeof k !== 'string' || !k || k.length > 160) continue;
    if (typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v))) {
      out[k] = v;
    }
  }
  return { ...out };
}

export function validateKanbanState(rawState) {
  if (!isPlainObject(rawState)) {
    return { ok: false, error: 'state must be an object' };
  }
  const catCheck = validateEntityArray(rawState.categories, 'state.categories', { requireName: true });
  if (!catCheck.ok) return catCheck;
  const taskCheck = validateEntityArray(rawState.tasks, 'state.tasks');
  if (!taskCheck.ok) return taskCheck;

  const goals = rawState.goals === undefined ? [] : rawState.goals;
  const goalCheck = validateEntityArray(goals, 'state.goals');
  if (!goalCheck.ok) return goalCheck;

  const recurringRules = rawState.recurringRules === undefined ? [] : rawState.recurringRules;
  const ruleCheck = validateEntityArray(recurringRules, 'state.recurringRules');
  if (!ruleCheck.ok) return ruleCheck;

  if (rawState.weeklyReviews !== undefined && !isPlainObject(rawState.weeklyReviews)) {
    return { ok: false, error: 'state.weeklyReviews must be an object' };
  }
  if (rawState.settings !== undefined && !isPlainObject(rawState.settings)) {
    return { ok: false, error: 'state.settings must be an object' };
  }
  if (rawState.tombstones !== undefined && !isPlainObject(rawState.tombstones)) {
    return { ok: false, error: 'state.tombstones must be an object' };
  }

  const rawTomb = isPlainObject(rawState.tombstones) ? rawState.tombstones : {};
  const normalized = {
    categories: rawState.categories,
    goals,
    tasks: rawState.tasks,
    recurringRules,
    weeklyReviews: rawState.weeklyReviews || {},
    settings: rawState.settings || {},
    tombstones: {
      tasks: normalizeTombstoneGroup(rawTomb.tasks),
      recurringRules: normalizeTombstoneGroup(rawTomb.recurringRules),
      categories: normalizeTombstoneGroup(rawTomb.categories),
      goals: normalizeTombstoneGroup(rawTomb.goals)
    }
  };

  let stateJson;
  try {
    stateJson = JSON.stringify(normalized);
  } catch {
    return { ok: false, error: 'state is not serializable' };
  }
  if (encoder.encode(stateJson).byteLength > MAX_STATE_BODY_BYTES) {
    return { ok: false, status: 413, error: 'State payload too large' };
  }

  return { ok: true, state: normalized, stateJson };
}

function countTasksInStateJson(stateJson) {
  try {
    const parsed = JSON.parse(stateJson);
    return parsed && Array.isArray(parsed.tasks) ? parsed.tasks.length : 0;
  } catch {
    return 0;
  }
}

export function shouldSaveSnapshot({ lastSavedAt = '', prevTaskCount = 0, nextTaskCount = 0, nowMs = Date.now() } = {}) {
  if (!lastSavedAt) return true;
  const lastMs = Date.parse(lastSavedAt);
  if (!Number.isFinite(lastMs) || nowMs - lastMs >= SNAPSHOT_MIN_INTERVAL_MS) return true;
  const dropped = prevTaskCount - nextTaskCount;
  if (dropped > 0 && prevTaskCount > 0) {
    if (dropped >= SNAPSHOT_TASK_DROP_COUNT) return true;
    if (dropped / prevTaskCount >= SNAPSHOT_TASK_DROP_RATIO) return true;
  }
  return false;
}

function kvKey(env, key) {
  const prefix = env && typeof env.KV_PREFIX === 'string' ? env.KV_PREFIX : '';
  return `${prefix}${key}`;
}

function doJson(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

export class KanbanStore {
  constructor(state) {
    this.ctx = state;
    this.sql = state.storage.sql;
    this.ctx.blockConcurrencyWhile(async () => {
      this.ensureSchema();
    });
  }

  ensureSchema() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS current_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        version INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        state_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS snapshots (
        version INTEGER PRIMARY KEY,
        updated_at TEXT NOT NULL,
        state_json TEXT NOT NULL,
        saved_at TEXT NOT NULL
      );
    `);
  }

  getCurrentRow() {
    const rows = this.sql
      .exec('SELECT version, updated_at, state_json FROM current_state WHERE id = 1')
      .toArray();
    return rows.length ? rows[0] : null;
  }

  pruneSnapshots() {
    this.sql.exec(
      `DELETE FROM snapshots
       WHERE version NOT IN (
         SELECT version FROM snapshots ORDER BY version DESC LIMIT ?
       )`,
      MAX_SNAPSHOTS
    );
  }

  getLatestSnapshotRow() {
    const rows = this.sql
      .exec('SELECT version, saved_at FROM snapshots ORDER BY version DESC LIMIT 1')
      .toArray();
    return rows.length ? rows[0] : null;
  }

  saveSnapshot(version, updatedAt, stateJson, savedAt) {
    this.sql.exec(
      'INSERT OR REPLACE INTO snapshots (version, updated_at, state_json, saved_at) VALUES (?, ?, ?, ?)',
      version,
      updatedAt,
      stateJson,
      savedAt
    );
    this.pruneSnapshots();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const { pathname, searchParams } = url;
    const method = request.method.toUpperCase();

    if (pathname === '/state' && method === 'GET') {
      const row = this.getCurrentRow();
      const versionOnly = searchParams.get('versionOnly') === '1';
      if (!row) {
        return doJson(versionOnly
          ? { ok: true, version: 0, updatedAt: '' }
          : { ok: true, version: 0, updatedAt: '', state: null });
      }
      if (versionOnly) {
        return doJson({ ok: true, version: row.version, updatedAt: row.updated_at });
      }
      let parsedState = null;
      try { parsedState = JSON.parse(row.state_json); } catch { parsedState = null; }
      return doJson({
        ok: true,
        version: row.version,
        updatedAt: row.updated_at,
        state: parsedState
      });
    }

    if (pathname === '/state' && method === 'PUT') {
      let body;
      try {
        body = await request.json();
      } catch {
        return doJson({ ok: false, error: 'Invalid JSON' }, 400);
      }
      const { baseVersion, stateJson } = body || {};
      if (!Number.isInteger(baseVersion) || baseVersion < 0 || typeof stateJson !== 'string') {
        return doJson({ ok: false, error: 'Invalid write payload' }, 400);
      }
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const result = this.ctx.storage.transactionSync(() => {
        const cur = this.getCurrentRow();
        const curVersion = cur ? cur.version : 0;
        const curUpdatedAt = cur ? cur.updated_at : '';
        if (baseVersion !== curVersion) {
          let curState = null;
          if (cur) {
            try { curState = JSON.parse(cur.state_json); } catch { curState = null; }
          }
          return {
            status: 409,
            data: {
              ok: false,
              error: 'Version conflict',
              version: curVersion,
              updatedAt: curUpdatedAt,
              state: curState
            }
          };
        }
        if (cur && curVersion > 0) {
          const latestSnap = this.getLatestSnapshotRow();
          if (shouldSaveSnapshot({
            lastSavedAt: latestSnap ? latestSnap.saved_at : '',
            prevTaskCount: countTasksInStateJson(cur.state_json),
            nextTaskCount: countTasksInStateJson(stateJson),
            nowMs
          })) {
            this.saveSnapshot(curVersion, curUpdatedAt, cur.state_json, nowIso);
          }
        }
        const nextVersion = curVersion + 1;
        this.sql.exec(
          `INSERT INTO current_state (id, version, updated_at, state_json)
           VALUES (1, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             version = excluded.version,
             updated_at = excluded.updated_at,
             state_json = excluded.state_json`,
          nextVersion,
          nowIso,
          stateJson
        );
        return {
          status: 200,
          data: { ok: true, version: nextVersion, updatedAt: nowIso }
        };
      });
      return doJson(result.data, result.status);
    }

    if (pathname === '/state/snapshots' && method === 'GET') {
      const cur = this.getCurrentRow();
      const rows = this.sql
        .exec(
          `SELECT version, updated_at, saved_at, LENGTH(CAST(state_json AS BLOB)) AS size_bytes
           FROM snapshots
           ORDER BY version DESC`
        )
        .toArray();
      return doJson({
        ok: true,
        currentVersion: cur ? cur.version : 0,
        snapshots: rows.map(r => ({
          version: r.version,
          updatedAt: r.updated_at,
          savedAt: r.saved_at,
          sizeBytes: r.size_bytes
        }))
      });
    }

    const restoreMatch = /^\/state\/restore\/(\d+)$/.exec(pathname);
    if (restoreMatch && method === 'POST') {
      const targetVersion = Number(restoreMatch[1]);
      if (!Number.isSafeInteger(targetVersion) || targetVersion < 1) {
        return doJson({ ok: false, error: 'Invalid snapshot version' }, 400);
      }
      const nowIso = new Date().toISOString();
      const result = this.ctx.storage.transactionSync(() => {
        const snapRows = this.sql
          .exec('SELECT version, updated_at, state_json FROM snapshots WHERE version = ?', targetVersion)
          .toArray();
        if (!snapRows.length) {
          return { status: 404, data: { ok: false, error: 'Snapshot not found' } };
        }
        const snap = snapRows[0];
        const cur = this.getCurrentRow();
        const curVersion = cur ? cur.version : 0;
        if (cur && curVersion > 0) {
          this.saveSnapshot(curVersion, cur.updated_at, cur.state_json, nowIso);
        }
        const nextVersion = curVersion + 1;
        this.sql.exec(
          `INSERT INTO current_state (id, version, updated_at, state_json)
           VALUES (1, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             version = excluded.version,
             updated_at = excluded.updated_at,
             state_json = excluded.state_json`,
          nextVersion,
          nowIso,
          snap.state_json
        );
        let restoredState = null;
        try { restoredState = JSON.parse(snap.state_json); } catch { restoredState = null; }
        return {
          status: 200,
          data: {
            ok: true,
            version: nextVersion,
            restoredFrom: targetVersion,
            updatedAt: nowIso,
            state: restoredState
          }
        };
      });
      return doJson(result.data, result.status);
    }

    return doJson({ ok: false, error: 'Not Found' }, 404);
  }
}

async function handleStateApi(request, env, pathname, method, url) {
  const auth = checkWriteAuth(request, env);
  if (!auth.ok) {
    return jsonResponse(request, { ok: false, error: auth.error }, auth.status);
  }
  if (!env || !env.KANBAN_STORE) {
    return jsonResponse(request, { ok: false, error: 'KANBAN_STORE binding not configured' }, 500);
  }

  const stub = env.KANBAN_STORE.get(env.KANBAN_STORE.idFromName(KANBAN_DO_NAME));

  try {
    if (pathname === '/api/state' && method === 'GET') {
      const versionOnly = url.searchParams.get('versionOnly') === '1' ? '?versionOnly=1' : '';
      const res = await stub.fetch(`https://do/state${versionOnly}`, { method: 'GET' });
      const data = await res.json();
      return jsonResponse(request, data, res.status);
    }

    if (pathname === '/api/state' && method === 'PUT') {
      const bodyRes = await readBoundedText(request, MAX_STATE_BODY_BYTES);
      if (!bodyRes.ok) {
        const status = bodyRes.error === 'Invalid UTF-8 body' ? 400 : 413;
        return jsonResponse(request, { ok: false, error: bodyRes.error }, status);
      }
      let parsed;
      try {
        parsed = JSON.parse(bodyRes.text);
      } catch {
        return jsonResponse(request, { ok: false, error: 'Invalid JSON' }, 400);
      }
      if (!isPlainObject(parsed)) {
        return jsonResponse(request, { ok: false, error: 'Invalid request body' }, 400);
      }
      if (typeof parsed.baseVersion !== 'number' || !Number.isSafeInteger(parsed.baseVersion) || parsed.baseVersion < 0) {
        return jsonResponse(request, { ok: false, error: 'baseVersion must be a non-negative integer' }, 400);
      }
      const validated = validateKanbanState(parsed.state);
      if (!validated.ok) {
        return jsonResponse(request, { ok: false, error: validated.error }, validated.status || 400);
      }
      const res = await stub.fetch('https://do/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseVersion: parsed.baseVersion,
          stateJson: validated.stateJson
        })
      });
      const data = await res.json();
      return jsonResponse(request, data, res.status);
    }

    if (pathname === '/api/state/snapshots' && method === 'GET') {
      const res = await stub.fetch('https://do/state/snapshots', { method: 'GET' });
      const data = await res.json();
      return jsonResponse(request, data, res.status);
    }

    const restoreMatch = /^\/api\/state\/restore\/([^/]+)$/.exec(pathname);
    if (restoreMatch && method === 'POST') {
      if (!/^\d+$/.test(restoreMatch[1]) || Number(restoreMatch[1]) < 1) {
        return jsonResponse(request, { ok: false, error: 'Invalid snapshot version' }, 400);
      }
      const res = await stub.fetch(`https://do/state/restore/${restoreMatch[1]}`, { method: 'POST' });
      const data = await res.json();
      return jsonResponse(request, data, res.status);
    }

    return jsonResponse(request, { ok: false, error: 'Method Not Allowed' }, 405);
  } catch {
    return jsonResponse(request, { ok: false, error: 'State store error' }, 500);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    // CORS preflight for /api/*
    if (pathname.startsWith('/api/') && method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    // Authenticated Cloud State Sync routes: /api/state*
    if (pathname === '/api/state' || pathname.startsWith('/api/state/')) {
      if (
        pathname === '/api/state'
        || pathname === '/api/state/snapshots'
        || /^\/api\/state\/restore\/[^/]+$/.test(pathname)
      ) {
        return handleStateApi(request, env, pathname, method, url);
      }
      return jsonResponse(request, { ok: false, error: 'Not Found' }, 404);
    }

    // Public ICS subscription endpoint: GET /cal/:readToken.ics
    const calMatch = /^\/cal\/([A-Za-z0-9_-]+)\.ics$/.exec(pathname);
    if (calMatch && method === 'GET') {
      const readToken = calMatch[1];
      if (!TOKEN_RE.test(readToken)) {
        return new Response('Not Found', { status: 404 });
      }
      const feedId = await env.CAL_FEEDS.get(kvKey(env, `token:${readToken}`));
      if (!feedId || !FEED_ID_RE.test(feedId)) {
        return new Response('Not Found', { status: 404 });
      }
      const rawFeed = await env.CAL_FEEDS.get(kvKey(env, `feed:${feedId}`));
      if (!rawFeed) {
        return new Response('Not Found', { status: 404 });
      }
      let feed;
      try {
        feed = JSON.parse(rawFeed);
      } catch {
        return new Response('Not Found', { status: 404 });
      }
      if (!feed || feed.readToken !== readToken) {
        return new Response('Not Found', { status: 404 });
      }
      const ics = buildICS(feed);
      return new Response(ics, {
        status: 200,
        headers: {
          'Content-Type': 'text/calendar; charset=utf-8',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'Content-Disposition': 'inline; filename="task-kanban.ics"'
        }
      });
    }

    // Authenticated API routes: /api/feed/:feedId[/rotate|/status]
    const apiMatch = /^\/api\/feed\/([^/]+?)(?:\/(rotate|status))?$/.exec(pathname);
    if (apiMatch) {
      const auth = checkWriteAuth(request, env);
      if (!auth.ok) {
        return jsonResponse(request, { ok: false, error: auth.error }, auth.status);
      }

      const feedId = apiMatch[1];
      const subAction = apiMatch[2] || '';
      if (!FEED_ID_RE.test(feedId)) {
        return jsonResponse(request, { ok: false, error: 'Invalid feedId format' }, 400);
      }

      const feedKey = kvKey(env, `feed:${feedId}`);

      if (!subAction && method === 'PUT') {
        const bodyRes = await readBoundedText(request, MAX_BODY_BYTES);
        if (!bodyRes.ok) {
          return jsonResponse(request, { ok: false, error: bodyRes.error }, 413);
        }
        let parsed;
        try {
          parsed = JSON.parse(bodyRes.text);
        } catch {
          return jsonResponse(request, { ok: false, error: 'Invalid JSON' }, 400);
        }
        const validated = validateFeedPayload(parsed);
        if (!validated.ok) {
          return jsonResponse(request, { ok: false, error: validated.error }, 400);
        }

        let existing = null;
        const existingRaw = await env.CAL_FEEDS.get(feedKey);
        if (existingRaw) {
          try { existing = JSON.parse(existingRaw); } catch { existing = null; }
        }

        let readToken = existing && typeof existing.readToken === 'string' && TOKEN_RE.test(existing.readToken)
          ? existing.readToken
          : '';
        const isNewToken = !readToken;
        if (isNewToken) {
          readToken = generateReadToken();
        }
        const storedFeed = { ...validated.feed, readToken };
        await env.CAL_FEEDS.put(feedKey, JSON.stringify(storedFeed));
        if (isNewToken) {
          await env.CAL_FEEDS.put(kvKey(env, `token:${readToken}`), feedId);
        }

        const urls = buildSubscriptionUrls(request.url, readToken);
        return jsonResponse(request, {
          ok: true,
          updatedAt: storedFeed.updatedAt,
          count: storedFeed.events.length,
          readToken,
          ...urls
        }, 200);
      }

      if (subAction === 'rotate' && method === 'POST') {
        let existing = null;
        const existingRaw = await env.CAL_FEEDS.get(feedKey);
        if (existingRaw) {
          try { existing = JSON.parse(existingRaw); } catch { existing = null; }
        }
        const oldToken = existing && typeof existing.readToken === 'string' ? existing.readToken : '';
        const newToken = generateReadToken();
        const nextFeed = existing && typeof existing === 'object'
          ? { ...existing, updatedAt: new Date().toISOString(), readToken: newToken }
          : { v: 1, updatedAt: new Date().toISOString(), tz: DEFAULT_TZ, calName: DEFAULT_CAL_NAME, events: [], readToken: newToken };

        await env.CAL_FEEDS.put(kvKey(env, `token:${newToken}`), feedId);
        await env.CAL_FEEDS.put(feedKey, JSON.stringify(nextFeed));
        if (oldToken && oldToken !== newToken) {
          await env.CAL_FEEDS.delete(kvKey(env, `token:${oldToken}`));
        }

        const urls = buildSubscriptionUrls(request.url, newToken);
        return jsonResponse(request, {
          ok: true,
          updatedAt: nextFeed.updatedAt,
          count: Array.isArray(nextFeed.events) ? nextFeed.events.length : 0,
          readToken: newToken,
          ...urls
        }, 200);
      }

      if (subAction === 'status' && method === 'GET') {
        const existingRaw = await env.CAL_FEEDS.get(feedKey);
        if (!existingRaw) {
          return jsonResponse(request, {
            ok: true,
            exists: false,
            updatedAt: '',
            count: 0,
            readToken: '',
            icsUrl: '',
            webcalUrl: ''
          }, 200);
        }
        let existing;
        try {
          existing = JSON.parse(existingRaw);
        } catch {
          return jsonResponse(request, { ok: false, error: 'Corrupt feed state' }, 500);
        }
        const readToken = existing && typeof existing.readToken === 'string' ? existing.readToken : '';
        const urls = readToken ? buildSubscriptionUrls(request.url, readToken) : { icsUrl: '', webcalUrl: '' };
        return jsonResponse(request, {
          ok: true,
          exists: true,
          updatedAt: existing.updatedAt || '',
          count: Array.isArray(existing.events) ? existing.events.length : 0,
          readToken,
          ...urls
        }, 200);
      }

      return jsonResponse(request, { ok: false, error: 'Method Not Allowed' }, 405);
    }

    return new Response('Not Found', { status: 404 });
  }
};
