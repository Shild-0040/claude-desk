// Environment for a fresh interactive terminal. Strip every marker that would make
// the new Claude process believe it is a nested worker of another session.
export function cleanChildEnv(source = process.env, { terminal = false } = {}) {
  const env = { ...source };
  for (const k of [
    'CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_EFFORT', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT', 'CLAUDE_CODE_SESSION_ID',
    'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_CHILD_NOTES_DIR', 'CLAUDE_CODE_EXECPATH',
    'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_AGENT_LIST_IN_MESSAGES',
  ]) delete env[k];
  if (terminal) {
    for (const k of ['TMUX', 'TMUX_PANE', 'CLAUDE_CONFIG_DIR_DISABLED']) delete env[k];
    env.TERM = env.TERM || 'xterm-256color';
    env.LANG = env.LANG || 'en_US.UTF-8';
    const have = String(env.PATH || '').split(':');
    for (const p of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']) if (!have.includes(p)) have.push(p);
    env.PATH = have.join(':');
  }
  return env;
}
