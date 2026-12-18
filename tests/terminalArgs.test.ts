import { describe, expect, it } from 'vitest'
import {
  buildClaudeTerminalArgs,
  normalizeTerminalOptions
} from '../src/main/terminalArgs'

const SID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const FORK_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

describe('terminalArgs', () => {
  it('assigns new conversations a stable UUID without trying to resume them', () => {
    expect(buildClaudeTerminalArgs({ newSessionId: SID, mode: 'follow' })).toEqual(['--session-id', SID])
    expect(() => buildClaudeTerminalArgs({ newSessionId: SID, sessionId: SID, mode: 'follow' })).toThrow()
    expect(() => normalizeTerminalOptions({ cwd: 'E:/demo', newSessionId: [SID], cols: 80, rows: 24, mode: 'follow' })).toThrow()
  })
  it('builds resume and permission mode arguments', () => {
    expect(
      buildClaudeTerminalArgs({ sessionId: SID, mode: 'manual' })
    ).toEqual(['--resume', SID, '--permission-mode', 'manual'])
  })

  it('passes the selected effort level for the session only', () => {
    expect(
      buildClaudeTerminalArgs({ newSessionId: SID, mode: 'follow', effort: 'max' })
    ).toEqual(['--session-id', SID, '--effort', 'max'])
    expect(
      buildClaudeTerminalArgs({ sessionId: SID, mode: 'manual', effort: 'high' })
    ).toEqual(['--resume', SID, '--permission-mode', 'manual', '--effort', 'high'])
  })

  it('rejects invalid effort levels and leaves the default path untouched', () => {
    expect(
      buildClaudeTerminalArgs({ sessionId: SID, mode: 'follow' })
    ).toEqual(['--resume', SID])
    expect(() =>
      buildClaudeTerminalArgs({ sessionId: SID, mode: 'follow', effort: 'maxx' as never })
    ).toThrow('effort')
    expect(() =>
      normalizeTerminalOptions({
        cwd: 'E:/demo',
        sessionId: SID,
        mode: 'follow',
        effort: 'maxx',
        cols: 80,
        rows: 24
      })
    ).toThrow('effort')
  })

  it('normalizes the selected effort level', () => {
    expect(normalizeTerminalOptions({
      cwd: 'E:/demo',
      sessionId: SID,
      mode: 'follow',
      effort: 'max',
      cols: 80,
      rows: 24
    })).toMatchObject({ effort: 'max' })
  })

  it('accepts bypass permissions for unattended sessions', () => {
    expect(buildClaudeTerminalArgs({ sessionId: SID, mode: 'bypassPermissions' }))
      .toEqual(['--resume', SID, '--permission-mode', 'bypassPermissions'])
    expect(normalizeTerminalOptions({
      cwd: 'E:/demo',
      mode: 'bypassPermissions',
      cols: 80,
      rows: 24
    }).mode).toBe('bypassPermissions')
  })

  it('builds a new follow-settings session without flags', () => {
    expect(buildClaudeTerminalArgs({ sessionId: null, mode: 'follow' })).toEqual([])
  })

  it('builds a forked session with a preallocated new id', () => {
    expect(buildClaudeTerminalArgs({
      newSessionId: FORK_ID,
      forkFromSessionId: SID,
      mode: 'manual'
    })).toEqual([
      '--session-id', FORK_ID,
      '--fork-session',
      '--resume', SID,
      '--permission-mode', 'manual'
    ])
    expect(() => buildClaudeTerminalArgs({
      forkFromSessionId: SID,
      mode: 'follow'
    })).toThrow()
    expect(() => buildClaudeTerminalArgs({
      newSessionId: FORK_ID,
      forkFromSessionId: 'bad',
      mode: 'follow'
    })).toThrow()
  })

  it('rejects invalid session ids and permission modes', () => {
    expect(() =>
      buildClaudeTerminalArgs({ sessionId: 'bad', mode: 'manual' })
    ).toThrow()
    expect(() =>
      buildClaudeTerminalArgs({ sessionId: null, mode: 'bypass' as never })
    ).toThrow()
  })

  it('normalizes valid terminal options and rejects bad sizes', () => {
    expect(
      normalizeTerminalOptions({
        cwd: 'E:/demo',
        sessionId: SID,
        mode: 'plan',
        cols: 120,
        rows: 30
      })
    ).toEqual({ cwd: 'E:/demo', sessionId: SID, mode: 'plan', cols: 120, rows: 30, engine: 'claude' })

    expect(() =>
      normalizeTerminalOptions({
        cwd: 'E:/demo',
        mode: 'follow',
        cols: 10,
        rows: 30
      })
    ).toThrow()
  })

  it('carries a bounded conversation title for notifications', () => {
    expect(normalizeTerminalOptions({
      cwd: 'E:/demo', sessionId: SID, title: '修复登录', mode: 'follow', cols: 80, rows: 24
    })).toMatchObject({ title: '修复登录' })
    expect(() => normalizeTerminalOptions({
      cwd: 'E:/demo', title: 'x'.repeat(201), mode: 'follow', cols: 80, rows: 24
    })).toThrow('对话标题')
  })

  it('normalizes a fork request with both the source and new session ids', () => {
    expect(normalizeTerminalOptions({
      cwd: 'E:/demo',
      newSessionId: FORK_ID,
      forkFromSessionId: SID,
      mode: 'plan',
      cols: 80,
      rows: 24
    })).toMatchObject({ newSessionId: FORK_ID, forkFromSessionId: SID })
    expect(() => normalizeTerminalOptions({
      cwd: 'E:/demo',
      newSessionId: FORK_ID,
      forkFromSessionId: 'bad',
      mode: 'plan',
      cols: 80,
      rows: 24
    })).toThrow()
  })

  it('appends an injected settings document', () => {
    const settings = '{"hooks":{"Stop":[]}}'
    expect(
      buildClaudeTerminalArgs({ sessionId: SID, mode: 'follow' }, { settingsJson: settings })
    ).toEqual(['--resume', SID, '--settings', settings])
    expect(buildClaudeTerminalArgs({ sessionId: SID, mode: 'follow' })).toEqual(['--resume', SID])
  })

  it('appends a system prompt alongside injected settings', () => {
    const settings = '{"hooks":{"Stop":[]}}'
    const prompt = '需要决定时在末尾附带 claudeview 代码块。'
    expect(
      buildClaudeTerminalArgs(
        { sessionId: SID, mode: 'follow' },
        { settingsJson: settings, appendSystemPrompt: prompt }
      )
    ).toEqual([
      '--resume', SID,
      '--settings', settings,
      '--append-system-prompt', prompt
    ])
    expect(
      buildClaudeTerminalArgs({ sessionId: SID, mode: 'follow' }, { appendSystemPrompt: prompt })
    ).toEqual(['--resume', SID, '--append-system-prompt', prompt])
    expect(
      buildClaudeTerminalArgs(
        { sessionId: SID, mode: 'follow' },
        { appendSystemPrompt: '' }
      )
    ).toEqual(['--resume', SID])
  })
})
