export type TitleSource = 'custom' | 'ai-title' | 'first-prompt' | 'fallback'
export const MAX_SESSION_TITLE_LENGTH = 80
export type SessionSource = 'transcript' | 'history'
export type TerminalPermissionMode =
  | 'follow'
  | 'manual'
  | 'auto'
  | 'acceptEdits'
  | 'plan'
  | 'dontAsk'
  | 'bypassPermissions'
export type TerminalEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type AppTheme = 'system' | 'light' | 'dark'
export type SessionClickAction = 'continue' | 'record'

export type ClaudeMdScope = 'global' | 'project'

export type ClaudeMdPlacement = 'root' | 'claude-dir'

export interface ClaudeMdLocationInfo {
  placement: ClaudeMdPlacement
  path: string
  exists: boolean
}

export interface ClaudeMdFileInfo {
  scope: ClaudeMdScope
  placement?: ClaudeMdPlacement
  path: string
  exists: boolean
  content: string
}

export interface ClaudeMdSaveInput {
  scope: ClaudeMdScope
  projectKey?: string
  placement?: ClaudeMdPlacement
  content: string
}

export interface ClaudeMdSaveResult extends ActionResult {
  path: string
  backupPath?: string
  created: boolean
  changed: boolean
}

export interface ClaudeMdTemplate {
  id: string
  name: string
  description: string
  scope: ClaudeMdScope
  content: string
  builtin: boolean
  createdAt?: number
  updatedAt?: number
}

export interface ClaudeMdTemplateInput {
  id?: string
  name: string
  description?: string
  scope: ClaudeMdScope
  content: string
}

export interface ClaudeMdMergeResult {
  content: string
  added: string[]
  skipped: string[]
}

export interface AppSettings {
  /**
   * 是否显示左侧"活动会话"扁平列表。
   * 默认关闭：项目树里已能看到各项目会话，这个全量列表冗余；
   * 收藏、定时任务、项目不受影响（扫描始终进行）。
   */
  loadActiveSessions: boolean
  minimizeToTray: boolean
  desktopNotifications: boolean
  awayMode: boolean
  terminalCopyOnSelect: boolean
  terminalRightClickPaste: boolean
  theme: AppTheme
  defaultPermissionMode: TerminalPermissionMode
  terminalFontSize: number
  sessionClickAction: SessionClickAction
  localApiEnabled: boolean
  /** 全局背景图（userData 下持久化的文件名，空字符串表示关闭）。 */
  backgroundImage: string
  /** 背景图模糊半径 px，0-24。 */
  backgroundBlur: number
  /** 背景图遮罩强度 %，0-90，让前景面板保持可读。 */
  backgroundDim: number
  /** 终端背景不透明度 %，50-100，低于 100 时透出全局背景。 */
  terminalOpacity: number
  /** Extra environment variables for newly launched Claude terminals and tasks. */
  claudeEnv: Record<string, string>
  /**
   * Hermes 数据目录（扫描 state.db 用，启动 Hermes 时作为 HERMES_HOME）。
   * 空字符串表示默认 ~/.hermes；也接受直接填写 state.db 的完整路径。
   */
  hermesHome: string
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  loadActiveSessions: false,
  minimizeToTray: true,
  desktopNotifications: true,
  awayMode: false,
  terminalCopyOnSelect: true,
  terminalRightClickPaste: true,
  theme: 'system',
  defaultPermissionMode: 'follow',
  terminalFontSize: 13,
  sessionClickAction: 'continue',
  localApiEnabled: false,
  backgroundImage: '',
  backgroundBlur: 0,
  backgroundDim: 30,
  terminalOpacity: 100,
  claudeEnv: {},
  hermesHome: ''
}

export interface TerminalStartOptions {
  cwd: string
  /** 会话引擎；缺省为 claude（向后兼容旧调用方）。 */
  engine?: AgentEngine
  sessionId?: string | null
  newSessionId?: string
  forkFromSessionId?: string
  title?: string
  mode: TerminalPermissionMode
  effort?: TerminalEffort
  cols: number
  rows: number
}

/** 可接入的 Agent 引擎。新增引擎时在此追加字面量并注册对应 adapter。 */
export type AgentEngine = 'claude' | 'hermes'

export const AGENT_ENGINES: AgentEngine[] = ['claude', 'hermes']

