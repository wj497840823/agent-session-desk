import { useEffect, useRef, useState } from 'react'
import {
  Bot,
  FileText,
  Globe,
  Palette,
  Plug,
  SlidersHorizontal,
  Terminal,
  X
} from 'lucide-react'
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type AppTheme,
  type ClaudeMdFileInfo,
  type ClaudeMdTemplate,
  type FeishuQrInfo,
  type FeishuStatus,
  type HermesPathInfo,
  type LocalApiInfo,
  type SessionClickAction,
  type TerminalPermissionMode
} from '@shared/types'
import { mergeClaudeMd } from '@shared/claudeMd'
import { formatClaudeEnvText, parseClaudeEnvText } from '@shared/env'
import { loadSnapshot } from '../lib/actions'
import { useStore } from '../store'
import { useDialog } from '../lib/useDialog'
import ConfirmDialog from './ConfirmDialog'
import QRCode from 'qrcode'

const THEME_OPTIONS: Array<{ value: AppTheme; label: string }> = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' }
]

const PERMISSION_OPTIONS: Array<{
  value: TerminalPermissionMode
  label: string
}> = [
  { value: 'follow', label: '跟随引擎设置（Claude/Hermes 各自默认）' },
  { value: 'manual', label: 'manual — 逐次询问' },
  { value: 'auto', label: 'auto — 自动判断' },
  { value: 'acceptEdits', label: 'acceptEdits — 自动接受编辑' },
  { value: 'plan', label: 'plan — 计划模式' },
  { value: 'dontAsk', label: 'dontAsk — 不询问' },
  { value: 'bypassPermissions', label: 'bypassPermissions — 跳过全部权限检查（危险）' }
]

const SESSION_CLICK_OPTIONS: Array<{
  value: SessionClickAction
  label: string
}> = [
  { value: 'continue', label: '直接继续对话' },
  { value: 'record', label: '先查看会话记录' }
]

const SETTINGS_TABS = [
  {
    id: 'general' as const,
    label: '通用',
    icon: SlidersHorizontal,
    title: '通用',
    description: '窗口行为、系统通知、离开模式与会话交互'
  },
  {
    id: 'appearance' as const,
    label: '外观',
    icon: Palette,
    title: '外观',
    description: '界面主题与全局背景图'
  },
  {
    id: 'terminal' as const,
    label: '终端',
    icon: Terminal,
    title: '终端',
    description: '终端显示、剪贴板与默认权限模式'
  },
  {
    id: 'integrations' as const,
    label: '集成',
    icon: Plug,
    title: '集成',
    description: '飞书决策与本地 HTTP 接口'
  },
  {
    id: 'claude' as const,
    label: 'Claude',
    icon: FileText,
    title: 'Claude',
    description: '启动环境变量、数据目录与全局规则'
  }
]

type SettingsTabId = (typeof SETTINGS_TABS)[number]['id']

interface ClaudeMdApplyPlan {
  needsConfirm: boolean
  content: string
  added: number
  skipped: number
  noop: boolean
}

function planClaudeMdApply(
  current: ClaudeMdFileInfo,
  template: ClaudeMdTemplate,
  mode: 'replace' | 'merge'
): ClaudeMdApplyPlan {
  if (mode === 'replace') {
    return {
      needsConfirm: current.exists && current.content.trim().length > 0,
      content: template.content,
      added: 0,
      skipped: 0,
      noop: false
    }
  }
  const merged = mergeClaudeMd(current.content, template.content)
  return {
    needsConfirm: false,
    content: merged.content,
    added: merged.added.length,
    skipped: merged.skipped.length,
    noop: current.content.trim().length > 0 && merged.added.length === 0
  }
}

