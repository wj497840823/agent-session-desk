import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ScheduledTaskService, taskTimeoutMs } from '../src/main/scheduledTasks'
import { tempDir } from './helpers'

const dirs: string[] = []
const services: ScheduledTaskService[] = []
const previousCli = process.env.CLAUDE_CLI_PATH

afterEach(async () => {
  for (const service of services.splice(0)) service.dispose()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
  if (previousCli === undefined) delete process.env.CLAUDE_CLI_PATH
  else process.env.CLAUDE_CLI_PATH = previousCli
})

async function waitFor(check: () => boolean, timeout = 15_000): Promise<void> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('Timed out waiting for scheduled task state')
}

async function writeCmd(bin: string, name: string, body: string): Promise<string> {
  await writeFile(join(bin, `${name}.cjs`), body, 'utf8')
  const cmd = join(bin, `${name}.cmd`)
  await writeFile(cmd, `@echo off\r\nnode "%~dp0${name}.cjs" %*\r\n`, 'utf8')
  return cmd
}

async function fixture(options: {
  failFirst?: boolean
  hang?: boolean
  service?: Partial<ConstructorParameters<typeof ScheduledTaskService>[0]>
} = {}) {
  const dir = await tempDir()
  dirs.push(dir)
  const project = join(dir, 'project')
  const bin = join(dir, 'bin')
  const userData = join(dir, 'config')
  await mkdir(project)
  await mkdir(bin)
  const body = options.hang
    ? [
        "const fs = require('node:fs')",
        "const path = require('node:path')",
        "console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake' }))",
        "setInterval(() => undefined, 1000)"
      ].join('\n')
    : [
        "const fs = require('node:fs')",
        "const path = require('node:path')",
        "const counter = path.join(__dirname, 'count')",
        "const count = fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) + 1 : 1",
        "fs.writeFileSync(counter, String(count))",
        "fs.writeFileSync(path.join(__dirname, 'argv-' + count + '.json'), JSON.stringify(process.argv.slice(2)))",
        "console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake' }))",
        options.failFirst ? "if (count === 1) {" : "if (false) {",
        "  console.log(JSON.stringify({ type: 'result', subtype: 'error', is_error: true, result: 'boom' }))",
        "  process.exit(1)",
        "}",
        "console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done' }))"
      ].join('\n')
  process.env.CLAUDE_CLI_PATH = await writeCmd(bin, 'fake-claude', body)

  const service = new ScheduledTaskService({
    userData,
    tickMs: 60_000,
    retryBaseMs: 60_000,
    ...options.service
  })
  services.push(service)
  await service.initialize()
  return { bin, project, service }
}

function createTask(
  project: string,
  service: ScheduledTaskService,
  extra: Record<string, unknown> = {}
) {
  return service.create({
    name: '重试任务',
    enabled: true,
    projectPath: project,
    type: 'claude',
    prompt: 'do it',
    permissionMode: 'plan',
    sessionMode: 'new',
    schedule: { kind: 'interval', minutes: 60 },
    ...extra
  })
}

