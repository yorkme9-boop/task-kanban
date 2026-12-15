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

## 3. 下一步计划
- **离线缓存支持**：按需补充轻量 Service Worker，实现断网状态下秒开与离线读写。
- **多端同步（可选）**：如需手机与 MacBook 跨设备实时同步，可接入云端存储或导出导入快捷同步。
