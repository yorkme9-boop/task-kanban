# PLAN：看板 → macOS 日历单向同步 + 通知提醒

> 分支：`feat/calendar-sync`（基于 main `60cb555`）。本文件为临时规划，合并入 main 后删除，进度写入 `docs/HANDOFF.md`。

## 0. 已确认决策

| # | 决策 |
|---|---|
| R1 | 单向：看板 → macOS 日历；只用这台 MacBook（macOS 27.3.1）；可接受后端/云存储 |
| R2 | 提醒 = 日历通知横幅 + 提示音（不调用「时钟」闹钟） |
| R3 | 同步范围 = 设置里按**类别**勾选 + 每个任务可**单独覆盖** |
| D1 | 默认提前 **10 分钟**提醒；保留全局「关闭提醒」开关（事件仍同步，仅不带提醒） |
| D2 | 全天任务 → 全天事件，**当天 09:00** 提醒一次 |
| D3 | 已完成任务保留在日历，标题加 `✓ ` 前缀，不再提醒；已错过（missed）任务从日历移除 |
| D4 | 备注默认**不上传**（设置中可选开启） |
| D5 | 看板页面打开时，追加浏览器内 Web Notification 兜底提醒 |
| D6 | 任务弹窗新增「日历提醒」字段：跟随类别（默认）/ 单独开启 / 只同步不提醒 / 不同步 |

## 1. 架构

浏览器无法直接写入 macOS 日历（EventKit），采用 **订阅日历（ICS）**：

```mermaid
flowchart LR
  A["看板 index.html<br/>(Cloudflare Pages)"] -- "POST 精简任务数据<br/>Bearer 写入密钥" --> W["Cloudflare Worker"]
  W -- "存储" --> K[("Workers KV")]
  M["macOS 日历<br/>订阅 webcal://…/cal/&lt;token&gt;.ics<br/>每 5 分钟刷新"] -- "GET" --> W
  M --> N["通知横幅 + 提示音"]
  A -. "页面打开时兜底" .-> B["Web Notification"]
```

- Worker 只存「已选中同步任务」的最小字段，按需生成 ICS。
- macOS 订阅时：位置选「**我的 Mac**」（不经 iCloud）、**取消勾选「移除提醒」**、自动刷新「每 5 分钟」。
- 新增域名：`<worker-name>.<account>.workers.dev`（部署时以返回为准）。

## 2. 仓库改动

```
worker/
  src/index.js        # Worker 入口（无第三方依赖，纯 JS）
  wrangler.toml       # 仅含 name / main / compatibility_date / KV 绑定 id，不含任何密钥
  README.md           # 部署步骤（wrangler secret put WRITE_KEY 等）
index.html            # 前端改动
docs/HANDOFF.md       # 更新
```

- 密钥一律用 `wrangler secret put`，本地调试用 `.dev.vars`（已被 .gitignore 忽略）。
- 前端仍为单文件、零外部依赖；Worker 不引入 npm 运行时依赖（wrangler 仅作部署工具，需先告知用户再安装）。

## 3. Worker 设计（`worker/src/index.js`）

### 3.1 存储
- KV 命名空间 `CAL_FEEDS`；键 `feed:<feedId>` → JSON `{ v:1, updatedAt, tz:'Asia/Shanghai', calName, events:[...] }`。
- 键 `token:<readToken>` → `<feedId>`（读取令牌与 feedId 解耦，便于轮换）。

### 3.2 接口

| 方法 | 路径 | 认证 | 说明 |
|---|---|---|---|
| `PUT` | `/api/feed/:feedId` | `Authorization: Bearer <WRITE_KEY>` | 覆盖写入整个 feed；body ≤ 256 KB，events ≤ 2000 条 |
| `POST` | `/api/feed/:feedId/rotate` | 同上 | 生成新 readToken、删除旧 token 映射，返回新订阅地址 |
| `GET` | `/api/feed/:feedId/status` | 同上 | 返回 `{updatedAt, count, readToken}` 供设置页显示 |
| `GET` | `/cal/:readToken.ics` | 无（令牌即凭证，≥ 32 字节随机 base64url） | 返回 `text/calendar; charset=utf-8`，`Cache-Control: no-cache` |
| `OPTIONS` | `/api/*` | — | CORS 预检 |

