/**
 * Matisse Studio: le impostazioni dell'account viaggiano con l'accesso Google, come le chat.
 * Chiavi API, provider attivi, modelli scelti e modello predefinito stanno in un file della
 * cartella nascosta dell'app su Google Drive, così un nuovo PC o telefono parte già configurato.
 *
 * Questo file è identico nei due repository (cherry-studio e cherry-studio-app): ogni app fornisce
 * solo la lettura e la scrittura dei propri dati (`ConfigStore`).
 */

import { type DriveAppDataClient, type DriveFile, hashText } from './core'

export const CONFIG_FILE_NAME = 'matisse-config.json'
export const CONFIG_FORMAT = 'matisse-config'
export const CONFIG_VERSION = 1

/** Providers bound to one device (local servers, sign-ins of this computer) never travel. */
export const DEVICE_ONLY_PROVIDERS: ReadonlySet<string> = new Set([
  'ollama',
  'lmstudio',
  'ovms',
  'omlx',
  'rapid-mlx',
  'local-embedding',
  'claude-code',
  'openai-codex',
  'grok-cli',
  'copilot'
])

/** Provider columns both apps store the same way. */
export const PROVIDER_FIELDS = [
  'presetProviderId',
  'name',
  'endpointConfigs',
  'defaultChatEndpoint',
  'apiKeys',
  'authConfig',
  'providerSettings',
  'isEnabled'
] as const

/** Model columns both apps store the same way. */
export const MODEL_FIELDS = [
  'modelId',
  'presetModelId',
  'name',
  'description',
  'group',
  'capabilities',
  'inputModalities',
  'inputModalitiesExplicit',
  'outputModalities',
  'endpointTypes',
  'contextWindow',
  'maxInputTokens',
  'maxOutputTokens',
  'supportsStreaming',
  'reasoning',
  'parameters',
  'pricing',
  'isEnabled',
  'isHidden',
  'isDeprecated',
  'notes'
] as const

export type ConfigModel = { modelId: string } & Record<string, unknown>

/** One configured provider with its enabled models. */
export interface ConfigProvider {
  providerId: string
  /** Latest change to the provider or one of its models, in milliseconds. */
  updatedAt: number
  provider: Record<string, unknown>
  models: ConfigModel[]
}

/** Portable settings, named the same in both apps. */
export type ConfigSettingName = 'defaultModel' | 'fallbackModels'

export interface ConfigSetting {
  value: unknown
  updatedAt: number
}

export interface ConfigDoc {
  format: typeof CONFIG_FORMAT
  v: number
  origin: string
  savedAt: number
  providers: ConfigProvider[]
  settings: Partial<Record<ConfigSettingName, ConfigSetting>>
}

/** Each app implements this on top of its own database. */
export interface ConfigStore {
  /** Providers with a key, enabled, or user-defined; device-only providers are left out. */
  exportProviders(): Promise<ConfigProvider[]>
  /** Makes each provider match the entry: fields, keys, and exactly these enabled models. */
  applyProviders(entries: ConfigProvider[]): Promise<void>
  /** Another device removed these: drop their keys and switch them and their models off. */
  removeProviders(providerIds: string[]): Promise<void>
  /** Settings whose value is usable on other devices. */
  exportSettings(): Promise<Partial<Record<ConfigSettingName, ConfigSetting>>>
  applySettings(values: Partial<Record<ConfigSettingName, unknown>>): Promise<void>
}

/** Fingerprints of the last agreed version, per provider ("p:id") and setting ("s:name"). */
export interface ConfigSyncState {
  fileId?: string
  items: Record<string, { local: string; remote: string }>
}

export interface ConfigSyncReport {
  applied: number
  removed: number
  uploaded: boolean
}

function present(value: unknown): boolean {
  return value !== null && value !== undefined
}

/** JSON with sorted keys and without empty values, so equal content always hashes the same. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => present(item))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

/** Keeps only the shared columns, so both apps describe the same provider identically. */
export function normalizeProvider(entry: ConfigProvider): ConfigProvider {
  const provider: Record<string, unknown> = {}
  for (const field of PROVIDER_FIELDS) {
    if (present(entry.provider[field])) provider[field] = entry.provider[field]
  }
  provider.isEnabled = entry.provider.isEnabled === true
  const models = entry.models
    .map((model) => {
      const out: Record<string, unknown> = { modelId: model.modelId }
      for (const field of MODEL_FIELDS) if (present(model[field])) out[field] = model[field]
      return out as ConfigModel
    })
    .sort((a, b) => (a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : 0))
  return { providerId: entry.providerId, updatedAt: entry.updatedAt, provider, models }
}

