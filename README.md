# Agent Session Desk

Windows / macOS 上的 Claude Code / Hermes 会话工作台。[GitHub 仓库](https://github.com/wj497840823/agent-session-desk) · [下载 Releases](https://github.com/wj497840823/agent-session-desk/releases)。应用显示名称为 **Agent Session Desk**，中文界面副标题为“智能体会话工作台”。

一个桌面应用，用来浏览、搜索和管理本机 Claude Code 的历史会话，并可以直接在应用内与 Claude 对话，或一键在新终端中 `claude --resume` 回到原会话。

这是独立开发的非官方工具。运行真实对话需要自行安装并登录 Claude Code CLI，项目不包含该 CLI 或任何登录凭据。

支持项目展开与会话定位、多个对话标签、搜索收藏、截图/文件附件，以及核验后的本机文件打开与定位。

开源许可：[MIT](LICENSE)。功能截图与操作演示见 [docs/demo-guide.md](docs/demo-guide.md)。开发协作见 [CONTRIBUTING.md](CONTRIBUTING.md)，首次上传和 EXE 发布见 [GitHub 发布指南](docs/github-publishing.md)。

## 界面预览

[![主界面总览](docs/demo-images/01-main-overview.png)](docs/demo-guide.md)

| 会话记录与工具调用 | 内嵌终端 |
|---|---|
| [![会话记录](docs/demo-images/02-session-record-tools.png)](docs/demo-guide.md) | [![内嵌终端](docs/demo-images/05-embedded-terminal.png)](docs/demo-guide.md) |
| **定时任务** | **Git 变更面板** |
| [![定时任务](docs/demo-images/10-scheduled-tasks.png)](docs/demo-guide.md) | [![Git 变更面板](docs/demo-images/09-git-panel.png)](docs/demo-guide.md) |

完整 22 张界面截图与每个功能的操作示例见 **[使用演示 docs/demo-guide.md](docs/demo-guide.md)**，覆盖项目与会话管理、搜索、对话终端、Hermes 引擎、Git 变更、定时任务、待处理收件箱、设置、离开模式与飞书决策、本地 HTTP 接口等。

## 直接使用

当前版本为 **3.0.3**。Windows 发布从 [Releases 页面](https://github.com/wj497840823/agent-session-desk/releases) 下载 EXE；macOS 在本地构建，输出为：

```
便携版：dist/AgentSessionDesk-<version>-portable.exe
安装包：dist/AgentSessionDesk-<version>-setup.exe
macOS：dist/AgentSessionDesk-<version>-mac-x64.dmg
       dist/AgentSessionDesk-<version>-mac-arm64.dmg
```

安装包按当前用户安装，可选择安装目录，并创建开始菜单和桌面快捷方式。便携版双击即可运行，无需安装。首次运行 Windows 可能提示 SmartScreen（未签名应用），选择「更多信息 → 仍要运行」即可。

macOS 安装包未签名、未公证，首次打开会被 Gatekeeper 拦截：在 Finder 中右键应用选择「打开」，或执行 `xattr -dr com.apple.quarantine "/Applications/Agent Session Desk.app"` 后重新启动。从 Dock/Finder 启动不会读取 `~/.zshrc` 的 PATH，找不到 Claude CLI 时建议设置 `CLAUDE_CLI_PATH` 环境变量。

## 3.0.3：终端复制、后台会话与长时间运行稳定性

- 修复 Claude Code 2.1 终端复制：支持 OSC 52 剪贴板写入，禁用全屏渲染器与 Agent View 附着视图，选区交回 xterm，修复框选空白、提示复制成功但剪贴板为空、选区复制竞态；macOS 支持 `Cmd+C` 直接复制选区。
- 剪贴板粘贴支持文件夹（插入带引号的完整路径），文件仍作为附件；清理内嵌终端继承的 `TMUX`/`STY`/SSH 标记，补齐 macOS 标准 `PATH`。
- 修复 macOS `Cmd+Q` 无法完全退出、`Cmd+W` 无效、全屏快捷键与双屏最大化错屏；增加主进程与渲染层快捷键兜底。
- 启动扫描跳过 macOS 受保护目录的存在性检查，减少权限弹窗；审批通知与终端内处理权限后立即清理挂起请求。
- 支持 Claude Code 后台接续（`continued-in`）与后台会话恢复：隐藏被接续旧会话与空壳会话，恢复前先停止仍在运行的后台会话（Windows 兼容 npm 的 `claude.cmd`）；保留空壳/被接续会话缓存，避免重复解析与重写缓存。
- 仅激活标签使用 WebGL 渲染并在隐藏时释放上下文，修复长时间多标签使用后终端空白。
- 文件链接支持任意扩展名（如 `.der`、`.ofd`）、目录路径、`~/` 路径与带空格的引号路径；包名统一为 `agent-session-desk`。

## 3.0.2：修复空状态居中与文件链接

- 当仅有其他引擎的标签页、当前引擎没有打开的标签页时，隐藏终端视图占位容器，修复「还没有打开的会话」空状态被挤到右半边的问题。
- 修复会话记录里文件路径无法点击的问题：工具调用摘要/输入/结果与更多 Markdown 区域（表格、标题、斜体、引用块）中的路径现在可点击；补充识别 `.jar`、`.sha256` 等扩展名、`@` 文件引用、中文紧邻路径与全角标点。
- 显式给出的本机绝对路径（含 `~/`）只要真实存在即可打开或定位；相对路径仍限制在项目与附件范围内，脚本文件仍只定位不运行。
- 修复新建 Hermes 对话（尚无会话 ID）时终端内文件链接与附件操作无法校验的问题。
- 修复终端有选区时右键只重新复制、不粘贴的问题；支持从 macOS Finder 复制的文件粘贴，并补充 macOS 快捷键与右键粘贴说明。

## 3.0.1：Hermes 旧版数据兼容修复

- 读取 Hermes `state.db` 时先探测实际表结构，兼容旧版 schema 缺少 `cwd`、`title`、`started_at`、`message_count`、`role`、`timestamp` 等列的情况，避免因单列缺失导致会话列表为空或预览失败；同时兼容大小写列名、`NULL/0` 消息计数和 ISO 时间文本。
- 读取时设置 SQLite `busy_timeout = 500`，在降低 Hermes 正在写入时读取失败概率的同时避免长时间阻塞主进程；读取失败会输出带路径的明确日志便于排查。
- 修复定时任务相关竞态：手动「立即重试」和「立即运行」在保存前先占用任务，保存失败时回滚重试状态；调度器不会再按旧的失败运行重算下次运行时间，收件箱与额度限制测试的等待竞态也已修复。

## 3.0.0：更名、多 Agent 引擎与飞书决策

### 更名与多 Agent 引擎

- 应用更名为 **Agent Session Desk**；首次启动会把旧的 `claude-session-manager` 用户数据自动迁移到 `agent-session-desk`。
- 支持 Claude Code 与 Hermes 两个引擎：顶栏可切换当前引擎，设置中可填写 Hermes 数据目录。
- 左下角新增 CPU / 内存系统资源监控条；项目行显示该项目的会话文件占用。
- 移除 `history.jsonl` 历史记录加载与历史记录区，仅展示可恢复的完整会话。
- 设置弹窗改为侧栏导航布局；背景图上限提升到 20MB。

### 飞书决策接入

- 主进程内嵌飞书自建应用机器人长连接，无需公网回调地址。
- 启用后，定时任务的 `claudeview` 提问一律发飞书交互卡片；点选项或填写文字后自动续跑原会话。
- 设置页支持扫码创建应用、手工填写 App ID / App Secret、私聊自动绑定、发送测试卡片与重新绑定。
- 无人值守仍自动同意权限请求，但提问不再自动回答（连续自动回答上限暂不生效）。
- 详细配置与常见问题见 [docs/feishu-setup.md](docs/feishu-setup.md)。

## 2.0.0：跨平台支持与主要功能

在 1.0.0（仅 Windows）基础上，2.0.0 新增 macOS 支持，以及会话重命名、按会话 effort 选择、全局背景图与标签拖拽排序。

- 会话工作台：项目与会话统一侧栏、搜索收藏、多个对话标签、会话重命名、按会话 effort 选择、标签与运行中列表拖拽排序、重启恢复标签。
- 对话与终端：内嵌终端、按会话选择 effort、截图/文件附件与草稿、全局截图热键、选中复制与右键粘贴、命令面板、会话内查找、复制并继续（fork-session）。
- 会话状态与通知：hooks 优先的状态识别与终端回退、待查看角标、桌面通知、任务栏角标、后台任务完成提示。
- 文件与 Git：本机文件链接核验与定位、项目 Git 变更面板（状态、diff、暂存与提交）、CLAUDE.md 模板管理与项目编辑。
- 定时任务与自动化：调度、暂停/补跑、超时与重试、用量统计、审批收件箱、`claudeview` 提问、无人值守、文件/Git 触发、本地 HTTP 接口、飞书决策接入。
- 外观：浅色/深色主题、全局背景图（虚化、遮罩、终端不透明度）。
- 平台：Windows x64 便携版/安装版/ZIP；macOS x64/arm64 本地构建（dmg/zip，未签名）。

## 设置

点击顶栏右侧的齿轮图标打开设置：

- **关闭窗口时隐藏到托盘**：默认开启。开启后，点 × 会隐藏到系统托盘；关闭此项则关闭窗口会直接退出。最小化保留任务栏图标。
- **主题**：跟随系统 / 浅色 / 深色。
- **点击活动会话时**：直接继续对话（默认）/ 先查看会话记录。
- **新建对话的默认权限模式**：新建对话时启动框的默认选项。
- **终端字号**：应用到新开和已打开的终端。
- **飞书决策**：填写飞书自建应用凭证或扫码创建应用；定时任务在任务编辑中选择「飞书决策」模式后，提问会发到飞书私聊卡片等待回复；详见 [docs/feishu-setup.md](docs/feishu-setup.md)。
- **Claude 数据目录**：显示当前扫描路径，可点「重新扫描」。

## 后台运行与托盘

- 点击窗口右上角 `×` 时，可按设置隐藏到系统托盘，程序继续运行。最小化保留任务栏图标，可直接点击恢复。
- 正在运行的 Claude 对话不会因为隐藏窗口而中断。
- 点击托盘图标或再次启动程序可以恢复窗口。
- 说明：安装版重复启动会恢复已有窗口；便携版由于 electron-builder 启动器的限制，重复双击可能不会唤起已隐藏实例，此时请点击托盘图标恢复。
- 托盘菜单提供「显示主窗口」和「退出」；只有选择「退出」才会真正结束程序并终止终端会话。
- 程序使用单实例：重复启动会恢复已存在的窗口，而不是再开一个实例。

## 功能

- 三栏布局：项目 → 会话列表 → 右侧工作台
- 右侧工作台用标签页承载实时 Claude 终端；「会话记录」按需从终端菜单打开，可随时关闭
- 左侧项目栏和活动会话列表可分别收起；两块面板的宽度都可以拖拽调整，双击分隔条恢复默认宽度
- 项目右键菜单支持在终端打开、在文件夹打开、删除单个会话、删除整个项目的会话（保留项目文件夹）
- 活动会话列表显示项目色点、项目名和时间；点击项目名可直接筛选该项目
- 关闭窗口后可在托盘后台运行，托盘可恢复窗口或退出；最小化仍显示任务栏图标
- 应用内嵌真实 Claude Code 终端：可恢复会话、在项目内新建对话、选择文件夹新建项目
- 启动对话前可选择权限模式，终端内保留 Claude 原生的权限提示和 Shift+Tab 切换
- 读取 `%USERPROFILE%\.claude\projects` 下的 Claude Code 会话
- 展示用户/助手消息，工具调用可折叠查看输入与结果
- 全文搜索会话标题、用户/助手文本、工具名和工具输入
- 收藏会话（置顶显示）
- 导出会话为 Markdown
- 删除会话（移入系统回收站，同时处理同名附属目录）
- 服务运行期间监听数据目录，会话变化后自动刷新
- 跟随系统深浅色

## 会话保留

Claude Code 默认只保留 **30 天**的会话 transcript（`cleanupPeriodDays` 默认 30）。超过保留期的 `.jsonl` 会被自动删除。

本应用只展示仍可恢复的完整会话，不读取 `~/.claude/history.jsonl`，也不会修改或删除该文件。

## 应用内对话

右侧工作是标签式工作台，每个标签运行独立的真实 Claude Code CLI（xterm.js + node-pty），因此可以同时保留多个对话，不需要关闭已有对话再开新的。

- **点击活动会话**默认直接在右侧工作区恢复对话，不再需要先看记录再点「在应用内对话」；如果该会话终端已打开，会直接切过去。可在设置中改为「先查看会话记录」。
- **会话记录**标签：默认不显示；从终端「会话操作」菜单选择「查看会话记录」时打开，可点标签上的 × 关闭。用于查看 Markdown 记录、工具调用和导出。
- **对话**标签：每个实时 Claude 终端一个标签，可切换、关闭；关闭运行中的标签会确认。
- **终端标签菜单**保留会话操作：查看会话记录、在终端中恢复、导出 Markdown、在项目中打开、删除会话。
- **终端右上「Claude 功能」菜单**：
  - **回退到节点**：执行 `/rewind`，打开 Claude 原生回退选择器（需会话已有 checkpoint）；可选择恢复代码、恢复对话或两者。
  - **Skill 管理**：执行 `/skills`，打开 Skill 可见性/上下文管理列表（搜索、开关、排序）。
  - **MCP 管理**：执行 `/mcp`，打开 MCP server 管理界面，可查看/认证/启停服务器。MCP 工具仍由 Claude 按对话内容调用。
- **新建对话**：活动会话详情 →「在应用内对话」；活动项目行/列表头 →「新建对话」；项目标题旁 `+` → 选择文件夹新建项目。都会在当前右侧工作区新增终端标签。
- 左侧项目栏可通过顶栏按钮收起，右侧工作台会自动扩展。
- 没有会话和终端时，右侧显示新建对话入口，不再是空白区域。

## 资源占用优化

- 窗口隐藏到托盘或最小化时暂停会话扫描，恢复窗口时只刷新一次。
- 文件监听去抖为 1.2 秒，重复的刷新请求会合并，避免并发全量扫描。
- 元数据缓存只在会话文件真的变化时写回 `cache.json`。
- 自动继续对话时不再后台加载 Markdown 详情，只有打开「会话记录」才解析。

启动前可选择权限模式：

- 跟随 Claude 设置（默认）
- `manual`：逐次询问
- `auto`：自动判断
- `acceptEdits`：自动接受编辑
- `plan`：计划模式
- `dontAsk`：不询问

终端会填满右侧工作区高度；Shift+Tab 可切换权限模式。关闭或结束运行中的对话前会确认；Claude 已写入磁盘的会话不会因关闭终端而丢失。

新建对话时还可以选择 Effort：**默认** 使用模型默认级别，**max** 为当前会话追加 `--effort max`（不写入设置，也不跨会话持久化）。运行中可在 Claude 终端输入 `/effort` 切换；滑块里按 `s` 仅本会话生效，按 Enter 会保存为以后新会话的默认。

应用会移除 Electron 默认菜单，避免 Ctrl+R / Ctrl+W 被应用拦截（macOS 保留标准菜单以支持 Cmd+C / Cmd+V / Cmd+Q）；终端聚焦时 Ctrl+K 也不会抢走焦点。Ctrl+Shift+C 复制选中文本，Ctrl+V 粘贴（macOS 使用 Cmd+C / Cmd+V）。

为修复中文输入法候选窗落在终端右下角的问题，内嵌终端启动 Claude 时设置 `CLAUDE_CODE_NATIVE_CURSOR=1`，让真实终端光标跟随输入位置。Claude 默认的模拟光标会把真实光标留在状态栏右侧，仅升级 xterm 无法解决这个位置偏差。终端同时保留 `@xterm/xterm@6.1.0-beta.337` 的 IME 定位修复（#5759 / #5734），在开始组合输入前同步隐藏输入框。更新后需要重新打开应用内对话标签，让新的启动环境生效。

### 实现说明

- 终端服务不再限制为 8 个独立 PTY；每个标签有独立的 xterm 实例和进程，切换标签不会终止其他对话。
- 终端环境会移除父 Claude 会话的 `CLAUDE_CODE_CHILD_SESSION` 等标记，删除继承的 `CLAUDE_CODE_EFFORT_LEVEL`，并设置 `CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1`，确保嵌入的 CLI 正常保存 transcript，且 effort 由每个终端自己的启动参数决定。
- 会尽量自动发现 Git Bash 并传给 Claude，避免 Windows 下 SessionStart hooks 找不到 bash。
- 关闭终端时使用 `taskkill /T /F` 终止完整进程树，避免 node-pty 的 ConPTY 清理助手在 TUI 进程上崩溃。
- 打包时使用 node-pty 的预编译 N-API 模块（`npmRebuild: false`），并把 `node-pty` 解包到 `app.asar.unpacked`。

## 恢复会话

点击「在终端恢复」后，应用会：

1. 在会话对应的项目目录打开新的终端窗口（Windows 为命令提示符，macOS 为 Terminal.app）；
2. 执行 `claude --resume <sessionId>`。

前提是本机已安装并登录 Claude Code CLI。应用会优先使用：

- 环境变量 `CLAUDE_CLI_PATH`；
- `~/.local/bin/claude`（macOS）；
- `%USERPROFILE%\.local\bin\claude.exe`（Windows）；
- macOS 上还会检查 `/opt/homebrew/bin`、`/usr/local/bin`、`~/.bun/bin`、`~/.npm-global/bin`；
- 否则回退到 PATH 中的 `claude`。

## Claude CLI 启动失败排查

如果应用内终端提示 `启动 Claude 终端失败：Cannot create process, error code: 2`，通常是 Windows 找不到 Claude Code CLI，常见原因：

- Claude Code 只安装在 WSL 中：Windows 应用无法直接使用，需要在当前 Windows 用户下安装 Windows 版。
- Claude Code 通过 npm 安装：实际入口是 `%APPDATA%\npm\claude.cmd`。1.0.11 起会自动解析 `.cmd/.bat` 并通过 `cmd.exe` 启动。
- 安装在非标准目录：设置环境变量 `CLAUDE_CLI_PATH` 指向 `claude.exe` 或 `claude.cmd` 的完整路径，然后重新启动应用。

验证方法：在 Windows 命令提示符执行 `claude --version` 能正常输出，应用内终端才能启动。

macOS 上如果提示找不到 CLI，先在终端执行 `claude --version` 确认可运行；通过 Homebrew 或 npm 安装后仍找不到时，可设置 `CLAUDE_CLI_PATH` 指向 `claude` 可执行文件。

## 数据与安全

- 应用会读取 Claude 会话文件；删除会话时会把 `.jsonl` 及附属目录移入系统回收站。
- 收藏和元信息缓存在 `%APPDATA%\agent-session-desk\`（macOS 为 `~/Library/Application Support/agent-session-desk/`）；更名前的 `claude-session-manager` 数据会在首次启动时自动迁移。不会修改 Claude 会话内容。
- 删除只影响选中的 `.jsonl` 及同名附属目录（`subagents/`、`tool-results/`）。
- 工具输出的完整内容若被 Claude 外部化保存，应用只提供「打开完整输出」，不会自动读取。

## 开发

环境：Node 24+、Windows 或 macOS（macOS 打包必须在 macOS 上进行）。

```powershell
npm ci
npm run dev        # 开发模式
npm test           # 单元测试
npm run typecheck  # 类型检查
npm run build      # 构建到 out/
npm run package    # 打包便携版、NSIS 安装包和 ZIP 到 dist/
npm run package:mac  # 打包 macOS dmg/zip（x64 + arm64）到 dist/
```

首次安装 Electron 时若下载失败，可使用镜像：

```powershell
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
npm ci
```

下载 Electron 二进制：

```bash
node node_modules/electron/install.js
```

## 测试用数据目录

可以临时指定其他 Claude 数据根目录，避免触碰真实历史：

```powershell
$env:AGENT_SESSION_DESK_ROOT = 'E:/temp/claude-projects'
npm run dev
```

## 已知限制

- 应用内对话不默认提供 `bypassPermissions`（跳过所有权限）；具体工具授权使用 Claude 原生提示和 `/permissions`。
- 如果 Claude 的 fullscreen TUI 在 xterm 中启动失败，CLI 会回退到 classic renderer；功能不受影响。
- Windows 包只包含 `win32-x64` 的 node-pty 原生模块；macOS 包包含 `darwin-x64` 与 `darwin-arm64`。
- 不展示子代理（subagent）会话；它们随主会话一起保留/删除。
- Claude Code 的本地 JSONL 格式属于内部实现，未来版本若改变字段，应用需要相应调整。
- 不做代码签名和自动更新；Windows 安装包按当前用户安装，可选择安装目录；macOS 包为未签名、未公证版本，首次打开需要手动放行。
- 超大工具结果只展示截断后的预览。
