/**
 * Matisse Studio: `start_work_session` hands work a chat cannot do (files, commands, builds) to Lavoro. The
 * `builtin.work` plugin asks the user before each call by default; the approval card shows the folder.
 */
import { tool } from 'ai'
import * as z from 'zod'

import { application } from '@application'
import { WORK_HANDOFF_TOOL } from '@main/services/plugins/builtinAgentPlugins'

import { getToolCallContext } from '../context'
import type { ToolEntry } from '../types'

// No transforms or defaults: the approved call is matched against the model's raw input.
export const workHandoffInputSchema = z.strictObject({
  task: z
    .string()
    .min(1)
    .describe(
      'The complete task for the agent, in the user language: every requirement, constraint, path and deliverable, ' +
        'including the full text of attached instructions. The agent sees only this and the attachments of this message.'
    ),
  folder: z
    .string()
    .min(1)
    .describe('Absolute path of the working folder on this computer, e.g. D:\\Progetti\\MiaApp. Created if missing.'),
  agent: z
    .enum(['sviluppatore', 'segretaria'])
    .optional()
    .describe('sviluppatore (default): code, apps, scripts, builds and tests. segretaria: office and shop work.'),
  title: z.string().max(80).optional().describe('Short title for the Lavoro session.')
})

export const WORK_HANDOFF_DESCRIPTION = `Start the work in Lavoro: an agent on this computer with files, a terminal (PowerShell and bash), long-running processes and code execution, working in one folder.

Use it whenever the request needs files created or changed on the computer, commands or programs run, or a project built or tested (for example an Android app with Gradle). This chat cannot do those things itself, and the computer-use and browser tools must not stand in for a terminal or an editor. The user approves the folder before anything starts. Put the complete task in \`task\`; attachments of the user's message go along automatically. After it starts, tell the user that the work continues in Lavoro, where they can follow and answer it.`

const workHandoffTool = tool({
  title: 'Passa a Lavoro',
  description: WORK_HANDOFF_DESCRIPTION,
  inputSchema: workHandoffInputSchema,
  execute: async (input, options) => {
    const { request } = getToolCallContext(options)
    const result = await application
      .get('MatisseSyncService')
      .startWork({ ...input, attachments: request.fileAttachments ?? [] })
    return { started: true as const, ...result }
  },
  toModelOutput: ({ output }) => ({
    type: 'text',
    value:
      `Lavoro started: session ${output.sessionId} with ${output.agentName} in ${output.folder}` +
      (output.attachments ? `, with ${output.attachments} attachment(s)` : '') +
      '. Lavoro is now open on screen. Do not repeat the work here.'
  })
})

export function createWorkHandoffToolEntry(): ToolEntry {
  return {
    name: WORK_HANDOFF_TOOL,
    namespace: 'work',
    description: 'Hand work that needs files, commands or builds to Lavoro',
    // Offered upfront: a chat model seldom searches for a tool it does not know it has.
    defer: 'never',
    tool: workHandoffTool,
    applies: (scope) => scope.assistant !== undefined
  }
}
