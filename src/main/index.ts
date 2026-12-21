import {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
  shell
} from 'electron'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AppSettings, AttentionSummary, TerminalActivityEvent } from '@shared/types'
import { IPC } from '@shared/ipc'
import { ConfigStore } from './config'
import { registerIpc } from './ipc'
import { BackgroundService, registerBackgroundIpc } from './background'
import { AppServices } from './services'
import { TerminalService } from './terminal'
import { SystemMonitor } from './systemMonitor'
import { HookRelayService } from './hookRelay'
import { ApprovalBroker } from './approvalBroker'
import { ScheduledTaskService } from './scheduledTasks'
import { TriggerService } from './triggers'
import { LocalApiService, loadOrCreateApiToken } from './localApi'
import { buildInbox } from './inbox'
import { watchDataRoot } from './watcher'
import { externalWebUrl } from './validation'
import { FileService } from './files'
import { ClaudeMdService } from './claudeMd'
import { GitService } from './git'
import { FeishuService } from './feishu'
import { FeishuConfigStore } from './feishuConfig'
import { electronSecretCipher } from './feishuSecret'
import { createSdkTransport, sdkRegisterApp } from './feishuSdk'
import { registerFeishuIpc } from './feishuIpc'
import { migrateLegacyUserData } from './migrateUserData'

app.setName('Agent Session Desk')
// 环境变量：新名优先，旧名（CLAUDE_SESSION_MANAGER_*）继续兼容，方便老脚本/测试不改。
const userDataOverride =
  process.env.AGENT_SESSION_DESK_USER_DATA ||
  process.env.CLAUDE_SESSION_MANAGER_USER_DATA
const dataRootOverride =
  process.env.AGENT_SESSION_DESK_ROOT ||
  process.env.CLAUDE_SESSION_MANAGER_ROOT
// 未显式指定数据目录时，把更名前的 claude-session-manager 迁到 agent-session-desk，
// 保住用户的收藏、设置和终端 profile。
if (!userDataOverride) migrateLegacyUserData()
app.setPath('userData', userDataOverride ||
  join(app.getPath('appData'), 'agent-session-desk'))
if (process.platform === 'win32') app.setAppUserModelId('com.local.agent-session-desk')

const dataRoot =
  dataRootOverride ||
  join(homedir(), '.claude', 'projects')
const config = new ConfigStore(app.getPath('userData'))
let mainWindow: BrowserWindow | null = null
const services = new AppServices(dataRoot, config, () => mainWindow)
let desktopNotifications = true
let awayMode = false
const notifiedAt = new Map<string, number>()
const awayNotifiedAt = new Map<string, number>()
let feishu: FeishuService | null = null

function notifyTerminalActivity(event: TerminalActivityEvent & { title: string }): void {
  if (event.activity !== 'idle' || !event.sessionId) return
  const now = Date.now()
  if (awayMode) {
    if (now - (awayNotifiedAt.get(event.sessionId) ?? 0) >= 4000) {
      awayNotifiedAt.set(event.sessionId, now)
      void feishu?.sendAwayNotice({
        sessionId: event.sessionId,
        sessionTitle: event.title || 'Claude 对话'
      })
    }
  }
  // Permission requests are announced by the approval broker, which has the
  // tool details and an "open approvals" action.
  if (!desktopNotifications) return
  if (!Notification.isSupported()) return
  const window = mainWindow
  if (window && !window.isDestroyed() && window.isVisible() && !window.isMinimized() && window.isFocused()) return
  if (now - (notifiedAt.get(event.sessionId) ?? 0) < 4000) return
  notifiedAt.set(event.sessionId, now)
  try {
    const notification = new Notification({
      title: `${event.title || 'Claude 对话'} · 回复完成`,
      body: '可以回到对话查看结果。'
    })
    notification.on('click', () => {
      showMainWindow()
      mainWindow?.webContents.send(IPC.focusSession, event.sessionId)
    })
    notification.show()
  } catch {
    // Notifications are best-effort.
  }
}

