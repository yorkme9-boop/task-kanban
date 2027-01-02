# HANDOFF · 个人任务看板 (Task Kanban)

## 1. 变更文件与线上地址
- `index.html`：单文件任务看板源码（零外部依赖，`localStorage` 键 `task_kanban_state_v2`）
- `worker/src/index.js`、`worker/wrangler.toml`、`worker/README.md`：日历订阅 Cloudflare Worker（零 npm 运行时依赖，绑定 KV `CAL_FEEDS`，密钥仅通过 `WRITE_KEY` Secret 配置）
- `manifest.webmanifest`、`apple-touch-icon.png`、`icon-192.png`、`icon-512.png`、`favicon-32.png`：macOS 程序坞 Web App 专属高清图标（方案 1：极简打卡蓝）与独立窗口配置（`display: standalone`）
- `docs/HANDOFF.md`：项目进度与交接记录
- Cloudflare Pages（主力正式环境）：https://task-kanban-8ey.pages.dev/
- Cloudflare Worker（日历订阅后端）：https://task-kanban-cal-sync.yorkme9.workers.dev
- GitHub 仓库（`yorkme9-boop/task-kanban`）：https://github.com/yorkme9-boop/task-kanban
- GitHub Pages（需代理 `github.io`）：https://yorkme9-boop.github.io/task-kanban/

## 2. 当前进度（已完成并上线 `main`）
- **核心架构与交互**：Tab 1「今日打卡」与 Tab 2「本周看板」共用单一数据源；支持跨天/灵感池拖拽排期、逾期「一键顺延到今天」、周期打卡自动生成、`★ 今日重点`、跨周历史复盘、`N` 键快捷录入与 `#分类 时间 标题 !重点` 智能解析。
- **真实日期与干净开局**：默认自动跟随电脑本地实时日期（跨零点自动同步）；全新访问默认空白开局，旧缓存检测到示例数据时顶部提供「一键清空示例数据」横幅，顶栏提供「清空 / 示例」快捷按钮，全部分类均可自由增删。
- **macOS 程序坞原生体验优化**：
  - 移除外层灰底套娃边框与网页内伪造的左上角红黄绿控制点，改为贴边全窗口 + 毛玻璃吸顶工具栏 + 方案 1 品牌微标，彻底解决 Safari「添加到程序坞」后的双层窗口控制点问题；深浅色切换同步联动 `<meta name="theme-color">`。
  - 部署满铺无白边的方案 1（极简打卡蓝）高清图标组与 `manifest.webmanifest`。
- **任务备注、周期截止日与排期稳定性修复**：
  - **任务备注栏（`note`）**：新建/编辑任务支持填写多行备注（周期任务自动继承并同步未完成实例），保持标题简洁；「今日打卡」展示两行摘要，「本周看板」与「灵感池」显示备注图标并在鼠标悬停卡片时弹出完整多行备注（全弹窗入口自动收起悬停气泡防残留）。
  - **周期任务截止日期（`endDate`）**：新建/编辑周期任务及「🔁 周期打卡规则管理」弹窗支持设置或调整截止日期（含本周末/7天/本月底/30天/长期有效快捷切换与起止范围有效匹配星期校验）；规则管理修改截止日不误解锁当天 `skipDates`；缩短截止日时自动清理超界未完成实例（含曾手动改期的待办）。
  - **周期任务拖拽/顺延与标记闭环修复**：跨日拖拽改期、逾期顺延至今天、移回灵感池仅在原日期自然匹配规则时写入 `rule.skipDates`，不再在原日期重生或堆积冗余跳过日；拖回原日期或弹窗内手动改期自动清除旧 `rolledFrom` / `rescheduledFrom`；目标日同规则实例自动合并去重，加载/导入备份时无损清理历史重复周期卡片。
  - **灵感池半空日期保存修复**：`#taskForm` 接管原生表单校验并自动清理 `<input type="date" / "time">` 半清空残留分段（`validity.badInput`），彻底解决删一半日期无法保存进灵感池的问题。