export function isAgentEngine(value: unknown): value is AgentEngine {
  return value === 'claude' || value === 'hermes'
}

/** 引擎对应的对话名词，用于 UI 文案（如"Claude 对话"/"Hermes 对话"）。 */
export function agentNoun(engine: AgentEngine | undefined): string {
  return engine === 'hermes' ? 'Hermes' : 'Claude'
}

export interface AgentDescriptor {
  id: AgentEngine
  /** 展示名，如 "Claude Code"。 */
  label: string
  /** 标签页角标单字符，如 "C"。 */
  badge: string
  /** 是否支持 hooks 精确状态上报（Hermes 走终端输出回退）。 */
  supportsHooks: boolean
  /** 是否支持列出历史会话以便恢复。 */
  supportsResumeList: boolean
  /** CLI 未安装时给用户的提示。 */
  cliHint: string
  /** 主进程是否找到了对应 CLI。 */
  available: boolean
}

/** Hermes 历史会话摘要（读自 ~/.hermes/state.db）。 */
export interface HermesSessionSummary {
  id: string
  title: string | null
  /** 会话工作目录；数据库为空时回退到当前用户主目录。 */
  cwd: string
  startedAt: number
  messageCount: number
  preview: string | null
}

/** Hermes 数据目录解析结果（设置面板校验扫描路径用）。 */
export interface HermesPathInfo {
  /** 解析后的 Hermes 主目录（HERMES_HOME）。 */
  home: string
  /** 解析后的 state.db 完整路径。 */
  dbPath: string
  exists: boolean
}

/** 系统资源采样点（左下角波动图数据源）：CPU 利用率 + 内存占用。 */
export interface SystemStats {
  /** 0-100，采样窗口内平均 CPU 利用率（全核合计）。 */
  cpuPercent: number
  /** 0-100，已用内存百分比。 */
  usedPercent: number
  usedBytes: number
  totalBytes: number
  timestamp: number
}

export type TerminalActivity = 'working' | 'idle' | 'approval' | 'background'

export interface TerminalActivityEvent {
  ptyId: string
  sessionId: string | null
  activity: TerminalActivity
}

export interface AttentionSummary {
  total: number
  completed: number
  approval: number
}

export type ApprovalDecision = 'allow' | 'deny'

export interface ApprovalRequest {
  id: string
  ptyId: string
  sessionId: string
  title: string
  toolName: string
  toolInput: string
  cwd?: string
  createdAt: number
  expiresAt: number
}

export interface ApprovalInboxItem extends ApprovalRequest {
  kind: 'approval'
}

export interface ScheduledTaskInboxItem {
  kind: 'task'
  /** Run id; also the id used to dismiss the item. */
  id: string
  taskId: string
  taskName: string
  projectPath: string
  runId: string
  status: 'success' | 'failed' | 'timeout'
  endedAt: number
  attempt?: number
  sessionId?: string
  outputTail: string
  retryAt?: number
}

export interface AskInboxItem {
  kind: 'ask'
  id: string
  taskId: string
  taskName: string
  projectPath: string
  runId: string
  title: string
  text: string
  options: string[]
  askedAt: number
  sessionId?: string
}

export type InboxItem = ApprovalInboxItem | AskInboxItem | ScheduledTaskInboxItem

export type ScheduleSpec =
  | { kind: 'once'; at: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; weekdays: number[]; time: string }
  | { kind: 'interval'; minutes: number }

export type ScheduledTaskType = 'claude' | 'command'
export type ScheduledTaskRunStatus = 'success' | 'failed' | 'timeout' | 'cancelled'

export type ScheduledTaskTrigger =
  | { kind: 'file'; path: string }
  | { kind: 'git' }
  | { kind: 'event'; type: string }

export interface ExternalEvent {
  type: string
  subject?: string
  summary?: string
  detail?: string
  link?: string
}

export interface EventDispatchResult {
  matched: string[]
  skipped: string[]
}

export interface LocalApiInfo {
  enabled: boolean
  url: string | null
  token: string | null
}

export type FeishuCardColor =
  | 'blue'
  | 'wathet'
  | 'turquoise'
  | 'green'
  | 'yellow'
  | 'orange'
  | 'red'
  | 'carmine'
  | 'violet'
  | 'purple'
  | 'indigo'
  | 'grey'
