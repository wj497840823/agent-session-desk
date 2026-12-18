# Claude Session Desk 3.0.0

3.0 主要功能：原生接入飞书机器人，把需要用户决策的提问发到飞书，回复后自动继续执行。

## 3.0.0 新增

- 飞书决策接入（主进程内嵌 `@larksuiteoapi/node-sdk` 长连接，无需公网回调）：
  - 定时任务可选择「飞书决策」模式：`claudeview` 提问挂起并发飞书交互卡片（选项按钮 + 卡片内自由文本输入）。
  - 在飞书点选或填写回答后，复用原会话 `--resume` 续跑，并更新卡片为已处理。
  - 应用内/本地 HTTP 接口回答、忽略或删除任务后，飞书卡片同步更新。
  - 设置页新增「飞书决策」：支持扫码创建应用（`registerApp`）和手工填写 App ID / App Secret，凭证经系统密钥库加密保存。
  - 本人私聊自动绑定；仅绑定人可操作卡片；支持发送测试卡片与重新绑定。
  - 未连接/未绑定时提问保留在应用内待处理收件箱，恢复后自动补发。
  - 定时任务支持飞书标签与卡片颜色，方便区分多个任务。
- 定时任务按任务选择模式：默认 / 无人值守 / 飞书决策。
- 离开模式：交互式会话的权限审批、完成通知与提问发送到飞书，可在飞书直接批准/拒绝或回复后写回终端继续会话。
- 设置弹窗重构为左侧分类导航（通用 / 外观 / 终端 / 集成 / Claude）与卡片式内容布局。
- 移除「加载历史记录」功能：不再读取 `~/.claude/history.jsonl`，移除设置开关与历史记录界面入口。
- 文档：`docs/feishu-setup.md`。

## 行为变化

- 只有选择「飞书决策」模式的定时任务会把提问发到飞书；选择「无人值守」的任务仍自动回答提问。
- 飞书全局开关控制连接与消息通道；未启用/未连接/未绑定时，任务提问保留在应用内待处理。
- 应用不再加载或展示 `history.jsonl` 中的已清理会话，不会删除 Claude 的该文件。

## 下载

- Windows x64：`ClaudeSessionDesk-3.0.0-portable.exe`、`ClaudeSessionDesk-3.0.0-setup.exe`、`ClaudeSessionDesk-3.0.0-win-x64.zip`，校验值见 `ClaudeSessionDesk-3.0.0-SHA256.txt`。
- macOS：本发布未附带构建产物，可在 macOS 上执行 `npm run package:mac` 本地构建。

## 验证

- `npm test`：541 passed / 1 skipped。
- `npm run typecheck` 通过。
- `npm run build` 通过。
- `npm run package` 与 `node scripts/verify-package.cjs` 通过。