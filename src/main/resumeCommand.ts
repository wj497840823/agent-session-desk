export const SESSION_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function formatExecutable(executable: string): string {
  return executable.includes(' ') ? `"${executable}"` : executable
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function appleScriptQuote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

export function buildResumeCommand(
  projectPath: string,
  sessionId: string,
  executable = 'claude'
): string {
  if (!SESSION_ID_RE.test(sessionId)) {
    throw new Error('非法会话 ID')
  }
  if (!projectPath || projectPath.includes('"')) {
    throw new Error('非法项目路径')
  }
  if (process.platform === 'win32') {
    return `cd /d "${projectPath}" && ${formatExecutable(executable)} --resume ${sessionId}`
  }
  return `cd ${shellQuote(projectPath)} && ${shellQuote(executable)} --resume ${sessionId}`
}

export function buildResumeSpawnArgs(
  sessionId: string,
  executable = 'claude',
  projectPath?: string
): {
  file: string
  args: string[]
} {
  if (!SESSION_ID_RE.test(sessionId)) {
    throw new Error('非法会话 ID')
  }
  if (process.platform === 'darwin') {
    const cdPart = projectPath ? `cd ${shellQuote(projectPath)} && ` : ''
    const command = `${cdPart}${shellQuote(executable)} --resume ${sessionId}`
    const script = `tell application "Terminal" to do script ${appleScriptQuote(command)}`
    return {
      file: '/usr/bin/osascript',
      args: ['-e', script]
    }
  }
  return {
    file: process.env.ComSpec || 'cmd.exe',
    args: [
      '/c',
      'start',
      '',
      'cmd.exe',
      '/k',
      `${formatExecutable(executable)} --resume ${sessionId}`
    ]
  }
}
