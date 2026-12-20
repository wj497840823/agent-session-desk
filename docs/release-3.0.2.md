# Agent Session Desk 3.0.2

修复新会话空状态未居中与会话内文件链接点击问题。

## 3.0.2 修复

- 当仅存在其他引擎的标签页（例如已打开 Hermes 会话、当前引擎 Claude Code 没有标签页）时，终端视图容器不再作为横向 flex 的占位兄弟节点占用一半宽度，「还没有打开的会话」空状态与「新建对话」按钮恢复在内容区正中显示。其他引擎的终端组件仍保持挂载，不会中断 PTY。
- 工具调用卡片的摘要、输入与结果区域，以及 Markdown 表格、标题、斜体、删除线和引用块中的文件路径现在会自动识别为可点击链接；工具入参中的路径字段会递归收集到文件链接列表。
- 扩展路径识别：支持 `.jar`、`.sha256`、`.whl` 等更多扩展名，修复 `@` 文件引用、中文紧邻路径与全角标点（`（）「」：`）场景。
- 显式给出的本机绝对路径（含 `~/`）只要真实存在即可打开或定位；相对路径仍保留项目边界与附件授权检查，符号链接不能借相对路径越界，程序或脚本文件仍只定位不运行。
- 修复新建 Hermes 对话（尚无会话 ID）时终端内文件链接与附件操作无法校验的问题，按终端工作目录建立校验作用域。
- 修复终端有选区时右键只重新复制选区、不执行粘贴的问题：右键粘贴前先完成尚未落盘的选中复制并清除选区，再粘贴剪贴板内容。
- 支持从 macOS Finder 复制文件：剪贴板识别新增 `public.file-url`（含 Electron `osclipboard` 原始格式），文本与截图粘贴保持跨平台可用。
- 补充 macOS 快捷键与右键粘贴说明（设置页、README、使用演示文档）。

## 下载

- Windows x64：
  - 便携版：`AgentSessionDesk-3.0.2-portable.exe`
  - 安装包：`AgentSessionDesk-3.0.2-setup.exe`
  - ZIP：`AgentSessionDesk-3.0.2-win-x64.zip`
  - 校验值见 `AgentSessionDesk-3.0.2-win-SHA256.txt`
- macOS 附件本次未重新构建，可沿用此前 3.0.1 版本。

## macOS 安装说明

安装包未签名、未公证，首次打开会被 Gatekeeper 拦截：在 Finder 中右键应用选择「打开」，或执行 `xattr -dr com.apple.quarantine "/Applications/Agent Session Desk.app"` 后重新启动。从 Dock/Finder 启动不会读取 `~/.zshrc` 的 PATH，找不到 Claude CLI 时建议设置 `CLAUDE_CLI_PATH` 环境变量。

## 验证

- `npm run typecheck` 通过。
- `npm test`：581 passed / 1 skipped。
- `npm run build` 与 `node scripts/run-smoke.cjs` 通过。
- `node scripts/verify-package.cjs` 通过。
- Windows x64 生成 portable / setup / zip 与 SHA256 校验文件。