import { and, eq, inArray, isNull } from 'drizzle-orm'

import { application } from '@application'
import { notifyDataApiDataChange } from '@data/dataApiDataChange'
import { assistantTable } from '@data/db/schemas/assistant'
import { preferenceTable } from '@data/db/schemas/preference'
import { userModelTable } from '@data/db/schemas/userModel'
import { userProviderTable } from '@data/db/schemas/userProvider'
import type { DbOrTx } from '@data/db/types'
import { assistantDataService } from '@data/services/AssistantService'
import { mcpServerService } from '@data/services/McpServerService'
import { insertWithOrderKey } from '@data/services/utils/orderKey'
import type { CreateMcpServerDto } from '@shared/data/api/schemas/mcpServers'
import {
  WEB_SEARCH_PROVIDER_IDS,
  type WebSearchProviderId,
  type WebSearchProviderOverrides
} from '@shared/data/preference/preferenceTypes'
import { isManagedCherryProviderId } from '@shared/data/presets/cherryai'
import { createUniqueModelId } from '@shared/data/types/model'

import {
  type ConfigMcpServer,
  type ConfigModel,
  type ConfigProvider,
  type ConfigSetting,
  type ConfigSettingName,
  type ConfigStore,
  DEVICE_ONLY_PROVIDERS,
  MCP_FIELDS,
  MODEL_FIELDS,
  PROVIDER_FIELDS
} from './configSync'

const SETTING_KEYS = {
  defaultModel: 'chat.default_model_id',
  fallbackModels: 'chat.retry.fallback_model_ids'
} as const satisfies Partial<Record<ConfigSettingName, string>>

/** The web search choices and keys, under the same names on the phone. */
const WEB_SEARCH_KEYS = {
  searchKeywords: 'chat.web_search.default_search_keywords_provider',
  fetchUrls: 'chat.web_search.default_fetch_urls_provider',
  overrides: 'chat.web_search.provider_overrides'
} as const

const WEB_SEARCH_PROVIDERS: ReadonlySet<string> = new Set(WEB_SEARCH_PROVIDER_IDS)

function isWebSearchProvider(id: unknown): id is WebSearchProviderId {
  return typeof id === 'string' && WEB_SEARCH_PROVIDERS.has(id)
}

/** Connections that exist on their own on every device, or only make sense on this one. */
function isPortableMcpServer(server: {
  type?: string
  installSource?: string
  sourcePluginId?: string
  dxtPath?: string | null
}): boolean {
  if (server.type === 'inMemory' || server.sourcePluginId || server.dxtPath) return false
  return server.installSource !== 'builtin' && server.installSource !== 'plugin'
}

/** Places that fall back to a usable chat model when theirs needs a Cherry account. */
const FOLLOWS_DEFAULT_MODEL = ['feature.quick_assistant.model_id', 'feature.translate.model_id'] as const

/** Cherry's own providers and providers bound to this computer stay here. */
export function isPortableProvider(providerId: string): boolean {
  if (DEVICE_ONLY_PROVIDERS.has(providerId)) return false
  return !isManagedCherryProviderId(providerId) && !providerId.startsWith('cherryai')
}

function providerOfModel(uniqueId: unknown): string | null {
  if (typeof uniqueId !== 'string') return null
  const at = uniqueId.indexOf('::')
  return at > 0 ? uniqueId.slice(0, at) : null
}

function portableModel(uniqueId: unknown): boolean {
  const provider = providerOfModel(uniqueId)
  return provider !== null && isPortableProvider(provider)
}

function pick(source: object, fields: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const record = source as Record<string, unknown>
  for (const field of fields) if (record[field] !== undefined) out[field] = record[field]
  return out
}

/** The PC's providers, models and default model, as the settings sync sees them. */
export class DesktopConfigStore implements ConfigStore {
  async exportProviders(): Promise<ConfigProvider[]> {
    const db = application.get('DbService').getDb()
    const portable = db
      .select()
      .from(userProviderTable)
      .all()
      .filter(
        (row) =>
          isPortableProvider(row.providerId) &&
          ((row.apiKeys ?? []).length > 0 || row.isEnabled || row.presetProviderId === null)
      )
    if (portable.length === 0) return []
    const models = db
      .select()
      .from(userModelTable)
      .where(
        and(
          inArray(
            userModelTable.providerId,
            portable.map((row) => row.providerId)
          ),
          eq(userModelTable.isEnabled, true)
        )
      )
      .all()
    return portable.map((row) => {
      const own = models.filter((model) => model.providerId === row.providerId)
      return {
        providerId: row.providerId,
        updatedAt: Math.max(row.updatedAt, ...own.map((model) => model.updatedAt)),
        provider: pick(row, PROVIDER_FIELDS),
        models: own.map((model) => pick(model, MODEL_FIELDS) as ConfigModel)
      }
    })
  }