export const FEISHU_CARD_COLORS: FeishuCardColor[] = [
  'blue',
  'wathet',
  'turquoise',
  'green',
  'yellow',
  'orange',
  'red',
  'carmine',
  'violet',
  'purple',
  'indigo',
  'grey'
]

export interface FeishuStatus {
  enabled: boolean
  configured: boolean
  hasSecret: boolean
  appId: string
  ownerOpenId?: string
  ownerBound: boolean
  connected: boolean
  connecting: boolean
  /** enabled 且凭证有效时为真；用于启用飞书连接及交互会话的飞书接管功能。 */
  askRoutingActive: boolean
  lastError?: string
  updatedAt: number
}

export interface FeishuConfigPatch {
  enabled?: boolean
  appId?: string
  /** 省略或空字符串表示保持已保存的 Secret 不变。 */
  appSecret?: string
}

export interface FeishuQrInfo {
  state: 'idle' | 'waiting' | 'success' | 'error' | 'cancelled'
  url?: string
  expireIn?: number
  message?: string
}

export interface SkippedTrigger {
  taskId: string
  at: number
  reason: string
}

export interface ScheduledTaskRetry {
  /** Number of the next attempt (the first run is attempt 1). */
  attempt: number
  /** Earliest time the retry may start. */
  at: number
  /** Session to resume when the failed run actually started. */
  sessionId?: string
  reason?: string
  /** Keep the manual-run semantics for once tasks across retries. */
  manual?: boolean
  /** Waiting for Claude's usage limit to reset rather than a normal backoff. */
  limit?: boolean
}

export interface ScheduledTaskAsk {
  runId: string
  sessionId?: string
  title: string
  text: string
  options: string[]
  askedAt: number
}

export interface ScheduledTaskRun {
  id: string
  startedAt: number
  endedAt: number
  status: ScheduledTaskRunStatus
  exitCode?: number
  logPath: string
  outputTail: string
  sessionId?: string
  attempt?: number
  retryAt?: number
  model?: string
  usage?: TokenUsage
}

export interface ScheduledTaskActiveRun {
  id: string
  startedAt: number
}

export interface ScheduledTask {
  id: string
  name: string
  enabled: boolean
  projectPath: string
  type: ScheduledTaskType
  prompt?: string
  command?: string
  permissionMode?: TerminalPermissionMode
  model?: string
  maxBudgetUsd?: number
  /** 单轮超时（分钟），默认 60。 */
  timeoutMinutes?: number
  /** 自动重试间隔（分钟），默认 5。 */
  retryMinutes?: number
  /** 最多自动重试次数，默认 2（加上初次运行共最多 3 次）。 */
  maxRetries?: number
  /** 无人值守：自动同意权限请求并自动回答任务提问。 */
  autoApprove?: boolean
  /** 飞书决策：自动同意权限请求，任务提问始终发到飞书等待人工回复（覆盖自动回答）。 */
  feishuDecision?: boolean
  /** 连续自动回答上限，仅在 autoApprove 为真且未启用飞书决策时有效。 */
  autoAnswerLimit?: number
  /** 飞书卡片可选标签，显示在问题标题前。 */
  feishuTag?: string
  /** 飞书卡片头部颜色。 */
  feishuColor?: FeishuCardColor
  sessionMode?: 'new' | 'resume' | 'existing'
  resumeSessionId?: string
  schedule: ScheduleSpec
  createdAt: number
  updatedAt: number
  nextRun?: number
  lastRun?: ScheduledTaskRun
  retry?: ScheduledTaskRetry
  trigger?: ScheduledTaskTrigger
  pendingAsk?: ScheduledTaskAsk
  pausedUntil?: number
  pauseReason?: string
  skippedTriggerCount?: number
  running?: boolean
}

export type ScheduledTaskInput = Omit<
  ScheduledTask,
  | 'id'
  | 'createdAt'
  | 'updatedAt'
  | 'nextRun'
  | 'lastRun'
  | 'retry'
  | 'pendingAsk'
  | 'pausedUntil'
  | 'pauseReason'
  | 'skippedTriggerCount'
  | 'running'
>

export interface ScheduledTaskLog {
  run: ScheduledTaskRun
  content: string
}

export interface TerminalStartResult {
  ok: boolean
  message?: string
  ptyId?: string
  cwd?: string
}