export function providerFingerprint(entry: ConfigProvider): string {
  const normal = normalizeProvider(entry)
  return hashText(stableStringify({ provider: normal.provider, models: normal.models }))
}

export function settingFingerprint(setting: ConfigSetting): string {
  return hashText(stableStringify(setting.value))
}

export type ConfigDecision = 'apply' | 'upload' | 'same' | 'drop' | 'remove' | 'none'

interface Versioned {
  fingerprint: string
  updatedAt: number
}

/**
 * What to do with one item: take the remote version, upload the local one, or forget it.
 * `last` holds the fingerprints both sides had after the previous agreement; an item that was
 * agreed on and is now missing on one side was removed there.
 */
export function decide(
  local: Versioned | undefined,
  remote: Versioned | undefined,
  last: { local: string; remote: string } | undefined,
  remoteExists = true
): ConfigDecision {
  if (!local && !remote) return 'none'
  if (local && !remote) {
    return remoteExists && last && last.local === local.fingerprint ? 'remove' : 'upload'
  }
  if (!local && remote) return last && last.remote === remote.fingerprint ? 'drop' : 'apply'
  const l = local!
  const r = remote!
  const localChanged = !last || last.local !== l.fingerprint
  const remoteChanged = !last || last.remote !== r.fingerprint
  if (!localChanged && !remoteChanged) return 'same'
  if (localChanged && !remoteChanged) return 'upload'
  if (!localChanged && remoteChanged) return 'apply'
  if (l.fingerprint === r.fingerprint) return 'same'
  return r.updatedAt >= l.updatedAt ? 'apply' : 'upload'
}

/** Validates a downloaded document; returns null for anything that is not usable. */
export function parseConfigDoc(text: string): ConfigDoc | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const doc = value as Partial<ConfigDoc>
  if (doc.format !== CONFIG_FORMAT || typeof doc.v !== 'number' || doc.v > CONFIG_VERSION) return null
  const providers: ConfigProvider[] = []
  for (const raw of Array.isArray(doc.providers) ? (doc.providers as unknown[]) : []) {
    if (!raw || typeof raw !== 'object') continue
    const entry = raw as Partial<ConfigProvider>
    if (typeof entry.providerId !== 'string' || !entry.providerId) continue
    if (DEVICE_ONLY_PROVIDERS.has(entry.providerId)) continue
    if (!entry.provider || typeof entry.provider !== 'object') continue
    const rawModels: unknown[] = Array.isArray(entry.models) ? entry.models : []
    const models = rawModels.filter(
      (model): model is ConfigModel =>
        !!model && typeof model === 'object' && typeof (model as { modelId?: unknown }).modelId === 'string'
    )
    providers.push(
      normalizeProvider({
        providerId: entry.providerId,
        updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
        provider: entry.provider,
        models
      })
    )
  }
  const settings: ConfigDoc['settings'] = {}
  for (const name of ['defaultModel', 'fallbackModels'] as const) {
    const setting = doc.settings?.[name]
    if (setting && present(setting.value)) {
      settings[name] = {
        value: setting.value,
        updatedAt: typeof setting.updatedAt === 'number' ? setting.updatedAt : 0
      }
    }
  }
  return {
    format: CONFIG_FORMAT,
    v: doc.v,
    origin: typeof doc.origin === 'string' ? doc.origin : '',
    savedAt: typeof doc.savedAt === 'number' ? doc.savedAt : 0,
    providers,
    settings
  }
}

function newestConfigFile(files: readonly DriveFile[]): DriveFile | undefined {
  let newest: DriveFile | undefined
  for (const file of files) {
    if (file.name !== CONFIG_FILE_NAME) continue
    if (!newest || newest.modifiedTime < file.modifiedTime) newest = file
  }
  return newest
}

export interface RunConfigSyncOptions {
  drive: DriveAppDataClient
  store: ConfigStore
  state: ConfigSyncState
  origin: string
  /** The drive listing of this pass, when the caller already has it. */
  files?: readonly DriveFile[]
  now?: () => number
}

