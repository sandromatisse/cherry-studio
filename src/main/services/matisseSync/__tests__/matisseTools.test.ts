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
  ensureMatisseTools,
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
