import { describe, expect, it } from 'vitest'
import { buildResumeCommand, buildResumeSpawnArgs } from '../src/main/resumeCommand'

const SID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const isWindows = process.platform === 'win32'

describe('resumeCommand', () => {
  it('builds a cd + claude --resume command', () => {
    if (isWindows) {
      expect(buildResumeCommand('E:\\My Projects\\demo', SID)).toBe(
        `cd /d "E:\\My Projects\\demo" && claude --resume ${SID}`
      )
    } else {
      expect(buildResumeCommand('/Users/me/My Projects/demo', SID)).toBe(
        `cd '/Users/me/My Projects/demo' && 'claude' --resume ${SID}`
      )
    }
  })

  it('rejects non-uuid session ids and paths with quotes', () => {
    expect(() => buildResumeCommand(isWindows ? 'E:/demo' : '/tmp/demo', 'not-a-uuid')).toThrow()
    expect(() => buildResumeCommand('E:/bad"path', SID)).toThrow()
    expect(() => buildResumeCommand('', SID)).toThrow()
  })

  it('builds spawn args that open a new terminal window in the project cwd', () => {
    if (isWindows) {
      const result = buildResumeSpawnArgs(SID)
      expect(result.args).toEqual([
        '/c',
        'start',
        '',
        'cmd.exe',
        '/k',
        `claude --resume ${SID}`
      ])
      expect(result.file.toLowerCase()).toContain('cmd')
    } else if (process.platform === 'darwin') {
      const result = buildResumeSpawnArgs(SID, 'claude', '/tmp/demo')
      expect(result.file).toBe('/usr/bin/osascript')
      expect(result.args[0]).toBe('-e')
      expect(result.args[1]).toContain('tell application "Terminal"')
      expect(result.args[1]).toContain(`cd '/tmp/demo' && 'claude' --resume ${SID}`)
    }
    expect(() => buildResumeSpawnArgs('not-a-uuid')).toThrow()
  })

  it('quotes an executable path that contains spaces', () => {
    if (isWindows) {
      const executable = 'C:\\Program Files\\Claude\\claude.exe'
      expect(buildResumeCommand('E:/demo', SID, executable)).toContain(
        `"${executable}" --resume ${SID}`
      )
      expect(buildResumeSpawnArgs(SID, executable).args[5]).toBe(
        `"${executable}" --resume ${SID}`
      )
    } else if (process.platform === 'darwin') {
      const executable = '/Users/me/Applications/Claude/claude'
      expect(buildResumeCommand('/tmp/demo', SID, executable)).toContain(
        `'${executable}' --resume ${SID}`
      )
      const result = buildResumeSpawnArgs(SID, executable)
      expect(result.args[1]).toContain(`'${executable}' --resume ${SID}`)
    }
  })
})