  async applyProviders(entries: ConfigProvider[]): Promise<void> {
    const usable = entries.filter((entry) => isPortableProvider(entry.providerId))
    if (usable.length === 0) return
    application.get('DbService').withWriteTx((tx) => {
      for (const entry of usable) applyOne(tx, entry)
    })
    notifyProviderChanges()
  }

  async removeProviders(providerIds: string[]): Promise<void> {
    const ids = providerIds.filter(isPortableProvider)
    if (ids.length === 0) return
    application.get('DbService').withWriteTx((tx) => {
      tx.update(userProviderTable)
        .set({ apiKeys: [], isEnabled: false })
        .where(inArray(userProviderTable.providerId, ids))
        .run()
      tx.update(userModelTable).set({ isEnabled: false }).where(inArray(userModelTable.providerId, ids)).run()
    })
    notifyProviderChanges()
  }

  async exportSettings(): Promise<Partial<Record<ConfigSettingName, ConfigSetting>>> {
    const rows = application
      .get('DbService')
      .getDb()
      .select()
      .from(preferenceTable)
      .where(
        and(
          eq(preferenceTable.scope, 'default'),
          inArray(preferenceTable.key, [...Object.values(SETTING_KEYS), ...Object.values(WEB_SEARCH_KEYS)])
        )
      )
      .all()
    const out: Partial<Record<ConfigSettingName, ConfigSetting>> = {}
    const webRows = Object.values(WEB_SEARCH_KEYS).map((key) => rows.find((candidate) => candidate.key === key))
    if (webRows.some(Boolean)) {
      const [search, fetch, overrides] = webRows
      out.webSearch = {
        value: {
          searchKeywords: search?.value ?? null,
          fetchUrls: fetch?.value ?? null,
          overrides: overrides?.value ?? {}
        },
        updatedAt: Math.max(...webRows.map((row) => row?.updatedAt ?? 0))
      }
    }
    for (const [name, key] of Object.entries(SETTING_KEYS) as [ConfigSettingName, string][]) {
      const row = rows.find((candidate) => candidate.key === key)
      if (!row) continue
      if (name === 'defaultModel' && portableModel(row.value)) {
        out[name] = { value: row.value, updatedAt: row.updatedAt }
      }
      if (name === 'fallbackModels' && Array.isArray(row.value)) {
        const ids = row.value.filter(portableModel)
        if (ids.length > 0) out[name] = { value: ids, updatedAt: row.updatedAt }
      }
    }
    return out
  }

  async applySettings(values: Partial<Record<ConfigSettingName, unknown>>): Promise<void> {
    const preferences = application.get('PreferenceService')
    if (typeof values.defaultModel === 'string') {
      const model = values.defaultModel as `${string}::${string}`
      await preferences.set(SETTING_KEYS.defaultModel, model)
      for (const key of FOLLOWS_DEFAULT_MODEL) {
        if (!portableModel(preferences.get(key))) await preferences.set(key, model)
      }
      moveAssistantsOffCherry(model)
    }
    if (Array.isArray(values.fallbackModels)) {
      const ids = values.fallbackModels.filter((id): id is `${string}::${string}` => typeof id === 'string')
      await preferences.set(SETTING_KEYS.fallbackModels, ids)
    }
    if (values.webSearch && typeof values.webSearch === 'object') {
      const web = values.webSearch as { searchKeywords?: unknown; fetchUrls?: unknown; overrides?: unknown }
      // A provider this version does not know keeps the current choice.
      if (isWebSearchProvider(web.searchKeywords)) {
        await preferences.set(WEB_SEARCH_KEYS.searchKeywords, web.searchKeywords)
      }
      if (isWebSearchProvider(web.fetchUrls)) {
        await preferences.set(WEB_SEARCH_KEYS.fetchUrls, web.fetchUrls)
      }
      if (web.overrides && typeof web.overrides === 'object') {
        const known: WebSearchProviderOverrides = Object.fromEntries(
          Object.entries(web.overrides).filter(([id]) => isWebSearchProvider(id))
        )
        await preferences.set(WEB_SEARCH_KEYS.overrides, known)
      }
    }
  }

  async exportMcpServers(): Promise<ConfigMcpServer[]> {
    return mcpServerService
      .list({})
      .items.filter(isPortableMcpServer)
      .map((server) => ({
        name: server.name,
        updatedAt: server.updatedAt ? Date.parse(server.updatedAt) : 0,
        server: pick(server, MCP_FIELDS)
      }))
  }

