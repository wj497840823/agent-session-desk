# Agent Session Desk 3.0.3

本版本重点修复 Claude Code 2.1 终端复制、macOS 快捷键/退出、后台会话恢复、系统权限弹窗以及长时间多标签使用后的终端空白问题，并补充文件链接与包名更新。

## 3.0.3 修复

### 终端复制与粘贴

- 支持 Claude Code 的 OSC 52 剪贴板写入，修复提示复制成功但系统剪贴板为空的问题；主进程剪贴板写入失败时回退到 `navigator.clipboard`。
- 默认注入 `CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1` 与 `CLAUDE_CODE_DISABLE_AGENT_VIEW=1`，禁用 Claude Code 2.1 的全屏渲染器与 Agent View 附着视图，选区交回 xterm.js；框选回复内容不再因为全屏选区网格不包含 scrollback 而得到空白/空行。
- 修复选区复制竞态：选区被清除或框选后立即粘贴时也能正确写入剪贴板。
- 支持 macOS `Cmd+C` 直接复制 xterm 选区（保留 `Ctrl+Shift+C`）。
- 剪贴板粘贴文件夹不再报错，改为插入带引号的完整绝对路径文本；支持多个文件夹以及文件/文件夹混合粘贴，文件仍作为附件插入。
- 清理内嵌终端继承的 `TMUX`/`STY`/`SSH_CONNECTION`/`SSH_TTY`，补齐 macOS `PATH` 中的 `/usr/bin` 等标准目录。

### 窗口、快捷键与退出

- 修复 `Cmd+Q` 无法完全退出应用：移除 `before-quit` 中的 `preventDefault` 阻塞和异步二次退出，改为同步容错清理，确保主进程、Helper、PTY/Claude 子进程、托盘和审批通知全部结束。
- 修复 macOS `Cmd+W` 无效：补充标准 File 菜单（Close Window）。
- 增加主进程 `before-input-event` 与渲染层捕获阶段兜底，避免焦点在终端时 `Cmd+Q` / `Cmd+W` / `Ctrl+Command+F` 被终端吞掉；修复主进程兜底中 `Ctrl+Command+F` 判断被提前返回的问题。
- 修复 macOS 全屏快捷键与双屏最大化错屏：记录窗口所在显示器，修正全屏/缩放落到错误显示器的问题。

### 系统权限与审批提醒

- 启动扫描跳过 macOS `Desktop`/`Documents`/`Downloads`/`Pictures`/`Music`/`Movies`/`Library` 等受保护目录的目录存在性检查，避免打开应用时反复弹出文件/相册/音乐等权限弹窗。
- 审批请求被允许、拒绝、取消、点击或应用退出时，立即关闭对应系统通知。
- 用户在终端对话框中按 Enter/Esc/Ctrl+C 处理权限后，立即取消应用内挂起的审批请求，同步清理待处理角标与收件箱。

### 会话管理

- 处理 Claude Code 后台接续（`continued-in`）会话：旧会话在接续目标存在时不再重复展示，目标缺失时保留旧记录；跳过没有真实 user/assistant 记录的空壳会话。
- 保留空壳与被接续旧会话的元数据缓存，避免每次扫描重复解析并重写缓存。
- 恢复会话前检测仍在运行的后台会话，先执行 `claude stop <jobId>`（保留对话）再正常 resume；停止失败时返回明确提示。Windows 下对 npm 安装的 `claude.cmd` 经 `cmd.exe` 启动，避免直接 spawn 失败；校验 `jobId` 与进程号，避免异常状态文件影响恢复。

### 长时间运行稳定性

- 仅当前激活的终端标签使用 WebGL 渲染，隐藏标签释放 WebGL 上下文并回退到 xterm DOM 渲染器；切换标签时重新挂载 WebGL 并刷新整屏。
- WebGL 上下文丢失时自动回退 DOM 渲染器并主动刷新，修复长时间多标签使用后终端透明/空白（只剩背景图）的问题。

### 文件链接与其他

- 文件链接支持任意扩展名（如 `.der`、`.ofd`）、目录路径、`~/` 路径与带空格的引号路径；裸文件名仍保持普通文本。
- 包名统一为 `agent-session-desk`，与用户数据目录迁移和脚本一致。
- 定时任务 Windows 子进程终止增加重试与 `child.kill()` 兜底，避免删除运行中任务偶发超时。

## 下载

- Windows x64：
  - 便携版：`AgentSessionDesk-3.0.3-portable.exe`
  - 安装包：`AgentSessionDesk-3.0.3-setup.exe`
  - ZIP：`AgentSessionDesk-3.0.3-win-x64.zip`
  - 校验值见 `AgentSessionDesk-3.0.3-win-SHA256.txt`
- macOS：
  - `AgentSessionDesk-3.0.3-mac-arm64.dmg`、`AgentSessionDesk-3.0.3-mac-arm64.zip`
  - `AgentSessionDesk-3.0.3-mac-x64.dmg`、`AgentSessionDesk-3.0.3-mac-x64.zip`
  - 校验值见 `AgentSessionDesk-3.0.3-mac-SHA256.txt`
- 许可证与第三方声明：`LICENSE`、`THIRD_PARTY_NOTICES.md`

macOS 安装包未签名、未公证，首次打开会被 Gatekeeper 拦截：在 Finder 中右键应用选择「打开」，或执行 `xattr -dr com.apple.quarantine "/Applications/Agent Session Desk.app"` 后重新启动。从 Dock/Finder 启动不会读取 `~/.zshrc` 的 PATH，找不到 Claude CLI 时建议设置 `CLAUDE_CLI_PATH` 环境变量。

## 验证

- `npm run typecheck` 通过。
- `npm test`：600 passed / 1 skipped。
- `npm run build` 与 `node scripts/run-smoke.cjs` 通过。
- `npm run package`、`node scripts/verify-package.cjs` 通过。
- Windows x64 生成 portable / setup / zip 与 SHA256 校验文件。
