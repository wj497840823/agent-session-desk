# Claude Session Desk 2.0.0

首个跨平台发布版本：在 1.0.0（仅 Windows）基础上新增 macOS 支持，并整合 1.5.x 的新功能。

## 2.0.0 新增

- macOS 支持：
  - 支持 x64 / arm64 本地打包 dmg 与 zip（未签名，ad-hoc 签名；首次打开需右键「打开」或移除 quarantine 属性）。
  - CLI 发现增加 Homebrew、npm-global、Volta、Bun 等常见路径。
  - 恢复会话改用系统 Terminal（AppleScript）。
  - 进程清理改用 POSIX 进程组信号。
- 会话重命名：为单个会话设置自定义标题。
- 按会话选择 effort（default / max），通过 `--effort` 传入。
- 设置 → 外观新增全局背景图：支持本地图片（PNG/JPG/WebP/GIF/AVIF，≤8MB），可调虚化、遮罩与终端不透明度。
- 顶部对话标签与左侧「运行中」列表支持拖拽排序，两处共享顺序并持久化。

## 主要功能

- 会话工作台：项目与会话统一侧栏、搜索收藏、多个对话标签、会话重命名、按会话 effort 选择、标签与运行中列表拖拽排序、重启恢复标签。
- 对话与终端：内嵌终端、截图/文件附件与草稿、全局截图热键、选中复制与右键粘贴、命令面板、会话内查找、复制并继续（fork-session）。
- 会话状态与通知：hooks 优先的状态识别与终端回退、待查看角标、桌面通知、任务栏角标、后台任务完成提示。
- 文件与 Git：本机文件链接核验与定位、项目 Git 变更面板（状态、diff、暂存与提交）、CLAUDE.md 模板管理与项目编辑。
- 定时任务与自动化：调度、暂停/补跑、超时与重试、用量统计、审批收件箱、`claudeview` 提问、无人值守、文件/Git 触发、本地 HTTP 接口、Claude 启动环境变量与权限模式。
- 外观：浅色/深色主题、全局背景图（虚化、遮罩、终端不透明度）。
- 平台：Windows x64 便携版/安装版/ZIP；macOS x64/arm64 本地构建（dmg/zip，未签名）。

## 下载

- Windows x64：`ClaudeSessionDesk-2.0.0-portable.exe`、`ClaudeSessionDesk-2.0.0-setup.exe`、`ClaudeSessionDesk-2.0.0-win-x64.zip`，校验值见 `ClaudeSessionDesk-2.0.0-SHA256.txt`。
- macOS：本发布未附带构建产物，可在 macOS 上执行 `npm run package:mac` 本地构建。

## 验证

- `npm run typecheck` 通过。
- `npm test`：410 passed / 1 skipped。
- `npm run build` 与 `node scripts/run-smoke.cjs` 通过，rendererErrors 为空。
- `npm run package` 与 `node scripts/verify-package.cjs` 通过。