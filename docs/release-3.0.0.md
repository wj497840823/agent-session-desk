# Agent Session Desk 3.0.0

3.0 主要更新：应用更名为 Agent Session Desk，支持 Claude Code 与 Hermes 双引擎、系统资源监控，并原生接入飞书机器人决策。

## 更名与多 Agent 引擎

- 应用更名为 **Agent Session Desk**：窗口标题、托盘、安装包、开始菜单与产物名同步更新；首次启动会把旧的 `claude-session-manager` 用户数据自动迁移到 `agent-session-desk`，保留收藏、设置和终端 profile。
- 支持 Claude Code 与 Hermes 两个引擎：顶栏可切换当前引擎；Hermes 可在设置中配置数据目录（`~/.hermes` 或自定义目录 / `state.db` 路径），支持从 Hermes 最近会话恢复。
- 左下角新增 CPU / 内存系统资源监控条；项目行显示会话文件占用。
- 终端交互修复：引擎适配层统一启动参数与环境，Claude 终端继续注入交互提问约定。

## 设置与界面

- 设置弹窗重构为左侧分类导航（通用 / 外观 / 终端 / 集成 / Claude）与卡片式内容布局。
- 新增「显示活动会话列表」开关（`loadActiveSessions`，默认关闭）。
- 移除「加载历史记录」功能：不再读取 `~/.claude/history.jsonl`，移除历史记录开关与界面入口。
- 背景图上限提升到 20MB。

## 飞书决策接入

- 主进程内嵌 `@larksuiteoapi/node-sdk` 长连接，无需公网回调地址。
- 定时任务可选择「飞书决策」模式：`claudeview` 提问挂起并发飞书交互卡片（选项按钮 + 卡片内自由文本输入），点选或填写后复用原会话 `--resume` 续跑，并更新卡片为已处理。
- 设置页支持扫码创建应用（`registerApp`）和手工填写 App ID / App Secret，凭证经系统密钥库加密保存；本人私聊自动绑定，仅绑定人可操作卡片，支持发送测试卡片与重新绑定。
- 离开模式：交互式会话的权限审批、完成通知与提问发送到飞书，可在飞书直接批准/拒绝或回复后写回终端继续会话。
- 未连接/未绑定时提问保留在应用内待处理收件箱，恢复后自动补发。
- 文档：`docs/feishu-setup.md`。

## 行为变化

- 应用不再加载或展示 `history.jsonl` 中的已清理会话，也不会修改或删除该文件。
- 只有选择「飞书决策」模式的定时任务会把提问发到飞书；选择「无人值守」的任务仍自动回答提问。
- 飞书全局开关控制连接与消息通道；未启用/未连接/未绑定时，任务提问保留在应用内待处理。

## 下载

- Windows x64：`AgentSessionDesk-3.0.0-portable.exe`、`AgentSessionDesk-3.0.0-setup.exe`、`AgentSessionDesk-3.0.0-win-x64.zip`，校验值见 `AgentSessionDesk-3.0.0-SHA256.txt`。
- macOS：本发布未附带构建产物，可在 macOS 上执行 `npm run package:mac` 本地构建。

## 验证

- `npm run typecheck` 通过。
- `npm test`：560 passed / 1 skipped。
- `npm run build` 通过。
- `npm run package`、`node scripts/verify-package.cjs` 通过。