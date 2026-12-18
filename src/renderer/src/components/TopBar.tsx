import {
  List,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert
} from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { AgentEngine } from '@shared/types'
import { refreshSnapshot } from '../lib/actions'
import { useStore } from '../store'

function engineOf(tab: { engine?: AgentEngine }): AgentEngine {
  return tab.engine ?? 'claude'
}

export default function TopBar(): React.JSX.Element {
  const query = useStore((state) => state.query)
  const setQuery = useStore((state) => state.setQuery)
  const refreshing = useStore((state) => state.refreshing)
const agents = useStore((state) => state.agents)
  const activeAgent = useStore((state) => state.activeAgent)
  const setActiveAgent = useStore((state) => state.setActiveAgent)
  const transcriptCount = useStore(
    (state) => state.snapshot
      ? state.snapshot.sessions.filter((session) =>
          session.source === 'transcript' &&
          !state.archived.includes(session.id) &&
          !state.archived.includes(session.key)
        ).length
      : 0
  )
  const setSettingsOpen = useStore((state) => state.setSettingsOpen)
  const awayMode = useStore(
    (state) => state.snapshot?.settings.awayMode ?? false
  )
  const leftRailCollapsed = useStore((state) => state.leftRailCollapsed)
  const toggleLeftRail = useStore((state) => state.toggleLeftRail)
  const sessionListCollapsed = useStore(
    (state) => state.sessionListCollapsed
  )
  const toggleSessionList = useStore((state) => state.toggleSessionList)
  const terminals = useStore((state) => state.terminals)
  const attention = useStore((state) => state.attention)
  const inbox = useStore((state) => state.inbox)
  const approvalPanelOpen = useStore((state) => state.approvalPanelOpen)
  const setApprovalPanelOpen = useStore((state) => state.setApprovalPanelOpen)
  const setActiveTerminal = useStore((state) => state.setActiveTerminal)
  const clearAllAttention = useStore((state) => state.clearAllAttention)
  const attentionCount = Object.keys(attention).length
  const pendingTab = terminals.find(
    (tab) => tab.sessionId && attention[tab.sessionId]
  )
  const inputRef = useRef<HTMLInputElement>(null)
  const terminalStatus = useStore((state) => state.terminalStatus)

  // 每个 Agent 的标签数与是否有会话在跑（绿点）。
  const agentStats = (id: AgentEngine): { count: number; live: boolean } => {
    const tabs = terminals.filter((tab) => engineOf(tab) === id)
    return {
      count: tabs.length,
      live: tabs.some((tab) => {
        const status = terminalStatus[tab.key]
        return status === 'running' || status === 'starting'
      })
    }
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (useStore.getState().terminalFocused) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        inputRef.current?.focus()
        inputRef.current?.select()
      }
      if (event.key === 'Escape' && document.activeElement === inputRef.current) {
        setQuery('')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [setQuery])

  const toggleAwayMode = async (): Promise<void> => {
    try {
      await window.api.updateSettings({ awayMode: !awayMode })
      await refreshSnapshot()
    } catch (error) {
      useStore.getState().showToast({
        kind: 'error',
        message: `切换离开模式失败：${
          error instanceof Error ? error.message : String(error)
        }`
      })
    }
  }

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark">A</span>
        <span>Agent Session Desk</span>
        <span className="brand-sub">智能体会话工作台</span>
      </div>
      <div className="agent-switcher" role="tablist" aria-label="切换 Agent">
        {(agents.length > 0
          ? agents
          : ([
              { id: 'claude', label: 'Claude Code', badge: 'C', available: true },
              { id: 'hermes', label: 'Hermes Agent', badge: 'H', available: true }
            ] as const)
        ).map((agent) => {
          const stats = agentStats(agent.id)
          return (
            <button
              key={agent.id}
              role="tab"
              aria-selected={activeAgent === agent.id}
              className={`agent-pill ${activeAgent === agent.id ? 'on' : ''} ${agent.id}`}
              title={
                agent.available
                  ? `切换到 ${agent.label}`
                  : `${agent.label}：${agent.id === 'hermes' ? '未检测到 hermes CLI' : '未检测到 claude CLI'}`
              }
              onClick={() => setActiveAgent(agent.id)}
            >
              <span className={`agent-pill-ico ${agent.id}`}>{agent.badge}</span>
              <span className="agent-pill-label">{agent.label}</span>
              {stats.live && <span className="agent-pill-live" title="有会话正在运行" />}
              {stats.count > 0 && <span className="agent-pill-cnt">{stats.count}</span>}
            </button>
          )
        })}
      </div>
      <button
        className="icon-button"
        title={leftRailCollapsed ? '展开项目与会话' : '收起项目与会话'}
        onClick={toggleLeftRail}
      >
        {leftRailCollapsed ? (
          <PanelLeftOpen size={16} />
        ) : (
          <PanelLeftClose size={16} />
        )}
      </button>
      <button
        className="icon-button"
        title={
          sessionListCollapsed || leftRailCollapsed ? '展开会话列表' : '收起会话列表'
        }
        onClick={toggleSessionList}
      >
        <List size={16} />
      </button>
      <div className="search-box">
        <Search size={15} aria-hidden />
        <input
          ref={inputRef}
          value={query}
          aria-label="搜索全部会话"
          maxLength={200}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索全部会话…（Ctrl+K）"
          spellCheck={false}
        />
        {query && (
          <button className="search-clear" onClick={() => setQuery('')} title="清空">
            ×
          </button>
        )}
      </div>
      <div className="topbar-meta">
        <button
          className={`approval-chip away-toggle ${awayMode ? 'active' : ''}`}
          onClick={() => void toggleAwayMode()}
          title={
            awayMode
              ? '离开模式已开启：交互会话的权限确认、完成通知与提问会发到已绑定的飞书；点击关闭'
              : '离开模式已关闭：点击开启后，交互会话的权限确认、完成通知与提问会发到已绑定的飞书'
          }
          aria-pressed={awayMode}
        >
          <Moon size={13} />
          离开模式
        </button>
        {inbox.length > 0 && (
          <button
            className={`approval-chip ${approvalPanelOpen ? 'active' : ''}`}
            onClick={() => setApprovalPanelOpen(!approvalPanelOpen)}
            title="查看等待处理的确认与任务结果"
          >
            <ShieldAlert size={13} />
            待处理 {inbox.length}
          </button>
        )}
        {attentionCount > 0 && (
          <div className="attention-chip" role="status">
            <button
              className="attention-jump"
              disabled={!pendingTab}
              onClick={() => pendingTab && setActiveTerminal(pendingTab.key)}
              title="跳到待查看对话"
            >
              待查看 {attentionCount}
            </button>
            <button
              className="attention-clear"
              onClick={clearAllAttention}
              title="全部标为已读"
              aria-label="全部标为已读"
            >
              ×
            </button>
          </div>
        )}
        <span>{transcriptCount} 个活动会话</span>
        <button
          className="icon-button"
          onClick={() => setSettingsOpen(true)}
          title="设置"
        >
          <Settings size={16} />
        </button>
        <button
          className="icon-button"
          onClick={() => void refreshSnapshot()}
          disabled={refreshing}
          title="刷新"
        >
          <RefreshCw size={16} className={refreshing ? 'spin' : ''} />
        </button>
      </div>
    </header>
  )
}
