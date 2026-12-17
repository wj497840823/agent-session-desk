export const SESSION_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function formatExecutable(executable: string): string {
  return executable.includes(' ') ? `"${executable}"` : executable
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function appleScriptString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function validate(projectPath: string, sessionId: string): void {
  if (!SESSION_ID_RE.test(sessionId)) {
    throw new Error('非法会话 ID')
  }
  if (!projectPath || projectPath.includes('"')) {
    throw new Error('非法项目路径')
  }
}

export function buildResumeCommand(
  projectPath: string,
  sessionId: string,
  executable = 'claude',
  platform: NodeJS.Platform = process.platform
): string {
  validate(projectPath, sessionId)
  if (platform === 'win32') {
    return `cd /d "${projectPath}" && ${formatExecutable(executable)} --resume ${sessionId}`
  }
  return `cd ${shellQuote(projectPath)} && ${shellQuote(executable)} --resume ${sessionId}`
}

export function buildResumeSpawnArgs(
  projectPath: string,
  sessionId: string,
  executable = 'claude',
  platform: NodeJS.Platform = process.platform
): {
  file: string
  args: string[]
} {
  validate(projectPath, sessionId)
  if (platform === 'darwin') {
    const script = `cd ${shellQuote(projectPath)} && ${shellQuote(executable)} --resume ${sessionId}`
    return {
      file: 'osascript',
      args: [
        '-e',
        `tell application "Terminal" to do script ${appleScriptString(script)}`,
        '-e',
        'tell application "Terminal" to activate'
      ]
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