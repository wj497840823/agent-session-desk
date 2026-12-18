import type {
  AgentEngine,
  TerminalEffort,
  TerminalPermissionMode,
  TerminalStartOptions
} from '@shared/types'
import { isAgentEngine } from '@shared/types'
import { SESSION_ID_RE } from './validation'
import { HERMES_SESSION_ID_RE } from './agents/hermes'

export const TERMINAL_MODES: TerminalPermissionMode[] = [
  'follow',
  'manual',
  'auto',
  'acceptEdits',
  'plan',
  'dontAsk',
  'bypassPermissions'
]

export const TERMINAL_EFFORTS: TerminalEffort[] = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
]

export function isTerminalPermissionMode(
  value: unknown
): value is TerminalPermissionMode {
  return (
    typeof value === 'string' &&
    (TERMINAL_MODES as string[]).includes(value)
  )
}

export function isTerminalEffort(value: unknown): value is TerminalEffort {
  return (
    typeof value === 'string' &&
    (TERMINAL_EFFORTS as string[]).includes(value)
  )
}

export const INTERACTIVE_ASK_INSTRUCTION = [
  '当需要用户做决定或选择时，请在最终回复的末尾附带一个 ```claudeview 代码块，内容为 JSON：',
  '{"ask":{"title":"问题标题","text":"补充说明","options":["选项 1","选项 2"]}}',
  '并在代码块后结束本轮回复。仍然要用自然语言说明你的问题。',
  '用户可能在应用内或通过飞书回答，回答后会作为下一条用户消息继续本会话。',
  '不需要用户做决定时不要输出该代码块。'
].join('\n')

export interface TerminalArgInjection {
  settingsJson?: string
  appendSystemPrompt?: string
}

export function buildClaudeTerminalArgs(
  options: Pick<TerminalStartOptions, 'sessionId' | 'newSessionId' | 'forkFromSessionId' | 'mode' | 'effort'>,
  injection: TerminalArgInjection = {}
): string[] {
  if (!isTerminalPermissionMode(options.mode)) {
    throw new Error('非法权限模式')
  }
  if (options.effort !== undefined && !isTerminalEffort(options.effort)) {
    throw new Error('非法 effort 级别')
  }
  if (options.sessionId && !SESSION_ID_RE.test(options.sessionId)) {
    throw new Error('非法会话 ID')
  }
  if (options.newSessionId && (!SESSION_ID_RE.test(options.newSessionId) || options.sessionId)) {
    throw new Error('非法新会话 ID')
  }
  if (options.forkFromSessionId) {
    if (!SESSION_ID_RE.test(options.forkFromSessionId)) throw new Error('非法分叉来源会话 ID')
    if (!options.newSessionId) throw new Error('分叉会话缺少新会话 ID')
  }

  const args: string[] = []
  if (options.forkFromSessionId) {
    // Claude Code relaunches forks with this exact combination: the new id is
    // preallocated so the app can track the fork before Claude writes it.
    args.push('--session-id', options.newSessionId!, '--fork-session', '--resume', options.forkFromSessionId)
  } else if (options.sessionId) args.push('--resume', options.sessionId)
  else if (options.newSessionId) args.push('--session-id', options.newSessionId)
  if (options.mode !== 'follow') {
    args.push('--permission-mode', options.mode)
  }
  if (options.effort) args.push('--effort', options.effort)
  if (injection.settingsJson) args.push('--settings', injection.settingsJson)
  if (injection.appendSystemPrompt) {
    args.push('--append-system-prompt', injection.appendSystemPrompt)
  }
  return args
}

export function normalizeTerminalOptions(value: unknown): TerminalStartOptions {
  if (!value || typeof value !== 'object') throw new Error('非法终端参数')
  const options = value as Record<string, unknown>
  if (typeof options.cwd !== 'string' || !options.cwd) {
    throw new Error('非法项目路径')
  }
  if (
    !Number.isInteger(options.cols) ||
    !Number.isInteger(options.rows) ||
    (options.cols as number) < 20 ||
    (options.cols as number) > 1000 ||
    (options.rows as number) < 5 ||
    (options.rows as number) > 500
  ) {
    throw new Error('非法终端尺寸')
  }
  const engine: AgentEngine =
    options.engine === undefined || options.engine === null
      ? 'claude'
      : isAgentEngine(options.engine)
        ? options.engine
        : (() => { throw new Error('非法引擎类型') })()
  if (!isTerminalPermissionMode(options.mode)) {
    throw new Error('非法权限模式')
  }
  if (options.effort !== undefined && !isTerminalEffort(options.effort)) {
    throw new Error('非法 effort 级别')
  }
  // Hermes 会话 ID 是时间戳形态，与 Claude 的 UUID 不同，按引擎校验。
  const validSessionId = (id: unknown): boolean =>
    engine === 'hermes'
      ? typeof id === 'string' && HERMES_SESSION_ID_RE.test(id)
      : typeof id === 'string' && SESSION_ID_RE.test(id)
  if (
    options.sessionId !== undefined &&
    options.sessionId !== null &&
    !validSessionId(options.sessionId)
  ) {
    throw new Error('非法会话 ID')
  }

  if (options.newSessionId !== undefined &&
    (typeof options.newSessionId !== 'string' || !SESSION_ID_RE.test(options.newSessionId) || options.sessionId)) {
    throw new Error('非法新会话 ID')
  }

  if (options.title !== undefined && (typeof options.title !== 'string' || options.title.length > 200)) {
    throw new Error('非法对话标题')
  }

  if (options.forkFromSessionId !== undefined) {
    if (typeof options.forkFromSessionId !== 'string' || !SESSION_ID_RE.test(options.forkFromSessionId)) {
      throw new Error('非法分叉来源会话 ID')
    }
    if (options.newSessionId === undefined) throw new Error('分叉会话缺少新会话 ID')
  }

  return {
    cwd: options.cwd,
    engine,
    sessionId: (options.sessionId as string | null | undefined) ?? null,
    ...(options.newSessionId !== undefined ? { newSessionId: options.newSessionId as string } : {}),
    ...(options.forkFromSessionId !== undefined ? { forkFromSessionId: options.forkFromSessionId as string } : {}),
    ...(options.title !== undefined ? { title: options.title } : {}),
    mode: options.mode,
    ...(options.effort !== undefined ? { effort: options.effort as TerminalEffort } : {}),
    cols: options.cols as number,
    rows: options.rows as number
  }
}
