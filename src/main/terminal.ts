import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { spawn, type IPty } from 'node-pty'
import type { BrowserWindow } from 'electron'
import type {
  AgentEngine,
  TerminalActivityEvent,
  TerminalExitEvent,
  TerminalStartOptions,
  TerminalStartResult
} from '@shared/types'
import { IPC } from '@shared/ipc'
import { TerminalActivityTracker, stripAnsi } from './terminalActivity'
import type { TerminalActivity } from './terminalActivity'
import { hookEventToActivity, permissionHookOutput } from './hookActivity'
import type { HookRelayLike } from './hookRelay'
import { approvalInputFromHook, type ApprovalBroker } from './approvalBroker'
import type { ParsedClaudeAsk } from './ask'
import { askFromStopHookEvent } from './transcriptAsk'
import { normalizeTerminalOptions } from './terminalArgs'
import { getAdapter } from './agents'
import type { FileScope } from './files'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export const AWAY_APPROVAL_TIMEOUT_MS = 55 * 60_000

export { terminalEnv } from './terminalEnv'

export class TerminalService {
  private readonly sessions = new Map<string, IPty>()
  private readonly sessionIds = new Map<string, string>()
  private readonly engines = new Map<string, AgentEngine>()
  private readonly activities = new Map<string, TerminalActivityTracker>()
  private readonly hookPhases = new Map<string, TerminalActivity>()
  private readonly titles = new Map<string, string>()
  private readonly stopping = new Map<string, Promise<void>>()
  private readonly fileContexts = new Map<string, FileScope>()
  private hookRelay: HookRelayLike | null = null
  private approvalBroker: ApprovalBroker | null = null
  private scheduledSessionGuard: ((sessionId: string) => boolean) | null = null
  private awayModeSource: (() => boolean) | null = null
  private interactiveAskHandler: ((input: {
    ptyId: string
    sessionId: string
    sessionTitle: string
    projectPath: string
    ask: ParsedClaudeAsk
  }) => void) | null = null
  private onPtyExit: ((ptyId: string) => void) | null = null
  private claudeEnv: Record<string, string> = {}
  private hermesHome = ''

  getFileContext(sessionId: string): FileScope | undefined {
    return this.fileContexts.get(sessionId)
  }

  setHookRelay(relay: HookRelayLike | null): void {
    this.hookRelay = relay
  }

  setApprovalBroker(broker: ApprovalBroker | null): void {
    this.approvalBroker = broker
  }

  setScheduledSessionGuard(guard: ((sessionId: string) => boolean) | null): void {
    this.scheduledSessionGuard = guard
  }

  setAwayModeSource(source: (() => boolean) | null): void {
    this.awayModeSource = source
  }

  setInteractiveAskHandler(handler: ((input: {
    ptyId: string
    sessionId: string
    sessionTitle: string
    projectPath: string
    ask: ParsedClaudeAsk
  }) => void) | null): void {
    this.interactiveAskHandler = handler
  }

  setOnPtyExit(handler: ((ptyId: string) => void) | null): void {
    this.onPtyExit = handler
  }

  setClaudeEnv(env: Record<string, string>): void {
    this.claudeEnv = { ...env }
  }

  /** 设置面板里填写的 Hermes 数据目录；启动 Hermes 终端时作为 HERMES_HOME。 */
  setHermesHome(path: string): void {
    this.hermesHome = path ?? ''
  }

  hasSession(sessionId: string): boolean {
    for (const value of this.sessionIds.values()) {
      if (value === sessionId) return true
    }
    return false
  }

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly onActivity?: (event: TerminalActivityEvent & { title: string }) => void
  ) {}

  private send(channel: string, payload: unknown): void {
    const window = this.getWindow()
    if (window && !window.isDestroyed()) {
      window.webContents.send(channel, payload)
    }
  }

  start(rawOptions: unknown): TerminalStartResult {
    let options: TerminalStartOptions
    try {
      options = normalizeTerminalOptions(rawOptions)
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    }

    const cwd = resolve(options.cwd)
    try {
      if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
        return { ok: false, message: '项目文件夹不存在' }
      }
    } catch (error) {
      return { ok: false, message: `无法访问项目文件夹：${errorMessage(error)}` }
    }

    if (options.sessionId && this.scheduledSessionGuard?.(options.sessionId)) {
      return { ok: false, message: '该会话正在被定时任务使用，请等待运行结束后再打开' }
    }

    const adapter = getAdapter(options.engine)
    const startError = adapter.validateStart?.(cwd)
    if (startError) return { ok: false, message: startError }

    const ptyId = randomUUID()
    const sessionId = options.sessionId ?? options.newSessionId
    // 只有支持 hooks 的引擎才挂 relay；其余引擎走 PTY 输出解析回退。
    const hookUrl = adapter.describe().supportsHooks
      ? this.hookRelay?.urlFor(ptyId) ?? null
      : null