/** One pass: takes what changed on other devices, then saves what changed here. */
export async function runConfigSync({
  drive,
  store,
  state,
  origin,
  files,
  now = Date.now
}: RunConfigSyncOptions): Promise<ConfigSyncReport> {
  const file = newestConfigFile(files ?? (await drive.list()))
  const remote = file ? parseConfigDoc(await drive.download(file.id)) : null
  const localProviders = new Map(
    (await store.exportProviders()).map((entry) => [entry.providerId, normalizeProvider(entry)])
  )
  const localSettings = await store.exportSettings()
  const remoteProviders = new Map((remote?.providers ?? []).map((entry) => [entry.providerId, entry]))
  const remoteSettings = remote?.settings ?? {}

  const toApply: ConfigProvider[] = []
  const toRemove: string[] = []
  const kept = new Map<string, ConfigProvider>()
  let changedRemote = !file || !remote
  for (const id of new Set([...localProviders.keys(), ...remoteProviders.keys()])) {
    const l = localProviders.get(id)
    const r = remoteProviders.get(id)
    const decision = decide(
      l && { fingerprint: providerFingerprint(l), updatedAt: l.updatedAt },
      r && { fingerprint: providerFingerprint(r), updatedAt: r.updatedAt },
      state.items[`p:${id}`],
      !!remote
    )
    if (decision === 'apply') {
      toApply.push(r!)
      kept.set(id, r!)
    } else if (decision === 'upload') {
      kept.set(id, l!)
      changedRemote = true
    } else if (decision === 'same') {
      kept.set(id, r!)
    } else if (decision === 'drop') {
      changedRemote = true
    } else if (decision === 'remove') {
      toRemove.push(id)
    }
  }

  const settingsToApply: Partial<Record<ConfigSettingName, unknown>> = {}
  const keptSettings: ConfigDoc['settings'] = {}
  for (const name of ['defaultModel', 'fallbackModels'] as const) {
    const l = localSettings[name]
    const r = remoteSettings[name]
    const decision = decide(
      l && { fingerprint: settingFingerprint(l), updatedAt: l.updatedAt },
      r && { fingerprint: settingFingerprint(r), updatedAt: r.updatedAt },
      state.items[`s:${name}`],
      false
    )
    if (decision === 'apply') {
      settingsToApply[name] = r!.value
      keptSettings[name] = r!
    } else if (decision === 'upload') {
      keptSettings[name] = l!
      changedRemote = true
    } else if (decision === 'same') {
      keptSettings[name] = r!
    } else if (decision === 'drop') {
      changedRemote = true
    }
  }

  if (toApply.length > 0) await store.applyProviders(toApply)
  if (toRemove.length > 0) await store.removeProviders(toRemove)
  if (Object.keys(settingsToApply).length > 0) await store.applySettings(settingsToApply)

  const nothingToSave = kept.size === 0 && Object.keys(keptSettings).length === 0
  let uploaded = false
  if (changedRemote && !(nothingToSave && !file)) {
    const doc: ConfigDoc = {
      format: CONFIG_FORMAT,
      v: CONFIG_VERSION,
      origin,
      savedAt: now(),
      providers: [...kept.values()].sort((a, b) => (a.providerId < b.providerId ? -1 : 1)),
      settings: keptSettings
    }
    const content = JSON.stringify(doc)
    const written = file
      ? await drive.update(file.id, content, { kind: 'config' })
      : await drive.create(CONFIG_FILE_NAME, content, { kind: 'config' })
    state.fileId = written.id
    uploaded = true
  }

  // Record what both sides now hold, re-reading local data that the remote version just changed.
  const after =
    toApply.length > 0 || toRemove.length > 0
      ? new Map((await store.exportProviders()).map((entry) => [entry.providerId, normalizeProvider(entry)]))
      : localProviders
  const afterSettings = Object.keys(settingsToApply).length > 0 ? await store.exportSettings() : localSettings
  // An item this device could not take stays unrecorded, so it is retried and never dropped.
  const items: ConfigSyncState['items'] = {}
  for (const [id, entry] of kept) {
    const local = after.get(id)
    if (local) items[`p:${id}`] = { local: providerFingerprint(local), remote: providerFingerprint(entry) }
  }
  for (const [name, setting] of Object.entries(keptSettings) as [ConfigSettingName, ConfigSetting][]) {
    const local = afterSettings[name]
    if (local)
      items[`s:${name}`] = {
        local: settingFingerprint(local),
        remote: settingFingerprint(setting)
      }
  }
  state.items = items
  if (file && !uploaded) state.fileId = file.id
  return {
    applied: toApply.length + Object.keys(settingsToApply).length,
    removed: toRemove.length,
    uploaded
  }
}
