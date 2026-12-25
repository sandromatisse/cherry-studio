import { mockBuiltinPlugins } from '@test-helpers/builtinPlugins'
import type { ToolExecutionOptions } from 'ai'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { application } from '@application'

import { ToolRegistry } from '../../registry'
import { registerBuiltinTools } from '../registerBuiltinTools'
import { createWorkHandoffToolEntry, workHandoffInputSchema } from '../WorkHandoffTool'

const input = { task: 'Crea l’app Bench Log e compilala', folder: 'D:\\Prove\\B' }

function select(assistant: unknown) {
  const reg = new ToolRegistry()
  registerBuiltinTools(reg)
  return reg
    .selectActive({ mcpToolIds: new Set(), assistant: assistant as never })
    .find((entry) => entry.name === 'start_work_session')
}

describe('start_work_session (chat → Lavoro)', () => {
  const get = vi.mocked(application.get)
  const originalGet = get.getMockImplementation()!
  afterEach(() => get.mockImplementation(originalGet))

  // Catches the Android test failure: a chat without files or terminal had no way to pass the work on.
  it('is offered upfront in assistant chats and nowhere else', () => {
    expect(select({ id: 'a1', settings: {} })).toMatchObject({ defer: 'never' })
    expect(select(undefined)).toBeUndefined()
    mockBuiltinPlugins(['builtin.work'])
    expect(select({ id: 'a1', settings: {} })).toBeUndefined()
  })

  // Catches a hand-over that would start work in a folder the user never approved.
  it('asks the user before each call and refuses to run on a call nobody approved', async () => {
    const startWork = vi.fn()
    get.mockImplementation((name) => (name === 'MatisseSyncService' ? ({ startWork } as never) : originalGet(name)))
    const entry = select({ id: 'a1', settings: {} })!
    expect(entry.tool.needsApproval).toBe(true)
    const options = { toolCallId: 'call-1', messages: [], experimental_context: {} } as ToolExecutionOptions
    await expect(Promise.resolve().then(() => entry.tool.execute!(input, options))).rejects.toThrow(
      /requires new approval/
    )
    expect(startWork).not.toHaveBeenCalled()
  })

  // Catches an approval that could never match: a default or trim would change the input after the user saw it.
  it('keeps the input exactly as the model wrote it', () => {
    const raw = { task: '  compito ', folder: ' D:\\X ', agent: 'segretaria' }
    expect(workHandoffInputSchema.parse(raw)).toEqual(raw)
    expect(workHandoffInputSchema.parse(input)).toEqual(input)
    expect(() => workHandoffInputSchema.parse({ ...input, agent: 'root' })).toThrow()
    expect(() => workHandoffInputSchema.parse({ ...input, extra: 1 })).toThrow()
  })

  it('passes the attachments of the message and tells the model where the work went', async () => {
    const result = { sessionId: 's1', agentName: 'Sviluppatore GruppoUno', folder: 'D:\\Prove\\B', attachments: 1 }
    const startWork = vi.fn(async () => result)
    get.mockImplementation((name) => (name === 'MatisseSyncService' ? ({ startWork } as never) : originalGet(name)))
    const { tool } = createWorkHandoffToolEntry()
    const attachment = { fileEntryId: 'f1', handle: 'INCARICO.md', displayName: 'INCARICO.md' }
    const options = {
      toolCallId: 'call-1',
      messages: [],
      experimental_context: { requestId: 'r1', fileAttachments: [attachment] }
    } as ToolExecutionOptions

    const output = await tool.execute!(input, options)

    expect(startWork).toHaveBeenCalledWith({ ...input, attachments: [attachment] })
    expect(await tool.toModelOutput!({ toolCallId: 'call-1', input, output })).toEqual({
      type: 'text',
      value: expect.stringMatching(
        /session s1 with Sviluppatore GruppoUno in D:\\Prove\\B, with 1 attachment.*Do not repeat/
      )
    })
  })
})
