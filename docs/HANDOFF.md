# HANDOFF · 个人任务看板 (Task Kanban)

## 1. 变更文件与线上地址
- `/home/antigravity/task-kanban.html`：单文件任务看板源码（零外部依赖，`localStorage` 键 `task_kanban_state_v2`）
- `/home/antigravity/manifest.webmanifest`、`apple-touch-icon.png`、`icon-192.png`、`icon-512.png`、`favicon-32.png`：macOS 程序坞 Web App 专属高清图标（方案 1：极简打卡蓝）与独立窗口配置（`display: standalone`）
- `/home/antigravity/docs/HANDOFF.md`：项目进度与交接记录
- Cloudflare Pages（主力访问）：https://task-kanban-8ey.pages.dev/
- GitHub 仓库（`yorkme9-boop/task-kanban`）：https://github.com/yorkme9-boop/task-kanban
- GitHub Pages（需代理 `github.io`）：https://yorkme9-boop.github.io/task-kanban/

## 2. 当前进度（已完成）
- **核心架构与交互**：Tab 1「今日打卡」与 Tab 2「本周看板」共用单一数据源；支持跨天/灵感池拖拽排期、逾期「一键顺延到今天」、周期打卡自动生成、`★ 今日重点`、跨周历史复盘、`N` 键快捷录入与 `#分类 时间 标题 !重点` 智能解析。
- **真实日期与干净开局**：默认自动跟随电脑本地实时日期（跨零点自动同步）；全新访问默认空白开局，旧缓存检测到示例数据时顶部提供「一键清空示例数据」横幅，顶栏提供「清空 / 示例」快捷按钮，全部分类均可自由增删。
- **macOS 程序坞原生体验优化**：
  - 移除外层灰底套娃边框与网页内伪造的左上角红黄绿控制点，改为贴边全窗口 + 毛玻璃吸顶工具栏 + 方案 1 品牌微标，彻底解决 Safari「添加到程序坞」后的双层窗口控制点问题；深浅色切换同步联动 `<meta name="theme-color">`。
  - 部署满铺无白边的方案 1（极简打卡蓝）高清图标组与 `manifest.webmanifest`。
- **任务备注、周期截止日与排期稳定性修复**：
  - **任务备注栏（`note`）**：新建/编辑任务支持填写多行备注（周期任务自动继承并同步未完成实例），保持标题简洁；「今日打卡」展示两行摘要，「本周看板」与「灵感池」显示备注图标并在鼠标悬停卡片时弹出完整多行备注。
  - **周期任务截止日期（`endDate`）**：新建/编辑周期任务及「🔁 周期打卡规则管理」弹窗支持设置或调整截止日期（含本周末/7天/本月底/30天/长期有效快捷切换），超出截止日的未完成待办自动停止生成并清理。
  - **周期任务拖拽/顺延修复**：跨日拖拽改期、逾期顺延至今天、移回灵感池均自动将原日期记入 `rule.skipDates`，不再在原日期重新长出副本；目标日已存在同规则打卡时自动去重合并，并在加载/导入旧备份时无损清理历史重复周期卡片。
  - **灵感池半空日期保存修复**：`#taskForm` 接管原生表单校验并自动清理 `<input type="date" / "time">` 半清空残留分段（`validity.badInput`），彻底解决删一半日期无法保存进灵感池的问题。

## 3. 下一步计划
- **离线缓存支持**：按需补充轻量 Service Worker，实现断网状态下秒开与离线读写。
- **多端同步（可选）**：如需手机与 MacBook 跨设备实时同步，可接入云端存储或导出导入快捷同步。