const terminal = new TerminalService(() => mainWindow, notifyTerminalActivity)
// 系统资源采样（CPU+内存）：驱动左下角波动图；窗口销毁期间自动静默。
const systemMonitor = new SystemMonitor(() => mainWindow)
systemMonitor.start()
const hookRelay = new HookRelayService()
const approvalNotifications = new Map<string, Notification>()
function closeApprovalNotification(id: string): void {
  const notification = approvalNotifications.get(id)
  if (!notification) return
  approvalNotifications.delete(id)
  try {
    notification.close()
  } catch {
    // The banner may already have been dismissed by the user.
  }
}
function closeAllApprovalNotifications(): void {
  for (const id of [...approvalNotifications.keys()]) closeApprovalNotification(id)
}
const approvals = new ApprovalBroker({
  onChange: (requests) => {
    const activeIds = new Set(requests.map((request) => request.id))
    for (const id of [...approvalNotifications.keys()]) {
      if (!activeIds.has(id)) closeApprovalNotification(id)
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC.approvalsChanged, requests)
    }
    void feishu?.reconcile()
  },
  notify: (request) => {
    if (!desktopNotifications || !Notification.isSupported()) return
    try {
      const notification = new Notification({
        title: `等待确认 · ${request.title}`,
        body: `${request.toolName}：${request.toolInput.replace(/\s+/g, ' ').slice(0, 120)}`
      })
      approvalNotifications.set(request.id, notification)
      const forget = (): void => {
        if (approvalNotifications.get(request.id) === notification) {
          approvalNotifications.delete(request.id)
        }
      }
      notification.on('click', () => {
        forget()
        notification.close()
        showMainWindow()
        mainWindow?.webContents.send(IPC.focusSession, request.sessionId)
        mainWindow?.webContents.send(IPC.approvalsOpen)
      })
      notification.on('close', forget)
      notification.on('failed', forget)
      notification.show()
    } catch {
      // Notifications are best-effort.
    }
  }
})
terminal.setApprovalBroker(approvals)
terminal.setAwayModeSource(() => awayMode)
const feishuConfig = new FeishuConfigStore(app.getPath('userData'), electronSecretCipher)
let triggerService: TriggerService | null = null
const scheduledTasks = new ScheduledTaskService({
  userData: app.getPath('userData'),
  onChange: () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC.schedulesChanged)
    }
    triggerService?.sync()
    void feishu?.reconcile()
  },
  asksRequireHuman: (task) => task.feishuDecision === true,
  resolveSession: async (sessionId) => {
    const snapshot = await services.getSnapshot()
    const session = snapshot.sessions.find((item) => item.id === sessionId)
    return session
      ? { projectPath: session.projectPath, source: session.source, cwdExists: session.cwdExists }
      : null
  },
  isSessionActive: (sessionId) => terminal.hasSession(sessionId),
  notify: (title, body) => {
    if (!desktopNotifications || !Notification.isSupported()) return
    try {
      const notification = new Notification({ title, body })
      notification.on('click', () => {
        showMainWindow()
        mainWindow?.webContents.send(IPC.approvalsOpen)
      })
      notification.show()
    } catch {
      // Notifications are best-effort.
    }
  }
})
scheduledTasks.setHookRelay(hookRelay)
scheduledTasks.setApprovalBroker(approvals)
const feishuService = new FeishuService({
  config: feishuConfig,
  tasks: scheduledTasks,
  transport: createSdkTransport(),
  registerApp: sdkRegisterApp,
  approvals: {
    list: () => approvals.list(),
    resolve: (id, decision) => approvals.resolve(id, decision)
  },
  isAwayMode: () => awayMode,
  onInteractiveAnswer: ({ ptyId, text }) => {
    try {
      setTimeout(() => {
        try {
          terminal.write(ptyId, `${text}\r`)
        } catch {
          // The terminal may have exited before the answer arrived.
        }
      }, 120)
    } catch {
      // Ignore write scheduling failures.
    }
  },
  onChange: (status) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC.feishuStatusChanged, status)
    }
  },
  onQrChange: (info) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC.feishuQrChanged, info)
    }
  }
})
feishu = feishuService
terminal.setInteractiveAskHandler(({ ptyId, sessionId, sessionTitle, projectPath, ask }) => {
  if (!awayMode) return
  void feishuService.sendInteractiveAsk({ ptyId, sessionId, sessionTitle, projectPath, ask })
})
terminal.setOnPtyExit((ptyId) => {
  feishuService.cancelInteractiveAsksForPty(ptyId)
})
triggerService = new TriggerService({
  listTasks: () => scheduledTasks.list(),
  run: (id) => scheduledTasks.runNow(id),
  isPaused: (id) => scheduledTasks.isPaused(id) || scheduledTasks.hasPendingAsk(id),
  onSkipped: (id, reason) => {
    void scheduledTasks.noteSkippedTrigger(id, reason).catch(() => undefined)
  }
})
triggerService.start()

function syncLocalApi(): Promise<void> {
  localApiQueue = localApiQueue.then(async () => {
    if (!localApiEnabled || isQuitting) {
      const service = localApi
      localApi = null
      await service?.stop()
    } else if (!localApi) {
      await startLocalApi()
    }
  }).catch((error: unknown) => console.error('本地 HTTP 接口状态更新失败', error))
  return localApiQueue
}

