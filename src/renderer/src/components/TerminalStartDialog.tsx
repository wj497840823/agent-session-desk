import { useEffect, useState } from 'react'
import { agentNoun } from '@shared/types'
import type { AgentEngine, TerminalEffort, TerminalPermissionMode } from '@shared/types'
import { useStore } from '../store'
import { useDialog } from '../lib/useDialog'

const MODE_OPTIONS: Array<{ value: TerminalPermissionMode; label: string }> = [
  { value: 'manual', label: 'manual — 逐次询问' },
  { value: 'auto', label: 'auto — 自动判断' },
  { value: 'acceptEdits', label: 'acceptEdits — 自动接受编辑' },
  { value: 'plan', label: 'plan — 计划模式' },
  { value: 'dontAsk', label: 'dontAsk — 不询问' },
  { value: 'bypassPermissions', label: 'bypassPermissions — 跳过全部权限检查（危险）' }
]

export default function TerminalStartDialog(): React.JSX.Element | null {
  const request = useStore((state) => state.terminalDialog)
  const terminalCount = useStore((state) => state.terminals.length)
  const agents = useStore((state) => state.agents)
  const activeAgent = useStore((state) => state.activeAgent)
  const defaultMode = useStore(
    (state) => state.snapshot?.settings.defaultPermissionMode ?? 'follow'
  )
  const closeDialog = useStore((state) => state.closeTerminalDialog)
  const startTerminal = useStore((state) => state.startTerminal)
  const [mode, setMode] = useState<TerminalPermissionMode>(defaultMode)
  const [effort, setEffort] = useState<TerminalEffort | 'default'>('default')
  const dialogRef = useDialog(Boolean(request), closeDialog)

  useEffect(() => {
    if (request) {
      setMode(defaultMode)
      setEffort('default')
    }
  }, [request, defaultMode])

  if (!request) return null

  // 引擎由顶部 Agent 切换条决定；resume/fork 请求自带引擎时以请求为准。
  const engine: AgentEngine = request.engine ?? activeAgent
  const isHermes = engine === 'hermes'
  const engineLabel =
    agents.find((agent) => agent.id === engine)?.label ??
    (isHermes ? 'Hermes Agent' : 'Claude Code')

  const title =
    request.kind === 'fork'
      ? '复制并继续（分叉对话）'
      : request.kind === 'resume'
        ? '在应用内恢复对话'
        : request.kind === 'new-project'
          ? '在新项目文件夹中新建对话'
          : '在项目内新建对话'

  const description =
    request.kind === 'fork'
      ? `从会话「${request.sessionTitle ?? request.projectName}」创建副本，原会话不受影响`
      : request.kind === 'resume'
        ? `恢复会话：${request.sessionTitle ?? request.projectName}`
        : request.kind === 'new-project'
          ? `新项目：${request.projectName}`
          : `项目：${request.projectName}`

  return (
    <div className="overlay" onMouseDown={closeDialog}>
      <div
        className="dialog terminal-start-dialog"
        ref={dialogRef} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>{title}</h2>
        <p>{description}</p>
        <div className="terminal-start-path">{request.cwd}</div>

        {request.kind === 'new-project' && (
          <p className="dialog-hint">
            发送第一条消息后，这个项目会自动出现在左侧项目列表。
          </p>
        )}
        {request.kind === 'fork' && (
          <p className="dialog-hint">
            会创建新的会话 ID 并保留原会话上下文；原会话和它的终端不会受影响。
          </p>
        )}
        <p className="dialog-hint">
          将在新的终端标签页中打开
          {terminalCount > 0 ? `，当前已打开 ${terminalCount} 个对话` : ''}。
        </p>

        <div className="dialog-field">
          <span>会话引擎</span>
          <div className={`engine-badge ${engine}`}>
            <span className={`agent-pill-ico ${engine}`}>{isHermes ? 'H' : 'C'}</span>
            {engineLabel}
            <small>由顶部 Agent 切换条决定</small>
          </div>
        </div>

        {!isHermes && (
          <label className="dialog-field">
            <span>权限模式</span>
            <select
              value={mode}
              onChange={(event) =>
                setMode(event.target.value as TerminalPermissionMode)
              }
            >
              <option value="follow">
                跟随 {agentNoun(engine)} 设置（默认）
              </option>
              {MODE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {isHermes ? (
          <p className="dialog-hint">
            Hermes 的工具授权由 CLI 自身处理，应用内权限模式与 Effort 选项不适用。
          </p>
        ) : (
          <p className="dialog-hint">
            运行中可在 Claude 终端内用 Shift+Tab 切换权限模式；具体工具授权由 Claude 原生提示处理。
          </p>
        )}
        {!isHermes && (
          <label className="dialog-field">
            <span>Effort</span>
            <select
              value={effort}
              onChange={(event) =>
                setEffort(event.target.value as TerminalEffort | 'default')
              }
            >
              <option value="default">默认（模型默认）</option>
              <option value="max">max — 最深推理（更慢）</option>
            </select>
          </label>
        )}
        {!isHermes && (
          <p className="dialog-hint">
            会话中可输入 /effort 切换；滑块里按 s 仅本会话，Enter 会保存为以后默认。
          </p>
        )}
        {mode === 'bypassPermissions' && !isHermes && (
          <p className="dialog-hint" style={{ color: 'var(--danger)' }}>
            bypassPermissions 会跳过所有权限检查，仅建议在隔离环境使用；公司策略可能禁用。
          </p>
        )}

        <div className="dialog-actions">
          <button className="btn" onClick={closeDialog}>
            取消
          </button>
          <button
            className="btn primary"
            onClick={() => {
              if (request.kind === 'fork') {
                if (!request.sessionId) return
                startTerminal({
                  key: `fork-${request.sessionId}-${Date.now()}`,
                  cwd: request.cwd,
                  projectName: request.projectName,
                  sessionId: crypto.randomUUID(),
                  forkFromSessionId: request.sessionId,
                  sessionTitle: request.sessionTitle
                    ? `${request.sessionTitle} · 副本`
                    : '副本对话',
                  kind: 'fork',
                  mode,
                  ...(engine !== 'claude' ? { engine } : {}),
                  ...(effort === 'default' ? {} : { effort })
                })
                return
              }
              startTerminal({
                key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
                cwd: request.cwd,
                projectName: request.projectName,
                sessionId: request.sessionId,
                sessionTitle: request.sessionTitle,
                kind: request.kind,
                mode: isHermes ? 'follow' : mode,
                ...(engine !== 'claude' ? { engine } : {}),
                ...(effort === 'default' ? {} : { effort })
              })
            }}
          >
            {request.kind === 'fork' ? '创建副本' : '开始对话'}
          </button>
        </div>
      </div>
    </div>
  )
}
