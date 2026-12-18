import type { AgentEngine } from '@shared/types'
import type { AgentAdapter } from './types'
import { claudeAdapter } from './claude'
import { hermesAdapter } from './hermes'

const ADAPTERS: Record<AgentEngine, AgentAdapter> = {
  claude: claudeAdapter,
  hermes: hermesAdapter
}

export function getAdapter(engine: AgentEngine | undefined): AgentAdapter {
  return ADAPTERS[engine ?? 'claude'] ?? claudeAdapter
}

export function listAdapters(): AgentAdapter[] {
  return Object.values(ADAPTERS)
}

export { claudeAdapter, hermesAdapter }
export type { AgentAdapter, AgentLaunchContext, AgentLaunchPlan } from './types'
