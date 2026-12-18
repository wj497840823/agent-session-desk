import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { hermesAdapter, HERMES_SESSION_ID_RE, resolveHermesLauncher } from '../src/main/agents/hermes'
import { listHermesSessions } from '../src/main/hermesSessions'
import { getAdapter, listAdapters } from '../src/main/agents'

describe('hermes adapter', () => {
  let dir = ''
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hermes-adapter-'))
    const launcher = join(dir, process.platform === 'win32' ? 'hermes.exe' : 'hermes')
    await writeFile(launcher, '')
    vi.stubEnv('HERMES_CLI_PATH', launcher)
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true })
  })

  it('resolves the configured hermes CLI', () => {
    const launcher = resolveHermesLauncher()
    expect(launcher.resolved).toBe(true)
    expect(launcher.command).toMatch(/hermes/)
  })

  it('validates hermes session ids', () => {
    expect(HERMES_SESSION_ID_RE.test('20261218_100536_619d39')).toBe(true)
    expect(HERMES_SESSION_ID_RE.test('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')).toBe(false)
  })

  it('plans a new chat without session id', () => {
    const plan = hermesAdapter.planLaunch({
      options: {
        cwd: '/tmp',
        engine: 'hermes',
        mode: 'follow',
        cols: 100,
        rows: 30,
        newSessionId: undefined
      },
      cwd: '/tmp',
      hookUrl: null,
      extraEnv: {}
    })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.args[0]).toBe('chat')
    expect(plan.args).not.toContain('--resume')
    expect(plan.useHooks).toBe(false)
    expect(plan.env.CLAUDE_CODE_FORCE_SESSION_PERSISTENCE).toBeUndefined()
  })

  it('plans a resume chat with --resume', () => {
    const plan = hermesAdapter.planLaunch({
      options: {
        cwd: '/tmp',
        engine: 'hermes',
        sessionId: '20261218_100536_619d39',
        mode: 'follow',
        cols: 100,
        rows: 30
      },
      cwd: '/tmp',
      hookUrl: null,
      extraEnv: {}
    })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.args).toEqual(['chat', '--resume', '20261218_100536_619d39'])
  })

  it('rejects claude-style uuid session ids and forks', () => {
    const bad = hermesAdapter.planLaunch({
      options: {
        cwd: '/tmp',
        engine: 'hermes',
        sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        mode: 'follow',
        cols: 100,
        rows: 30
      },
      cwd: '/tmp',
      hookUrl: null,
      extraEnv: {}
    })
    expect(bad.ok).toBe(false)

    const fork = hermesAdapter.planLaunch({
      options: {
        cwd: '/tmp',
        engine: 'hermes',
        forkFromSessionId: '20261218_100536_619d39',
        mode: 'follow',
        cols: 100,
        rows: 30
      },
      cwd: '/tmp',
      hookUrl: null,
      extraEnv: {}
    })
    expect(fork.ok).toBe(false)
  })

  it('registry dispatches by engine', () => {
    expect(getAdapter('hermes').id).toBe('hermes')
    expect(getAdapter('claude').id).toBe('claude')
    expect(getAdapter(undefined).id).toBe('claude')
    const ids = listAdapters().map((a) => a.describe().id)
    expect(ids).toEqual(['claude', 'hermes'])
  })

  it('reads real hermes sessions from state.db (skips when absent)', () => {
    const sessions = listHermesSessions(10)
    // 本机装有 Hermes 时应返回真实会话；无库环境优雅返回 []。
    if (sessions.length === 0) return
    const first = sessions[0]
    expect(first.id).toMatch(HERMES_SESSION_ID_RE)
    expect(first.messageCount).toBeGreaterThan(0)
    expect(Number.isFinite(first.startedAt)).toBe(true)
    expect(first.startedAt).toBeGreaterThanOrEqual(0)
  })
})
