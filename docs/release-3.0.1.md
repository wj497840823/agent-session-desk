# Agent Session Desk 3.0.1

修复 Hermes 旧版本数据兼容问题，并提升读取与测试稳定性。

## 3.0.1 修复

- Hermes 会话读取兼容旧版 `state.db` schema：先通过 `PRAGMA table_info` 探测 `sessions` / `messages` 实际列，动态拼装查询；缺少 `cwd`、`title`、`started_at`、`message_count`、`role`、`timestamp` 等列时自动降级（`cwd` 回退用户主目录、消息数改用计数子查询、预览省略角色/时间排序），不再因单列缺失导致会话列表为空或预览失败。
- Hermes 读取设置 SQLite `busy_timeout = 500`，在降低 Hermes 正在写入时读取失败概率的同时避免长时间阻塞主进程；读取异常时输出带 `dbPath` 的 `[hermes] ...失败 (dbPath): message` 日志便于排查。
- Hermes 旧库兼容补齐：列名大小写不敏感；缺少 `started_at` 时按会话 id 倒序排列，避免 `LIMIT` 只取到最旧会话；`message_count` 为 `NULL`/`0` 时回退到消息计数；兼容 ISO 文本时间，缺失时间戳在界面显示为「未知时间」。
- 修复定时任务手动重试（`retryNow`）与「立即运行」（`runNow`）的调度竞态：保存前先占用任务，避免调度 tick 或并发编辑介入；保存失败时回滚重试状态且不启动运行。
- 修复定时任务收件箱测试 `shows a final failure after retries are exhausted` 的等待竞态：等待任务完全结束（`running === false`）后再断言收件箱，修复较慢环境（如 Windows CI）下的偶发失败。
- 定时任务额度限制测试改用可控时钟，修复全量并行测试时的等待竞态。
- 补充 Hermes 旧 schema、锁库/损坏库、并发保存和调度竞态回归测试。

## 下载

- macOS（已发布附件保持不变，未签名）：
  - Apple Silicon：`AgentSessionDesk-3.0.1-mac-arm64.dmg`、`AgentSessionDesk-3.0.1-mac-arm64.zip`
  - Intel：`AgentSessionDesk-3.0.1-mac-x64.dmg`、`AgentSessionDesk-3.0.1-mac-x64.zip`
  - 校验值见 `AgentSessionDesk-3.0.1-mac-SHA256.txt`
- Windows x64：
  - 便携版：`AgentSessionDesk-3.0.1-portable.exe`
  - 安装包：`AgentSessionDesk-3.0.1-setup.exe`
  - ZIP：`AgentSessionDesk-3.0.1-win-x64.zip`
  - 校验值见 `AgentSessionDesk-3.0.1-win-SHA256.txt`

> 说明：Windows 3.0.1 构建包含本轮补充修复；macOS 附件为此前发布的同一版本构建，未重新打包。

## macOS 安装说明

安装包未签名、未公证，首次打开会被 Gatekeeper 拦截：在 Finder 中右键应用选择「打开」，或执行 `xattr -dr com.apple.quarantine "/Applications/Agent Session Desk.app"` 后重新启动。从 Dock/Finder 启动不会读取 `~/.zshrc` 的 PATH，找不到 Claude CLI 时建议设置 `CLAUDE_CLI_PATH` 环境变量。

## 验证

- `npm run typecheck` 通过。
- `npm test`：573 passed / 1 skipped。
- `npm run build` 与 `node scripts/run-smoke.cjs` 通过，rendererErrors 为空。
- `node scripts/verify-package.cjs` 通过。
- Windows x64 生成 portable / setup / zip 与 SHA256 校验文件；macOS 构建产物保持此前发布版本不变。