export interface TerminalDataEvent {
  ptyId: string
  data: string
}

export interface TerminalExitEvent {
  ptyId: string
  exitCode: number
  signal?: number
}

export interface PastedContent {
  id: number
  content: string
}

export interface HistoryPrompt {
  index: number
  display: string
  timestamp: number
  pastedContents: PastedContent[]
}

export interface HistoryDetail {
  key: string
  id: string
  title: string
  projectPath: string
  createdAt: number
  updatedAt: number
  prompts: HistoryPrompt[]
}

export interface ProjectSummary {
  key: string
  name: string
  path: string
  sessionCount: number
  transcriptCount: number
  historyCount: number
  lastActivity: number
  /** 该项目所有会话 transcript 文件的总字节数。 */
  sizeBytes: number
}

export interface SessionSummary {
  key: string
  id: string
  projectKey: string
  projectPath: string
  title: string
  titleSource: TitleSource
  createdAt: number
  updatedAt: number
  messageCount: number
  sizeBytes: number
  favorite: boolean
  cwdExists: boolean
  hasSidecar: boolean
  source: SessionSource
  promptCount: number
  /** Claude Code 后台接续（continued-in）指向的新会话；若该会话也存在，本会话会被隐藏。 */
  supersededBy?: string
}

export interface Snapshot {
  projects: ProjectSummary[]
  sessions: SessionSummary[]
  scannedAt: number
  skippedFiles: number
  dataRoot: string
  dataRootExists: boolean
  historyFileExists: boolean
  transcriptCount: number
  historyOnlyCount: number
  settings: AppSettings
}

export type TodoStatus = 'pending' | 'in_progress' | 'completed'

export interface TodoItem {
  content: string
  status: TodoStatus
  activeForm?: string
}

export interface ToolCall {
  id: string
  name: string
  inputSummary: string
  input: string
  result?: string
  isError?: boolean
  persistedOutputPath?: string
  files?: string[]
  todos?: TodoItem[]
}

export interface FileContext {
  sessionId?: string
  sessionKey?: string
  /** 终端标签的工作目录；用于尚无会话 ID 的引擎（如新建 Hermes 对话）。 */
  cwd?: string
}

export interface Attachment {
  id: string
  name: string
  path: string
  size: number
  kind: 'image' | 'file'
  preview?: string
}

export interface ClipboardPaste {
  attachments: Attachment[]
  text?: string
}

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export interface UsageTotals extends TokenUsage {
  runs: number
  missingUsageRuns: number
  unpricedRuns: number
  costUSD: number | null
}

export interface ScheduledTaskUsage {
  taskId: string
  taskName: string
  projectPath: string
  totals: UsageTotals
}

export interface UsageSummary {
  today: UsageTotals
  week: UsageTotals
  tasks: ScheduledTaskUsage[]
  generatedAt: number
}

export interface SessionUsage extends TokenUsage {
  costUSD: number | null
  contextTokens: number
  contextLimit: number | null
  contextPercent: number | null
  model?: string
}

export type SessionEvent =
  | { kind: 'user'; uuid: string; timestamp: number; text: string }
  | { kind: 'assistant'; uuid: string; timestamp: number; text: string; model?: string; usage?: TokenUsage }
  | { kind: 'tools'; uuid: string; timestamp: number; calls: ToolCall[] }

export interface SessionDetail {
  key: string
  id: string
  title: string
  projectPath: string
  createdAt: number
  updatedAt: number
  events: SessionEvent[]
  totalEvents: number
  skippedLines: number
}

export interface SearchHit {
  sessionKey: string
  title: string
  projectName: string
  projectPath: string
  updatedAt: number
  snippet: string
  matchUuid: string
  source: SessionSource
  matchPromptIndex?: number
}

export interface SearchResponse {
  query: string
  hits: SearchHit[]
  truncated: boolean
  cancelled?: boolean
}

export interface ActionResult {
  ok: boolean
  message?: string
  command?: string
  path?: string
}

export interface BatchDeleteResult extends ActionResult {
  deletedKeys: string[]
  failedKeys: string[]
}

export type GitChangeKind =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'typechange'

export type GitDiffGroup = 'staged' | 'unstaged' | 'untracked' | 'conflict'