describe('scheduled task retry now', () => {
  it('starts the queued retry immediately, resumes the session and clears pause', async () => {
    const { bin, project, service } = await fixture({
      failFirst: true,
      service: { tickMs: 20 }
    })
    const task = await createTask(project, service, {
      schedule: { kind: 'interval', minutes: 1 }
    })

    await service.runNow(task.id)
    await waitFor(() => {
      const current = service.list().find((item) => item.id === task.id)
      return current?.lastRun?.status === 'failed' && Boolean(current.retry) && !current.running
    })
    const pending = service.list().find((item) => item.id === task.id)!
    expect(pending.retry?.attempt).toBe(2)
    const sessionId = pending.retry?.sessionId
    expect(sessionId).toBeTruthy()

    await service.pause(task.id, Date.now() + 60 * 60_000)
    // The scheduler pushes the queued retry to the pause end.
    await waitFor(() => {
      const current = service.list().find((item) => item.id === task.id)
      if (!current?.pausedUntil || !current.retry) return false
      return current.retry.at > Date.now() + 30 * 60_000
    })

    expect(await service.retryNow(task.id)).toMatchObject({ ok: true })
    await waitFor(() => service.runs(task.id).length >= 2 &&
      service.list().find((item) => item.id === task.id)?.running === false)

    const after = service.list().find((item) => item.id === task.id)!
    expect(after.retry).toBeUndefined()
    expect(after.pausedUntil).toBeUndefined()

    const second = JSON.parse(await readFile(join(bin, 'argv-2.json'), 'utf8')) as string[]
    expect(second).toContain('--resume')
    expect(second[second.indexOf('--resume') + 1]).toBe(sessionId)
    const retryRun = service.runs(task.id)[0]
    expect(retryRun.attempt).toBe(2)
    // A successful manual retry returns to the task's normal interval instead
    // of keeping the old queued retry time.
    expect(after.nextRun).toBe(retryRun.startedAt + 60_000)
  })

  it('rejects when there is no queued retry', async () => {
    const { project, service } = await fixture()
    const task = await createTask(project, service)
    const result = await service.retryNow(task.id)
    expect(result.ok).toBe(false)
    expect(result.message).toContain('没有待重试')
  })

  it('keeps the queued retry and does not start a run when saving fails', async () => {
    const { project, service } = await fixture({
      failFirst: true,
      service: { tickMs: 60_000 }
    })
    const task = await createTask(project, service)
    await service.runNow(task.id)
    await waitFor(() => {
      const current = service.list().find((item) => item.id === task.id)
      return current?.lastRun?.status === 'failed' && Boolean(current.retry) && !current.running
    })
    const before = service.list().find((item) => item.id === task.id)!

    const save = vi.spyOn(service as unknown as { save(): Promise<void> }, 'save')
      .mockRejectedValueOnce(new Error('disk full'))
    try {
      await expect(service.retryNow(task.id)).rejects.toThrow('disk full')
    } finally {
      save.mockRestore()
    }

    const after = service.list().find((item) => item.id === task.id)!
    expect(after.retry).toEqual(before.retry)
    expect(after.running).toBe(false)
    expect(service.runs(task.id)).toHaveLength(1)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(service.runs(task.id)).toHaveLength(1)
  })

  it('blocks task edits while run now is saving the queued retry state', async () => {
    const { project, service } = await fixture({
      failFirst: true,
      service: { tickMs: 60_000 }
    })
    const task = await createTask(project, service)
    await service.runNow(task.id)
    await waitFor(() => {
      const current = service.list().find((item) => item.id === task.id)
      return current?.lastRun?.status === 'failed' && Boolean(current.retry) && !current.running
    })

    const proto = Object.getPrototypeOf(service) as { save(): Promise<void> }
    const originalSave = proto.save.bind(service)
    let releaseSave: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { releaseSave = resolve })
    let enteredSave: () => void = () => undefined
    const saveEntered = new Promise<void>((resolve) => { enteredSave = resolve })
    const save = vi.spyOn(service as unknown as { save(): Promise<void> }, 'save')
      .mockImplementationOnce(async () => {
        enteredSave()
        await gate
        await originalSave()
      })
    const run = service.runNow(task.id)
    try {
      await saveEntered
      await expect(service.setEnabled(task.id, false)).rejects.toThrow('任务正在运行')
    } finally {
      releaseSave()
      await run
      save.mockRestore()
    }
    await waitFor(() => service.runs(task.id).length === 2 &&
      service.list().find((item) => item.id === task.id)?.running === false)
  })

  it('keeps the queued retry when run now fails to save', async () => {
    const { project, service } = await fixture({
      failFirst: true,
      service: { tickMs: 60_000 }
    })
    const task = await createTask(project, service)
    await service.runNow(task.id)
    await waitFor(() => {
      const current = service.list().find((item) => item.id === task.id)
      return current?.lastRun?.status === 'failed' && Boolean(current.retry) && !current.running
    })
    const before = service.list().find((item) => item.id === task.id)!

    const save = vi.spyOn(service as unknown as { save(): Promise<void> }, 'save')
      .mockRejectedValueOnce(new Error('disk full'))
    try {
      await expect(service.runNow(task.id)).rejects.toThrow('disk full')
    } finally {
      save.mockRestore()
    }

    const after = service.list().find((item) => item.id === task.id)!
    expect(after.retry).toEqual(before.retry)
    expect(after.running).toBe(false)
    expect(service.runs(task.id)).toHaveLength(1)
  })

  it('stores per-task timeout and retry settings with defaults and validation', async () => {
    const { project, service } = await fixture()
    const task = await createTask(project, service)
    expect(task.timeoutMinutes).toBe(60)
    expect(task.retryMinutes).toBe(5)
    expect(task.maxRetries).toBe(2)

    const custom = await createTask(project, service, {
      name: '自定义',
      timeoutMinutes: 90,
      retryMinutes: 7,
      maxRetries: 1
    })
    expect(custom.timeoutMinutes).toBe(90)
    expect(custom.retryMinutes).toBe(7)
    expect(custom.maxRetries).toBe(1)

    await expect(service.update(custom.id, { ...custom, timeoutMinutes: 1 }))
      .rejects.toThrow('5–180')
    await expect(service.update(custom.id, { ...custom, retryMinutes: 0 }))
      .rejects.toThrow('1–60')
    await expect(service.update(custom.id, { ...custom, maxRetries: 11 }))
      .rejects.toThrow('0–10')
  })

  it('maps timeout minutes to milliseconds', () => {
    expect(taskTimeoutMs(undefined)).toBe(60 * 60_000)
    expect(taskTimeoutMs(5)).toBe(5 * 60_000)
    expect(taskTimeoutMs(90)).toBe(90 * 60_000)
  })

  it('stops a run at the configured timeout', async () => {
    const { project, service } = await fixture({
      hang: true,
      service: { timeoutMs: 300 }
    })
    const task = await createTask(project, service)
    await service.runNow(task.id)
    await waitFor(() => service.list().find((item) => item.id === task.id)?.lastRun?.status === 'timeout')
  })
})