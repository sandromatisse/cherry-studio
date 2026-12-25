import { CHERRY_MCP_SERVER } from '@shared/ai/tools/cherryToolIdentity'

/** Matisse: the chat tool that hands work needing files, commands or builds to Lavoro. Each call asks first. */
export const WORK_HANDOFF_TOOL = 'start_work_session'

export const workMcp = {
  key: 'mcp',
  name: CHERRY_MCP_SERVER.WORK,
  promptTools: [WORK_HANDOFF_TOOL],
  tools: [WORK_HANDOFF_TOOL]
} as const

export const workPlugin = {
  id: 'builtin.work',
  aiSdk: ['createWorkHandoffToolEntry'],
  displayName: 'Lavoro',
  skills: [],
  runtimeOnly: false,
  mcpServers: [workMcp]
} as const
