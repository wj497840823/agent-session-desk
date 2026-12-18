import { mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { tempDir } from './helpers'
import {
  describeHermesHome,
  hermesHomeDir,
  hermesStateDbPath,
  listHermesSessions
} from '../src/main/hermesSessions'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  dirs.length = 0
})

describe('Hermes 数据目录解析', () => {
  it('空路径回落到默认 ~/.hermes', () => {
    expect(hermesHomeDir('')).toBe(join(homedir(), '.hermes'))
    expect(hermesStateDbPath('')).toBe(join(homedir(), '.hermes', 'state.db'))
    expect(hermesHomeDir(undefined)).toBe(join(homedir(), '.hermes'))
  })

  it('支持 ~ 展开', () => {
    expect(hermesHomeDir('~')).toBe(homedir())
    expect(hermesHomeDir('~/custom-hermes')).toBe(join(homedir(), 'custom-hermes'))
    expect(hermesStateDbPath('~/profiles/work')).toBe(
      join(homedir(), 'profiles', 'work', 'state.db')
    )
  })

  it('直接填 state.db 路径也认', () => {
    const dir = resolve('hermes-data')
    const configured = join(dir, 'state.db')
    expect(hermesHomeDir(configured)).toBe(dir)
    expect(hermesStateDbPath(configured)).toBe(configured)
  })

  it('describeHermesHome 报存在性', async () => {
    const dir = await tempDir()
    dirs.push(dir)
    const empty = describeHermesHome(dir)
    expect(empty.exists).toBe(false)
    expect(empty.dbPath).toBe(join(dir, 'state.db'))

    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'state.db'), '')
    const found = describeHermesHome(dir)
    expect(found.exists).toBe(true)
  })

  it('listHermesSessions 用自定义目录读库', async () => {
    const dir = await tempDir()
    dirs.push(dir)
    // 无库时返回空数组，不能抛错
    expect(listHermesSessions(10, dir)).toEqual([])
    expect(listHermesSessions(10, join(dir, 'nope'))).toEqual([])
  })
})