async function startLocalApi(): Promise<void> {
  const token = await loadOrCreateApiToken(app.getPath('userData'))
  if (!localApiEnabled || isQuitting) return
  const service = new LocalApiService({
    token,
    handlers: {
      status: () => ({
        version: app.getVersion(),
        tasks: scheduledTasks.list(),
        inboxCount: buildInbox(approvals, scheduledTasks).length,
        usage: scheduledTasks.usageSummary()
      }),
      listTasks: () => scheduledTasks.list(),
      listInbox: () => buildInbox(approvals, scheduledTasks),
      runTask: (id) => scheduledTasks.runNow(id),
      pauseTask: (id, until, reason) => scheduledTasks.pause(id, until, reason),
      resumeTask: (id) => scheduledTasks.resume(id),
      replayTask: (id) => scheduledTasks.replay(id),
      answerApproval: (id, decision) => approvals.resolve(id, decision),
      answerAsk: (id, answer) => scheduledTasks.answerAsk(id, answer),
      ignoreAsk: (id) => scheduledTasks.ignoreAsk(id),
      emitEvent: (event) => scheduledTasks.dispatchEvent(event),
      usage: () => scheduledTasks.usageSummary()
    }
  })
  if (!(await service.start())) throw new Error('无法监听本地端口')
  if (localApiEnabled && !isQuitting) localApi = service
  else await service.stop()
}

const files = new FileService(app.getPath('userData'), dataRoot,
  (context) => services.getFileScope(context, context?.sessionId ? terminal.getFileContext(context.sessionId) : undefined),
  () => mainWindow)
const claudeMd = new ClaudeMdService({
  userData: app.getPath('userData'),
  resolveProjectPath: (projectKey) => services.getProjectPath(projectKey)
})
const git = new GitService({
  resolveProjectPath: (projectKey) => services.getProjectPath(projectKey)
})
terminal.setScheduledSessionGuard((sessionId) => scheduledTasks.isSessionRunning(sessionId))
let stopWatching: (() => void) | null = null
let watchErrorNotified = false
let tray: Tray | null = null
let isQuitting = false
let quitCleanupStarted = false
let backgroundNoticeShown = false
let minimizeToTray = true
let localApi: LocalApiService | null = null
let localApiQueue = Promise.resolve()
let localApiEnabled = false
let sessionRefreshInterest = false
let pendingRefresh = false
let lastAttention: AttentionSummary = { total: 0, completed: 0, approval: 0 }

function refreshData(): void {
  files.invalidate()
  if (!mainWindow || !mainWindow.isVisible() || mainWindow.isMinimized()) {
    pendingRefresh = true
    return
  }
  void services
    .refresh()
    .then(() => mainWindow?.webContents.send(IPC.dataChanged))
    .catch(() => undefined)
}

function flushPendingRefresh(): void {
  if (!pendingRefresh) return
  pendingRefresh = false
  refreshData()
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function notifyBackground(): void {
  if (backgroundNoticeShown || !tray) return
  backgroundNoticeShown = true
  try {
    if (process.platform === 'win32') {
      tray.displayBalloon({
        title: 'Agent Session Desk',
        content: '程序仍在后台运行，点击托盘图标可恢复窗口。',
        iconType: 'info'
      })
    } else {
      new Notification({
        title: 'Agent Session Desk',
        body: '程序仍在后台运行，点击托盘图标可恢复窗口。'
      }).show()
    }
  } catch {
    // Notifications are best-effort.
  }
}

function applyAttention(summary: AttentionSummary): void {
  lastAttention = summary
  const count = Math.min(summary.total, 99)
  tray?.setToolTip(
    count > 0 ? `Agent Session Desk · ${count} 个对话待查看` : 'Agent Session Desk'
  )
  const window = mainWindow
  if (!window || window.isDestroyed()) return
  if (count <= 0) {
    try { window.setOverlayIcon(null, '') } catch { /* platform without overlays */ }
    return
  }
  const directory = app.isPackaged
    ? join(process.resourcesPath, 'badges')
    : join(__dirname, '../../build/badges')
  const suffix = count > 9 ? '9plus' : String(count)
  const prefix = summary.approval > 0 ? 'attention' : 'done'
  const image = nativeImage.createFromPath(join(directory, `${prefix}-${suffix}.png`))
  if (image.isEmpty()) {
    try { window.setOverlayIcon(null, '') } catch { /* ignore */ }
    return
  }
  try {
    window.setOverlayIcon(image, `${count} 个对话待查看`)
  } catch {
    // Overlay icons are supported on Windows only.
  }
}

function buildTrayMenu(): Menu {
  return Menu.buildFromTemplate([
    {
      label: '显示主窗口',
      click: () => showMainWindow()
    },
    {
      label: '离开模式（飞书接管交互审批）',
      type: 'checkbox',
      checked: awayMode,
      click: () => {
        void services.updateSettings({ awayMode: !awayMode }).then(async (settings) => {
          await applySettings(settings)
          updateTrayMenu()
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.dataChanged)
        })
      }
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        isQuitting = true
        app.quit()
      }
    }
  ])
}

