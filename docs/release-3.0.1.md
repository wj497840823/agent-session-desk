# Agent Session Desk 3.0.1

修复 Hermes 旧版本数据兼容问题，并提升读取与测试稳定性。

## 3.0.1 修复

- Hermes 会话读取兼容旧版 `state.db` schema：先通过 `PRAGMA table_info` 探测 `sessions` / `messages` 实际列，动态拼装查询；缺少 `cwd`、`title`、`started_at`、`message_count`、`role`、`timestamp` 等列时自动降级（`cwd` 回退用户主目录、消息数改用计数子查询、预览省略角色/时间排序），不再因单列缺失导致会话列表为空或预览失败。
- Hermes 读取设置 SQLite `busy_timeout = 3000`，降低 Hermes 正在写入时的读取失败概率；读取异常时输出 `[hermes] ...失败 (dbPath): message` 日志便于排查。
- 修复定时任务手动重试（`retryNow`）的调度竞态：启动前先标记任务为进行中，避免保存期间的调度 tick 按旧的失败运行重算 `nextRun`，确保重试成功后按本次运行时间恢复固定间隔。
- 修复定时任务收件箱测试 `shows a final failure after retries are exhausted` 的等待竞态：等待任务完全结束（`running === false`）后再断言收件箱，修复 Windows CI 偶发失败。

## 下载

- macOS（本发布附带构建产物，未签名）：
  - Apple Silicon：`AgentSessionDesk-3.0.1-mac-arm64.dmg`、`AgentSessionDesk-3.0.1-mac-arm64.zip`
  - Intel：`AgentSessionDesk-3.0.1-mac-x64.dmg`、`AgentSessionDesk-3.0.1-mac-x64.zip`
  - 校验值见 `AgentSessionDesk-3.0.1-mac-SHA256.txt`
- Windows x64：本发布未附带构建产物，可沿用 3.0.0 产物或按仓库文档本地构建。

## macOS 安装说明

安装包未签名、未公证，首次打开会被 Gatekeeper 拦截：在 Finder 中右键应用选择「打开」，或执行 `xattr -dr com.apple.quarantine "/Applications/Agent Session Desk.app"` 后重新启动。从 Dock/Finder 启动不会读取 `~/.zshrc` 的 PATH，找不到 Claude CLI 时建议设置 `CLAUDE_CLI_PATH` 环境变量。

## 验证

- `npm run typecheck` 通过。
- `npm test`：Windows CI 562 passed / 1 skipped（macOS 平台相关用例存在基线差异）。
- `npm run build` 与 `node scripts/run-smoke.cjs` 通过，rendererErrors 为空。
- `npm run package:mac` 生成 x64 / arm64 dmg 与 zip。