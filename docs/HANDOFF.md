# HANDOFF · 个人任务看板 (Task Kanban)

## 1. 变更文件与线上地址
- `/home/antigravity/task-kanban.html`：单文件任务看板源码（零外部依赖，`localStorage` 键 `task_kanban_state_v2`）
- `/home/antigravity/docs/HANDOFF.md`：项目进度与交接记录
- GitHub 仓库（`yorkme9-boop/task-kanban`）：已提交 `index.html`（同 `task-kanban.html`）、`.nojekyll` 与 `docs/HANDOFF.md`
- Cloudflare Pages（主力访问）：https://task-kanban-8ey.pages.dev/
- GitHub Pages（需代理 `github.io`）：https://yorkme9-boop.github.io/task-kanban/

## 2. 当前进度（已完成）
- **核心架构**：Tab 1「今日打卡」与 Tab 2「本周看板」共用单一数据源，完成率、概览圆环、Key Focus 目标进度均实时派生计算。
- **交互增强**：跨天与灵感池拖拽排期/改期；过去未完成任务提示「一键顺延到今天」；支持周期打卡规则自动生成；图钉改为明确「★ 今日重点」；支持跨周历史复盘浏览；支持 `N` 键快捷聚焦与 `#AI 14:00 模型测试 !重点` 智能解析。
- **视觉与兼容**：单行短标题卡片 + 悬停全文浮窗；今日列高亮 + 逾期红点；统一 `x/y 已完成 · pct%` 胶囊；周末合并/缩窄切换与右栏收起；完成沙箱 `localStorage` 容错与两步重置修复。
- **线上部署**：已完成 GitHub Pages 与 Cloudflare Pages 双端上线及浏览器持久化校验。

## 3. 下一步计划
- **切换真实日期模式**：将演示锚点日期（`2026-12-14`）改为默认跟随系统实时日期，并支持一键清空示例数据正式开局。
- **移动端与离线增强**：优化手机触屏改期体验，按需补充 PWA 桌面图标与离线缓存支持。