function updateTrayMenu(): void {
  if (!tray) return
  tray.setContextMenu(buildTrayMenu())
}

function createTray(): void {
  if (tray) return
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'tray.png'), join(process.resourcesPath, 'icon.png')]
    : [join(__dirname, '../../build/tray.png'), join(__dirname, '../../build/icon.png')]
  let image = nativeImage.createEmpty()
  for (const iconPath of candidates) {
    image = nativeImage.createFromPath(iconPath)
    if (!image.isEmpty()) break
  }
  if (image.isEmpty()) return

  tray = new Tray(image.resize({ width: 16, height: 16 }))
  tray.setToolTip(
    lastAttention.total > 0
      ? `Agent Session Desk · ${lastAttention.total} 个对话待查看`
      : 'Agent Session Desk'
  )
  tray.setContextMenu(buildTrayMenu())
  tray.on('click', () => showMainWindow())
}

function destroyTray(): void {
  tray?.destroy()
  tray = null
}

function registerScreenshotShortcut(): void {
  try {
    globalShortcut.register('CommandOrControl+Shift+5', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.screenshotTrigger)
      }
    })
  } catch {
    // A shortcut conflict must not prevent the app from starting.
  }
}

async function applySettings(settings: AppSettings): Promise<void> {
  minimizeToTray = settings.minimizeToTray
  desktopNotifications = settings.desktopNotifications
  awayMode = settings.awayMode === true
  localApiEnabled = settings.localApiEnabled
  nativeTheme.themeSource = settings.theme
  terminal.setClaudeEnv(settings.claudeEnv)
  terminal.setHermesHome(settings.hermesHome)
  scheduledTasks.setClaudeEnv(settings.claudeEnv)
  if (minimizeToTray) createTray()
  else destroyTray()
  updateTrayMenu()
  void feishu?.reconcile()
  await syncLocalApi()
}