- `WRITE_KEY` 为 Worker 环境密钥；比较用常量时间比较。
- CORS 仅允许 `https://task-kanban-8ey.pages.dev` 与 `https://*.task-kanban-8ey.pages.dev`（预览）以及 `http://localhost:*`（本地调试）；`/cal/*` 不需要 CORS。
- 校验：`feedId` 匹配 `^[A-Za-z0-9_-]{8,64}$`；事件字段类型/长度（title ≤ 200，note ≤ 2000）；非法返回 400，不回显内容。
- 未知 token 返回 404；不记录任务内容到日志。
- 首次 PUT 若无 readToken 则自动生成并返回。

### 3.3 事件载荷（前端已展开计算好，Worker 只负责序列化）

```json
{
  "uid": "t-123@task-kanban",          // 重复任务实例：rule-xx_2026-12-28@task-kanban
  "title": "开会",                       // 已完成时前端已加 "✓ "
  "date": "2026-12-28",
  "start": "15:00",                      // 全天为 null
  "end": "17:00",                        // 无时间段时 start+30min；全天为 null
  "alarmMin": 10,                        // null = 无提醒；全天事件时表示「当天距 00:00 的分钟数」= 540
  "note": "…"                            // 仅 includeNotes 时存在
}
```

### 3.4 ICS 生成规则
- `VCALENDAR`：`VERSION:2.0`、`PRODID:-//task-kanban//CN`、`CALSCALE:GREGORIAN`、`X-WR-CALNAME:任务看板`、`X-WR-TIMEZONE:Asia/Shanghai`、`REFRESH-INTERVAL;VALUE=DURATION:PT5M`、`X-PUBLISHED-TTL:PT5M`。
- 附带 `VTIMEZONE Asia/Shanghai`（固定 +0800，无夏令时），定时事件用 `DTSTART;TZID=Asia/Shanghai:20261228T150000`。
- 全天：`DTSTART;VALUE=DATE:20261228`、`DTEND;VALUE=DATE:20261229`；提醒 `TRIGGER:PT9H`（相对开始，正向 = 当天 09:00）。
- 定时提醒：`BEGIN:VALARM / ACTION:DISPLAY / DESCRIPTION:<title> / TRIGGER:-PT10M / END:VALARM`。
- `DTSTAMP` = feed.updatedAt（UTC）；`SEQUENCE` 可省略；`LAST-MODIFIED` = updatedAt。
- 文本转义 `\\ ; , \n`；行长 > 75 字节按 RFC 5545 折行（按 UTF-8 字节，避免截断多字节字符）；换行 `\r\n`。
- 提示音由 macOS「系统设置 → 通知 → 日历」控制，ICS 不处理。

## 4. 前端数据模型（向前兼容 `task_kanban_state_v2`）

### 4.1 `state.settings.calendarSync`（全部可选，normalizeSettings 补默认值并校验）

```js
{
  enabled: false,
  workerUrl: '',              // https://….workers.dev，需以 https:// 开头
  feedId: '',                 // 首次启用时 crypto.getRandomValues 生成 16 字节 base64url
  categoryIds: [],            // 勾选同步的类别；空 = 不按类别同步
  alertsEnabled: true,        // 全局提醒开关（D1）
  defaultAlertMinutes: 10,    // 允许值：0/5/10/15/30/60
  allDayAlertTime: '09:00',   // D2
  includeNotes: false,        // D4
  webNotify: true,            // D5
  lastSyncAt: '', lastSyncError: ''   // 仅显示用
}
```

- **写入密钥不进入 state**：单独存 `localStorage['task_kanban_cal_write_key']`；导出/备份 JSON 时**不包含**该键；导入备份不覆盖它。
- 旧数据无该字段 → 默认关闭，行为与现状完全一致。

### 4.2 任务 / 重复规则新增可选字段
- `calendarMode`: `'follow'`（缺省）| `'on'` | `'syncNoAlert'` | `'off'`
- `alertMinutes`: 可选数字，覆盖默认提前量（仅 `follow`/`on` 时有效）
- 重复规则同样支持这两个字段；实例未单独设置时继承规则。

