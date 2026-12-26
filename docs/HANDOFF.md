# HANDOFF · 个人任务看板 (Task Kanban)

## 1. 变更文件与线上地址
- `index.html`：单文件任务看板源码（零外部依赖，`localStorage` 键 `task_kanban_state_v2`）
- `manifest.webmanifest`、`apple-touch-icon.png`、`icon-192.png`、`icon-512.png`、`favicon-32.png`：macOS 程序坞 Web App 专属高清图标（方案 1：极简打卡蓝）与独立窗口配置（`display: standalone`）
- `docs/HANDOFF.md`：项目进度与交接记录
- Cloudflare Pages（主力正式环境）：https://task-kanban-8ey.pages.dev/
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

## 3. 分支开发中（`feat/calendar-sync`，本地已完成待确认推送与部署）
- **Commit 1 · Worker 后端（`f2281f9`）**：新增 `worker/src/index.js`、`worker/wrangler.toml`（仅含占位 KV id，无密钥）、`worker/README.md`，零 npm 运行时依赖；支持 `PUT /api/feed/:feedId`、`POST /api/feed/:feedId/rotate`、`GET /api/feed/:feedId/status`、`GET /cal/:readToken.ics`、常量时间 `WRITE_KEY` 校验、白名单 CORS 与 RFC 5545 折行/转义/时区/VALARM 序列化。
- **Commit 2 · 前端同步与通知（`0107193`）**：
  - `state.settings.calendarSync` 与任务/规则可选字段 `calendarMode` / `alertMinutes`（旧备份无新字段默认关闭兼容）。
  - 写入密钥仅存独立键 `localStorage['task_kanban_cal_write_key']`，不进 `state`、不随备份导出、不被导入覆盖。
  - 纯函数载荷构建（`-7d ~ +60d` 重复任务窗口、去重、`rescheduledFrom`/`rolledFrom` 稳定 UID、时间段 `⏱` 结束时间、已完成 `✓ ` 去提醒、`missed`/灵感池移除、备注默认不上传）；防抖 3s 上传、指数退避重试（400/401/403 不重试）、离线 `online` 恢复、关闭时清空远端日历。
  - 设置弹窗新增「📅 日历同步」完整分区与折叠 Mac 订阅步骤；任务弹窗新增「日历提醒 / 提前提醒」（未启用时隐藏）；卡片显示 `🔔`/`📅` 徽标；支持今日任务 Web Notification 兜底与 `sessionStorage` 去重。
- **Commit 3 · 快速新建关键词（`74f74a0`）**：支持 `提醒 / 要提醒 / 不提醒 / 不同步 / 提前N分钟(或小时/半小时)提醒` 解析、可移除预览 chip 及表单同步；严格边界防止 `提醒客户付款` 误触发。
- **自测**：临时 Node 脚本（未提交）验证 `worker/src/index.js` 与前端抽取逻辑，第 10 节 **18/18 全部通过**（#18 已完成 RFC 5545 UTF-8 ≤75B 折行、CRLF 与转义校验；`python-icalendar` 未安装已跳过，真机 macOS 订阅待部署后实测）。
- **待用户确认后执行**：① 创建 KV 并填入 `worker/wrangler.toml` `id`；② 用户本人执行 `wrangler secret put WRITE_KEY`；③ `wrangler deploy`；④ 推送分支并部署 Cloudflare Pages 预览；⑤ 真机 Mac 订阅验收通过后再合并 `main` 并删除 `docs/PLAN.md`。

## 4. 下一步计划
- **离线缓存支持**：按需补充轻量 Service Worker，实现断网状态下秒开与离线读写。
- **多端同步（可选）**：如需手机与 MacBook 跨设备实时同步，可接入云端存储或导出导入快捷同步。
