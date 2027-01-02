# task-kanban 云端同步与日历订阅 Worker

同一个 Cloudflare Worker 提供两项能力（**零 npm 运行时依赖**）：
1. **云端数据同步**（SQLite Durable Object `KANBAN_STORE` / 类 `KanbanStore`，强一致存储整份看板状态与最近 20 份历史快照）。
2. **macOS 日历单向订阅**（KV `CAL_FEEDS`，输出 RFC 5545 `.ics`）。

## 1. 接口说明

### 云端数据同步（均需 `Authorization: Bearer <WRITE_KEY>`）
- `GET /api/state`：返回 `{ ok, version, updatedAt, state }`（无数据时 `version: 0, state: null`）；支持 `?versionOnly=1` 轻量轮询（仅返回 `{ ok, version, updatedAt }`）。
- `PUT /api/state`：请求体 `{ baseVersion, state }`（上限约 1.5 MB，基本结构校验）。`baseVersion` 等于当前版本时写入并将 `version + 1`；否则返回 `409` 及当前 `{ version, updatedAt, state }` 供前端合并重试。**快照策略**（最多保留最近 20 份）：仅在以下任一条件满足时才保存旧版本快照——(a) 距最近一份快照 `saved_at` ≥ 10 分钟（含尚无快照时），(b) 本次写入使 `tasks` 数量减少 ≥ 5 条或 ≥ 20%（防批量误删），(c) 执行 `restore` 恢复操作前。
- `GET /api/state/snapshots`：返回 `{ ok, currentVersion, snapshots: [{ version, updatedAt, savedAt, sizeBytes }] }`（按版本倒序）。
- `POST /api/state/restore/:version`：将指定快照恢复为新版本（`currentVersion + 1`，恢复前会无条件将当前版本备份进快照表），返回 `{ ok, version, restoredFrom, updatedAt, state }`。

### 日历 ICS 订阅（保持向后兼容）
- `PUT /api/feed/:feedId`（`Authorization: Bearer <WRITE_KEY>`）：覆盖写入精简任务事件（body ≤ 256 KB，events ≤ 2000 条），首次写入自动生成随机 `readToken` 并返回订阅地址。
- `POST /api/feed/:feedId/rotate`（`Authorization: Bearer <WRITE_KEY>`）：轮换 `readToken`，删除旧令牌映射并返回新订阅地址。
- `GET /api/feed/:feedId/status`（`Authorization: Bearer <WRITE_KEY>`）：返回 `{ exists, updatedAt, count, readToken, icsUrl, webcalUrl }`。
- `GET /cal/:readToken.ics`（无需 Bearer，令牌即凭证）：返回 RFC 5545 `text/calendar; charset=utf-8`（`Cache-Control: no-cache`）。

### CORS 白名单
允许 `https://task-kanban-8ey.pages.dev`、分支预览域名 `https://<slug>.task-kanban-8ey.pages.dev` 及本地 `http://localhost` / `http://127.0.0.1`。

## 2. 预览环境部署（`[env.preview]`，不碰正式数据）
`wrangler.toml` 已配置 `[env.preview]`（名称 `task-kanban-cal-sync-preview`），使用独立的 Durable Object 命名空间。

- **KV 隔离（`KV_PREFIX`）**：Worker 读取可选环境变量 `KV_PREFIX`，给所有 `CAL_FEEDS` 的 `get`/`put`/`delete` key（`feed:*` 与 `token:*`）加前缀。`[env.preview.vars]` 设 `KV_PREFIX = "preview:"`，正式环境为空（兼容旧 key 不变），因此即便预览站导入正式备份并复用同一 `feedId`，也不会覆盖正式 ICS 数据。
- 如需物理隔离 KV，也可另行执行 `npx wrangler kv namespace create CAL_FEEDS --env preview` 替换 `wrangler.toml` 中 `[[env.preview.kv_namespaces]]` 的 `id`（届时可移除 `KV_PREFIX`）。

```bash
cd worker
# 1. 为预览环境单独设置 WRITE_KEY（切勿写入代码或 git）
npx wrangler secret put WRITE_KEY --env preview

# 2. 部署预览 Worker（含 SQLite Durable Object v1 迁移）
npx wrangler deploy --env preview
```

## 3. 正式环境部署步骤（验收通过后由用户本人执行）
> 提示：`wrangler` 仅作为部署工具使用，不写入项目运行时依赖。

1. **确认 KV 命名空间**（已创建则跳过）
   ```bash
   cd worker
   npx wrangler kv namespace create CAL_FEEDS
   ```
   将输出的 `id` 填入 `worker/wrangler.toml` 的 `[[kv_namespaces]]` → `id` 字段（KV id 非密钥）。

2. **设置写入密钥（已设置可跳过，切勿写入代码或 git）**
   ```bash
   # 生成高强度随机密钥示例：openssl rand -base64 32
   npx wrangler secret put WRITE_KEY
   ```
   在终端交互提示中粘贴密钥，并在看板「⚙️ 设置 → ☁️ 云端同步」（或「📅 日历同步」）填入同一密钥（仅保存在浏览器本地 `localStorage['task_kanban_cal_write_key']`，不会随备份导出）。

3. **部署正式 Worker（首次含 DO 迁移 `v1`）**
   ```bash
   npx wrangler deploy
   ```
   记下返回的 `https://task-kanban-cal-sync.<your-subdomain>.workers.dev` 地址，填入看板设置页。

## 4. 本地调试
在 `worker/` 目录新建临时 `.dev.vars`（已加入 `.gitignore`，严禁提交，测完可删）：
```env
WRITE_KEY=your-local-dev-key
```
或直接通过命令行传入一次性测试值：
```bash
npx wrangler dev --local --var WRITE_KEY:your-local-dev-key
```
调试预览环境加 `--env preview`。

## 5. macOS 日历订阅步骤
1. 打开「日历」→ 菜单栏「文件」→「新建日历订阅」。
2. 粘贴看板设置页生成的 `webcal://.../cal/<token>.ics` 链接。
3. **位置**选「**我的 Mac**」（不经 iCloud）。
4. **取消勾选「移除提醒」**。
5. 自动刷新选「**每 5 分钟**」。
6. 打开「系统设置 → 通知 → 日历」：开启「允许通知」、选「横幅」、打开「播放提示音」。
