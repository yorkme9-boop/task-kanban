// Cloudflare Worker: Task Kanban -> macOS Calendar (ICS subscription)
// Zero external runtime dependencies. Pure ES Module.

const MAX_BODY_BYTES = 256 * 1024;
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
  const maxCont = 74;
  if (encoder.encode(line).length <= maxFirst) return line;

  const chunks = [];
  let current = '';
  let currentBytes = 0;
  let limit = maxFirst;

  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    if (currentBytes + chBytes > limit && current.length > 0) {
      chunks.push(current);
      current = ' ' + ch;
      currentBytes = 1 + chBytes;
      limit = maxFirst; // 1 byte space + 74 bytes content = 75 bytes total
      // Ensure we strictly respect maxCont for subsequent char additions:
      if (currentBytes > maxFirst) {
        chunks.push(current);
        current = '';
        currentBytes = 0;
      }
    } else {
      current += ch;
      currentBytes += chBytes;
    }
    // Keep unused variable check clean mentally: maxCont === maxFirst - 1
    void maxCont;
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
  const tz = feed && feed.tz ? feed.tz : DEFAULT_TZ;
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
    'TZID:Asia/Shanghai',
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
      lines.push(`DTSTART;TZID=Asia/Shanghai:${compactDateTime(ev.date, ev.start)}`);
      const endDate = ev.end < ev.start ? addDaysYMD(ev.date, 1) : ev.date;
      lines.push(`DTEND;TZID=Asia/Shanghai:${compactDateTime(endDate, ev.end)}`);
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    // CORS preflight for /api/*
    if (pathname.startsWith('/api/') && method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    // Public ICS subscription endpoint: GET /cal/:readToken.ics
    const calMatch = /^\/cal\/([A-Za-z0-9_-]+)\.ics$/.exec(pathname);
    if (calMatch && method === 'GET') {
      const readToken = calMatch[1];
      if (!TOKEN_RE.test(readToken)) {
        return new Response('Not Found', { status: 404 });
      }
      const feedId = await env.CAL_FEEDS.get(`token:${readToken}`);
      if (!feedId || !FEED_ID_RE.test(feedId)) {
        return new Response('Not Found', { status: 404 });
      }
      const rawFeed = await env.CAL_FEEDS.get(`feed:${feedId}`);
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

      const feedKey = `feed:${feedId}`;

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
        if (!readToken) {
          readToken = generateReadToken();
        }
        const storedFeed = { ...validated.feed, readToken };
        await env.CAL_FEEDS.put(feedKey, JSON.stringify(storedFeed));
        await env.CAL_FEEDS.put(`token:${readToken}`, feedId);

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

        await env.CAL_FEEDS.put(`token:${newToken}`, feedId);
        await env.CAL_FEEDS.put(feedKey, JSON.stringify(nextFeed));
        if (oldToken && oldToken !== newToken) {
          await env.CAL_FEEDS.delete(`token:${oldToken}`);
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
