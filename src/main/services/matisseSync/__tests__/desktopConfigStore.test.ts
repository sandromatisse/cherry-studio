import { setupTestDatabase } from '@test-helpers/db'
import { MockMainPreferenceServiceUtils } from '@test-mocks/main/PreferenceService'
import { beforeEach, describe, expect, it } from 'vitest'

import { DesktopConfigStore } from '../desktopConfigStore'

const deepseek = {
  providerId: 'deepseek',
  updatedAt: 2000,
  provider: {
    presetProviderId: 'deepseek',
    name: 'DeepSeek',
    apiKeys: [{ id: 'k1', key: 'sk-dal-telefono', isEnabled: true }],
    isEnabled: true
  },
  models: [{ modelId: 'deepseek-chat', presetModelId: 'deepseek-chat', isEnabled: true }]
}

describe('DesktopConfigStore', () => {
  const dbh = setupTestDatabase()
  const store = new DesktopConfigStore()

  beforeEach(() => MockMainPreferenceServiceUtils.resetMocks())

  it('creates a provider from the phone with its key and model, then exports it the same way', async () => {
    await store.applyProviders([deepseek])

    await expect(store.exportProviders()).resolves.toEqual([
      expect.objectContaining({
        providerId: 'deepseek',
        provider: expect.objectContaining({ apiKeys: deepseek.provider.apiKeys, isEnabled: true }),
        models: [expect.objectContaining({ modelId: 'deepseek-chat', isEnabled: true })]
      })
    ])
    const row = dbh.sqlite.prepare('SELECT id FROM user_model WHERE provider_id = ?').get('deepseek')
    expect(row).toEqual({ id: 'deepseek::deepseek-chat' })
  })

  it('replaces keys and switches off models the phone no longer uses', async () => {
    await store.applyProviders([
      {
        ...deepseek,
        models: [
          ...deepseek.models,
          { modelId: 'deepseek-reasoner', presetModelId: 'deepseek-reasoner', isEnabled: true }
        ]
      }
    ])
    await store.applyProviders([
      { ...deepseek, provider: { ...deepseek.provider, apiKeys: [{ id: 'k2', key: 'sk-nuova', isEnabled: true }] } }
    ])

    const [entry] = await store.exportProviders()
    expect(entry.provider.apiKeys).toEqual([{ id: 'k2', key: 'sk-nuova', isEnabled: true }])
    expect(entry.models.map((model) => model.modelId)).toEqual(['deepseek-chat'])
  })

  it('a removed provider loses its keys and leaves the export', async () => {
    await store.applyProviders([deepseek])
    await store.removeProviders(['deepseek'])
    await expect(store.exportProviders()).resolves.toEqual([])
  })

  it('never takes or shares Cherry providers and providers bound to this computer', async () => {
    await store.applyProviders([
      { ...deepseek, providerId: 'cherryai', provider: { ...deepseek.provider, presetProviderId: 'cherryai' } },
      { ...deepseek, providerId: 'ollama', provider: { ...deepseek.provider, presetProviderId: 'ollama' } }
    ])
    await expect(store.exportProviders()).resolves.toEqual([])
  })

  it('the phone default model replaces a Cherry one everywhere the PC used it', async () => {
    MockMainPreferenceServiceUtils.setPreferenceValue('feature.quick_assistant.model_id', 'cherryai::qwen')
    MockMainPreferenceServiceUtils.setPreferenceValue('feature.translate.model_id', 'openrouter::scelto')
    await store.applySettings({ defaultModel: 'deepseek::deepseek-chat', fallbackModels: ['openrouter::x'] })

    expect(MockMainPreferenceServiceUtils.getPreferenceValue('chat.default_model_id')).toBe('deepseek::deepseek-chat')
    expect(MockMainPreferenceServiceUtils.getPreferenceValue('feature.quick_assistant.model_id')).toBe(
      'deepseek::deepseek-chat'
    )
    expect(MockMainPreferenceServiceUtils.getPreferenceValue('feature.translate.model_id')).toBe('openrouter::scelto')
    expect(MockMainPreferenceServiceUtils.getPreferenceValue('chat.retry.fallback_model_ids')).toEqual([
      'openrouter::x'
    ])
  })

  it('moves assistants off a Cherry model once the phone default model exists here', async () => {
    const at = 1000
    dbh.sqlite
      .prepare(
        "INSERT OR IGNORE INTO user_provider (provider_id, preset_provider_id, name, api_keys, is_enabled, order_key, created_at, updated_at) VALUES ('cherryai', 'cherryai', 'Cherry', '[]', 1, 'a0', ?, ?)"
      )
      .run(at, at)
    dbh.sqlite
      .prepare(
        "INSERT OR IGNORE INTO user_model (id, provider_id, model_id, preset_model_id, is_enabled, is_hidden, is_deprecated, order_key, created_at, updated_at) VALUES ('cherryai::qwen', 'cherryai', 'qwen', 'qwen', 1, 0, 0, 'a0', ?, ?)"
      )
      .run(at, at)
    dbh.sqlite
      .prepare(
        "INSERT INTO assistant (id, name, emoji, model_id, settings, order_key, created_at, updated_at) VALUES ('a-cherie', 'Cherie', '🍒', 'cherryai::qwen', '{}', 'a0', ?, ?)"
      )
      .run(at, at)
    await store.applyProviders([deepseek])

    await store.applySettings({ defaultModel: 'deepseek::deepseek-chat' })

    expect(dbh.sqlite.prepare("SELECT model_id FROM assistant WHERE id = 'a-cherie'").get()).toEqual({
      model_id: 'deepseek::deepseek-chat'
    })
  })

  it('shares the stored default model with its change time, but not a Cherry one', async () => {
    const put = (key: string, value: unknown, at: number) =>
      dbh.sqlite
        .prepare('INSERT OR REPLACE INTO preference (scope, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run('default', key, JSON.stringify(value), at, at)
    put('chat.default_model_id', 'deepseek::deepseek-chat', 4000)
    put('chat.retry.fallback_model_ids', ['cherryai::qwen', 'openrouter::x'], 5000)
    await expect(store.exportSettings()).resolves.toEqual({
      defaultModel: { value: 'deepseek::deepseek-chat', updatedAt: 4000 },
      fallbackModels: { value: ['openrouter::x'], updatedAt: 5000 }
    })
    put('chat.default_model_id', 'cherryai::qwen', 6000)
    await expect(store.exportSettings()).resolves.not.toHaveProperty('defaultModel')
  })

  it('shares web search choices and keys, and takes only providers this version knows', async () => {
    const put = (key: string, value: unknown, at: number) =>
      dbh.sqlite
        .prepare('INSERT OR REPLACE INTO preference (scope, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run('default', key, JSON.stringify(value), at, at)
    put('chat.web_search.default_search_keywords_provider', 'tavily', 7000)
    put('chat.web_search.provider_overrides', { tavily: { apiKeys: ['tv'] } }, 8000)
    await expect(store.exportSettings()).resolves.toMatchObject({
      webSearch: { value: { searchKeywords: 'tavily', overrides: { tavily: { apiKeys: ['tv'] } } }, updatedAt: 8000 }
    })

    await store.applySettings({
      webSearch: {
        searchKeywords: 'motore-futuro',
        fetchUrls: 'jina',
        overrides: { exa: { apiKeys: ['ex'] }, futuro: {} }
      }
    })
    expect(MockMainPreferenceServiceUtils.getPreferenceValue('chat.web_search.default_fetch_urls_provider')).toBe(
      'jina'
    )
    expect(MockMainPreferenceServiceUtils.getPreferenceValue('chat.web_search.provider_overrides')).toEqual({
      exa: { apiKeys: ['ex'] }
    })
    expect(
      MockMainPreferenceServiceUtils.getPreferenceValue('chat.web_search.default_search_keywords_provider')
    ).not.toBe('motore-futuro')
  })

  it('shares the user MCP connections without trust or built-in ones, and updates them by name', async () => {
    await store.applyMcpServers([
      {
        name: 'centrale',
        updatedAt: 1,
        server: { type: 'streamableHttp', baseUrl: 'https://centrale.example/mcp', isActive: true, isTrusted: true }
      }
    ])
    dbh.sqlite
      .prepare(
        "INSERT INTO mcp_server (id, name, type, is_active, created_at, updated_at) VALUES ('b1', 'interno', 'inMemory', 1, 1, 1)"
      )
      .run()

    const shared = await store.exportMcpServers()
    expect(shared).toEqual([
      expect.objectContaining({
        name: 'centrale',
        server: { type: 'streamableHttp', baseUrl: 'https://centrale.example/mcp', isActive: true }
      })
    ])
    expect(dbh.sqlite.prepare("SELECT is_trusted FROM mcp_server WHERE name = 'centrale'").get()).toEqual({
      is_trusted: null
    })

    await store.applyMcpServers([
      { name: 'centrale', updatedAt: 2, server: { type: 'streamableHttp', baseUrl: 'https://nuovo.example/mcp' } }
    ])
    expect(dbh.sqlite.prepare("SELECT count(*) AS n, base_url FROM mcp_server WHERE name = 'centrale'").get()).toEqual({
      n: 1,
      base_url: 'https://nuovo.example/mcp'
    })
  })
})
