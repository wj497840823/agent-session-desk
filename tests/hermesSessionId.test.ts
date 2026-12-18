import { describe, expect, it } from 'vitest'
import { ANY_SESSION_ID_RE, HERMES_SESSION_ID_RE, parseSessionKey } from '../src/main/validation'

describe('Hermes 会话标识修复', () => {
  it('接受 Hermes 时间戳会话 ID', () => {
    expect(HERMES_SESSION_ID_RE.test('20261218_102858_37e03d')).toBe(true)
    expect(ANY_SESSION_ID_RE.test('20261218_102858_37e03d')).toBe(true)
  })

  it('仍接受 Claude UUID', () => {
    expect(ANY_SESSION_ID_RE.test('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')).toBe(true)
  })

  it('拒绝路径穿越式非法 ID', () => {
    expect(ANY_SESSION_ID_RE.test('../../etc/passwd')).toBe(false)
    expect(ANY_SESSION_ID_RE.test('foo/bar')).toBe(false)
    expect(ANY_SESSION_ID_RE.test('')).toBe(false)
  })

  it('parseSessionKey 解析 Hermes 复合键', () => {
    const parsed = parseSessionKey('Users-JIA-proj/20261218_102858_37e03d')
    expect(parsed).toEqual({ projectKey: 'Users-JIA-proj', sessionId: '20261218_102858_37e03d' })
  })

  it('parseSessionKey 解析 Claude UUID 复合键', () => {
    const parsed = parseSessionKey('Users-JIA-proj/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
    expect(parsed?.sessionId).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
  })
})
