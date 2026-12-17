import { describe, expect, it } from 'vitest'
import { buildResumeCommand, buildResumeSpawnArgs } from '../src/main/resumeCommand'

const SID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

describe('resumeCommand', () => {
  it('builds a cd + claude --resume command', () => {
    expect(buildResumeCommand('E:\\My Projects\\demo', SID)).toBe(
      `cd /d "E:\\My Projects\\demo" && claude --resume ${SID}`
    )
  })

  it('rejects non-uuid session ids and paths with quotes', () => {
    expect(() => buildResumeCommand('E:/demo', 'not-a-uuid')).toThrow()
    expect(() => buildResumeCommand('E:/bad"path', SID)).toThrow()
    expect(() => buildResumeCommand('', SID)).toThrow()
    expect(() => buildResumeSpawnArgs('E:/demo', 'not-a-uuid')).toThrow()
    expect(() => buildResumeSpawnArgs('E:/bad"path', SID)).toThrow()
  })

  it('builds spawn args that open a new cmd window in the project cwd', () => {
    const result = buildResumeSpawnArgs('E:\\demo', SID)
    expect(result.args).toEqual([
      '/c',
      'start',
      '',
      'cmd.exe',
      '/k',
      `claude --resume ${SID}`
    ])
    expect(result.file.toLowerCase()).toContain('cmd')
  })

  it('quotes an executable path that contains spaces', () => {
    const executable = 'C:\\Program Files\\Claude\\claude.exe'
    expect(buildResumeCommand('E:/demo', SID, executable)).toContain(
      `"${executable}" --resume ${SID}`
    )
    expect(buildResumeSpawnArgs('E:/demo', SID, executable).args[5]).toBe(
      `"${executable}" --resume ${SID}`
    )
  })

  it('builds a POSIX resume command for macOS', () => {
    expect(buildResumeCommand('/Users/me/My Projects/demo', SID, 'claude', 'darwin')).toBe(
      `cd '/Users/me/My Projects/demo' && 'claude' --resume ${SID}`
    )
  })

  it('opens Terminal.app with the resume command on macOS', () => {
    const result = buildResumeSpawnArgs('/Users/me/My Projects/demo', SID, 'claude', 'darwin')
    expect(result.file).toBe('osascript')
    expect(result.args).toContain('tell application "Terminal" to activate')
    expect(result.args[1]).toContain(
      `cd '/Users/me/My Projects/demo' && 'claude' --resume ${SID}`
    )
  })

  it('escapes quotes for the shell and AppleScript on macOS', () => {
    const result = buildResumeSpawnArgs(`/Users/me/John's demo`, SID, '/opt/my claude/bin/claude', 'darwin')
    expect(result.args[1]).toContain(`cd '/Users/me/John'\\\\''s demo'`)
    expect(result.args[1]).toContain(`'/opt/my claude/bin/claude' --resume ${SID}`)
  })
})