const plan = adapter.planLaunch({
      options,
      cwd,
      hookUrl,
      extraEnv: this.claudeEnv,
      hermesHome: this.hermesHome,
      awayMode: this.awayModeSource?.() === true
    })
    if (!plan.ok) return { ok: false, message: plan.message }

    try {
      if (plan.useHooks && hookUrl && sessionId) {
        this.hookRelay?.register(ptyId, (event) => this.handleHookEvent(ptyId, sessionId, event))
      }
      const child = spawn(plan.file, plan.args, {
        name: 'xterm-256color',
        cols: options.cols,
        rows: options.rows,
        cwd,
        env: plan.env,
        useConpty: true,
        // The system ConPTY can consume the synchronized-output probe and
        // forward a frame's end marker before its buffered screen writes.
        useConptyDll: process.platform === 'win32'
      })

      this.sessions.set(ptyId, child)
      this.engines.set(ptyId, adapter.id)
      if (sessionId) this.sessionIds.set(ptyId, sessionId)
      if (sessionId) this.fileContexts.set(sessionId, { sessionId, cwd })
      if (options.title) this.titles.set(ptyId, options.title)
      if (sessionId) {
        this.activities.set(ptyId, new TerminalActivityTracker({
          onChange: (activity) => {
            const event: TerminalActivityEvent = { ptyId, sessionId, activity }
            this.send(IPC.terminalActivity, event)
            this.onActivity?.({ ...event, title: this.titles.get(ptyId) ?? plan.label })
          }
        }))
      }

      child.onData((data) => {
        this.activities.get(ptyId)?.push(data)
        this.send(IPC.terminalData, { ptyId, data })
      })
      child.onExit(({ exitCode, signal }) => {
        this.releasePty(ptyId)
        this.titles.delete(ptyId)
        this.engines.delete(ptyId)
        this.sessions.delete(ptyId)
        this.sessionIds.delete(ptyId)
        const event: TerminalExitEvent = { ptyId, exitCode, signal }
        this.send(IPC.terminalExit, event)
      })

      return { ok: true, ptyId, cwd }
    } catch (error) {
      this.releasePty(ptyId)
      const detail = errorMessage(error)
      const hint =
        /code:\s*2|ENOENT|not found/i.test(detail) ? ` ${adapter.describe().cliHint}` : ''
      return {
        ok: false,
        message: `启动 ${adapter.describe().label} 终端失败：${detail}${hint}`
      }
    }
  }

  private releasePty(ptyId: string): void {
    this.hookRelay?.unregister(ptyId)
    this.approvalBroker?.cancelForPty(ptyId)
    try {
      this.onPtyExit?.(ptyId)
    } catch {
      // A listener failure must not interrupt PTY cleanup.
    }
    this.hookPhases.delete(ptyId)
    this.activities.get(ptyId)?.dispose()
    this.activities.delete(ptyId)
  }

  private applyActivity(ptyId: string, sessionId: string, activity: TerminalActivity): void {
    if (this.hookPhases.get(ptyId) === activity) return
    this.hookPhases.set(ptyId, activity)
    const event: TerminalActivityEvent = { ptyId, sessionId, activity }
    this.send(IPC.terminalActivity, event)
    this.onActivity?.({ ...event, title: this.titles.get(ptyId) ?? 'Claude 对话' })
  }

  private async handleHookEvent(
    ptyId: string,
    sessionId: string,
    event: unknown
  ): Promise<unknown> {
    const activity = hookEventToActivity(event)
    // Only a recognized hook event proves hooks are live. An unknown or
    // malformed payload must not disable the PTY-based fallback.
    if (!activity) return undefined
    const tracker = this.activities.get(ptyId)
    if (tracker) {
      tracker.dispose()
      this.activities.delete(ptyId)
    }
    this.applyActivity(ptyId, sessionId, activity)

    if (
      activity === 'idle' &&
      this.awayModeSource?.() &&
      this.interactiveAskHandler
    ) {
      void this.forwardInteractiveAsk(ptyId, sessionId, event)
    }

    if (activity !== 'approval' || !this.approvalBroker) return undefined
    const input = approvalInputFromHook(
      event,
      ptyId,
      sessionId,
      this.titles.get(ptyId) ?? 'Claude 对话'
    )
    if (!input) return undefined
    const decision = await this.approvalBroker.request(
      input,
      this.awayModeSource?.() ? AWAY_APPROVAL_TIMEOUT_MS : undefined
    )
    // While waiting, the terminal stays in "approval"; once a decision is made
    // Claude resumes work (an allow continues the tool call, a deny continues
    // the turn).
    if (decision) this.applyActivity(ptyId, sessionId, 'working')
    return permissionHookOutput(decision)
  }

  private async forwardInteractiveAsk(
    ptyId: string,
    sessionId: string,
    event: unknown
  ): Promise<void> {
    try {
      const ask = await askFromStopHookEvent(event)
      if (!ask) return
      this.interactiveAskHandler?.({
        ptyId,
        sessionId,
        sessionTitle: this.titles.get(ptyId) ?? 'Claude 对话',
        projectPath: this.fileContexts.get(sessionId)?.cwd ?? '',
        ask
      })
    } catch {
      // Forwarding an ask must never affect the hook response.
    }
  }

  private noteHookInput(ptyId: string, data: string): void {
    const phase = this.hookPhases.get(ptyId)
    const sessionId = this.sessionIds.get(ptyId)
    if (!phase || !sessionId) return
    const clean = stripAnsi(data)
    // A bare Esc arrives as a single byte; an Esc followed by a character is
    // an Alt/Meta shortcut and must not be mistaken for an interrupt.
    const escape = clean === '\x1b'
    const interrupt = clean.includes('\x03')
    if (phase === 'approval' && (/[\r\n]/.test(clean) || escape || interrupt)) {
      // 用户已在终端里处理了权限对话框：撤掉应用内仍在等待的审批请求，
      // 让待处理角标、通知与收件箱立即同步清理，而不是等到 hook 超时。
      this.approvalBroker?.cancelForPty(ptyId)
      this.applyActivity(ptyId, sessionId, escape || /[\r\n]/.test(clean) ? 'working' : 'idle')
    } else if (phase === 'working' && (escape || interrupt)) {
      this.applyActivity(ptyId, sessionId, 'idle')
    }
  }

  write(ptyId: string, data: unknown): void {
    if (typeof data !== 'string') throw new Error('非法终端输入')
    if (data.length > 1024 * 1024) throw new Error('终端输入过大')
    const child = this.sessions.get(ptyId)
    if (!child) throw new Error('终端不存在或已结束')
    const tracker = this.activities.get(ptyId)
    if (tracker) tracker.noteInput(data)
    else this.noteHookInput(ptyId, data)
    child.write(data)
  }

  resize(ptyId: string, cols: unknown, rows: unknown): void {
    const columns = Number(cols)
    const terminalRows = Number(rows)
    if (
      !Number.isInteger(columns) ||
      !Number.isInteger(terminalRows) ||
      columns < 20 ||
      columns > 1000 ||
      terminalRows < 5 ||
      terminalRows > 500
    ) {
      throw new Error('非法终端尺寸')
    }
    const child = this.sessions.get(ptyId)
    if (child && (child.cols !== columns || child.rows !== terminalRows)) child.resize(columns, terminalRows)
  }

  async stop(ptyId: string): Promise<void> {
    const pending = this.stopping.get(ptyId)
    if (pending) return pending
    const child = this.sessions.get(ptyId)
    if (!child) return
    if (process.platform === 'win32') {
      const operation = new Promise<void>((resolveStop, reject) => {
        execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true, timeout: 5000
        }, (error) => {
          if (error && this.sessions.has(ptyId)) {
            try { process.kill(child.pid, 0) } catch { resolveStop(); return }
            reject(new Error(`无法结束终端：${error.message}`))
          } else resolveStop()
        })
      }).then(() => {
        if (this.sessions.delete(ptyId)) this.send(IPC.terminalExit, { ptyId, exitCode: 0 })
        this.sessionIds.delete(ptyId)
        this.releasePty(ptyId)
        this.titles.delete(ptyId)
      }).finally(() => this.stopping.delete(ptyId))
      this.stopping.set(ptyId, operation)
      return operation
    } else {
      try { child.kill() } catch { /* process may already have exited */ }
      this.sessions.delete(ptyId)
      this.sessionIds.delete(ptyId)
      this.releasePty(ptyId)
      this.titles.delete(ptyId)
    }
  }

  async stopSessions(sessionIds: string[]): Promise<void> {
    const ids = new Set(sessionIds)
    await Promise.all([...this.sessionIds].filter(([, id]) => ids.has(id))
      .map(([ptyId]) => this.stop(ptyId)))
  }

  dispose(): void {
    for (const ptyId of [...this.sessions.keys()]) {
      const child = this.sessions.get(ptyId)
      if (child) {
        try {
          if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            stdio: 'ignore', windowsHide: true, timeout: 2000
          })
          else child.kill()
        } catch { /* process may already have exited */ }
      }
      this.releasePty(ptyId)
    }
    this.sessions.clear()
    this.sessionIds.clear()
    this.fileContexts.clear()
    this.activities.clear()
    this.hookPhases.clear()
    this.titles.clear()
  }
}
