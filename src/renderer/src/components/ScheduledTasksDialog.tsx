import { useEffect, useRef, useState } from 'react'
import {
  BarChart3,
  Clock,
  FileText,
  Pause,
  Pencil,
  Play,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
  X
} from 'lucide-react'
import type {
  FeishuStatus,
  ScheduledTask,
  ScheduledTaskActiveRun,
  ScheduledTaskInput,
  ScheduledTaskRun,
  ScheduleSpec,
  TerminalPermissionMode,
  UsageSummary,
  UsageTotals
} from '@shared/types'
import { FEISHU_CARD_COLORS, type FeishuCardColor } from '@shared/types'
import { WEEKDAY_LABELS, describeSchedule } from '@shared/schedule'
import { formatCompactTokens, formatUsageCost } from '@shared/usage'
import { useStore } from '../store'
import { useDialog } from '../lib/useDialog'
import ConfirmDialog from './ConfirmDialog'

const PERMISSION_OPTIONS: Array<{ value: TerminalPermissionMode; label: string }> = [
  { value: 'plan', label: 'plan — 只读/计划（推荐）' },
  { value: 'manual', label: 'manual — 逐次询问' },
  { value: 'auto', label: 'auto — 自动判断' },
  { value: 'acceptEdits', label: 'acceptEdits — 自动接受编辑' },
  { value: 'dontAsk', label: 'dontAsk — 不询问' },
  { value: 'bypassPermissions', label: 'bypassPermissions — 跳过全部权限检查（危险）' },
  { value: 'follow', label: '跟随引擎设置（Claude/Hermes 各自默认）' }
]

const FEISHU_COLOR_LABELS: Record<FeishuCardColor, string> = {
  blue: '蓝',
  wathet: '浅蓝',
  turquoise: '青绿',
  green: '绿',
  yellow: '黄',
  orange: '橙',
  red: '红',
  carmine: '洋红',
  violet: '紫罗兰',
  purple: '紫',
  indigo: '靛蓝',
  grey: '灰'
}

type Mode = 'list' | 'edit' | 'logs' | 'usage'

