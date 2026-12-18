import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApprovalBroker } from '../src/main/approvalBroker'
import { ScheduledTaskService } from '../src/main/scheduledTasks'
import type { HookRelayHandler, HookRelayLike } from '../src/main/hookRelay'
import type { ScheduledTask } from '@shared/types'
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

const REPLY_SCRIPT = [
  "const fs = require('node:fs')",
  "const path = require('node:path')",
  "const counter = path.join(__dirname, 'count')",
  "const count = fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) + 1 : 1",
  "fs.writeFileSync(counter, String(count))",
  "fs.writeFileSync(path.join(__dirname, 'argv-' + count + '.json'), JSON.stringify(process.argv.slice(2)))",
  "const replies = JSON.parse(fs.readFileSync(path.join(__dirname, 'replies.json'), 'utf8'))",
  "const entry = replies[Math.min(count - 1, replies.length - 1)]",
  "const nl = String.fromCharCode(10)",
  "const text = entry.ask ? '需要确认。' + nl + '```claudeview' + nl + JSON.stringify({ ask: entry.ask }) + nl + '```' : (entry.text || 'done')",
  "console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake' }))",
  "console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text }))"
].join('\n')

async function fixture(replies: unknown[], serviceOptions: {
  hookRelay?: HookRelayLike
  approvalBroker?: ApprovalBroker
  asksRequireHuman?: (task: ScheduledTask) => boolean
} = {}, script = REPLY_SCRIPT) {
  const dir = await tempDir()
  dirs.push(dir)
  const project = join(dir, 'project')
  const bin = join(dir, 'bin')
  const userData = join(dir, 'config')
  await mkdir(project)
  await mkdir(bin)
  await writeFile(join(bin, 'replies.json'), JSON.stringify(replies), 'utf8')
  const cli = await writeCmd(bin, 'fake-claude', script)
  process.env.CLAUDE_CLI_PATH = cli

  const notify = vi.fn()
  const service = new ScheduledTaskService({
    userData,
    notify,
    tickMs: 60_000,
    ...serviceOptions
  })
  services.push(service)
  await service.initialize()
  return { bin, project, userData, service, notify }
}