## 5. 同步选择逻辑

```
isSynced(task):
  若 !settings.enabled → false
  若 task.status === 'missed' 或无日期（待定/收件箱）→ false
  mode = task.calendarMode || rule?.calendarMode || 'follow'
  'off' → false；'on' / 'syncNoAlert' → true
  'follow' → categoryIds 包含 task.categoryId
alarm(task):
  若 !alertsEnabled 或 mode==='syncNoAlert' 或 status==='done' → null
  全天 → 540（由 allDayAlertTime 换算）
  否则 → task.alertMinutes ?? defaultAlertMinutes
```

- 时间段：沿用解析器写入备注首行的 `⏱ HH:MM–HH:MM`，有则取 end；否则 start+30 分钟（跨午夜截到 23:59）。
- 重复任务：按现有展开逻辑生成窗口 **过去 7 天 ~ 未来 60 天** 的实例，尊重 `skipDates`、已改期实例、`endDate`、`active`；已物化的实例以实际任务为准并去重（UID 用 `ruleId_date`）。
- 已完成 → 标题前缀 `✓ `、无提醒（D3）。

## 6. 上传时机
- 在 `persistState` 之后挂钩：若 enabled 且计算出的 payload 哈希与上次不同 → **防抖 3 秒**后 PUT。
- 页面加载、跨日（`syncLiveToday`）、窗口重新获得焦点时各检查一次（覆盖重复任务窗口滚动）。
- 失败：指数退避（30s/2m/10m，最多 3 次），设置页显示「上次同步时间 / 错误」；离线时等 `online` 事件再同步。
- 设置页「立即同步」按钮强制上传。

## 7. UI

### 7.1 设置弹窗新增「📅 日历同步」分区
1. 启用开关；Worker 地址输入；写入密钥输入（`type=password`，存 localStorage，显示「已保存 ●●●●」与清除按钮）。
2. 类别勾选列表（使用现有类别颜色）。
3. 提醒：全局开关、默认提前量下拉、全天提醒时间。
4. 「同步备注」开关（默认关，旁注隐私提示）。
5. 「页面内通知」开关 + 权限状态/请求按钮。
6. 订阅区：显示 `webcal://…/cal/<token>.ics`、复制按钮、「重新生成链接」（确认后调用 rotate，提示需在 Mac 上重新订阅）。
7. 状态行：上次同步时间、已同步事件数、错误信息；「立即同步」按钮。
8. 折叠的「Mac 订阅步骤」：日历 → 文件 → 新建日历订阅 → 粘贴链接 → 位置选「我的 Mac」→ **取消勾选「移除提醒」** → 自动刷新「每 5 分钟」；系统设置 → 通知 → 日历 → 允许通知、横幅、播放提示音。

### 7.2 任务弹窗
- 新增「日历提醒」下拉（D6 四选项），`follow` 时旁注显示当前类别是否同步（如「跟随：跨境电商 · 已同步」）。
- 「提前」下拉（默认/0/5/10/15/30/60 分钟），仅在会提醒时显示。
- 未启用日历同步时整组隐藏。

### 7.3 卡片
- 同步中的任务显示小图标 `📅`（带提醒 `🔔`），不新增其他视觉噪音。

### 7.4 快速新建关键词
- `提醒` / `要提醒` → `calendarMode:'on'`；`不提醒` → `'syncNoAlert'`；`不同步` → `'off'`；`提前15分钟提醒` → `on` + `alertMinutes:15`。
- 解析器返回新可选字段 `calendarMode` / `alertMinutes`，预览出 chip（`🔔 提醒 · 提前15分钟`）；关键词从标题中移除。
- 防误判：仅匹配独立词或句尾，`提醒客户付款` 这类「提醒+宾语」不触发（以「提醒」后紧跟中文实词为否定条件），需加回归用例。

