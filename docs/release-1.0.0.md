# Claude Session Desk 1.0.0

首个公开发布版本，仅支持 Windows x64，版本号从 1.0.0 起算。

## 主要功能

- 会话工作台：项目与会话统一侧栏、搜索收藏、多个对话标签、重启恢复标签。
- 对话与终端：内嵌终端、截图/文件附件与草稿、全局截图热键、选中复制与右键粘贴、命令面板、会话内查找、复制并继续（fork-session）。
- 会话状态与通知：hooks 优先的状态识别与终端回退、待查看角标、桌面通知、任务栏角标、后台任务完成提示。
- 文件与 Git：本机文件链接核验与定位、项目 Git 变更面板（状态、diff、暂存与提交）、CLAUDE.md 模板管理与项目编辑。
- 定时任务与自动化：调度、暂停/补跑、超时与重试、用量统计、审批收件箱、`claudeview` 提问、无人值守、文件/Git 触发、本地 HTTP 接口、Claude 启动环境变量与权限模式。
- 平台：Windows x64 便携版/安装版/ZIP。

## 下载

- `ClaudeSessionDesk-1.0.0-portable.exe`
- `ClaudeSessionDesk-1.0.0-setup.exe`
- `ClaudeSessionDesk-1.0.0-win-x64.zip`
- 校验值见 `ClaudeSessionDesk-1.0.0-SHA256.txt`。

## 验证

- `npm run typecheck` 通过。
- `npm test`：396 passed / 1 skipped。
- `npm run build` 与 `node scripts/run-smoke.cjs` 通过，rendererErrors 为空。
- `npm run package` 与 `node scripts/verify-package.cjs` 通过。