function createTask(
  project: string,
  service: ScheduledTaskService,
  extra: Record<string, unknown> = {}
) {
  return service.create({
    name: '无人值守任务',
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

describe('scheduled task unattended mode', () => {
  it('auto-approves permission requests and records them in the run log', async () => {
    const dir = await tempDir()
    dirs.push(dir)
    const project = join(dir, 'project')
    const bin = join(dir, 'bin')
    const userData = join(dir, 'config')
    await mkdir(project)
    await mkdir(bin)
    const cli = await writeCmd(bin, 'fake-claude', [
      "const fs = require('node:fs')",
      "const path = require('node:path')",
      "fs.writeFileSync(path.join(__dirname, 'argv.json'), JSON.stringify(process.argv.slice(2)))",
      "console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake' }))",
      "const release = path.join(__dirname, 'release')",
      "const started = Date.now()",
      "const timer = setInterval(() => {",
      "  if (fs.existsSync(release) || Date.now() - started > 15000) {",
      "    clearInterval(timer)",
      "    console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done' }))",
      "  }",
      "}, 20)"
    ].join('\n'))
    process.env.CLAUDE_CLI_PATH = cli

    let handler: HookRelayHandler | null = null
    const relay: HookRelayLike = {
      urlFor: (id) => `http://127.0.0.1:9/${id}`,
      register: (_id, next) => { handler = next },
      unregister: () => undefined
    }
    const broker = new ApprovalBroker()
    const service = new ScheduledTaskService({
      userData,
      hookRelay: relay,
      approvalBroker: broker,
      tickMs: 60_000
    })
    services.push(service)
    await service.initialize()
    const task = await createTask(project, service, { autoApprove: true })

    await service.runNow(task.id)
    await waitFor(() => service.list().find((item) => item.id === task.id)?.running === true &&
      handler !== null)

    const decision = handler!({
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf build' }
    })
    await expect(decision).resolves.toEqual({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'allow' }
      }
    })
    expect(broker.list()).toEqual([])

    await writeFile(join(bin, 'release'), '1')
    await waitFor(() => service.list().find((item) => item.id === task.id)?.lastRun?.status === 'success')
    const runs = service.runs(task.id)
    expect(runs).toHaveLength(1)
    const log = await service.readLog(task.id, runs[0].id)
    expect(log.content).toContain('[自动同意] Bash')
  })

  it('auto-answers with the recommended option and resumes the same session', async () => {
    const { bin, project, service } = await fixture([
      { ask: { title: '选哪个', text: '请选择', options: ['A', '推荐 B'] } },
      { text: 'done' }
    ])
    const task = await createTask(project, service, { autoApprove: true })

    await service.runNow(task.id)
    await waitFor(() => service.runs(task.id).length === 2 &&
      service.list().find((item) => item.id === task.id)?.running === false)

    const current = service.list().find((item) => item.id === task.id)!
    expect(current.pendingAsk).toBeUndefined()
    expect(service.asks()).toEqual([])

    const first = JSON.parse(await readFile(join(bin, 'argv-1.json'), 'utf8')) as string[]
    const sessionId = first[first.indexOf('--session-id') + 1]
    const second = JSON.parse(await readFile(join(bin, 'argv-2.json'), 'utf8')) as string[]
    expect(second[second.indexOf('--resume') + 1]).toBe(sessionId)
    expect(second[second.indexOf('-p') + 1]).toContain('推荐 B')

    const askRun = service.runs(task.id)[1]
    const log = await service.readLog(task.id, askRun.id)
    expect(log.content).toContain('[自动回答]')
  })

  it('hides the intermediate run from the inbox while auto-answering continues', async () => {
    const script = [
      "const fs = require('node:fs')",
      "const path = require('node:path')",
      "const counter = path.join(__dirname, 'count')",
      "const count = fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) + 1 : 1",
      "fs.writeFileSync(counter, String(count))",
      "fs.writeFileSync(path.join(__dirname, 'argv-' + count + '.json'), JSON.stringify(process.argv.slice(2)))",
      "console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake' }))",
      "if (count === 1) {",
      "  const nl = String.fromCharCode(10)",
      "  const ask = { title: '选哪个', text: '请选择', options: ['A', 'B'] }",
      "  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '需要确认。' + nl + '```claudeview' + nl + JSON.stringify({ ask }) + nl + '```' }))",
      "} else {",
      "  const release = path.join(__dirname, 'release-2')",
      "  const timer = setInterval(() => {",
      "    if (fs.existsSync(release)) {",
      "      clearInterval(timer)",
      "      console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done' }))",
      "    }",
      "  }, 20)",
      "}"
    ].join('\n')
    const { bin, project, service } = await fixture([], {}, script)
    const task = await createTask(project, service, { autoApprove: true })

    await service.runNow(task.id)
    await waitFor(() => service.runs(task.id).length === 1 &&
      !service.list().find((item) => item.id === task.id)?.pendingAsk)
    // The auto-answer continuation is running; the first run is not the final result.
    expect(service.inbox()).toEqual([])

    await writeFile(join(bin, 'release-2'), '1')
    await waitFor(() => service.runs(task.id).length === 2 &&
      service.list().find((item) => item.id === task.id)?.running === false)
    expect(service.inbox()).toHaveLength(1)
  })

  it('uses the fallback instruction when the question has no options', async () => {
    const { bin, project, service } = await fixture([
      { ask: { title: '选哪个', text: '请选择' } },
      { text: 'done' }
    ])
    const task = await createTask(project, service, { autoApprove: true })

    await service.runNow(task.id)
    await waitFor(() => service.runs(task.id).length === 2 &&
      service.list().find((item) => item.id === task.id)?.running === false)

    expect(service.list().find((item) => item.id === task.id)?.pendingAsk).toBeUndefined()
    const second = JSON.parse(await readFile(join(bin, 'argv-2.json'), 'utf8')) as string[]
    expect(second[second.indexOf('-p') + 1]).toContain('无人值守模式')
  })

  it('stops auto-answering at the configured limit and leaves a pending ask', async () => {
    const { project, service } = await fixture([
      { ask: { title: '选哪个', text: '请选择', options: ['A', 'B'] } }
    ])
    const task = await createTask(project, service, { autoApprove: true, autoAnswerLimit: 2 })

    await service.runNow(task.id)
    await waitFor(() => service.runs(task.id).length === 3 &&
      Boolean(service.list().find((item) => item.id === task.id)?.pendingAsk))

    expect(service.runs(task.id)).toHaveLength(3)
    expect(service.list().find((item) => item.id === task.id)?.pendingAsk?.title).toBe('选哪个')
  })

  it('defaults and validates the auto answer limit', async () => {
    const { project, service } = await fixture([{ text: 'done' }])
    const task = await createTask(project, service, { autoApprove: true })
    expect(task.autoApprove).toBe(true)
    expect(task.autoAnswerLimit).toBe(3)

    await expect(service.update(task.id, { ...task, autoAnswerLimit: 0 }))
      .rejects.toThrow('1–20')
    const updated = await service.update(task.id, { ...task, autoAnswerLimit: 5 })
    expect(updated.autoAnswerLimit).toBe(5)

    const command = await service.create({
      name: '命令任务',
      enabled: true,
      projectPath: project,
      type: 'command',
      command: 'echo ok',
      autoApprove: true,
      schedule: { kind: 'interval', minutes: 60 }
    })
    expect(command.autoApprove).toBeUndefined()
    expect(command.autoAnswerLimit).toBeUndefined()
  })

  it('holds the first ask for a human when asksRequireHuman is on', async () => {
    const { project, service } = await fixture(
      [
        { ask: { title: '选哪个', text: '请选择', options: ['A', '推荐 B'] } },
        { text: 'done' }
      ],
      { asksRequireHuman: () => true }
    )
    const task = await createTask(project, service, { autoApprove: true, autoAnswerLimit: 3 })

    await service.runNow(task.id)
    await waitFor(() => {
      const current = service.list().find((item) => item.id === task.id)
      return Boolean(current?.pendingAsk) && current?.running === false
    })

    expect(service.runs(task.id)).toHaveLength(1)
    const current = service.list().find((item) => item.id === task.id)!
    expect(current.pendingAsk?.title).toBe('选哪个')
    expect(current.pendingAsk?.options).toEqual(['A', '推荐 B'])
    const askRun = service.runs(task.id)[0]
    const log = await service.readLog(task.id, askRun.id)
    expect(log.content).toContain('[等待回答] 已启用飞书决策，等待人工回复')

    const answer = await service.answerAsk(task.id, { choice: 1 })
    expect(answer.ok).toBe(true)
    await waitFor(() => service.runs(task.id).length === 2 &&
      service.list().find((item) => item.id === task.id)?.running === false)
    expect(service.list().find((item) => item.id === task.id)?.pendingAsk).toBeUndefined()
  })

  it('keeps auto-answering when asksRequireHuman is off', async () => {
    const { project, service } = await fixture(
      [
        { ask: { title: '选哪个', text: '请选择', options: ['A', '推荐 B'] } },
        { text: 'done' }
      ],
      { asksRequireHuman: () => false }
    )
    const task = await createTask(project, service, { autoApprove: true })

    await service.runNow(task.id)
    await waitFor(() => service.runs(task.id).length === 2 &&
      service.list().find((item) => item.id === task.id)?.running === false)
    expect(service.list().find((item) => item.id === task.id)?.pendingAsk).toBeUndefined()
  })

  it('holds asks for a human when the task enables feishuDecision', async () => {
    const { project, service } = await fixture(
      [
        { ask: { title: '选哪个', text: '请选择', options: ['A', '推荐 B'] } },
        { text: 'done' }
      ],
      { asksRequireHuman: (task) => task.feishuDecision === true }
    )
    const task = await createTask(project, service, {
      autoApprove: true,
      feishuDecision: true,
      autoAnswerLimit: 3
    })

    await service.runNow(task.id)
    await waitFor(() => {
      const current = service.list().find((item) => item.id === task.id)
      return Boolean(current?.pendingAsk) && current?.running === false
    })

    expect(service.runs(task.id)).toHaveLength(1)
    const current = service.list().find((item) => item.id === task.id)!
    expect(current.pendingAsk?.title).toBe('选哪个')
    expect(current.pendingAsk?.options).toEqual(['A', '推荐 B'])
    const log = await service.readLog(task.id, service.runs(task.id)[0].id)
    expect(log.content).toContain('[等待回答] 已启用飞书决策，等待人工回复')

    const answer = await service.answerAsk(task.id, { choice: 1 })
    expect(answer.ok).toBe(true)
    await waitFor(() => service.runs(task.id).length === 2 &&
      service.list().find((item) => item.id === task.id)?.running === false)
    expect(service.list().find((item) => item.id === task.id)?.pendingAsk).toBeUndefined()
  })

  it('auto-answers normally when feishuDecision is not enabled for the task', async () => {
    const { project, service } = await fixture(
      [
        { ask: { title: '选哪个', text: '请选择', options: ['A', '推荐 B'] } },
        { text: 'done' }
      ],
      { asksRequireHuman: (task) => task.feishuDecision === true }
    )
    const task = await createTask(project, service, { autoApprove: true })

    await service.runNow(task.id)
    await waitFor(() => service.runs(task.id).length === 2 &&
      service.list().find((item) => item.id === task.id)?.running === false)
    expect(service.list().find((item) => item.id === task.id)?.pendingAsk).toBeUndefined()
  })
})