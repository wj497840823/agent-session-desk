import { afterEach, describe, expect, it, vi } from 'vitest'
import { terminalEnv } from '../src/main/terminal'

afterEach(() => vi.unstubAllEnvs())

describe('embedded terminal IME environment', () => {
  it('enables the native Claude cursor so IME follows the input caret', () => {
    vi.stubEnv('CLAUDE_CODE_NATIVE_CURSOR', undefined)
    expect(terminalEnv().CLAUDE_CODE_NATIVE_CURSOR).toBe('1')
  })

  it('overrides an inherited simulated-cursor setting without changing the parent', () => {
    vi.stubEnv('CLAUDE_CODE_NATIVE_CURSOR', '0')
    expect(terminalEnv().CLAUDE_CODE_NATIVE_CURSOR).toBe('1')
    expect(process.env.CLAUDE_CODE_NATIVE_CURSOR).toBe('0')
  })

  it('disables Claude Code alternate-screen/mouse-selection renderer so xterm handles selection', () => {
    vi.stubEnv('CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN', undefined)
    expect(terminalEnv().CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN).toBe('1')
    expect(terminalEnv().CLAUDE_CODE_DISABLE_AGENT_VIEW).toBe('1')
  })

  it('keeps loopback hook traffic out of any proxy', () => {
    vi.stubEnv('NO_PROXY', 'example.com')
    const env = terminalEnv()
    expect(env.NO_PROXY).toContain('127.0.0.1')
    expect(env.NO_PROXY).toContain('localhost')
    expect(env.NO_PROXY).toContain('example.com')
  })

  it('drops an inherited effort override so each terminal can choose', () => {
    vi.stubEnv('CLAUDE_CODE_EFFORT_LEVEL', 'max')
    expect(terminalEnv().CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined()
    expect(process.env.CLAUDE_CODE_EFFORT_LEVEL).toBe('max')
  })
})

describe('embedded terminal clipboard environment', () => {
  it('clears inherited tmux/screen/ssh markers so Claude uses direct clipboard writes', () => {
    vi.stubEnv('TMUX', '/tmp/tmux-1/default,1,0')
    vi.stubEnv('STY', 'pts-0.1')
    vi.stubEnv('SSH_CONNECTION', '1.2.3.4 1 5.6.7.8 22')
    vi.stubEnv('SSH_TTY', '/dev/ttys001')
    const env = terminalEnv()
    expect(env.TMUX).toBeUndefined()
    expect(env.STY).toBeUndefined()
    expect(env.SSH_CONNECTION).toBeUndefined()
    expect(env.SSH_TTY).toBeUndefined()
  })

  it('always keeps standard macOS binary paths in PATH', () => {
    if (process.platform !== 'darwin') return
    vi.stubEnv('PATH', '/custom/bin')
    const entries = (terminalEnv().PATH ?? '').split(':')
    for (const dir of ['/usr/bin', '/bin', '/usr/sbin', '/sbin', '/custom/bin']) {
      expect(entries).toContain(dir)
    }
  })
})
