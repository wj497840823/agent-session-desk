import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { backgroundStopLaunch, findBackgroundSession } from '../src/main/backgroundSessions'
import { tempDir } from './helpers'

const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  dirs.length = 0
})

const SID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const JOB = 'a74083dd'

async function fixtureHome(record: Record<string, unknown>, state?: Record<string, unknown>) {
  const home = await tempDir()
  dirs.push(home)
  await mkdir(join(home, '.claude', 'sessions'), { recursive: true })
  await writeFile(
    join(home, '.claude', 'sessions', '83431.json'),
    JSON.stringify(record),
    'utf8'
  )
  if (state) {
    await mkdir(join(home, '.claude', 'jobs', JOB), { recursive: true })
    await writeFile(
      join(home, '.claude', 'jobs', JOB, 'state.json'),
      JSON.stringify(state),
      'utf8'
    )
  }
  return home
}

describe('findBackgroundSession', () => {
  it('finds a live background session by session id', async () => {
    const home = await fixtureHome(
      { pid: process.pid, sessionId: SID, kind: 'bg', jobId: JOB },
      { state: 'working' }
    )
    await expect(findBackgroundSession(SID, home)).resolves.toEqual({
      jobId: JOB,
      sessionId: SID,
      state: 'working'
    })
  })

  it('ignores interactive sessions and other session ids', async () => {
    const home = await fixtureHome({
      pid: process.pid,
      sessionId: SID,
      kind: 'interactive'
    })
    await expect(findBackgroundSession(SID, home)).resolves.toBeNull()

    const other = await fixtureHome({
      pid: process.pid,
      sessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      kind: 'bg',
      jobId: JOB
    })
    await expect(findBackgroundSession(SID, other)).resolves.toBeNull()
  })

  it('ignores dead processes', async () => {
    const home = await fixtureHome({
      pid: 999999,
      sessionId: SID,
      kind: 'bg',
      jobId: JOB
    })
    await expect(findBackgroundSession(SID, home)).resolves.toBeNull()
  })

  it('ignores unsafe job ids and invalid pids', async () => {
    const unsafe = await fixtureHome({
      pid: process.pid,
      sessionId: SID,
      kind: 'bg',
      jobId: '../../outside'
    })
    await expect(findBackgroundSession(SID, unsafe)).resolves.toBeNull()

    const zeroPid = await fixtureHome({
      pid: 0,
      sessionId: SID,
      kind: 'bg',
      jobId: JOB
    })
    await expect(findBackgroundSession(SID, zeroPid)).resolves.toBeNull()
  })

  it('returns null when the session registry is missing', async () => {
    const home = await tempDir()
    dirs.push(home)
    await expect(findBackgroundSession(SID, home)).resolves.toBeNull()
  })
})

describe('backgroundStopLaunch', () => {
  it('wraps Windows npm .cmd launchers through cmd.exe', () => {
    const launcher = { command: 'C:\\npm\\claude.cmd', resolved: true }
    const launch = backgroundStopLaunch(JOB, launcher)
    if (process.platform === 'win32') {
      expect(launch.file.toLowerCase()).toContain('cmd.exe')
      expect(launch.args).toEqual(['/c', 'C:\\npm\\claude.cmd', 'stop', JOB])
    } else {
      expect(launch).toEqual({ file: 'C:\\npm\\claude.cmd', args: ['stop', JOB] })
    }
  })

  it('launches native executables directly', () => {
    const launcher = { command: 'C:\\tools\\claude.exe', resolved: true }
    expect(backgroundStopLaunch(JOB, launcher)).toEqual({
      file: 'C:\\tools\\claude.exe',
      args: ['stop', JOB]
    })
  })
})