export interface GitFileEntry {
  path: string
  origPath?: string
  indexKind: GitChangeKind | null
  worktreeKind: GitChangeKind | null
  untracked?: boolean
  conflict?: boolean
  stagedAdditions?: number
  stagedDeletions?: number
  worktreeAdditions?: number
  worktreeDeletions?: number
  binary?: boolean
}

export interface GitStatus {
  projectKey: string
  isRepo: boolean
  repoRoot?: string
  branch: string | null
  oid: string | null
  detached: boolean
  upstream: string | null
  ahead: number
  behind: number
  files: GitFileEntry[]
  counts: {
    files: number
    staged: number
    unstaged: number
    untracked: number
    unmerged: number
    modified: number
    added: number
    deleted: number
    renamed: number
  }
  truncated: boolean
  error?: {
    code: 'not-a-repo' | 'git-missing' | 'timeout' | 'failed'
    message: string
  }
  scannedAt: number
}

export interface GitDiff {
  path: string
  diff: string
  binary: boolean
  truncated: boolean
  additions: number
  deletions: number
}

export interface GitCommitResult extends ActionResult {
  commit?: string
}

export interface ClaudeViewApi {
  pickAttachments(context: FileContext): Promise<Attachment[]>
  attachDroppedFiles(context: FileContext, files: unknown[]): Promise<Attachment[]>
  pasteClipboard(context: FileContext): Promise<ClipboardPaste>
  listAttachments(context: FileContext): Promise<Attachment[]>
  removeAttachments(context: FileContext, ids: string[]): Promise<Attachment[]>
  fileAction(context: FileContext, reference: string, action: 'open' | 'reveal' | 'check'): Promise<ActionResult>
  checkFileReferences(context: FileContext, references: string[]): Promise<ActionResult[]>
  getSnapshot(): Promise<Snapshot>
  refresh(): Promise<Snapshot>
  getSessionDetail(sessionKey: string): Promise<SessionDetail>
  getSessionUsage(sessionKey: string): Promise<SessionUsage | null>
  getHistoryDetail(sessionKey: string): Promise<HistoryDetail>
  search(query: string, requestId: number): Promise<SearchResponse>
  setFavorite(sessionKey: string, favorite: boolean): Promise<string[]>
  renameSession(sessionKey: string, title: string): Promise<Snapshot>
  resumeSession(sessionKey: string): Promise<ActionResult>
  deleteSession(sessionKey: string): Promise<ActionResult>
  deleteSessions(sessionKeys: string[]): Promise<BatchDeleteResult>
  deleteHistorySessions(sessionKeys: string[]): Promise<ActionResult>
  exportSession(sessionKey: string): Promise<ActionResult>
  openProjectFolder(projectKey: string): Promise<ActionResult>
  openProjectTerminal(projectKey: string): Promise<ActionResult>
  deleteProjectSessions(projectKey: string): Promise<ActionResult>
  openExternalPath(path: string): Promise<ActionResult>
  writeClipboardText(text: string): Promise<void>
  quitApp(): void
  closeWindow(): void
  toggleFullScreen(): void
  openFolder(path: string): Promise<ActionResult>
  pickFolder(): Promise<ActionResult>
  startTerminal(options: TerminalStartOptions): Promise<TerminalStartResult>
  writeTerminal(ptyId: string, data: string): Promise<void>
  resizeTerminal(ptyId: string, cols: number, rows: number): Promise<void>
  stopTerminal(ptyId: string): Promise<void>
  onTerminalData(callback: (event: TerminalDataEvent) => void): () => void
  onTerminalExit(callback: (event: TerminalExitEvent) => void): () => void
  onTerminalActivity(callback: (event: TerminalActivityEvent) => void): () => void
  onSystemStats(callback: (stats: SystemStats) => void): () => void
  onFocusSession(callback: (sessionId: string) => void): () => void
  captureScreenshot(context: FileContext): Promise<Attachment[]>
  onScreenshotTrigger(callback: () => void): () => void
  updateAttention(summary: AttentionSummary): Promise<void>
  listInbox(): Promise<InboxItem[]>
  dismissInboxItem(id: string): Promise<boolean>
  listApprovals(): Promise<ApprovalRequest[]>
  resolveApproval(id: string, decision: ApprovalDecision): Promise<boolean>
  onApprovalsChanged(callback: (requests: ApprovalRequest[]) => void): () => void
  onApprovalsOpen(callback: () => void): () => void
  listScheduledTasks(): Promise<ScheduledTask[]>
  createScheduledTask(input: ScheduledTaskInput): Promise<ScheduledTask>
  updateScheduledTask(id: string, input: ScheduledTaskInput): Promise<ScheduledTask>
  deleteScheduledTask(id: string): Promise<void>
  setScheduledTaskEnabled(id: string, enabled: boolean): Promise<ScheduledTask>
  runScheduledTask(id: string): Promise<ActionResult>
  cancelScheduledTask(id: string): Promise<ActionResult>
  pauseScheduledTask(id: string, until: number, reason?: string): Promise<ScheduledTask>
  resumeScheduledTask(id: string): Promise<{ task: ScheduledTask; skipped: number }>
  replayScheduledTask(id: string): Promise<ActionResult>
  answerScheduledAsk(id: string, answer: { choice?: number; text?: string }): Promise<ActionResult>
  ignoreScheduledAsk(id: string): Promise<ActionResult>
  getUsageSummary(): Promise<UsageSummary>
  getLocalApiInfo(): Promise<LocalApiInfo>
  listAgents(): Promise<AgentDescriptor[]>
  listHermesSessions(limit?: number): Promise<HermesSessionSummary[]>
  getHermesPathInfo(configured?: string): Promise<HermesPathInfo>
  listScheduledTaskRuns(id: string): Promise<ScheduledTaskRun[]>
  readScheduledTaskLog(id: string, runId: string): Promise<ScheduledTaskLog>
  activeScheduledTaskRun(id: string): Promise<ScheduledTaskActiveRun | null>
  readActiveScheduledTaskLog(id: string): Promise<string>
  retryScheduledTask(id: string): Promise<ActionResult>
  onSchedulesChanged(callback: () => void): () => void
  getFeishuStatus(): Promise<FeishuStatus>
  updateFeishuConfig(patch: FeishuConfigPatch): Promise<FeishuStatus>
  resetFeishuBinding(): Promise<FeishuStatus>
  sendFeishuTest(): Promise<ActionResult>
  startFeishuRegister(): Promise<FeishuQrInfo>
  cancelFeishuRegister(): Promise<FeishuQrInfo>
  openFeishuUrl(url: string): Promise<ActionResult>
  onFeishuStatusChanged(callback: (status: FeishuStatus) => void): () => void
  onFeishuQrChanged(callback: (info: FeishuQrInfo) => void): () => void
  readClaudeMd(
    scope: ClaudeMdScope,
    projectKey?: string,
    placement?: ClaudeMdPlacement
  ): Promise<ClaudeMdFileInfo>
  writeClaudeMd(input: ClaudeMdSaveInput): Promise<ClaudeMdSaveResult>
  getClaudeMdLocations(
    scope: ClaudeMdScope,
    projectKey?: string
  ): Promise<ClaudeMdLocationInfo[]>
  listClaudeMdTemplates(): Promise<ClaudeMdTemplate[]>
  saveClaudeMdTemplate(input: ClaudeMdTemplateInput): Promise<ClaudeMdTemplate>
  deleteClaudeMdTemplate(id: string): Promise<void>
  importClaudeMdTemplate(scope: ClaudeMdScope): Promise<ClaudeMdTemplate | null>
  getGitStatus(projectKey: string, force?: boolean): Promise<GitStatus>
  getGitStatuses(projectKeys: string[]): Promise<GitStatus[]>
  getGitDiff(projectKey: string, path: string, group: GitDiffGroup): Promise<GitDiff>
  gitFileAction(projectKey: string, path: string, action: 'open' | 'reveal'): Promise<ActionResult>
  stageGitFile(projectKey: string, path: string): Promise<ActionResult>
  unstageGitFile(projectKey: string, path: string): Promise<ActionResult>
  stageAllGit(projectKey: string): Promise<ActionResult>
  unstageAllGit(projectKey: string): Promise<ActionResult>
  commitGit(projectKey: string, message: string, skipHooks: boolean): Promise<GitCommitResult>
  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  pickBackground(): Promise<{ file: string; dataUrl: string } | null>
  readBackground(): Promise<string | null>
  clearBackground(): Promise<void>
  setSessionRefreshInterest(interest: boolean): Promise<void>
  onDataChanged(callback: () => void): () => void
}