## 8. Web Notification 兜底（D5）
- 仅 `webNotify` 且权限 granted 时生效；页面打开期间，为**今天**会提醒的任务设置 `setTimeout`（每次 persist/跨日重建，清理旧计时器）。
- 去重：同一 `uid+触发时间` 在 `sessionStorage` 记录已提示；页面隐藏时也照常触发（浏览器允许范围内）。
- 已完成/删除/改期 → 取消计时器。日历通知与页面通知可能同时出现，属预期（文档说明）。

## 9. 隐私与安全
- 只上传选中任务的标题/日期/时间/提醒；备注需显式开启。
- 订阅链接即凭证：提供轮换；不在 URL 中出现 feedId 或写入密钥。
- 写入密钥不进 git、不进备份导出、不进 state；Worker 侧为 secret。
- 关闭同步时：PUT 空 events（日历清空），保留配置。

## 10. 验收用例

| # | 场景 | 预期 |
|---|---|---|
| 1 | 只勾选「跨境电商」 | 仅该类有日期任务进入 ICS |
| 2 | 未勾选类别的任务设为「单独开启」 | 出现且带 10 分钟提醒 |
| 3 | 勾选类别的任务设为「不同步」 | 不出现 |
| 4 | 「只同步不提醒」 | 出现、无 VALARM |
| 5 | 全天任务 | VALUE=DATE、TRIGGER:PT9H |
| 6 | 带 `⏱ 15:00–17:00` 的任务 | DTSTART 15:00、DTEND 17:00 |
| 7 | 标记完成 | 标题 `✓ ` 前缀、无 VALARM |
| 8 | 变为 missed / 删除 / 移入待定 | 从 ICS 消失 |
| 9 | 每日重复任务，跳过某天并改期某天 | 实例正确、UID 稳定、无重复 |
| 10 | 全局关闭提醒 | 所有事件无 VALARM |
| 11 | 备注默认 | ICS 无 DESCRIPTION 正文；开启后出现 |
| 12 | 导入旧备份（无新字段） | 正常加载、同步默认关闭、无报错 |
| 13 | 导出备份 | 不含写入密钥 |
| 14 | 错误写入密钥 | 401，设置页显示错误，不重试风暴 |
| 15 | 轮换链接 | 旧链接 404，新链接可用 |
| 16 | 快速新建 `明天3点开会 提醒` / `提醒客户付款` | 前者 on；后者不触发、标题保留 |
| 17 | 页面打开、今日任务到点 | 弹出 Web Notification 一次 |
| 18 | ICS 校验 | 通过 icalendar.org validator 或 `python -m icalendar` 解析；macOS 实际订阅可见并响铃 |

## 11. 部署流程（每步执行前须经用户确认）
1. 用户在 Cloudflare 创建 KV 命名空间并把 id 写入 `wrangler.toml`（id 非密钥）。
2. `wrangler secret put WRITE_KEY`（用户本人在终端输入，AI 不接触明文）。
3. `wrangler deploy` → 得到 workers.dev 地址。
4. 推送分支 → Cloudflare Pages 预览（预览 localStorage 为空，需重新填写同步配置）。
5. Mac 上订阅、验收 → 用户确认后合并 main，删除本 PLAN.md，更新 HANDOFF。

## 12. 执行者指令（交给 Gemini Helium High）

```
在现有分支 feat/calendar-sync 上按 docs/PLAN.md 开发，不要改 main，不要合并。
提交拆分：
  1) feat(worker): 日历订阅 Worker（worker/ 目录，含 README、wrangler.toml 无密钥）
  2) feat(calendar): 前端设置/任务字段/同步/ICS 载荷/Web Notification
  3) feat(parse): 快速新建 提醒/不提醒/不同步 关键词 + 回归用例
  4) docs: 更新 HANDOFF.md
要求：
- 前端保持单文件零外部依赖；Worker 无 npm 运行时依赖。
- 新字段全部可选，旧备份可导入；写入密钥只存 localStorage 独立键且不导出。
- 不在代码/提交中写任何密钥或真实 KV id 以外的敏感信息。
- 用 Node 脚本自测 ICS 生成与第 10 节用例，报告结果。
- 完成后停止：不 git push、不 wrangler deploy、不部署 Pages，等待用户确认。
```