interface FormState {
  name: string
  projectPath: string
  type: 'claude' | 'command'
  prompt: string
  command: string
  permissionMode: TerminalPermissionMode
  model: string
  maxBudgetUsd: string
  feishuTag: string
  feishuColor: string
  autoApprove: boolean
  feishuDecision: boolean
  autoAnswerLimit: string
  timeoutMinutes: string
  retryMinutes: string
  maxRetries: string
  sessionMode: 'new' | 'resume' | 'existing'
  resumeSessionId: string
  enabled: boolean
  scheduleKind: 'once' | 'daily' | 'weekly' | 'interval'
  onceAt: string
  time: string
  weekdays: number[]
  intervalMinutes: string
  triggerKind: 'none' | 'file' | 'git' | 'event'
  triggerPath: string
  triggerEventType: string
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function toLocalInput(timestamp: number): string {
  const date = new Date(timestamp)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function projectName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

function samePath(left: string, right: string): boolean {
  const normalize = (value: string): string =>
    value.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
  return normalize(left) === normalize(right)
}

function defaultForm(): FormState {
  return {
    name: '',
    projectPath: useStore.getState().snapshot?.projects[0]?.path ?? '',
    type: 'claude',
    prompt: '',
    command: '',
    permissionMode: 'plan',
    model: '',
    maxBudgetUsd: '',
    feishuTag: '',
    feishuColor: '',
    autoApprove: false,
    feishuDecision: false,
    autoAnswerLimit: '3',
    timeoutMinutes: '60',
    retryMinutes: '5',
    maxRetries: '2',
    sessionMode: 'new',
    resumeSessionId: '',
    enabled: true,
    scheduleKind: 'daily',
    onceAt: toLocalInput(Date.now() + 60 * 60_000),
    time: '09:00',
    weekdays: [1],
    intervalMinutes: '60',
    triggerKind: 'none',
    triggerPath: '',
    triggerEventType: ''
  }
}

function formFromTask(task: ScheduledTask): FormState {
  return {
    name: task.name,
    projectPath: task.projectPath,
    type: task.type,
    prompt: task.prompt ?? '',
    command: task.command ?? '',
    permissionMode: task.permissionMode ?? 'plan',
    model: task.model ?? '',
    maxBudgetUsd: task.maxBudgetUsd === undefined ? '' : String(task.maxBudgetUsd),
    feishuTag: task.feishuTag ?? '',
    feishuColor: task.feishuColor ?? '',
    autoApprove: task.autoApprove === true,
    feishuDecision: task.feishuDecision === true,
    autoAnswerLimit: String(task.autoAnswerLimit ?? 3),
    timeoutMinutes: String(task.timeoutMinutes ?? 60),
    retryMinutes: String(task.retryMinutes ?? 5),
    maxRetries: String(task.maxRetries ?? 2),
    sessionMode: task.sessionMode ?? 'new',
    resumeSessionId: task.resumeSessionId ?? '',
    enabled: task.enabled,
    scheduleKind: task.schedule.kind,
    onceAt: task.schedule.kind === 'once' ? toLocalInput(task.schedule.at) : toLocalInput(Date.now() + 60 * 60_000),
    time: task.schedule.kind === 'daily' || task.schedule.kind === 'weekly' ? task.schedule.time : '09:00',
    weekdays: task.schedule.kind === 'weekly' ? task.schedule.weekdays : [1],
    intervalMinutes: task.schedule.kind === 'interval' ? String(task.schedule.minutes) : '60',
    triggerKind: task.trigger?.kind ?? 'none',
    triggerPath: task.trigger?.kind === 'file' ? task.trigger.path : '',
    triggerEventType: task.trigger?.kind === 'event' ? task.trigger.type : ''
  }
}

function scheduleFromForm(form: FormState): ScheduleSpec {
  if (form.scheduleKind === 'once') {
    const at = new Date(form.onceAt).getTime()
    if (!Number.isFinite(at)) throw new Error('请选择有效的执行时间')
    return { kind: 'once', at }
  }
  if (form.scheduleKind === 'daily') return { kind: 'daily', time: form.time }
  if (form.scheduleKind === 'weekly') return { kind: 'weekly', weekdays: form.weekdays, time: form.time }
  const minutes = Number(form.intervalMinutes)
  if (!Number.isFinite(minutes)) throw new Error('请输入有效的间隔分钟数')
  return { kind: 'interval', minutes }
}

function formatTime(timestamp: number | undefined): string {
  return timestamp ? new Date(timestamp).toLocaleString('zh-CN') : '—'
}

function statusLabel(run: ScheduledTaskRun | undefined): string {
  if (!run) return '尚未运行'
  if (run.status === 'success') return '成功'
  if (run.status === 'timeout') return '超时'
  if (run.status === 'cancelled') return '已取消'
  return run.retryAt ? '失败（待重试）' : '失败'
}

function UsageCard({ title, totals }: { title: string; totals?: UsageTotals }): React.JSX.Element {
  const totalTokens = (totals?.inputTokens ?? 0) + (totals?.outputTokens ?? 0)
  const cost = formatUsageCost(totals?.costUSD ?? null)
  return (
    <div className="usage-card">
      <span className="usage-card-title">{title}</span>
      <strong>{totals?.runs ?? 0} 次运行</strong>
      <span>{formatCompactTokens(totalTokens)} tokens</span>
      <span>{cost ?? '—'}</span>
      <small>
        缓存读 {formatCompactTokens(totals?.cacheReadTokens ?? 0)} · 写{' '}
        {formatCompactTokens(totals?.cacheWriteTokens ?? 0)}
      </small>
      {Boolean(totals?.missingUsageRuns) && (
        <small className="usage-missing">{totals?.missingUsageRuns} 次缺少用量</small>
      )}
    </div>
  )
}

export default function ScheduledTasksDialog(): React.JSX.Element | null {
  const open = useStore((state) => state.scheduledTasksOpen)
  const setOpen = useStore((state) => state.setScheduledTasksOpen)
  const showToast = useStore((state) => state.showToast)
  const snapshot = useStore((state) => state.snapshot)
  const terminals = useStore((state) => state.terminals)
  const dialogRef = useDialog(open, () => setOpen(false))
  const [mode, setMode] = useState<Mode>('list')
  const [tasks, setTasks] = useState<ScheduledTask[]>([])
  const [loading, setLoading] = useState(false)
  const [form, setForm] = useState<FormState>(defaultForm)
  const [editing, setEditing] = useState<ScheduledTask | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<ScheduledTask | null>(null)
  const [logsTask, setLogsTask] = useState<ScheduledTask | null>(null)
  const [runs, setRuns] = useState<ScheduledTaskRun[]>([])
  const [activeRun, setActiveRun] = useState<ScheduledTaskActiveRun | null>(null)
  const viewingActiveRef = useRef(false)
  const [logContent, setLogContent] = useState('')
  const [logLoading, setLogLoading] = useState(false)
  const [usage, setUsage] = useState<UsageSummary | null>(null)
  const [usageLoading, setUsageLoading] = useState(false)
  const [feishuStatus, setFeishuStatus] = useState<FeishuStatus | null>(null)

  const load = async (): Promise<void> => {
    setLoading(true)
    try {
      setTasks(await window.api.listScheduledTasks())
    } catch (cause) {
      showToast({ kind: 'error', message: `读取定时任务失败：${String(cause)}` })
    } finally {
      setLoading(false)
    }
  }

  const loadUsage = async (): Promise<void> => {
    setUsageLoading(true)
    try {
      setUsage(await window.api.getUsageSummary())
    } catch (cause) {
      showToast({ kind: 'error', message: `读取用量失败：${String(cause)}` })
    } finally {
      setUsageLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return undefined
    void load()
    setMode('list')
    setError('')
    const off = window.api.onSchedulesChanged(() => { void load() })
    return off
  }, [open])

  useEffect(() => {
    if (!open) {
      setFeishuStatus(null)
      return undefined
    }
    setFeishuStatus(null)
    let cancelled = false
    const sync = (status: FeishuStatus | null): void => {
      if (!cancelled) setFeishuStatus(status)
    }
    void window.api.getFeishuStatus()
      .then((status) => sync(status))
      .catch(() => sync(null))
    const off = window.api.onFeishuStatusChanged((status) => sync(status))
    return () => {
      cancelled = true
      off()
    }
  }, [open])

  const projects = snapshot?.projects ?? []
  const selectedProject = projects.find((project) => samePath(project.path, form.projectPath))
  const projectSessions = (snapshot?.sessions ?? [])
    .filter((session) => session.source === 'transcript' && session.cwdExists &&
      (selectedProject
        ? session.projectKey === selectedProject.key
        : samePath(session.projectPath, form.projectPath)))
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, 200)
  const sessionTitle = (id: string | undefined): string | undefined =>
    id ? snapshot?.sessions.find((session) => session.id === id)?.title : undefined
  const sessionModeShort = (task: ScheduledTask): string => {
    if (task.sessionMode === 'existing') {
      const title = sessionTitle(task.resumeSessionId)
      return title ? `→ ${title.length > 14 ? `${title.slice(0, 14)}…` : title}` : '→ 已有会话'
    }
    return task.sessionMode === 'resume' ? '→ 专用会话' : '→ 新建会话'
  }
  const decisionMode: 'default' | 'unattended' | 'feishu' = form.feishuDecision
    ? 'feishu'
    : form.autoApprove
      ? 'unattended'
      : 'default'
  const changeDecisionMode = (next: 'default' | 'unattended' | 'feishu'): void => {
    setForm({
      ...form,
      autoApprove: next !== 'default',
      feishuDecision: next === 'feishu'
    })
  }
  const feishuConnectionHint = (): string => {
    if (!feishuStatus || !feishuStatus.enabled || !feishuStatus.configured) {
      return '当前飞书决策未启用或未完成配置，提问会留在应用内待处理。'
    }
    if (!feishuStatus.connected) return '当前飞书未连接，提问会留在应用内待处理。'
    if (!feishuStatus.ownerBound) return '当前飞书尚未绑定接收人，提问会留在应用内待处理。'
    return '飞书已连接并已绑定，提问会发到飞书等待你的回复。'
  }

  useEffect(() => {
    if (!open || mode !== 'logs' || !logsTask) return undefined
    let stopped = false
    const timer = setInterval(() => {
      void (async () => {
        try {
          const active = await window.api.activeScheduledTaskRun(logsTask.id)
          if (stopped) return
          setActiveRun(active)
          if (active && viewingActiveRef.current) {
            const content = await window.api.readActiveScheduledTaskLog(logsTask.id)
            if (!stopped) setLogContent(content)
          } else if (!active && viewingActiveRef.current) {
            // The run just finished: replace the live view with its stored record.
            viewingActiveRef.current = false
            const items = await window.api.listScheduledTaskRuns(logsTask.id)
            if (stopped) return
            setRuns(items)
            if (items[0]) {
              const log = await window.api.readScheduledTaskLog(logsTask.id, items[0].id)
              if (!stopped) setLogContent(log.content)
            }
          }
        } catch {
          // A failed poll keeps the current content; the next tick retries.
        }
      })()
    }, 2000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [open, mode, logsTask])

  if (!open) return null

  const startCreate = (): void => {
    setEditing(null)
    setForm(defaultForm())
    setError('')
    setMode('edit')
  }

  const startEdit = (task: ScheduledTask): void => {
    setEditing(task)
    setForm(formFromTask(task))
    setError('')
    setMode('edit')
  }

  const save = async (): Promise<void> => {
    setSaving(true)
    setError('')
    try {
      const schedule = scheduleFromForm(form)
      const trigger = form.triggerKind === 'none'
        ? undefined
        : form.triggerKind === 'git'
          ? { kind: 'git' as const }
          : form.triggerKind === 'event'
            ? { kind: 'event' as const, type: form.triggerEventType.trim() }
            : { kind: 'file' as const, path: form.triggerPath.trim() }
      const timeoutMinutes = Number(form.timeoutMinutes)
      if (!Number.isInteger(timeoutMinutes) || timeoutMinutes < 5 || timeoutMinutes > 180) {
        throw new Error('单轮超时必须是 5–180 分钟的整数')
      }
      const retryMinutes = Number(form.retryMinutes)
      if (!Number.isInteger(retryMinutes) || retryMinutes < 1 || retryMinutes > 60) {
        throw new Error('重试间隔必须是 1–60 分钟的整数')
      }
      const maxRetries = Number(form.maxRetries)
      if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 10) {
        throw new Error('最多重试次数必须是 0–10 的整数')
      }
      const input: ScheduledTaskInput = {
        name: form.name.trim(),
        enabled: form.enabled,
        projectPath: form.projectPath.trim(),
        type: form.type,
        schedule,
        trigger,
        timeoutMinutes,
        retryMinutes,
        maxRetries,
        ...(form.type === 'claude'
          ? {
              prompt: form.prompt,
              permissionMode: form.permissionMode,
              model: form.model.trim() || undefined,
              maxBudgetUsd: form.maxBudgetUsd.trim() ? Number(form.maxBudgetUsd) : undefined,
              feishuTag: form.feishuTag.trim() || undefined,
              feishuColor: (form.feishuColor || undefined) as FeishuCardColor | undefined,
              autoApprove: form.autoApprove || undefined,
              feishuDecision: form.feishuDecision || undefined,
              autoAnswerLimit: form.autoApprove ? Number(form.autoAnswerLimit) : undefined,
              sessionMode: form.sessionMode,
              resumeSessionId: form.sessionMode === 'existing' ? form.resumeSessionId : undefined
            }
          : { command: form.command })
      }
      if (editing) await window.api.updateScheduledTask(editing.id, input)
      else await window.api.createScheduledTask(input)
      setMode('list')
      await load()
      showToast({ kind: 'success', message: editing ? '定时任务已更新' : '定时任务已创建' })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  const toggle = async (task: ScheduledTask, enabled: boolean): Promise<void> => {
    try {
      await window.api.setScheduledTaskEnabled(task.id, enabled)
      await load()
    } catch (cause) {
      showToast({ kind: 'error', message: String(cause) })
    }
  }

  const runNow = async (task: ScheduledTask): Promise<void> => {
    try {
      const result = await window.api.runScheduledTask(task.id)
      if (!result.ok) showToast({ kind: 'error', message: result.message ?? '任务未能启动' })
      else showToast({ kind: 'success', message: `已开始运行：${task.name}` })
      await load()
    } catch (cause) {
      showToast({ kind: 'error', message: String(cause) })
    }
  }

  const retryTask = async (task: ScheduledTask): Promise<void> => {
    try {
      const result = await window.api.retryScheduledTask(task.id)
      if (!result.ok) {
        showToast({ kind: 'error', message: result.message ?? '无法重试' })
        return
      }
      showToast({ kind: 'success', message: `已开始重试：${task.name}` })
      await load()
    } catch (cause) {
      showToast({ kind: 'error', message: String(cause) })
    }
  }

  const cancelRun = async (task: ScheduledTask): Promise<void> => {
    try {
      const result = await window.api.cancelScheduledTask(task.id)
      if (!result.ok) showToast({ kind: 'error', message: result.message ?? '无法停止任务' })
      else showToast({ kind: 'success', message: `正在停止：${task.name}` })
      await load()
    } catch (cause) {
      showToast({ kind: 'error', message: String(cause) })
    }
  }

  const pauseTask = async (task: ScheduledTask): Promise<void> => {
    try {
      await window.api.pauseScheduledTask(task.id, Date.now() + 60 * 60_000, '手动暂停 1 小时')
      await load()
      showToast({ kind: 'success', message: `已暂停 1 小时：${task.name}` })
    } catch (cause) {
      showToast({ kind: 'error', message: String(cause) })
    }
  }

  const resumeTask = async (task: ScheduledTask): Promise<void> => {
    try {
      const result = await window.api.resumeScheduledTask(task.id)
      await load()
      showToast({
        kind: 'success',
        message: result.skipped > 0
          ? `已恢复；暂停期间有 ${result.skipped} 次触发未执行，可点击补跑`
          : `已恢复：${task.name}`
      })
    } catch (cause) {
      showToast({ kind: 'error', message: String(cause) })
    }
  }

  const replayTask = async (task: ScheduledTask): Promise<void> => {
    try {
      const result = await window.api.replayScheduledTask(task.id)
      if (!result.ok) {
        showToast({ kind: 'error', message: result.message ?? '无法补跑' })
      } else {
        showToast({ kind: 'success', message: `已补跑：${task.name}` })
      }
      await load()
    } catch (cause) {
      showToast({ kind: 'error', message: String(cause) })
    }
  }

  const openLogs = async (task: ScheduledTask): Promise<void> => {
    setLogsTask(task)
    setMode('logs')
    setRuns([])
    setActiveRun(null)
    viewingActiveRef.current = false
    setLogContent('')
    setLogLoading(true)
    try {
      const [items, active] = await Promise.all([
        window.api.listScheduledTaskRuns(task.id),
        window.api.activeScheduledTaskRun(task.id)
      ])
      setRuns(items)
      setActiveRun(active)
      if (active) {
        viewingActiveRef.current = true
        setLogContent(await window.api.readActiveScheduledTaskLog(task.id))
      } else if (items[0]) {
        const log = await window.api.readScheduledTaskLog(task.id, items[0].id)
        setLogContent(log.content)
      }
    } catch (cause) {
      setLogContent(`读取日志失败：${String(cause)}`)
    } finally {
      setLogLoading(false)
    }
  }

  const showRun = async (task: ScheduledTask, run: ScheduledTaskRun): Promise<void> => {
    viewingActiveRef.current = false
    setLogLoading(true)
    try {
      const log = await window.api.readScheduledTaskLog(task.id, run.id)
      setLogContent(log.content)
    } catch (cause) {
      setLogContent(`读取日志失败：${String(cause)}`)
    } finally {
      setLogLoading(false)
    }
  }

  const showActiveRun = async (task: ScheduledTask): Promise<void> => {
    viewingActiveRef.current = true
    setLogLoading(true)
    try {
      setLogContent(await window.api.readActiveScheduledTaskLog(task.id))
    } catch (cause) {
      setLogContent(`读取日志失败：${String(cause)}`)
    } finally {
      setLogLoading(false)
    }
  }

  const remove = async (task: ScheduledTask): Promise<void> => {
    try {
      await window.api.deleteScheduledTask(task.id)
      setConfirmDelete(null)
      await load()
      showToast({ kind: 'success', message: '定时任务已删除' })
    } catch (cause) {
      showToast({ kind: 'error', message: String(cause) })
    }
  }

  return (
    <>
      <div className="overlay" onMouseDown={() => setOpen(false)}>
        <div
          className="dialog scheduled-dialog"
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label="定时任务"
          tabIndex={-1}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="scheduled-head">
            <div>
              <h2>{mode === 'list'
                ? '定时任务'
                : mode === 'edit'
                  ? (editing ? '编辑定时任务' : '新建定时任务')
                  : mode === 'logs'
                    ? '运行日志'
                    : '用量统计'}</h2>
              <p className="scheduled-sub">
                {mode === 'list'
                  ? '应用在托盘或后台运行时执行'
                  : mode === 'edit'
                    ? 'Claude 任务默认使用只读/计划模式'
                    : mode === 'logs'
                      ? `${logsTask?.name ?? ''}${activeRun ? ' · 运行中，每 2 秒刷新' : ''}`
                      : '定时任务近 7 天的 token 与估算费用'}
              </p>
            </div>
            <button className="icon-button" title="关闭" onClick={() => setOpen(false)}><X size={16} /></button>
          </div>

          {mode === 'list' && (
            <>
              <div className="scheduled-toolbar">
                <button className="btn primary" onClick={startCreate}><Plus size={14} />新建任务</button>
                <button className="btn" onClick={() => { setMode('usage'); void loadUsage() }}>
                  <BarChart3 size={14} />
                  用量
                </button>
                <span className="muted">{loading ? '读取中…' : `${tasks.length} 个任务`}</span>
              </div>
              <div className="scheduled-list">
                {!loading && tasks.length === 0 && (
                  <div className="list-empty">还没有定时任务</div>
                )}
                {tasks.map((task) => (
                  <div className={`scheduled-row ${task.running ? 'running' : ''}`} key={task.id}>
                    <label className="scheduled-toggle" title="勾选后按计划自动运行；取消勾选后仍可点击播放按钮手动运行一次">
                      <input
                        type="checkbox"
                        aria-label={`${task.enabled ? '停用' : '启用'}定时运行：${task.name}`}
                        checked={task.enabled}
                        disabled={task.running}
                        onChange={(event) => void toggle(task, event.target.checked)}
                      />
                      <span>{task.enabled ? '定时启用' : '定时停用'}</span>
                    </label>
                    <div className="scheduled-main">
                      <div className="scheduled-name">
                        <span>{task.name}</span>
                        {task.feishuTag && (
                          <span className="muted" title="飞书标签">【{task.feishuTag}】</span>
                        )}
                        <span className={`scheduled-type ${task.type}`}>{task.type === 'claude' ? 'Claude' : '命令'}</span>
                        {task.type === 'claude' && (
                          <span
                            className="muted"
                            title={task.sessionMode === 'existing'
                              ? sessionTitle(task.resumeSessionId) ?? task.resumeSessionId
                              : undefined}
                          >
                            {sessionModeShort(task)}
                          </span>
                        )}
                        {task.running && <span className="scheduled-running">运行中…</span>}
                      </div>
                      <div className="scheduled-meta">
                        <Clock size={12} />
                        <span>{describeSchedule(task.schedule)}</span>
                        <span>·</span>
                        <span>{projectName(task.projectPath)}</span>
                        <span>·</span>
                        <span>下次：{formatTime(task.nextRun)}</span>
                        {task.feishuDecision ? (
                          <>
                            <span>·</span>
                            <span title="自动同意权限请求，提问发到飞书等待人工回复">飞书决策</span>
                          </>
                        ) : task.autoApprove ? (
                          <>
                            <span>·</span>
                            <span title="自动同意权限请求并自动回答提问">无人值守</span>
                          </>
                        ) : null}
                        {task.trigger && (
                          <>
                            <span>·</span>
                            <span title={task.trigger.kind === 'file'
                                ? task.trigger.path
                                : task.trigger.kind === 'event'
                                  ? task.trigger.type
                                  : task.projectPath}>
                              触发：{task.trigger.kind === 'git'
                                ? 'Git 新提交'
                                : task.trigger.kind === 'event'
                                  ? `事件 ${task.trigger.type}`
                                  : `文件 ${projectName(task.trigger.path)}`}
                            </span>
                          </>
                        )}
                        {task.pausedUntil && task.pausedUntil > Date.now() && (
                          <span className="scheduled-retry">
                            · 已暂停至 {formatTime(task.pausedUntil)}
                          </span>
                        )}
                        {Boolean(task.skippedTriggerCount) && (
                          <span className="scheduled-retry">
                            · 跳过 {task.skippedTriggerCount} 次触发
                          </span>
                        )}
                        {task.pendingAsk && (
                          <span className="scheduled-retry">
                            · 等待回答：{task.pendingAsk.title}
                          </span>
                        )}
                      </div>
                      <div className="scheduled-meta">
                        <span className={`scheduled-status ${task.lastRun?.status ?? 'idle'}`}>
                          上次：{statusLabel(task.lastRun)}
                        </span>
                        {task.lastRun?.endedAt && (
                          <span>· {formatTime(task.lastRun.endedAt)}</span>
                        )}
                        {task.retry && (
                          <span className="scheduled-retry" title={task.retry.reason}>
                            · {task.retry.limit
                              ? `额度恢复后继续：${formatTime(task.retry.at)}`
                              : `第 ${task.retry.attempt} 次重试：${formatTime(task.retry.at)}`}
                            {task.retry.sessionId ? '（续接原会话）' : ''}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="scheduled-actions">
                      {task.pausedUntil && task.pausedUntil > Date.now() ? (
                        <button className="icon-button" title="恢复定时运行" aria-label="恢复定时运行" onClick={() => void resumeTask(task)}>
                          <Power size={14} />
                        </button>
                      ) : (
                        <button className="icon-button" title="暂停定时运行 1 小时（仍可立即运行）" aria-label="暂停定时运行 1 小时" onClick={() => void pauseTask(task)}>
                          <Pause size={14} />
                        </button>
                      )}
                      {Boolean(task.skippedTriggerCount) && (
                        <button className="icon-button" title={`补跑暂停期间跳过的 ${task.skippedTriggerCount} 次触发`} aria-label="补跑跳过的触发" onClick={() => void replayTask(task)}>
                          <RotateCcw size={14} />
                        </button>
                      )}
                      {task.retry && !task.running && (
                        <button className="icon-button" title="立即重试（清除排队重试并续接原会话）" aria-label="立即重试" onClick={() => void retryTask(task)}>
                          <RefreshCw size={14} />
                        </button>
                      )}
                      {task.running ? (
                        <button className="icon-button danger" title="停止运行" aria-label="停止运行" onClick={() => void cancelRun(task)}>
                          <Square size={13} />
                        </button>
                      ) : (
                        <button className="icon-button" disabled={Boolean(task.pendingAsk)} title={task.pendingAsk ? '请先在待处理中回答' : '立即运行一次（不影响定时）'} aria-label="立即运行一次" onClick={() => void runNow(task)}>
                          <Play size={14} />
                        </button>
                      )}
                      <button className="icon-button" title="编辑" disabled={task.running} onClick={() => startEdit(task)}><Pencil size={14} /></button>
                      <button className="icon-button" title="运行日志" onClick={() => void openLogs(task)}><FileText size={14} /></button>
                      <button className="icon-button danger" title={task.running ? '删除（会先停止当前运行）' : '删除'} onClick={() => setConfirmDelete(task)}><Trash2 size={14} /></button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {mode === 'edit' && (
            <div className="scheduled-form">
              {error && <div className="scheduled-error">{error}</div>}
              <label className="settings-field">
                <span>任务名称</span>
                <input value={form.name} maxLength={100} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="例如：每日代码风险检查" />
              </label>
              <label className="settings-field">
                <span>项目目录</span>
                {form.type === 'claude' && form.sessionMode === 'existing' ? (
                  <select
                    value={form.projectPath}
                    onChange={(event) => setForm({
                      ...form,
                      projectPath: event.target.value,
                      resumeSessionId: ''
                    })}
                  >
                    <option value="">选择项目…</option>
                    {projects.map((project) => (
                      <option key={project.key} value={project.path}>
                        {project.name} — {project.path}
                      </option>
                    ))}
                    {form.projectPath && !projects.some((project) => samePath(project.path, form.projectPath)) && (
                      <option value={form.projectPath}>{form.projectPath}</option>
                    )}
                  </select>
                ) : (
                  <div className="scheduled-path-row">
                    <input value={form.projectPath} onChange={(event) => setForm({ ...form, projectPath: event.target.value })} placeholder="项目文件夹路径" />
                    <button className="btn" onClick={() => void window.api.pickFolder().then((result) => {
                      if (result.ok && result.path) setForm((current) => ({ ...current, projectPath: result.path! }))
                    })}>选择文件夹</button>
                  </div>
                )}
              </label>
              <label className="settings-field">
                <span>任务类型</span>
                <select value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value as 'claude' | 'command' })}>
                  <option value="claude">Claude 提示词</option>
                  <option value="command">命令 / 脚本</option>
                </select>
              </label>

              {form.type === 'claude' ? (
                <>
                  <label className="settings-field">
                    <span>提示词</span>
                    <textarea value={form.prompt} maxLength={10000} rows={4} placeholder="例如：检查最近提交的代码，列出潜在风险" onChange={(event) => setForm({ ...form, prompt: event.target.value })} />
                  </label>
                  <div className="scheduled-form-grid">
                    <label className="settings-field">
                      <span>权限模式</span>
                      <select value={form.permissionMode} onChange={(event) => setForm({ ...form, permissionMode: event.target.value as TerminalPermissionMode })}>
                        {PERMISSION_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                      </select>
                    </label>
                    <label className="settings-field">
                      <span>会话</span>
                      <select
                        value={form.sessionMode}
                        onChange={(event) => {
                          const sessionMode = event.target.value as FormState['sessionMode']
                          setForm({
                            ...form,
                            sessionMode,
                            resumeSessionId: sessionMode === 'existing' ? form.resumeSessionId : ''
                          })
                        }}
                      >
                        <option value="new">每次新建会话</option>
                        <option value="resume">复用专用会话</option>
                        <option value="existing">选择已有会话</option>
                      </select>
                    </label>
                    <label className="settings-field">
                      <span>模型（可选）</span>
                      <input value={form.model} maxLength={200} onChange={(event) => setForm({ ...form, model: event.target.value })} placeholder="默认模型" />
                    </label>
                    <label className="settings-field">
                      <span>预算上限 USD（可选）</span>
                      <input value={form.maxBudgetUsd} inputMode="decimal" onChange={(event) => setForm({ ...form, maxBudgetUsd: event.target.value })} placeholder="例如 1.5" />
                    </label>
                  </div>
                  <div className="scheduled-form-grid">
                    <label className="settings-field">
                      <span>飞书标签（可选）</span>
                      <input value={form.feishuTag} maxLength={40} onChange={(event) => setForm({ ...form, feishuTag: event.target.value })} placeholder="例如：生产巡检" />
                    </label>
                    <label className="settings-field">
                      <span>飞书卡片颜色</span>
                      <select value={form.feishuColor} onChange={(event) => setForm({ ...form, feishuColor: event.target.value })}>
                        <option value="">默认（蓝色）</option>
                        {FEISHU_CARD_COLORS.map((color) => (
                          <option key={color} value={color}>{FEISHU_COLOR_LABELS[color]}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <p className="dialog-hint">
                    标签显示在飞书问题卡片标题前（如【生产巡检】…），颜色用于卡片头部；仅影响发往飞书的决策卡片。
                  </p>
                  {form.permissionMode === 'bypassPermissions' && (
                    <p className="dialog-hint" style={{ color: 'var(--danger)' }}>
                      bypassPermissions 会跳过所有权限检查，仅建议在隔离环境使用；公司策略可能禁用。
                    </p>
                  )}
                  <div className="settings-field">
                    <span>决策模式</span>
                    <label className="settings-check">
                      <input
                        type="radio"
                        name="decisionMode"
                        checked={decisionMode === 'default'}
                        onChange={() => changeDecisionMode('default')}
                      />
                      <span>
                        <strong>默认</strong>
                        <small>不自动同意权限，提问留在应用内待处理。</small>
                      </span>
                    </label>
                    <label className="settings-check">
                      <input
                        type="radio"
                        name="decisionMode"
                        checked={decisionMode === 'unattended'}
                        onChange={() => changeDecisionMode('unattended')}
                      />
                      <span>
                        <strong>无人值守</strong>
                        <small>自动同意权限请求，并自动回答提问（连续自动回答上限 1–20，默认 3）。</small>
                      </span>
                    </label>
                    <label className="settings-check">
                      <input
                        type="radio"
                        name="decisionMode"
                        checked={decisionMode === 'feishu'}
                        onChange={() => changeDecisionMode('feishu')}
                      />
                      <span>
                        <strong>飞书决策</strong>
                        <small>自动同意权限请求，提问发到飞书等待你的回复（不自动回答）。</small>
                      </span>
                    </label>
                  </div>
                  {decisionMode === 'feishu' && (
                    <>
                      <p className="dialog-hint">
                        飞书决策：提问会发到飞书等待你回复；请确认已在「设置 → 飞书决策」启用并连接飞书，未连接或未绑定时提问会留在应用内待处理。
                      </p>
                      <p className="dialog-hint">{feishuConnectionHint()}</p>
                    </>
                  )}
                  {decisionMode !== 'default' && (
                    <p className="dialog-hint">
                      开启后该任务运行期间的所有工具操作都会自动放行，请只在可信项目中使用。
                    </p>
                  )}
                  {decisionMode === 'unattended' && (
                    <label className="settings-field">
                      <span>连续自动回答上限</span>
                      <input
                        value={form.autoAnswerLimit}
                        inputMode="numeric"
                        onChange={(event) => setForm({ ...form, autoAnswerLimit: event.target.value })}
                        placeholder="1–20"
                      />
                    </label>
                  )}
                  {form.sessionMode === 'existing' && (
                    <label className="settings-field">
                      <span>追加到会话</span>
                      <select
                        value={form.resumeSessionId}
                        onChange={(event) => {
                          const session = snapshot?.sessions.find((item) => item.id === event.target.value)
                          setForm({
                            ...form,
                            resumeSessionId: event.target.value,
                            ...(session ? { projectPath: session.projectPath } : {})
                          })
                        }}
                      >
                        <option value="">选择会话…</option>
                        {projectSessions.map((session) => (
                          <option key={session.id} value={session.id}>
                            {session.title || session.id.slice(0, 8)} · {formatTime(session.updatedAt)}
                          </option>
                        ))}
                        {form.resumeSessionId && !projectSessions.some((session) => session.id === form.resumeSessionId) && (
                          <option value={form.resumeSessionId}>
                            {sessionTitle(form.resumeSessionId) ?? form.resumeSessionId}（不在当前项目列表）
                          </option>
                        )}
                      </select>
                    </label>
                  )}
                  <p className="dialog-hint">
                    {form.sessionMode === 'new'
                      ? '每次运行都会在项目中生成一个全新会话。'
                      : form.sessionMode === 'resume'
                        ? '首次运行会创建一个专用会话，之后追加到该会话；它会出现在项目会话列表中。'
                        : '每次运行都会把提示词追加到所选会话，并更新原会话记录。'}
                    定时任务以非交互模式运行，默认只读/计划模式；需要写文件时请显式选择对应权限，并确认风险。
                  </p>
                  {form.sessionMode === 'existing' && terminals.some((tab) => tab.sessionId === form.resumeSessionId) && (
                    <p className="dialog-hint">
                      注意：该会话已在终端中打开。为避免同一会话被两个 Claude 进程同时写入，定时任务会拒绝运行；请先关闭该对话标签。
                    </p>
                  )}
                </>
              ) : (
                <>
                  <label className="settings-field">
                    <span>命令</span>
                    <textarea value={form.command} maxLength={4000} rows={3} placeholder="例如：npm test" onChange={(event) => setForm({ ...form, command: event.target.value })} />
                  </label>
                  <p className="dialog-hint">命令将以当前用户权限在项目目录中执行。</p>
                </>
              )}

              <div className="scheduled-form-grid">
                <label className="settings-field">
                  <span>调度方式</span>
                  <select value={form.scheduleKind} onChange={(event) => setForm({ ...form, scheduleKind: event.target.value as FormState['scheduleKind'] })}>
                    <option value="once">仅一次</option>
                    <option value="daily">每天</option>
                    <option value="weekly">每周</option>
                    <option value="interval">间隔</option>
                  </select>
                </label>
                {form.scheduleKind === 'once' && (
                  <label className="settings-field">
                    <span>执行时间</span>
                    <input type="datetime-local" value={form.onceAt} onChange={(event) => setForm({ ...form, onceAt: event.target.value })} />
                  </label>
                )}
                {form.scheduleKind === 'daily' && (
                  <label className="settings-field">
                    <span>时间</span>
                    <input type="time" value={form.time} onChange={(event) => setForm({ ...form, time: event.target.value })} />
                  </label>
                )}
                {form.scheduleKind === 'interval' && (
                  <label className="settings-field">
                    <span>间隔分钟</span>
                    <input value={form.intervalMinutes} inputMode="numeric" onChange={(event) => setForm({ ...form, intervalMinutes: event.target.value })} />
                  </label>
                )}
              </div>

              {form.scheduleKind === 'weekly' && (
                <div className="scheduled-weekdays">
                  {WEEKDAY_LABELS.map((label, day) => (
                    <label key={label}>
                      <input
                        type="checkbox"
                        checked={form.weekdays.includes(day)}
                        onChange={(event) => setForm((current) => ({
                          ...current,
                          weekdays: event.target.checked
                            ? [...new Set([...current.weekdays, day])].sort()
                            : current.weekdays.filter((item) => item !== day)
                        }))}
                      />
                      周{label}
                    </label>
                  ))}
                  <input type="time" value={form.time} onChange={(event) => setForm({ ...form, time: event.target.value })} />
                </div>
              )}

              <div className="scheduled-form-grid">
                <label className="settings-field">
                  <span>单轮超时（分钟）</span>
                  <input value={form.timeoutMinutes} inputMode="numeric" onChange={(event) => setForm({ ...form, timeoutMinutes: event.target.value })} placeholder="5–180" />
                </label>
                <label className="settings-field">
                  <span>重试间隔（分钟）</span>
                  <input value={form.retryMinutes} inputMode="numeric" onChange={(event) => setForm({ ...form, retryMinutes: event.target.value })} placeholder="1–60" />
                </label>
                <label className="settings-field">
                  <span>最多重试次数</span>
                  <input value={form.maxRetries} inputMode="numeric" onChange={(event) => setForm({ ...form, maxRetries: event.target.value })} placeholder="0–10" />
                </label>
              </div>
              <p className="dialog-hint">
                超时或失败后按间隔自动重试；重试会续接原会话，次数用完后回到正常定时。
              </p>

              <div className="scheduled-form-grid">
                <label className="settings-field">
                  <span>附加触发</span>
                  <select
                    value={form.triggerKind}
                    onChange={(event) => setForm({
                      ...form,
                      triggerKind: event.target.value as FormState['triggerKind']
                    })}
                  >
                    <option value="none">不启用（仅按时间）</option>
                    <option value="file">文件或文件夹变更</option>
                    <option value="git">Git 新提交</option>
                    <option value="event">外部事件（本地 HTTP）</option>
                  </select>
                </label>
                {form.triggerKind === 'file' && (
                  <label className="settings-field">
                    <span>监视路径</span>
                    <div className="scheduled-path-row">
                      <input
                        value={form.triggerPath}
                        onChange={(event) => setForm({ ...form, triggerPath: event.target.value })}
                        placeholder="文件或文件夹路径"
                      />
                      <button className="btn" onClick={() => void window.api.pickFolder().then((result) => {
                        if (result.ok && result.path) {
                          setForm((current) => ({ ...current, triggerPath: result.path! }))
                        }
                      })}>选择文件夹</button>
                    </div>
                  </label>
                )}
                {form.triggerKind === 'event' && (
                  <label className="settings-field">
                    <span>事件类型</span>
                    <input
                      value={form.triggerEventType}
                      onChange={(event) => setForm({ ...form, triggerEventType: event.target.value })}
                      placeholder="例如 github.issues.opened 或 github.*"
                    />
                  </label>
                )}
              </div>
              {form.triggerKind !== 'none' && (
                <p className="dialog-hint">
                  {form.triggerKind === 'git'
                    ? '监视项目目录的 Git HEAD，每次新提交触发一次。'
                    : form.triggerKind === 'event'
                      ? '通过本地 HTTP 的 POST /v1/events 提交事件；支持精确类型和 prefix.*。事件正文写入本地资料文件，不拼进提示词。'
                      : '监视该文件或文件夹的变更，连续事件会合并。'}
                  触发运行沿用当前任务配置，不改变定时计划；同一任务 5 分钟内最多触发一次。暂停期间被跳过的触发可在任务列表补跑。
                </p>
              )}

              <label className="settings-check">
                <input type="checkbox" checked={form.enabled} onChange={(event) => setForm({ ...form, enabled: event.target.checked })} />
                <span><strong>启用任务</strong><small>保存后按调度自动运行。</small></span>
              </label>

              <div className="dialog-actions">
                <button className="btn" onClick={() => { setMode('list'); setError('') }}>取消</button>
                <button className="btn primary" disabled={saving} onClick={() => void save()}>{saving ? '保存中…' : '保存'}</button>
              </div>
            </div>
          )}

          {mode === 'logs' && (
            <div className="scheduled-logs">
              <div className="scheduled-log-list">
                {activeRun && (
                  <button className="scheduled-log-run" onClick={() => logsTask && void showActiveRun(logsTask)}>
                    <span className="scheduled-status running">运行中</span>
                    <span>{formatTime(activeRun.startedAt)}</span>
                    <span>{Math.max(0, Math.round((Date.now() - activeRun.startedAt) / 1000))}s</span>
                  </button>
                )}
                {runs.length === 0 && !activeRun && <div className="list-empty">还没有运行记录</div>}
                {runs.map((run) => (
                  <button key={run.id} className="scheduled-log-run" onClick={() => logsTask && void showRun(logsTask, run)}>
                    <span className={`scheduled-status ${run.status}`}>{statusLabel(run)}</span>
                    <span>{formatTime(run.startedAt)}</span>
                    {run.attempt && run.attempt > 1 && <span>第 {run.attempt} 次</span>}
                    <span>{Math.round((run.endedAt - run.startedAt) / 1000)}s</span>
                  </button>
                ))}
              </div>
              <pre className="scheduled-log-content">{logLoading ? '读取中…' : logContent || '暂无日志'}</pre>
              <div className="dialog-actions">
                <button className="btn" onClick={() => setMode('list')}>返回</button>
              </div>
            </div>
          )}

          {mode === 'usage' && (
            <div className="scheduled-logs usage-view">
              <div className="usage-cards">
                <UsageCard title="今天" totals={usage?.today} />
                <UsageCard title="近 7 天" totals={usage?.week} />
              </div>
              {usageLoading && <div className="list-empty">读取中…</div>}
              <div className="usage-list">
                {!usageLoading && (usage?.tasks.length ?? 0) === 0 && (
                  <div className="list-empty">近 7 天还没有定时任务用量</div>
                )}
                {(usage?.tasks ?? []).map((task) => (
                  <div className="usage-row" key={task.taskId}>
                    <div className="usage-row-title">
                      <strong>{task.taskName}</strong>
                      <span>{projectName(task.projectPath)}</span>
                    </div>
                    <div className="usage-row-meta">
                      <span>{task.totals.runs} 次</span>
                      <span>
                        {formatCompactTokens(task.totals.inputTokens + task.totals.outputTokens)} tokens
                      </span>
                      <span>{formatUsageCost(task.totals.costUSD) ?? '未定价'}</span>
                    </div>
                  </div>
                ))}
              </div>
              <p className="dialog-hint">
                统计来自定时任务的 stream-json 结果（每个任务保留最近 20 次运行），命令任务不计入。今天缺少用量的运行{' '}
                {usage?.today.missingUsageRuns ?? 0} 次，近 7 天{' '}
                {usage?.week.missingUsageRuns ?? 0} 次。
              </p>
              <div className="dialog-actions">
                <button className="btn" onClick={() => void loadUsage()}>刷新</button>
                <button className="btn" onClick={() => setMode('list')}>返回</button>
              </div>
            </div>
          )}
        </div>
      </div>
      {confirmDelete && (
        <ConfirmDialog
          title="删除定时任务"
          confirmLabel="删除"
          danger
          message={<p>将删除「{confirmDelete.name}」及其运行日志，不会删除 Claude 会话或项目文件。{confirmDelete.running ? ' 当前正在运行的任务会先被停止。' : ''}</p>}
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => void remove(confirmDelete)}
        />
      )}
    </>
  )
}