export default function SettingsDialog(): React.JSX.Element | null {
  const open = useStore((state) => state.settingsOpen)
  const snapshot = useStore((state) => state.snapshot)
  const setSettingsOpen = useStore((state) => state.setSettingsOpen)
  const showToast = useStore((state) => state.showToast)
  const [draft, setDraft] = useState<AppSettings>(DEFAULT_APP_SETTINGS)
  const [activeTab, setActiveTab] = useState<SettingsTabId>('general')
  const [claudeEnvText, setClaudeEnvText] = useState('')
  const [saving, setSaving] = useState(false)
  const [localApi, setLocalApi] = useState<LocalApiInfo | null>(null)
  const [feishuStatus, setFeishuStatus] = useState<FeishuStatus | null>(null)
  const [feishuLoading, setFeishuLoading] = useState(true)
  const [feishuEnabled, setFeishuEnabled] = useState(false)
  const [feishuAppId, setFeishuAppId] = useState('')
  const [feishuSecret, setFeishuSecret] = useState('')
  const [feishuBusy, setFeishuBusy] = useState(false)
  const [feishuMessage, setFeishuMessage] = useState('')
  const [feishuQr, setFeishuQr] = useState<FeishuQrInfo | null>(null)
  const [feishuQrImage, setFeishuQrImage] = useState('')
  const [hermesPathInfo, setHermesPathInfo] = useState<HermesPathInfo | null>(null)
  const refreshing = useStore((state) => state.refreshing)
  const dialogRef = useDialog(open, () => closeSettings())
  const openClaudeMdEditor = useStore((state) => state.openClaudeMdEditor)
  const setTemplateManagerOpen = useStore((state) => state.setTemplateManagerOpen)
  const templateManagerOpen = useStore((state) => state.templateManagerOpen)
  const claudeMdEditor = useStore((state) => state.claudeMdEditor)
  const [claudeMd, setClaudeMd] = useState<ClaudeMdFileInfo | null>(null)
  const [claudeMdTemplates, setClaudeMdTemplates] = useState<ClaudeMdTemplate[]>([])
  const [claudeMdTemplateId, setClaudeMdTemplateId] = useState('')
  const [claudeMdMode, setClaudeMdMode] = useState<'replace' | 'merge'>('replace')
  const [claudeMdBusy, setClaudeMdBusy] = useState(false)
  const [claudeMdTemplatesLoading, setClaudeMdTemplatesLoading] = useState(false)
  const [claudeMdLoading, setClaudeMdLoading] = useState(false)
  const [claudeMdError, setClaudeMdError] = useState('')
  const [claudeMdTemplateError, setClaudeMdTemplateError] = useState('')
  const [claudeMdStatus, setClaudeMdStatus] = useState('')
  const [claudeMdReload, setClaudeMdReload] = useState(0)
  const [confirmApply, setConfirmApply] = useState<{
    template: ClaudeMdTemplate
    mode: 'replace' | 'merge'
  } | null>(null)
  const claudeMdManagerWasOpen = useRef(false)
  const claudeMdEditorWasOpen = useRef(false)
  const claudeMdLoadId = useRef(0)
  const claudeMdTemplateLoadId = useRef(0)

  useEffect(() => {
    if (!open) return
    const settings = useStore.getState().snapshot?.settings ?? DEFAULT_APP_SETTINGS
    setDraft(settings)
    setClaudeEnvText(formatClaudeEnvText(settings.claudeEnv))
    setHermesPathInfo(null)
  }, [open])

  // Hermes 数据目录输入时（含选择目录）延迟校验 state.db 是否真的存在
  useEffect(() => {
    if (!open) return undefined
    let cancelled = false
    const timer = window.setTimeout(() => {
      void window.api.getHermesPathInfo(draft.hermesHome)
        .then((info) => {
          if (!cancelled) setHermesPathInfo(info)
        })
        .catch(() => {
          if (!cancelled) setHermesPathInfo(null)
        })
    }, 250)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, draft.hermesHome])

  useEffect(() => {
    if (!open) return undefined
    const fileId = ++claudeMdLoadId.current
    const templateId = ++claudeMdTemplateLoadId.current
    let cancelled = false
    setClaudeMdLoading(true)
    setClaudeMdTemplatesLoading(true)
    setClaudeMdTemplates([])
    setClaudeMd(null)
    setClaudeMdError('')
    setClaudeMdTemplateError('')
    setClaudeMdStatus('')
    setConfirmApply(null)

    void window.api.readClaudeMd('global')
      .then((info) => {
        if (!cancelled && claudeMdLoadId.current === fileId) setClaudeMd(info)
      })
      .catch((error: unknown) => {
        if (!cancelled && claudeMdLoadId.current === fileId) {
          setClaudeMdError(error instanceof Error ? error.message : String(error))
        }
      })
      .finally(() => {
        if (!cancelled && claudeMdLoadId.current === fileId) setClaudeMdLoading(false)
      })

    void window.api.listClaudeMdTemplates()
      .then((list) => {
        if (cancelled || claudeMdTemplateLoadId.current !== templateId) return
        const globals = list.filter((template) => template.scope === 'global')
        setClaudeMdTemplates(globals)
        setClaudeMdTemplateId((current) =>
          current && globals.some((template) => template.id === current)
            ? current
            : globals[0]?.id ?? ''
        )
        setClaudeMdTemplateError('')
      })
      .catch((error: unknown) => {
        if (!cancelled && claudeMdTemplateLoadId.current === templateId) {
          setClaudeMdTemplateError(error instanceof Error ? error.message : String(error))
        }
      })
      .finally(() => {
        if (!cancelled && claudeMdTemplateLoadId.current === templateId) {
          setClaudeMdTemplatesLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [open, claudeMdReload])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void window.api.getLocalApiInfo().then((info) => {
      if (!cancelled) setLocalApi(info)
    }).catch(() => {
      if (!cancelled) setLocalApi(null)
    })
    return () => { cancelled = true }
  }, [open, snapshot?.settings.localApiEnabled])

  useEffect(() => {
    if (!open) {
      setFeishuLoading(true)
      return undefined
    }
    let cancelled = false
    setFeishuLoading(true)
    setFeishuMessage('')
    setFeishuQr(null)
    setFeishuQrImage('')
    void window.api.getFeishuStatus().then((status) => {
      if (cancelled) return
      setFeishuStatus(status)
      setFeishuEnabled(status.enabled)
      setFeishuAppId(status.appId)
      setFeishuSecret('')
      setFeishuLoading(false)
    }).catch(() => {
      if (!cancelled) {
        setFeishuStatus(null)
        setFeishuLoading(false)
      }
    })
    const offStatus = window.api.onFeishuStatusChanged((status) => {
      if (!cancelled) setFeishuStatus(status)
    })
    const offQr = window.api.onFeishuQrChanged((info) => {
      if (cancelled) return
      setFeishuQr(info)
      if (info.state === 'success' || info.state === 'error') {
        setFeishuMessage(info.message ?? (info.state === 'success' ? '应用已创建并连接' : '创建飞书应用失败'))
      }
      if (info.state === 'success') {
        void window.api.getFeishuStatus().then((status) => {
          if (cancelled) return
          setFeishuStatus(status)
          setFeishuEnabled(status.enabled)
          setFeishuAppId(status.appId)
          setFeishuSecret('')
        }).catch(() => undefined)
      }
    })
    return () => {
      cancelled = true
      offStatus()
      offQr()
    }
  }, [open])

  useEffect(() => {
    const url = feishuQr?.state === 'waiting' ? feishuQr.url : ''
    if (!url) {
      setFeishuQrImage('')
      return undefined
    }
    let cancelled = false
    void QRCode.toDataURL(url, { width: 220, margin: 1 }).then((dataUrl) => {
      if (!cancelled) setFeishuQrImage(dataUrl)
    }).catch(() => {
      if (!cancelled) setFeishuQrImage('')
    })
    return () => { cancelled = true }
  }, [feishuQr?.state, feishuQr?.url])

  useEffect(() => {
    if (!open) return
    if (claudeMdManagerWasOpen.current && !templateManagerOpen) {
      const id = ++claudeMdTemplateLoadId.current
      setClaudeMdTemplatesLoading(true)
      void window.api.listClaudeMdTemplates()
        .then((list) => {
          if (claudeMdTemplateLoadId.current !== id) return
          const globals = list.filter((template) => template.scope === 'global')
          setClaudeMdTemplates(globals)
          setClaudeMdTemplateId((current) =>
            current && globals.some((template) => template.id === current)
              ? current
              : globals[0]?.id ?? ''
          )
          setClaudeMdTemplateError('')
        })
        .catch((error: unknown) => {
          if (claudeMdTemplateLoadId.current === id) {
            setClaudeMdTemplateError(error instanceof Error ? error.message : String(error))
          }
        })
        .finally(() => {
          if (claudeMdTemplateLoadId.current === id) {
            setClaudeMdTemplatesLoading(false)
          }
        })
    }
    claudeMdManagerWasOpen.current = templateManagerOpen
  }, [templateManagerOpen, open])

  useEffect(() => {
    if (claudeMdEditorWasOpen.current && !claudeMdEditor) {
      setClaudeMdReload((value) => value + 1)
    }
    claudeMdEditorWasOpen.current = Boolean(claudeMdEditor)
  }, [claudeMdEditor])

  if (!open) return null

  const update = <K extends keyof AppSettings>(
    key: K,
    value: AppSettings[K]
  ): void => {
    setDraft((current) => ({ ...current, [key]: value }))
  }

  const cancelFeishuQr = async (): Promise<void> => {
    if (feishuQr?.state === 'waiting') {
      try {
        await window.api.cancelFeishuRegister()
      } catch {
        // Ignore cancellation failures; the local panel still resets.
      }
    }
    setFeishuQr(null)
    setFeishuQrImage('')
    setFeishuMessage('')
  }

  const save = async (): Promise<void> => {
    setSaving(true)
    try {
      await window.api.updateSettings(draft)
      await cancelFeishuQr()
      setSettingsOpen(false)
      if (await loadSnapshot(true)) showToast({ kind: 'success', message: '设置已保存' })
    } catch (error) {
      showToast({
        kind: 'error',
        message: `保存设置失败：${
          error instanceof Error ? error.message : String(error)
        }`
      })
    } finally {
      setSaving(false)
    }
  }

  const saveFeishu = async (): Promise<void> => {
    if (feishuLoading) return
    setFeishuBusy(true)
    setFeishuMessage('')
    try {
      await cancelFeishuQr()
      const status = await window.api.updateFeishuConfig({
        enabled: feishuEnabled,
        appId: feishuAppId.trim(),
        ...(feishuSecret ? { appSecret: feishuSecret } : {})
      })
      setFeishuStatus(status)
      setFeishuSecret('')
      setFeishuMessage(
        !status.configured
          ? '已保存，请填写完整的 App ID 与 App Secret'
          : !status.enabled
            ? '已保存，飞书决策未启用'
            : status.connected
              ? '已保存并连接飞书'
              : status.connecting
                ? '已保存，正在连接飞书…'
                : status.lastError
                  ? `已保存，但连接失败：${status.lastError}`
                  : '已保存'
      )
    } catch (error) {
      setFeishuMessage(`保存失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setFeishuBusy(false)
    }
  }

  const sendFeishuTest = async (): Promise<void> => {
    setFeishuBusy(true)
    try {
      const result = await window.api.sendFeishuTest()
      setFeishuMessage(result.message ?? (result.ok ? '测试卡片已发送' : '发送失败'))
    } catch (error) {
      setFeishuMessage(`发送失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setFeishuBusy(false)
    }
  }

  const resetFeishuBinding = async (): Promise<void> => {
    setFeishuBusy(true)
    try {
      setFeishuStatus(await window.api.resetFeishuBinding())
      setFeishuMessage('已清除绑定，请用飞书给机器人发送一条私聊消息重新绑定')
    } catch (error) {
      setFeishuMessage(`重置失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setFeishuBusy(false)
    }
  }

  const startFeishuRegister = async (): Promise<void> => {
    setFeishuMessage('')
    setFeishuQr({ state: 'waiting', message: '正在生成授权链接…' })
    try {
      setFeishuQr(await window.api.startFeishuRegister())
    } catch (error) {
      setFeishuQr({ state: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }

  const cancelFeishuRegister = async (): Promise<void> => {
    try {
      setFeishuQr(await window.api.cancelFeishuRegister())
    } catch {
      setFeishuQr(null)
    }
  }

  const rescan = async (): Promise<void> => {
    try {
      if (await loadSnapshot(true)) showToast({ kind: 'success', message: '已重新扫描会话目录' })
    } catch (error) {
      showToast({
        kind: 'error',
        message: `重新扫描失败：${
          error instanceof Error ? error.message : String(error)
        }`
      })
    }
  }

  function closeSettings(): void {
    if (claudeMdBusy) return
    if (feishuQr?.state === 'waiting') {
      void window.api.cancelFeishuRegister().catch(() => undefined)
    }
    setSettingsOpen(false)
  }

  const selectedGlobalTemplate =
    claudeMdTemplates.find((template) => template.id === claudeMdTemplateId) ?? null

  const writeGlobalTemplate = async (
    template: ClaudeMdTemplate,
    mode: 'replace' | 'merge',
    confirmed = false
  ): Promise<void> => {
    if (claudeMdBusy) return
    setClaudeMdBusy(true)
    try {
      const current = await window.api.readClaudeMd('global')
      setClaudeMd(current)
      setClaudeMdError('')
      const plan = planClaudeMdApply(current, template, mode)
      if (plan.needsConfirm && !confirmed) {
        setConfirmApply({ template, mode })
        return
      }
      if (plan.noop) {
        setClaudeMdStatus('模板内容已全部存在，未做修改')
        return
      }

      const result = await window.api.writeClaudeMd({
        scope: 'global',
        content: plan.content
      })
      if (!result.ok) throw new Error(result.message ?? '保存失败')
      setClaudeMd({
        scope: 'global',
        path: result.path,
        exists: true,
        content: plan.content
      })
      setClaudeMdError('')
      setClaudeMdStatus(
        result.changed
          ? mode === 'merge'
            ? `已追加 ${plan.added} 个小节，跳过 ${plan.skipped} 个已存在小节`
            : `已应用「${template.name}」全文`
          : '文件内容没有变化'
      )
      if (result.changed) {
        showToast({
          kind: 'success',
          message: result.created
            ? `已创建：${result.path}`
            : `已保存：${result.path}${result.backupPath ? `；备份：${result.backupPath}` : ''}`
        })
      } else {
        showToast({ kind: 'success', message: result.message ?? '文件内容没有变化' })
      }
    } catch (error) {
      setClaudeMdStatus('')
      showToast({
        kind: 'error',
        message: `应用模板失败：${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setClaudeMdBusy(false)
    }
  }

  const applyGlobalTemplate = (): void => {
    if (
      !selectedGlobalTemplate ||
      claudeMdBusy ||
      claudeMdLoading ||
      Boolean(claudeMdError) ||
      claudeMdTemplatesLoading ||
      Boolean(claudeMdTemplateError)
    ) return
    void writeGlobalTemplate(selectedGlobalTemplate, claudeMdMode)
  }

  const currentTab = SETTINGS_TABS.find((tab) => tab.id === activeTab) ?? SETTINGS_TABS[0]
  const feishuBadgeText = feishuLoading
    ? '读取中…'
    : !feishuStatus
      ? '状态未知'
      : feishuStatus.connected
        ? '已连接'
        : feishuStatus.connecting
          ? '连接中…'
          : feishuStatus.lastError
            ? '连接异常'
            : feishuStatus.enabled
              ? '未连接'
              : '未启用'
  const feishuBadgeKind = feishuLoading
    ? 'neutral'
    : feishuStatus?.connected
      ? 'ok'
      : feishuStatus?.connecting
        ? 'warn'
        : feishuStatus?.lastError
          ? 'danger'
          : 'neutral'

  return (
    <>
      <div className="overlay settings-overlay" onMouseDown={() => closeSettings()}>
        <div
          className="dialog settings-dialog"
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label="设置"
          tabIndex={-1}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="settings-shell">
            <aside className="settings-sidebar">
              <div className="settings-sidebar-head">
                <strong>设置</strong>
                <small>Agent Session Desk</small>
              </div>
              <nav className="settings-nav" aria-label="设置分类">
                {SETTINGS_TABS.map((tab) => {
                  const Icon = tab.icon
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      className={`settings-nav-item ${activeTab === tab.id ? 'active' : ''}`}
                      aria-current={activeTab === tab.id ? 'page' : undefined}
                      onClick={() => setActiveTab(tab.id)}
                    >
                      <Icon size={15} aria-hidden />
                      <span>{tab.label}</span>
                    </button>
                  )
                })}
              </nav>
            </aside>

            <div className="settings-panel">
              <header className="settings-header">
                <div>
                  <h2>{currentTab.title}</h2>
                  <p>{currentTab.description}</p>
                </div>
                <button
                  type="button"
                  className="settings-close"
                  aria-label="关闭设置"
                  disabled={claudeMdBusy}
                  onClick={closeSettings}
                >
                  <X size={16} />
                </button>
              </header>

              <div className="settings-body">
                {activeTab === 'general' && (
                  <>
                    <section className="settings-card">
                      <div className="settings-card-head">
                        <h3>窗口与通知</h3>
                      </div>
                      <div className="settings-option-list">
                        <label className="settings-option">
                          <input
                            type="checkbox"
                            checked={draft.minimizeToTray}
                            onChange={(event) => update('minimizeToTray', event.target.checked)}
                          />
                          <span className="settings-option-text">
                            <strong>关闭窗口时隐藏到托盘</strong>
                            <small>
                              开启后，点窗口的 × 会隐藏到系统托盘，对话继续运行。最小化仍保留任务栏图标；需要从托盘菜单退出。
                            </small>
                          </span>
                        </label>
                        <label className="settings-option">
                          <input
                            type="checkbox"
                            checked={draft.desktopNotifications}
                            onChange={(event) => update('desktopNotifications', event.target.checked)}
                          />
                          <span className="settings-option-text">
                            <strong>对话需要你时发送系统通知</strong>
                            <small>
                              窗口不在前台时，Claude 完成回复或等待审批会发送 Windows 通知；点击通知可回到对应对话。
                            </small>
                          </span>
                        </label>
                      </div>
                    </section>

                    <section className="settings-card">
                      <div className="settings-card-head">
                        <h3>离开模式</h3>
                      </div>
                      <div className="settings-option-list">
                        <label className="settings-option">
                          <input
                            type="checkbox"
                            checked={draft.awayMode}
                            onChange={(event) => update('awayMode', event.target.checked)}
                          />
                          <span className="settings-option-text">
                            <strong>飞书接管交互审批</strong>
                            <small>
                              开启后，交互式会话的权限确认、完成通知与提问会发到已绑定的飞书；关闭时保持原有应用内提示。
                            </small>
                          </span>
                        </label>
                      </div>
                    </section>

                    <section className="settings-card">
                      <div className="settings-card-head">
                        <h3>侧栏</h3>
                      </div>
                      <div className="settings-option-list">
                        <label className="settings-option">
                          <input
                            type="checkbox"
                            checked={draft.loadActiveSessions}
                            onChange={(event) => update('loadActiveSessions', event.target.checked)}
                          />
                          <span className="settings-option-text">
                            <strong>显示活动会话列表</strong>
                            <small>
                              默认关闭。开启后左侧栏显示全部活动会话的扁平列表；项目树、收藏、定时任务不受此开关影响。
                            </small>
                          </span>
                        </label>
                      </div>
                    </section>

                    <section className="settings-card">
                      <div className="settings-card-head">
                        <h3>会话交互</h3>
                      </div>
                      <div className="settings-card-body">
                        <label className="settings-field">
                          <span>点击活动会话时</span>
                          <select
                            value={draft.sessionClickAction}
                            onChange={(event) =>
                              update('sessionClickAction', event.target.value as SessionClickAction)
                            }
                          >
                            {SESSION_CLICK_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    </section>
                  </>
                )}

                {activeTab === 'appearance' && (
                  <>
                    <section className="settings-card">
                      <div className="settings-card-head">
                        <h3>界面主题</h3>
                        <p>跟随系统会自动匹配 Windows 的浅色或深色模式。</p>
                      </div>
                      <div className="settings-card-body">
                        <label className="settings-field">
                          <span>主题</span>
                          <select
                            value={draft.theme}
                            onChange={(event) => update('theme', event.target.value as AppTheme)}
                          >
                            {THEME_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    </section>

                    <section className="settings-card">
                      <div className="settings-card-head">
                        <h3>全局背景图</h3>
                        <p>支持 PNG/JPG/WebP/GIF/AVIF，20MB 以内。保存设置后立即生效。</p>
                      </div>
                      <div className="settings-card-body">
                        <div className="settings-background-row">
                          <button
                            type="button"
                            className="btn"
                            onClick={() => {
                              window.api.pickBackground()
                                .then((result) => {
                                  if (!result) return
                                  update('backgroundImage', result.file)
                                  useStore.getState().setBackgroundUrl(result.dataUrl)
                                  void loadSnapshot(true)
                                })
                                .catch((error: unknown) => {
                                  showToast({
                                    kind: 'error',
                                    message: `设置背景图失败：${error instanceof Error ? error.message : String(error)}`
                                  })
                                })
                            }}
                          >
                            选择图片…
                          </button>
                          {draft.backgroundImage && (
                            <button
                              type="button"
                              className="btn"
                              onClick={() => {
                                update('backgroundImage', '')
                                window.api.clearBackground()
                                  .then(() => loadSnapshot(true))
                                  .catch(() => undefined)
                                useStore.getState().setBackgroundUrl(null)
                              }}
                            >
                              清除背景
                            </button>
                          )}
                        </div>
                        {draft.backgroundImage && (
                          <div className="settings-sliders">
                            <label className="settings-slider">
                              <span>虚化 {draft.backgroundBlur}px</span>
                              <input
                                type="range"
                                min={0}
                                max={24}
                                step={1}
                                value={draft.backgroundBlur}
                                onChange={(event) => update('backgroundBlur', Number(event.target.value))}
                              />
                            </label>
                            <label className="settings-slider">
                              <span>遮罩 {draft.backgroundDim}%</span>
                              <input
                                type="range"
                                min={0}
                                max={90}
                                step={5}
                                value={draft.backgroundDim}
                                onChange={(event) => update('backgroundDim', Number(event.target.value))}
                              />
                            </label>
                            <label className="settings-slider">
                              <span>终端不透明度 {draft.terminalOpacity}%</span>
                              <input
                                type="range"
                                min={50}
                                max={100}
                                step={5}
                                value={draft.terminalOpacity}
                                onChange={(event) => update('terminalOpacity', Number(event.target.value))}
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    </section>
                  </>
                )}

                {activeTab === 'terminal' && (
                  <>
                    <section className="settings-card">
                      <div className="settings-card-head">
                        <h3>剪贴板与鼠标</h3>
                      </div>
                      <div className="settings-option-list">
                        <label className="settings-option">
                          <input
                            type="checkbox"
                            checked={draft.terminalCopyOnSelect}
                            onChange={(event) => update('terminalCopyOnSelect', event.target.checked)}
                          />
                          <span className="settings-option-text">
                            <strong>选中终端文本时自动复制</strong>
                            <small>
                              用鼠标或键盘选中终端内容后自动写入剪贴板，不需要再按 Ctrl+Shift+C（macOS 为 Cmd+C）。
                            </small>
                          </span>
                        </label>
                        <label className="settings-option">
                          <input
                            type="checkbox"
                            checked={draft.terminalRightClickPaste}
                            onChange={(event) => update('terminalRightClickPaste', event.target.checked)}
                          />
                          <span className="settings-option-text">
                            <strong>在终端中右键粘贴</strong>
                            <small>
                              在终端空白处右键粘贴剪贴板内容；macOS 上双指点击或 Control+点击同样生效，右键文件路径时仍打开文件操作菜单。
                            </small>
                          </span>
                        </label>
                      </div>
                    </section>

                    <section className="settings-card">
                      <div className="settings-card-head">
                        <h3>显示与权限</h3>
                      </div>
                      <div className="settings-card-body">
                        <label className="settings-field">
                          <span>终端字号</span>
                          <select
                            value={draft.terminalFontSize}
                            onChange={(event) => update('terminalFontSize', Number(event.target.value))}
                          >
                            {[11, 12, 13, 14, 15, 16, 18, 20].map((size) => (
                              <option key={size} value={size}>
                                {size}px
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="settings-field">
                          <span>新建对话的默认权限模式</span>
                          <select
                            value={draft.defaultPermissionMode}
                            onChange={(event) =>
                              update('defaultPermissionMode', event.target.value as TerminalPermissionMode)
                            }
                          >
                            {PERMISSION_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        {draft.defaultPermissionMode === 'bypassPermissions' && (
                          <p className="settings-inline-warning">
                            bypassPermissions 会跳过所有权限检查，仅建议在隔离环境使用；公司策略可能禁用。
                          </p>
                        )}
                      </div>
                    </section>
                  </>
                )}

                {activeTab === 'integrations' && (
                  <>
                    <section className="settings-card">
                      <div className="settings-card-head settings-card-head-row">
                        <div className="settings-card-title-wrap">
                          <h3><Bot size={15} aria-hidden /> 飞书决策</h3>
                          <p>
                            控制飞书连接与消息通道（以及离开模式下交互会话的飞书接管）。定时任务只有在任务编辑里选择「飞书决策」模式时，提问才会发到飞书等待回复；选择「无人值守」的任务仍自动回答提问。
                          </p>
                        </div>
                        <span className={`settings-badge ${feishuBadgeKind}`}>{feishuBadgeText}</span>
                      </div>
                      <div className="settings-option-list">
                        <label className="settings-option">
                          <input
                            type="checkbox"
                            checked={feishuEnabled}
                            disabled={feishuLoading}
                            onChange={(event) => setFeishuEnabled(event.target.checked)}
                          />
                          <span className="settings-option-text">
                            <strong>启用飞书决策</strong>
                            <small>关闭后不会再向飞书发送任何消息，已发卡片保留在飞书中。</small>
                          </span>
                        </label>
                      </div>
                      <div className="settings-card-body settings-card-body-divided">
                        <div className="settings-form-grid">
                          <label className="settings-field">
                            <span>App ID</span>
                            <input
                              value={feishuAppId}
                              maxLength={100}
                              disabled={feishuLoading}
                              onChange={(event) => setFeishuAppId(event.target.value)}
                              placeholder="cli_…"
                            />
                          </label>
                          <label className="settings-field">
                            <span>App Secret</span>
                            <input
                              type="password"
                              value={feishuSecret}
                              maxLength={200}
                              disabled={feishuLoading}
                              onChange={(event) => setFeishuSecret(event.target.value)}
                              placeholder={feishuStatus?.hasSecret ? '已保存，留空保持不变' : '粘贴 App Secret'}
                            />
                          </label>
                        </div>
                        <div className="settings-actions">
                          <button
                            className="btn primary"
                            disabled={feishuLoading || feishuBusy}
                            onClick={() => void saveFeishu()}
                          >
                            {feishuBusy ? '处理中…' : '保存并连接'}
                          </button>
                          <button
                            className="btn"
                            disabled={feishuLoading || feishuBusy}
                            onClick={() => void startFeishuRegister()}
                          >
                            扫码创建应用
                          </button>
                        </div>
                        <div className="settings-status" role="status" aria-live="polite">
                          {feishuLoading
                            ? '读取中…'
                            : feishuStatus
                              ? `${feishuStatus.connected ? '已连接' : feishuStatus.connecting ? '连接中…' : '未连接'}${feishuStatus.ownerBound ? ` · 已绑定 ${feishuStatus.ownerOpenId?.slice(0, 10) ?? ''}…` : ' · 等待绑定'}${feishuStatus.lastError ? ` · ${feishuStatus.lastError}` : ''}`
                              : '读取飞书状态失败'}
                        </div>
                        {feishuMessage && <div className="settings-message">{feishuMessage}</div>}
                        <p className="dialog-hint settings-hint-flush">
                          需要飞书自建应用的机器人能力、消息与卡片权限，并以长连接接收事件和卡片回调；详细步骤见 docs/feishu-setup.md。
                        </p>
                        {feishuQr && (
                          <div className="feishu-qr-panel">
                            {feishuQr.state === 'waiting' && feishuQrImage && (
                              <img src={feishuQrImage} alt="飞书授权二维码" width={220} height={220} />
                            )}
                            {feishuQr.state === 'waiting' && feishuQr.url && (
                              <>
                                <div className="scheduled-path-row">
                                  <input readOnly value={feishuQr.url} />
                                  <button
                                    className="btn"
                                    disabled={feishuLoading}
                                    onClick={() => {
                                      void navigator.clipboard.writeText(feishuQr.url!)
                                        .then(() => showToast({ kind: 'success', message: '链接已复制' }))
                                        .catch(() => showToast({ kind: 'error', message: '复制失败' }))
                                    }}
                                  >
                                    复制链接
                                  </button>
                                  <button
                                    className="btn"
                                    disabled={feishuLoading}
                                    onClick={() => {
                                      void window.api.openFeishuUrl(feishuQr.url!)
                                        .then((result) => {
                                          if (!result.ok) {
                                            showToast({ kind: 'error', message: result.message ?? '打开链接失败' })
                                          }
                                        })
                                        .catch((error: unknown) => {
                                          showToast({
                                            kind: 'error',
                                            message: `打开链接失败：${error instanceof Error ? error.message : String(error)}`
                                          })
                                        })
                                    }}
                                  >
                                    在浏览器打开
                                  </button>
                                </div>
                                <small className="dialog-hint">
                                  用飞书扫码或打开链接确认，创建应用后会自动保存凭证并连接。
                                </small>
                              </>
                            )}
                            <small className="dialog-hint" role="status" aria-live="polite">
                              {feishuQr.message ?? ''}
                            </small>
                            {feishuQr.state === 'waiting' ? (
                              <button
                                className="btn"
                                disabled={feishuLoading}
                                onClick={() => void cancelFeishuRegister()}
                              >
                                取消
                              </button>
                            ) : (
                              <button className="btn" disabled={feishuLoading} onClick={() => setFeishuQr(null)}>
                                关闭
                              </button>
                            )}
                          </div>
                        )}
                        <div className="settings-actions">
                          <button
                            className="btn"
                            disabled={feishuLoading || feishuBusy || !feishuStatus?.enabled || !feishuStatus?.connected || !feishuStatus?.ownerBound}
                            onClick={() => void sendFeishuTest()}
                          >
                            发送测试卡片
                          </button>
                          <button
                            className="btn"
                            disabled={feishuLoading || feishuBusy || !feishuStatus?.ownerBound}
                            onClick={() => void resetFeishuBinding()}
                          >
                            重新绑定
                          </button>
                        </div>
                        {!feishuLoading && feishuStatus?.enabled && feishuStatus.configured && !feishuStatus.ownerBound && (
                          <div className="settings-notice">
                            等待绑定：请在飞书中给机器人发送任意一条私聊消息。
                          </div>
                        )}
                      </div>
                    </section>

                    <section className="settings-card">
                      <div className="settings-card-head settings-card-head-row">
                        <div className="settings-card-title-wrap">
                          <h3><Globe size={15} aria-hidden /> 本地 HTTP 接口</h3>
                          <p>
                            只监听 127.0.0.1，使用 Bearer Token。保存后可用于脚本查询状态、运行/暂停任务、回答审批与提问，以及提交外部事件。
                          </p>
                        </div>
                        <span className={`settings-badge ${localApi?.enabled ? 'ok' : 'neutral'}`}>
                          {draft.localApiEnabled ? (localApi?.enabled ? '运行中' : '保存后启动') : '已关闭'}
                        </span>
                      </div>
                      <div className="settings-option-list">
                        <label className="settings-option">
                          <input
                            type="checkbox"
                            checked={draft.localApiEnabled}
                            onChange={(event) => update('localApiEnabled', event.target.checked)}
                          />
                          <span className="settings-option-text">
                            <strong>启用本地 HTTP 接口</strong>
                            <small>仅本机可访问，不会暴露到局域网或公网。</small>
                          </span>
                        </label>
                      </div>
                      {draft.localApiEnabled && (
                        <div className="settings-card-body settings-card-body-divided">
                          <label className="settings-field">
                            <span>接口地址</span>
                            <input
                              readOnly
                              value={localApi?.url ?? (localApi?.enabled ? '启动失败，请重新保存设置' : '保存后启动')}
                            />
                          </label>
                          {localApi?.token && (
                            <label className="settings-field">
                              <span>Bearer Token</span>
                              <div className="scheduled-path-row">
                                <input readOnly value={localApi.token} />
                                <button
                                  className="btn"
                                  onClick={() => {
                                    void navigator.clipboard.writeText(localApi.token!)
                                      .then(() => showToast({ kind: 'success', message: 'Token 已复制' }))
                                      .catch(() => showToast({ kind: 'error', message: '复制失败' }))
                                  }}
                                >
                                  复制
                                </button>
                              </div>
                            </label>
                          )}
                          <p className="dialog-hint settings-hint-flush">
                            示例：curl -H "Authorization: Bearer &lt;token&gt;" {localApi?.url ?? 'http://127.0.0.1:端口'}/v1/status
                          </p>
                        </div>
                      )}
                    </section>
                  </>
                )}

                {activeTab === 'claude' && (
                  <>
                    <section className="settings-card">
                      <div className="settings-card-head">
                        <h3>Claude 启动环境变量</h3>
                        <p>每行一个 KEY=VALUE，仅对新启动的终端和定时任务生效；值以明文保存在本机配置中，请勿填写敏感令牌。</p>
                      </div>
                      <div className="settings-card-body">
                        <label className="settings-field">
                          <span>环境变量</span>
                          <textarea
                            value={claudeEnvText}
                            maxLength={8000}
                            rows={5}
                            placeholder={'CLAUDE_CODE_AUTO_MODE_SERVER=0\nCLAUDE_CODE_AUTO_MODE_MODEL=...'}
                            onChange={(event) => {
                              setClaudeEnvText(event.target.value)
                              update('claudeEnv', parseClaudeEnvText(event.target.value))
                            }}
                          />
                        </label>
                      </div>
                    </section>

                    <section className="settings-card">
                      <div className="settings-card-head">
                        <h3>Hermes 数据目录</h3>
                        <p>
                          每个用户的 Hermes 数据目录可能不同（如 ~/.hermes/profiles/&lt;名称&gt;）。留空使用默认
                          ~/.hermes；填写后既用于读取历史会话，也作为启动 Hermes 时的 HERMES_HOME。
                        </p>
                      </div>
                      <div className="settings-card-body">
                        <div className="settings-path-row">
                          <input
                            className="settings-path-input"
                            value={draft.hermesHome}
                            maxLength={1000}
                            placeholder="默认 ~/.hermes（可填目录或 state.db 完整路径）"
                            spellCheck={false}
                            onChange={(event) => update('hermesHome', event.target.value)}
                          />
                          <button
                            type="button"
                            className="btn"
                            disabled={saving}
                            onClick={() => {
                              void window.api.pickFolder().then((result) => {
                                if (result.ok && result.path) update('hermesHome', result.path)
                              })
                            }}
                          >
                            选择目录…
                          </button>
                        </div>
                        <small className="dialog-hint" role="status" aria-live="polite">
                          {hermesPathInfo
                            ? hermesPathInfo.exists
                              ? `已找到 ${hermesPathInfo.dbPath}`
                              : `未找到 ${hermesPathInfo.dbPath}，请检查路径`
                            : '正在检查 Hermes 数据目录…'}
                        </small>
                      </div>
                    </section>

                    <section className="settings-card">
                      <div className="settings-card-head">
                        <h3>Claude 数据目录</h3>
                        <p>活动会话从此目录读取；目录变化时点击「重新扫描」。</p>
                      </div>
                      <div className="settings-card-body">
                        <div className="settings-path">{snapshot?.dataRoot ?? '未知'}</div>
                        <div className="settings-actions">
                          <button
                            className="btn"
                            disabled={refreshing || saving}
                            onClick={() => void rescan()}
                          >
                            重新扫描
                          </button>
                        </div>
                      </div>
                    </section>

                    <section className="settings-card">
                      <div className="settings-card-head">
                        <h3>CLAUDE.md 全局规则</h3>
                        <p>应用到全局 CLAUDE.md；全量替换前会自动备份现有内容。</p>
                      </div>
                      <div className="settings-card-body">
                        <div className="settings-path">
                          {claudeMd?.path ?? (claudeMdLoading ? '读取中…' : '未知')}
                        </div>
                        <small className="dialog-hint settings-hint-flush" role="status" aria-live="polite">
                          {claudeMdError
                            ? <span className="dialog-warning">读取失败：{claudeMdError}</span>
                            : claudeMd?.exists
                              ? '已存在'
                              : '尚未创建，应用模板后将创建'}
                          {claudeMdStatus ? ` · ${claudeMdStatus}` : ''}
                        </small>
                        {claudeMdError && (
                          <div className="settings-actions">
                            <button
                              className="btn"
                              onClick={() => setClaudeMdReload((value) => value + 1)}
                            >
                              重试读取
                            </button>
                          </div>
                        )}

                        <label className="settings-field">
                          <span>模板</span>
                          <select
                            value={claudeMdTemplateId}
                            disabled={claudeMdBusy || claudeMdLoading || Boolean(claudeMdError) || claudeMdTemplatesLoading || Boolean(claudeMdTemplateError)}
                            onChange={(event) => setClaudeMdTemplateId(event.target.value)}
                          >
                            {claudeMdTemplates.length === 0 && <option value="">没有可用模板</option>}
                            {claudeMdTemplates.map((template) => (
                              <option key={template.id} value={template.id}>
                                {template.name}{template.builtin ? '（内置）' : ''}
                              </option>
                            ))}
                          </select>
                        </label>
                        {claudeMdTemplateError && (
                          <>
                            <small className="dialog-hint settings-hint-flush dialog-warning">
                              读取模板失败：{claudeMdTemplateError}
                            </small>
                            <div className="settings-actions">
                              <button
                                className="btn"
                                onClick={() => setClaudeMdReload((value) => value + 1)}
                              >
                                重试读取模板
                              </button>
                            </div>
                          </>
                        )}

                        <div className="claude-md-mode">
                          <label>
                            <input
                              type="radio"
                              name="claude-md-mode"
                              checked={claudeMdMode === 'replace'}
                              disabled={claudeMdBusy}
                              onChange={() => setClaudeMdMode('replace')}
                            />
                            全量替换
                          </label>
                          <label>
                            <input
                              type="radio"
                              name="claude-md-mode"
                              checked={claudeMdMode === 'merge'}
                              disabled={claudeMdBusy}
                              onChange={() => setClaudeMdMode('merge')}
                            />
                            增量添加
                          </label>
                        </div>

                        <div className="settings-actions">
                          <button
                            className="btn primary"
                            disabled={
                              !selectedGlobalTemplate ||
                              claudeMdBusy ||
                              claudeMdLoading ||
                              Boolean(claudeMdError) ||
                              claudeMdTemplatesLoading ||
                              Boolean(claudeMdTemplateError)
                            }
                            onClick={applyGlobalTemplate}
                          >
                            {claudeMdBusy ? '应用中…' : '应用到文件'}
                          </button>
                          <button
                            className="btn"
                            disabled={claudeMdBusy}
                            onClick={() => openClaudeMdEditor({ scope: 'global' })}
                          >
                            编辑全局 CLAUDE.md
                          </button>
                          <button
                            className="btn"
                            disabled={claudeMdBusy}
                            onClick={() => setTemplateManagerOpen(true, 'global')}
                          >
                            管理模板…
                          </button>
                        </div>
                      </div>
                    </section>
                  </>
                )}
              </div>

              <footer className="settings-footer">
                <span className="settings-footer-hint">修改在点击「保存」后生效</span>
                <div className="settings-footer-actions">
                  <button className="btn" disabled={saving || claudeMdBusy} onClick={closeSettings}>
                    取消
                  </button>
                  <button
                    className="btn primary"
                    disabled={saving || claudeMdBusy}
                    onClick={() => void save()}
                  >
                    {saving ? '保存中…' : '保存'}
                  </button>
                </div>
              </footer>
            </div>
          </div>
        </div>
      </div>

      {confirmApply && (
        <ConfirmDialog
          title="应用全局模板"
          confirmLabel="替换"
          message={
            <p>
              将用「{confirmApply.template.name}」全文替换现有的全局 CLAUDE.md，旧内容会自动备份。
            </p>
          }
          onCancel={() => setConfirmApply(null)}
          onConfirm={() => {
            const pending = confirmApply
            setConfirmApply(null)
            if (pending) void writeGlobalTemplate(pending.template, pending.mode, true)
          }}
        />
      )}
    </>
  )
}