- **逾期任务「标记未完成」（`missed`）与自动关闭设置**：
  - 新增终态 `status: 'missed'` 与可选字段 `missedAt`，扩展 `isOpenStatus(s)` 统一判定；旧版 `task_kanban_state_v2` 备份与数据零迁移兼容。
  - 逾期横幅新增「全部标记未完成」（二次确认弹窗）与单行「标记未完成」；今日卡片与本周看板 `.is-missed` 灰底虚线删除线、`⊘` 点击弹出「恢复待办 / 补记完成」菜单；支持 5 秒撤销 toast、拖拽及编辑弹窗改期到今天/未来自动恢复为 `todo`；「关闭于」日期统一使用本地时区（`formatLocalYMD`）。
  - 按 D1：`missed` 计入完成率分母，周概览与周复盘新增「未完成」统计，复盘导出包含 `⊘ 标题 (日期)`；周期 `missed` 实例视为历史记录不被清理或重生，去重优先级 `done 4 > doing 3 > todo 2 > missed 1`。
  - 按 D2：顶栏新增「⚙️ 设置」弹窗与 `state.settings.autoMissDays`（默认关闭，可选 3 / 7 / 14 天；仅在加载、跨零点及保存设置时执行一次并支持撤销）。
- **快速新建智能解析升级与交互式预览 chip**：
  - 重构 `parseSmartTaskInput(raw, fallbackDate, options)` 为纯函数流水线（1:1 全角转半角、中文数字、去空格边界防误伤、兼容全部旧 `#标签` 语法与回归用例）。
  - 支持自然日期（`今天/今晚/明早/大后天/3天后/2周后/下周三/下下周一/本周五/12月31日/12.28开会/28号/月底/下月初` 及 D3 当前浏览周/本周已过跳下周）、自然时间（`下午3点/3点半/一刻/三刻/15点/9am/3:30pm/时间范围写备注` 及裸 `1–6 点` 含时间段默认下午并标 `⚠ 已按下午`、D4 纯时段词填默认时间可一键 `×`）、自定义周期（`每周一三五/每周二、四/每周六日/每周三` 及可选 `到月底/持续N周`）、重点与灵感前缀（D5 `重要/紧急/务必` 仅标重点不删标题且排除 `不重要/非紧急`；`灵感：/想法：/有空/以后/某天` 入灵感池）。
  - 分类推断优先级：`覆盖 > #/@标签（精确/最长前缀防吞句尾）> 分类名前缀 > 内置关键词词典（工作/学习/生活）> 历史 2-gram（stateDataVersion 驱动缓存失效）> 当前筛选/默认`。
  - 预览 chip 支持 `×` 忽略片段回归标题、点击分类 chip 直接切换覆盖、相对日期/已过警示，全部渲染文本经 `esc()` 转义，`Esc` 一键清空。
  - 已修复 `tagRe` 贪婪吞句尾、`1.5小时` / `5号楼` / `一日三餐` / `第3点` 等边界误判；一次性规划文档 `docs/PLAN.md` 已在合并上线后移除。
- **看板 → macOS 日历单向同步与通知提醒**：
  - **Worker 订阅服务（`worker/`）**：纯 ES Module 零 npm 依赖，绑定 `CAL_FEEDS` KV（ID `22f6f04f630c44049f3ffe45392bb3f4`）与 `WRITE_KEY` Secret；支持 `PUT /api/feed/:feedId`、`POST /api/feed/:feedId/rotate`、`GET /api/feed/:feedId/status`、`GET /cal/:readToken.ics`；常量时间密钥校验、白名单 CORS、仅新 token 写入映射（常规更新仅 1 次 KV 写入）、统一 `Asia/Shanghai` 时区与 RFC 5545 折行/转义/VALARM 序列化。
  - **前端同步与权限隔离**：新增可选配置 `state.settings.calendarSync` 及任务/规则字段 `calendarMode` / `alertMinutes`（旧备份零迁移兼容，导入备份时保留当前日历同步配置不冲掉）；写入密钥仅存于独立键 `localStorage['task_kanban_cal_write_key']` 且不随备份导出；支持类别勾选 + 单任务/周期规则覆盖、`-7d ~ +60d` 周期展开与稳定 UID、`⏱` 时段结束时间提取、全天事件 `VALUE=DATE` + 当天定时提醒、已完成保留 `✓ ` 且去提醒、`missed`/灵感池自动移除、备注默认不上传；防抖 3s 上传、上传中修改排队补传、指数退避重试（400/401/403 不重试）、关闭时清空远端日历，以及今日任务 Web Notification 兜底（`sessionStorage` 去重）。
  - **快速新建日历关键词**：支持 `提醒 / 要提醒 / 不提醒 / 不同步 / 提前N分钟(或小时/半小时)提醒` 解析（必须以「提醒」结尾避免误伤 `提前2小时到场`；兼容全角标点分隔并清理残留标点；不误触发 `提醒客户付款`），支持预览 chip 一键忽略与弹窗表单同步。
  - 一次性规划文档 `docs/PLAN.md` 已在实测通过并合并上线后移除。

