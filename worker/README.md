# task-kanban 日历订阅 Worker

将任务看板（`index.html`）选中的任务单向同步到 macOS 日历（ICS 订阅），**零 npm 运行时依赖**。

## 1. 接口说明
- `PUT /api/feed/:feedId`（`Authorization: Bearer <WRITE_KEY>`）：覆盖写入精简任务事件（body ≤ 256 KB，events ≤ 2000 条），首次写入自动生成随机 `readToken` 并返回订阅地址。
- `POST /api/feed/:feedId/rotate`（`Authorization: Bearer <WRITE_KEY>`）：轮换 `readToken`，删除旧令牌映射并返回新订阅地址。
- `GET /api/feed/:feedId/status`（`Authorization: Bearer <WRITE_KEY>`）：返回 `{ exists, updatedAt, count, readToken, icsUrl, webcalUrl }`。
- `GET /cal/:readToken.ics`（无需 Bearer，令牌即凭证）：返回 RFC 5545 `text/calendar; charset=utf-8`（`Cache-Control: no-cache`）。

## 2. 首次部署步骤（由用户本人执行）
> 提示：`wrangler` 仅作为部署工具使用，不写入项目运行时依赖。

1. **创建 KV 命名空间**
   ```bash
   cd worker
   npx wrangler kv namespace create CAL_FEEDS
   ```
   将输出的 `id` 填入 `worker/wrangler.toml` 的 `[[kv_namespaces]]` → `id` 字段（KV id 非密钥）。

2. **设置写入密钥（切勿写入代码或 git）**
   ```bash
   # 生成高强度随机密钥示例：openssl rand -base64 32
   npx wrangler secret put WRITE_KEY
   ```
   在终端交互提示中粘贴密钥，并在看板「⚙️ 设置 → 📅 日历同步」填入同一密钥（仅保存在浏览器本地 `localStorage['task_kanban_cal_write_key']`，不会随备份导出）。

3. **部署 Worker**
   ```bash
   npx wrangler deploy
   ```
   记下返回的 `https://task-kanban-cal-sync.<your-subdomain>.workers.dev` 地址，填入看板设置页。

## 3. 本地调试
在 `worker/` 目录新建 `.dev.vars`（已加入 `.gitignore`，严禁提交）：
```env
WRITE_KEY=your-local-dev-key
```
然后执行：
```bash
npx wrangler dev
```

## 4. macOS 日历订阅步骤
1. 打开「日历」→ 菜单栏「文件」→「新建日历订阅」。
2. 粘贴看板设置页生成的 `webcal://.../cal/<token>.ics` 链接。
3. **位置**选「**我的 Mac**」（不经 iCloud）。
4. **取消勾选「移除提醒」**。
5. 自动刷新选「**每 5 分钟**」。
6. 打开「系统设置 → 通知 → 日历」：开启「允许通知」、选「横幅」、打开「播放提示音」。