  async applyMcpServers(entries: ConfigMcpServer[]): Promise<void> {
    for (const entry of entries) {
      const fields = pick(entry.server, MCP_FIELDS) as Partial<CreateMcpServerDto>
      const existing = mcpServerService.list({}).items.find((server) => server.name === entry.name)
      if (existing) {
        if (isPortableMcpServer(existing)) mcpServerService.update(existing.id, fields)
      } else {
        mcpServerService.create({ ...fields, name: entry.name, installSource: 'manual' })
      }
    }
  }
}

/** Assistants still set to a Cherry model, which needs an account here, switch to the default model. */
function moveAssistantsOffCherry(model: `${string}::${string}`): void {
  const dbService = application.get('DbService')
  const db = dbService.getDb()
  if (!db.select({ id: userModelTable.id }).from(userModelTable).where(eq(userModelTable.id, model)).get()) return
  const stale = db
    .select({ id: assistantTable.id, modelId: assistantTable.modelId })
    .from(assistantTable)
    .where(isNull(assistantTable.deletedAt))
    .all()
    .filter((assistant) => assistant.modelId !== null && !portableModel(assistant.modelId))
    .map((assistant) => assistant.id)
  if (stale.length === 0) return
  dbService.withWriteTx((tx) => {
    tx.update(assistantTable).set({ modelId: model }).where(inArray(assistantTable.id, stale)).run()
  })
  assistantDataService.notifyReadModelChange(stale, 'projection')
}

function notifyProviderChanges(): void {
  notifyDataApiDataChange([
    { endpoint: '/providers', kind: 'membership' },
    { endpoint: '/providers/:providerId' },
    { endpoint: '/providers/:providerId/api-keys' },
    { endpoint: '/providers/:providerId/auth-config' },
    { endpoint: '/models', kind: 'membership' },
    { endpoint: '/models/:uniqueModelId*' }
  ])
}

/** Sets the provider and its models to the entry. */
function applyOne(tx: DbOrTx, entry: ConfigProvider): void {
  const fields = pick(entry.provider, PROVIDER_FIELDS)
  const values = {
    ...fields,
    apiKeys: Array.isArray(fields.apiKeys) ? fields.apiKeys : [],
    isEnabled: fields.isEnabled === true
  } as Omit<Partial<typeof userProviderTable.$inferInsert>, 'orderKey'>
  const existing = tx
    .select({ providerId: userProviderTable.providerId })
    .from(userProviderTable)
    .where(eq(userProviderTable.providerId, entry.providerId))
    .get()
  if (existing) {
    tx.update(userProviderTable).set(values).where(eq(userProviderTable.providerId, entry.providerId)).run()
  } else {
    insertWithOrderKey(
      tx,
      userProviderTable,
      {
        presetProviderId: null,
        ...values,
        providerId: entry.providerId,
        name: typeof fields.name === 'string' && fields.name ? fields.name : entry.providerId
      },
      { pkColumn: userProviderTable.providerId }
    )
  }

  const wanted = new Set(entry.models.map((model) => model.modelId))
  const current = tx
    .select({ modelId: userModelTable.modelId, isEnabled: userModelTable.isEnabled })
    .from(userModelTable)
    .where(eq(userModelTable.providerId, entry.providerId))
    .all()
  const switchedOff = current.filter((model) => model.isEnabled && !wanted.has(model.modelId))
  if (switchedOff.length > 0) {
    tx.update(userModelTable)
      .set({ isEnabled: false })
      .where(
        and(
          eq(userModelTable.providerId, entry.providerId),
          inArray(
            userModelTable.modelId,
            switchedOff.map((model) => model.modelId)
          )
        )
      )
      .run()
  }
  const known = new Set(current.map((model) => model.modelId))
  for (const model of entry.models) {
    const modelValues = { ...pick(model, MODEL_FIELDS), isEnabled: true } as Omit<
      Partial<typeof userModelTable.$inferInsert>,
      'orderKey'
    >
    if (known.has(model.modelId)) {
      tx.update(userModelTable)
        .set(modelValues)
        .where(and(eq(userModelTable.providerId, entry.providerId), eq(userModelTable.modelId, model.modelId)))
        .run()
    } else {
      insertWithOrderKey(
        tx,
        userModelTable,
        {
          ...modelValues,
          id: createUniqueModelId(entry.providerId, model.modelId),
          providerId: entry.providerId,
          modelId: model.modelId
        },
        { pkColumn: userModelTable.id, scope: eq(userModelTable.providerId, entry.providerId) }
      )
    }
  }
}