function createWindow(): void {
  const windowIcon = process.platform === 'win32'
    ? nativeImage.createFromPath(app.isPackaged
        ? join(process.resourcesPath, 'icon.png')
        : join(__dirname, '../../build/icon.png'))
    : null
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    title: 'Agent Session Desk',
    ...(windowIcon && !windowIcon.isEmpty() ? { icon: windowIcon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  if (windowIcon && !windowIcon.isEmpty()) {
    mainWindow.setIcon(windowIcon)
  }

  // Fallback for macOS menu shortcuts when the focused terminal/webview
  // consumes key events: Cmd+Q must always fully quit, Cmd+W must close/hide.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (process.platform !== 'darwin' || input.type !== 'keyDown' || input.isAutoRepeat) return
    if (!input.meta || input.control || input.alt) return
    const key = input.key.toLowerCase()
    if (key === 'q') {
      event.preventDefault()
      isQuitting = true
      app.quit()
    } else if (key === 'w') {
      event.preventDefault()
      mainWindow?.close()
    }
  })

  const openLink = (url: string): void => {
    const external = externalWebUrl(url)
    if (external) void shell.openExternal(external).catch(() => undefined)
  }
  mainWindow.webContents.on('will-navigate', (event, url) => {
    event.preventDefault()
    openLink(url)
  })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openLink(url)
    return { action: 'deny' }
  })

  mainWindow.on('closed', () => {
    terminal.dispose()
    mainWindow = null
  })
  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
    applyAttention(lastAttention)
  })
  mainWindow.on('show', flushPendingRefresh)
  mainWindow.on('restore', flushPendingRefresh)
  mainWindow.on('focus', flushPendingRefresh)

  // Hide instead of quit when tray background mode is enabled; otherwise
  // closing the window keeps the original quit behavior.
  mainWindow.on('close', (event) => {
    if (isQuitting || !minimizeToTray || !tray) return
    event.preventDefault()
    mainWindow?.hide()
    notifyBackground()
  })

  const terminalRenderer = process.env.CSM_TERMINAL_RENDERER?.trim()
  if (process.env.ELECTRON_RENDERER_URL) {
    const url = new URL(process.env.ELECTRON_RENDERER_URL)
    if (terminalRenderer) url.searchParams.set('terminalRenderer', terminalRenderer)
    void mainWindow.loadURL(url.toString())
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'), {
      query: terminalRenderer ? { terminalRenderer } : undefined
    })
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showMainWindow()
  })

  app.whenReady().then(async () => {
    if (process.platform === 'darwin') {
      // Keep standard macOS shortcuts (Cmd+C/V/Q) available.
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        { role: 'appMenu' },
        // File 菜单提供标准的 Close Window（Command+W）；缺少它时 Cmd+W
        // 没有任何菜单项承接，按键会被终端吞掉而不会隐藏窗口。
        { role: 'fileMenu' },
        { role: 'editMenu' },
        { role: 'windowMenu' }
      ]))
    } else {
      Menu.setApplicationMenu(null)
    }
    const settings = await config.readSettings()
    minimizeToTray = settings.minimizeToTray
    desktopNotifications = settings.desktopNotifications
    awayMode = settings.awayMode === true
    localApiEnabled = settings.localApiEnabled
    nativeTheme.themeSource = settings.theme
    terminal.setClaudeEnv(settings.claudeEnv)
    terminal.setHermesHome(settings.hermesHome)
    scheduledTasks.setClaudeEnv(settings.claudeEnv)
    registerIpc(
      services,
      terminal,
      files,
      applySettings,
      showMainWindow,
      applyAttention,
      scheduledTasks,
      claudeMd,
      git,
      approvals,
      async () => {
        await localApiQueue
        return localApi?.info ?? { enabled: localApiEnabled, url: null, token: null }
      },
      (interest) => {
        sessionRefreshInterest = interest
        if (interest) refreshData()
      }
    )
    registerBackgroundIpc(
      new BackgroundService(app.getPath('userData'), config)
    )
    void hookRelay.start().then((started) => {
      if (started) terminal.setHookRelay(hookRelay)
    })
    try {
      await scheduledTasks.initialize()
    } catch {
      /* keep going */
    }
    try {
      await feishuService.initialize()
    } catch {
      /* keep going */
    }
    registerFeishuIpc(feishuService)
    if (localApiEnabled) void syncLocalApi()
    registerScreenshotShortcut()
    if (minimizeToTray) createTray()
    createWindow()

    void services.initialize().finally(() => {
      stopWatching = watchDataRoot(dataRoot, {
        onChange: () => {
          if (sessionRefreshInterest) refreshData()
        },
        onError: () => {
          if (!watchErrorNotified) {
            watchErrorNotified = true
            mainWindow?.webContents.send(IPC.dataChanged)
          }
        }
      })
    })

    app.on('activate', () => {
      showMainWindow()
    })
  })
}

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
})

function runQuitCleanup(): void {
  if (quitCleanupStarted) return
  quitCleanupStarted = true
  // Synchronous cleanup runs before Electron exits. Every step is best-effort
  // so a failing service can never cancel or block Cmd+Q.
  const safe = (step: () => void): void => {
    try {
      step()
    } catch {
      // Ignore cleanup failures; Electron must still be allowed to quit.
    }
  }
  safe(() => triggerService?.dispose())
  safe(() => {
    closeAllApprovalNotifications()
    approvals.dispose()
  })
  safe(() => systemMonitor.dispose())
  safe(() => scheduledTasks.dispose())
  safe(() => terminal.dispose())
  safe(() => {
    stopWatching?.()
    stopWatching = null
  })
  safe(() => destroyTray())
  // Async shutdowns are fire-and-forget: never preventDefault in before-quit
  // or the app can remain resident in the Dock after its windows are closed.
  safe(() => { void syncLocalApi() })
  safe(() => { void hookRelay.stop().catch(() => undefined) })
  safe(() => { void feishuService.dispose().catch(() => undefined) })
}

app.on('before-quit', () => {
  isQuitting = true
  runQuitCleanup()
})

// Renderer-capture key handling fallback (xterm/Claude may consume Cmd+Q/W).
ipcMain.on(IPC.appQuit, () => {
  isQuitting = true
  app.quit()
})
ipcMain.on(IPC.appCloseWindow, () => {
  mainWindow?.close()
})

app.on('window-all-closed', () => {
  if (!isQuitting && minimizeToTray && tray) return
  terminal.dispose()
  stopWatching?.()
  stopWatching = null
  if (process.platform !== 'darwin') app.quit()
})
