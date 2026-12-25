import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { setupTestDatabase } from '@test-helpers/db'

import '@data/services/AgentGlobalSkillService'
import { MockMainPreferenceServiceUtils } from '@test-mocks/main/PreferenceService'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { application } from '@application'
import { agentService } from '@data/services/AgentService'
import { agentWorkspaceService } from '@data/services/AgentWorkspaceService'
import { assistantDataService } from '@data/services/AssistantService'
import { DEFAULT_ASSISTANT_SETTINGS } from '@shared/data/types/assistant'

import { DesktopConfigStore } from '../desktopConfigStore'
import {
  CHAT_TOOLS_NOTE,
  CHAT_TOOLS_NOTE_V1,
  DEVELOPER_NAME,
  ensureMatisseTools,
  ensureWorkAgent,
  SECRETARY_INSTRUCTIONS,
  SECRETARY_INSTRUCTIONS_V1,
  SECRETARY_NAME
} from '../matisseTools'

const deepseek = {
  providerId: 'deepseek',
  updatedAt: 1,
  provider: {
    presetProviderId: 'deepseek',
    name: 'DeepSeek',
    apiKeys: [{ id: 'k1', key: 'sk-prova', isEnabled: true }],
    isEnabled: true
  },
  models: [{ modelId: 'deepseek-v4-pro', presetModelId: 'deepseek-v4-pro', isEnabled: true }]
}