## 3. 进行中（分支 `feat/cloud-sync`，待推送预览与实测验收）
- **阶段 1：云端数据同步 + iPhone 适配**
  - **Worker（`worker/src/index.js`、`worker/wrangler.toml`）**：新增 SQLite 后端 Durable Object `KanbanStore`（绑定 `KANBAN_STORE`，`[[migrations]] tag="v1" new_sqlite_classes=["KanbanStore"]`）；实现 `GET /api/state`（支持 `?versionOnly=1` 轻量轮询）、`PUT /api/state`（乐观锁 `baseVersion`，冲突返回 `409` 及当前 `{ version, state }`，上限 1.5 MB 与基本结构校验）、`GET /api/state/snapshots`（最近 20 份快照，按节流策略保存：距上次快照 ≥10 分钟、本次写入 `tasks` 减少 ≥5 条或 ≥20%、或 `restore` 前）、`POST /api/state/restore/:version`（恢复为新版本）；新增 `[env.preview]`（`task-kanban-cal-sync-preview`，独立 DO；`[env.preview.vars] KV_PREFIX = "preview:"` 给所有 `CAL_FEEDS` key 加前缀，彻底隔离预览与正式 ICS 数据，正式环境前缀为空兼容旧 key）。原有 ICS 订阅接口（`/api/feed/*`、`/cal/*.ics`）保持原样兼容。
  - **前端云端同步（`index.html`）**：设置页新增「☁️ 云端同步」区（开关、Worker 地址可复用日历同步地址、访问密钥复用 `task_kanban_cal_write_key` 且不随备份导出、历史快照查看与恢复）；首次开启弹窗二选一（「本机优先合并上传（云端独有的内容会保留）」或「用云端数据覆盖本机」，覆盖/恢复前自动下载 JSON 备份）。已开启云端同步时导入备份弹窗二选一（「合并导入（推荐，不删除现有内容；导入项按本机当前时间打戳优先）」走 `mergeKanbanStates` / 「覆盖所有设备」前自动下载本机备份，两种方式均保留本机 `calendarSync` 配置与 `feedId`）。在 `persistState` 中通过实体指纹对比自动维护 `updatedAt` 与 60 天 TTL `state.tombstones`，实现纯函数 `mergeKanbanStates` 逐条 LWW 合并并保留本机 `calendarSync.lastSyncAt` / `lastSyncError` 与独立 `CLOUD_SYNC_STORAGE`；启动/`focus`/`visibilitychange` 拉取、本地修改 3s 防抖上传、可见时每 30s 轻量版本轮询、409 合并重试最多 3 次、离线排队补传、顶栏同步状态微标；弹窗编辑或快速录入时延后重绘防打断，若正在编辑/改期/删除的任务或核心任务/周期规则已在其他设备删除，则提示并关闭/刷新弹窗防静默失效。
  - **iPhone 适配（`index.html`）**：补充 `viewport-fit=cover`、`mobile-web-app-capable`、`format-detection` 及刘海/底栏 safe-area inset；`≤680px` 触控目标 ≥44px、输入框 16px 防 iOS 自动放大、本周看板横向吸附滚动、无悬停设备隐藏气泡并常显操作按钮；将快速排期弹窗升级为通用「移动到… / 改期」菜单（今天/明天/选日期/移回灵感池/本周快捷日），为今日任务卡与周看板卡片补充入口，桌面端保留原 HTML5 拖拽。
  - **待部署验证**：分支推送、Cloudflare Pages 预览、`wrangler secret put WRITE_KEY --env preview`、`wrangler deploy --env preview`、真机验收后方可合并 `main` 并部署正式环境。

## 4. 下一步计划
- **阶段 1 验收与上线**：实测 iPhone（主屏幕 Web App）与 Mac 双端同步及并发冲突合并，合并入 `main`。
- **阶段 2–3（CalDAV 双向同步）**：在阶段 1 合并后新建 `feat/caldav-sync`，实现最小 CalDAV 服务与写回能力，逐步替代单向 ICS 订阅。
- **离线缓存支持**：按需补充轻量 Service Worker，实现断网状态下秒开与离线读写。