describe('ensureMatisseTools', () => {
  const dbh = setupTestDatabase()
  let root: string

  const getPath = vi.mocked(application.getPath)
  const get = vi.mocked(application.get)
  const originalGetPath = getPath.getMockImplementation()!
  const originalGet = get.getMockImplementation()!

  beforeEach(() => {
    MockMainPreferenceServiceUtils.resetMocks()
    root = mkdtempSync(join(tmpdir(), 'matisse-tools-'))
    getPath.mockImplementation((key, filename) =>
      key === 'sys.documents' || key === 'feature.agents.data'
        ? join(root, key, filename ?? '')
        : originalGetPath(key, filename)
    )
    const storage = {
      registerWorkspace: (path: string, options: { name?: string }) =>
        agentWorkspaceService.findOrCreateByPath(path, options)
    }
    get.mockImplementation((name) => (name === 'AgentWorkspaceStorageService' ? (storage as never) : originalGet(name)))
  })

  afterEach(() => {
    getPath.mockImplementation(originalGetPath)
    get.mockImplementation(originalGet)
    rmSync(root, { recursive: true, force: true })
  })

  function secretaries() {
    return dbh.sqlite.prepare('SELECT id, model, instructions FROM agent WHERE name = ?').all(SECRETARY_NAME) as {
      id: string
      model: string
      instructions: string
    }[]
  }

  it('gives each assistant web search and the tools note once, leaving later choices alone', async () => {
    const cherie = assistantDataService.create({
      name: 'Cherie',
      prompt: 'Sei Cherie.',
      settings: { ...DEFAULT_ASSISTANT_SETTINGS, enableWebSearch: false }
    })

    await ensureMatisseTools()
    const equipped = assistantDataService.getById(cherie.id)
    expect(equipped.settings.enableWebSearch).toBe(true)
    expect(equipped.prompt).toBe(`Sei Cherie.\n\n${CHAT_TOOLS_NOTE}`)

    assistantDataService.update(cherie.id, {
      prompt: 'Sei Cherie.',
      settings: { ...equipped.settings, enableWebSearch: false }
    })
    const later = assistantDataService.create({
      name: 'Nuovo',
      settings: { ...DEFAULT_ASSISTANT_SETTINGS, enableWebSearch: false }
    })
    await ensureMatisseTools()

    expect(assistantDataService.getById(cherie.id)).toMatchObject({
      prompt: 'Sei Cherie.',
      settings: { enableWebSearch: false }
    })
    expect(assistantDataService.getById(later.id)).toMatchObject({
      prompt: CHAT_TOOLS_NOTE,
      settings: { enableWebSearch: true }
    })
  })

  it('creates the secretary with DeepSeek and her folder as soon as a usable model exists, only once', async () => {
    await ensureMatisseTools()
    expect(secretaries()).toEqual([])

    await new DesktopConfigStore().applyProviders([deepseek])
    await ensureMatisseTools()
    await ensureMatisseTools()

    const created = secretaries()
    expect(created).toEqual([
      expect.objectContaining({
        model: 'deepseek::deepseek-v4-pro',
        instructions: expect.stringContaining('Quando manca')
      })
    ])
    expect(statSync(join(root, 'sys.documents', 'GruppoUno')).isDirectory()).toBe(true)
    const workspace = dbh.sqlite.prepare("SELECT name FROM agent_workspace WHERE type = 'user'").all()
    expect(workspace).toEqual([{ name: 'GruppoUno' }])

    agentService.deleteAgent(created[0].id)
    await ensureMatisseTools()
    expect(secretaries().filter((row) => agentService.getLifecycleState(row.id) === 'active')).toEqual([])
  })

  it('brings the secretary to the new instructions only while the user has not edited them', async () => {
    await new DesktopConfigStore().applyProviders([deepseek])
    await ensureMatisseTools()
    const [{ id }] = secretaries()
    agentService.updateAgent(id, { instructions: SECRETARY_INSTRUCTIONS_V1 })

    await ensureMatisseTools()
    expect(agentService.getAgent(id)?.instructions).toBe(SECRETARY_INSTRUCTIONS)

    agentService.updateAgent(id, { instructions: 'Le mie istruzioni' })
    await ensureMatisseTools()
    expect(agentService.getAgent(id)?.instructions).toBe('Le mie istruzioni')
  })

  // Catches chats that keep telling the user to copy the request into Lavoro by hand.
  it('moves the old tools note to the one that hands work to Lavoro, leaving edited prompts alone', async () => {
    const old = assistantDataService.create({ name: 'Vecchia', prompt: `Sei Cherie.\n\n${CHAT_TOOLS_NOTE_V1}` })
    const edited = assistantDataService.create({ name: 'Mia', prompt: 'Le mie regole.' })
    dbh.sqlite
      .prepare("INSERT INTO app_state (key, value, created_at, updated_at) VALUES ('matisse.tools', ?, 1, 1)")
      .run(JSON.stringify({ assistantsDone: [old.id, edited.id] }))

    await ensureMatisseTools()

    expect(assistantDataService.getById(old.id).prompt).toBe(`Sei Cherie.\n\n${CHAT_TOOLS_NOTE}`)
    expect(assistantDataService.getById(edited.id).prompt).toBe('Le mie regole.')
    expect(CHAT_TOOLS_NOTE).toContain('start_work_session')
  })

  it('creates the developer next to the secretary, and brings either back when a hand-over needs it', async () => {
    await new DesktopConfigStore().applyProviders([deepseek])
    await ensureMatisseTools()
    const developer = () =>
      (
        dbh.sqlite.prepare('SELECT id, instructions FROM agent WHERE name = ?').all(DEVELOPER_NAME) as {
          id: string
          instructions: string
        }[]
      ).filter((row) => agentService.getLifecycleState(row.id) === 'active')
    expect(developer()).toEqual([expect.objectContaining({ instructions: expect.stringContaining('Comandi lunghi') })])

    const first = await ensureWorkAgent('sviluppatore')
    expect(first).toEqual({ id: developer()[0].id, name: DEVELOPER_NAME })
    agentService.deleteAgent(first.id)
    await ensureMatisseTools()
    expect(developer()).toEqual([])

    const back = await ensureWorkAgent('sviluppatore')
    expect(back.id).not.toBe(first.id)
    expect(developer()).toEqual([expect.objectContaining({ id: back.id })])
    expect((await ensureWorkAgent('segretaria')).name).toBe(SECRETARY_NAME)
  })

  it('moves a Cherry default model to DeepSeek, and leaves any other choice alone', async () => {
    await new DesktopConfigStore().applyProviders([deepseek])
    MockMainPreferenceServiceUtils.setPreferenceValue('chat.default_model_id', 'cherryai::qwen')
    await ensureMatisseTools()
    expect(MockMainPreferenceServiceUtils.getPreferenceValue('chat.default_model_id')).toBe('deepseek::deepseek-v4-pro')

    MockMainPreferenceServiceUtils.setPreferenceValue('chat.default_model_id', 'openrouter::scelto')
    await ensureMatisseTools()
    expect(MockMainPreferenceServiceUtils.getPreferenceValue('chat.default_model_id')).toBe('openrouter::scelto')
  })
})
