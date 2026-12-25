import { expect, test } from 'vitest'

import {
  CONFIG_FILE_NAME,
  type ConfigMcpServer,
  type ConfigProvider,
  type ConfigSetting,
  type ConfigSettingName,
  type ConfigStore,
  type ConfigSyncState,
  decide,
  parseConfigDoc,
  runConfigSync
} from '../configSync'
import { DriveAppDataClient } from '../core'

/** In-memory appDataFolder speaking the REST shapes the client uses. */
function createFakeDrive() {
  const files = new Map<string, { name: string; content: string; modifiedTime: string }>()
  let clock = 0
  let next = 0
  let writes = 0
  const stamp = () => new Date(Date.UTC(2026, 0, 1) + (clock += 1000)).toISOString()
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
  const content = (body: string) =>
    body.split('--matisse_sync_boundary')[2].split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, '')
  const metadata = (body: string) =>
    JSON.parse(body.split('--matisse_sync_boundary')[1].split('\r\n\r\n')[1]) as { name?: string }
  const view = (id: string) => ({
    id,
    name: files.get(id)!.name,
    modifiedTime: files.get(id)!.modifiedTime
  })
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    const url = new URL(input)
    const method = init.method ?? 'GET'
    if (url.pathname === '/drive/v3/files' && method === 'GET') return json({ files: [...files.keys()].map(view) })
    const download = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname)
    if (download && method === 'GET') return new Response(files.get(download[1])!.content, { status: 200 })
    if (url.pathname === '/upload/drive/v3/files' && method === 'POST') {
      writes += 1
      const id = `file-${(next += 1)}`
      files.set(id, {
        name: metadata(String(init.body)).name!,
        content: content(String(init.body)),
        modifiedTime: stamp()
      })
      return json(view(id))
    }
    const update = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname)
    if (update && method === 'PATCH') {
      writes += 1
      files.set(update[1], {
        ...files.get(update[1])!,
        content: content(String(init.body)),
        modifiedTime: stamp()
      })
      return json(view(update[1]))
    }
    return new Response('not found', { status: 404 })
  }
  return {
    files,
    writes: () => writes,
    doc: () => {
      const file = [...files.values()].find((f) => f.name === CONFIG_FILE_NAME)
      return file ? parseConfigDoc(file.content) : null
    },
    client: new DriveAppDataClient(async () => 'token', fetchImpl)
  }
}

type Row = {
  provider: Record<string, unknown>
  models: Map<string, Record<string, unknown>>
  updatedAt: number
}

/**
 * One device's providers and settings. `extraModelField` stands for a column only one app has,
 * which must never make the two devices disagree.
 */
function createDevice(name: string, extraModelField?: string, withMcp = true) {
  const providers = new Map<string, Row>()
  const mcp = new Map<string, ConfigMcpServer>()
  const settings = new Map<ConfigSettingName, ConfigSetting>()
  let clock = name === 'phone' ? 1_000 : 5_000
  const tick = () => (clock += 10)
  const configured = (row: Row) => (row.provider.apiKeys as unknown[]).length > 0 || row.provider.isEnabled === true
  const store: ConfigStore = {
    async exportProviders() {
      return [...providers.entries()]
        .filter(([, row]) => configured(row))
        .map(([providerId, row]) => ({
          providerId,
          updatedAt: row.updatedAt,
          provider: { ...row.provider },
          models: [...row.models.values()]
            .filter((model) => model.isEnabled)
            .map((model) => ({ ...(model as { modelId: string }) }))
        }))
    },
    async applyProviders(entries: ConfigProvider[]) {
      for (const entry of entries) {
        const row = providers.get(entry.providerId) ?? {
          provider: { apiKeys: [] },
          models: new Map(),
          updatedAt: 0
        }
        row.provider = { ...row.provider, ...entry.provider }
        for (const model of row.models.values()) model.isEnabled = false
        for (const model of entry.models) {
          row.models.set(model.modelId, {
            ...model,
            ...(extraModelField ? { [extraModelField]: 'x' } : {}),
            isEnabled: true
          })
        }
        row.updatedAt = entry.updatedAt
        providers.set(entry.providerId, row)
      }
    },
    async removeProviders(ids) {
      for (const id of ids) {
        const row = providers.get(id)
        if (!row) continue
        row.provider = { ...row.provider, apiKeys: [], isEnabled: false }
        for (const model of row.models.values()) model.isEnabled = false
      }
    },
    async exportSettings() {
      return Object.fromEntries(settings)
    },
    async applySettings(values) {
      for (const [key, value] of Object.entries(values))
        settings.set(key as ConfigSettingName, { value, updatedAt: tick() })
    },
    ...(withMcp
      ? {
          async exportMcpServers() {
            return [...mcp.values()].map((entry) => ({ ...entry, server: { ...entry.server } }))
          },
          async applyMcpServers(entries: ConfigMcpServer[]) {
            for (const entry of entries) mcp.set(entry.name, { ...entry, updatedAt: tick() })
          }
        }
      : {})
  }
  return {
    store,
    mcp,
    addMcp(name: string, server: Record<string, unknown>) {
      mcp.set(name, { name, updatedAt: tick(), server })
    },
    state: { items: {} } as ConfigSyncState,
    providers,
    settings,
    setKey(providerId: string, key: string) {
      const row = providers.get(providerId) ?? { provider: {}, models: new Map(), updatedAt: 0 }
      row.provider = {
        ...row.provider,
        presetProviderId: providerId,
        name: providerId,
        apiKeys: [{ id: `k-${key}`, key, isEnabled: true }],
        isEnabled: true
      }
      row.models.set('deepseek-chat', {
        modelId: 'deepseek-chat',
        presetModelId: 'deepseek-chat',
        isEnabled: true,
        ...(extraModelField ? { [extraModelField]: 'x' } : {})
      })
      row.updatedAt = tick()
      providers.set(providerId, row)
    },
    clearKeys(providerId: string) {
      const row = providers.get(providerId)!
      row.provider = { ...row.provider, apiKeys: [], isEnabled: false }
      row.updatedAt = tick()
    },
    setSetting(name: ConfigSettingName, value: unknown) {
      settings.set(name, { value, updatedAt: tick() })
    },
    keyOf(providerId: string) {
      const keys = providers.get(providerId)?.provider.apiKeys as { key: string }[] | undefined
      return keys?.[0]?.key ?? null
    }
  }
}

async function sync(
  drive: ReturnType<typeof createFakeDrive>,
  device: ReturnType<typeof createDevice>,
  origin: string
) {
  return runConfigSync({ drive: drive.client, store: device.store, state: device.state, origin })
}

test('a key set on the phone reaches the PC, with the default model, and the two then stay quiet', async () => {
  const drive = createFakeDrive()
  const phone = createDevice('phone')
  const pc = createDevice('pc', 'customParameters')
  phone.setKey('deepseek', 'sk-telefono')
  phone.setSetting('defaultModel', 'deepseek::deepseek-chat')

  await expect(sync(drive, phone, 'android')).resolves.toMatchObject({ uploaded: true })
  await expect(sync(drive, pc, 'windows')).resolves.toMatchObject({ applied: 2, uploaded: false })
  expect(pc.keyOf('deepseek')).toBe('sk-telefono')
  expect(pc.settings.get('defaultModel')?.value).toBe('deepseek::deepseek-chat')
  expect(pc.providers.get('deepseek')?.models.get('deepseek-chat')?.isEnabled).toBe(true)

  const writes = drive.writes()
  for (let round = 0; round < 3; round++) {
    await expect(sync(drive, phone, 'android')).resolves.toMatchObject({
      applied: 0,
      uploaded: false
    })
    await expect(sync(drive, pc, 'windows')).resolves.toMatchObject({
      applied: 0,
      uploaded: false
    })
  }
  expect(drive.writes()).toBe(writes)
})

test('a later change on the PC wins on the phone', async () => {
  const drive = createFakeDrive()
  const phone = createDevice('phone')
  const pc = createDevice('pc')
  phone.setKey('deepseek', 'sk-vecchia')
  await sync(drive, phone, 'android')
  await sync(drive, pc, 'windows')

  pc.setKey('deepseek', 'sk-nuova')
  await expect(sync(drive, pc, 'windows')).resolves.toMatchObject({ uploaded: true })
  await expect(sync(drive, phone, 'android')).resolves.toMatchObject({ applied: 1 })
  expect(phone.keyOf('deepseek')).toBe('sk-nuova')
})

test('removing a provider on one device removes it on the other instead of bringing it back', async () => {
  const drive = createFakeDrive()
  const phone = createDevice('phone')
  const pc = createDevice('pc')
  phone.setKey('openrouter', 'sk-or')
  await sync(drive, phone, 'android')
  await sync(drive, pc, 'windows')

  pc.clearKeys('openrouter')
  await expect(sync(drive, pc, 'windows')).resolves.toMatchObject({ uploaded: true })
  expect(drive.doc()?.providers).toEqual([])
  await expect(sync(drive, phone, 'android')).resolves.toMatchObject({
    removed: 1,
    uploaded: false
  })
  expect(phone.keyOf('openrouter')).toBeNull()
  await expect(sync(drive, pc, 'windows')).resolves.toMatchObject({
    applied: 0,
    removed: 0,
    uploaded: false
  })
})

test('a device that never synced keeps its own key when the cloud has none', async () => {
  const drive = createFakeDrive()
  const phone = createDevice('phone')
  const pc = createDevice('pc')
  phone.setKey('deepseek', 'sk-telefono')
  await sync(drive, phone, 'android')
  pc.setKey('openrouter', 'sk-pc')

  await expect(sync(drive, pc, 'windows')).resolves.toMatchObject({ applied: 1, uploaded: true })
  await sync(drive, phone, 'android')
  expect(phone.keyOf('openrouter')).toBe('sk-pc')
  expect(pc.keyOf('deepseek')).toBe('sk-telefono')
})

test('decide treats an item agreed earlier and now missing remotely as removed there', () => {
  const v = (fingerprint: string, updatedAt = 0) => ({ fingerprint, updatedAt })
  expect(decide(v('a'), undefined, { local: 'a', remote: 'a' })).toBe('remove')
  expect(decide(v('b'), undefined, { local: 'a', remote: 'a' })).toBe('upload')
  expect(decide(v('a'), undefined, { local: 'a', remote: 'a' }, false)).toBe('upload')
  expect(decide(undefined, v('a'), { local: 'a', remote: 'a' })).toBe('drop')
  expect(decide(undefined, v('a'), undefined)).toBe('apply')
  expect(decide(v('a', 1), v('b', 2), undefined)).toBe('apply')
  expect(decide(v('a', 3), v('b', 2), undefined)).toBe('upload')
})

test('an MCP connection and the web search keys added on the PC reach the phone', async () => {
  const drive = createFakeDrive()
  const pc = createDevice('pc')
  const phone = createDevice('phone')
  pc.addMcp('centrale', { type: 'streamableHttp', baseUrl: 'https://centrale.example/mcp', isActive: true })
  pc.setSetting('webSearch', {
    searchKeywords: 'tavily',
    fetchUrls: 'jina',
    overrides: { tavily: { apiKeys: ['tv'] } }
  })

  await sync(drive, pc, 'windows')
  await expect(sync(drive, phone, 'android')).resolves.toMatchObject({ applied: 2 })

  expect(phone.mcp.get('centrale')?.server).toEqual({
    type: 'streamableHttp',
    baseUrl: 'https://centrale.example/mcp',
    isActive: true
  })
  expect(phone.settings.get('webSearch')?.value).toMatchObject({ searchKeywords: 'tavily' })
})

test('removing a connection on one device leaves it on the others and it does not come back', async () => {
  const drive = createFakeDrive()
  const pc = createDevice('pc')
  const laptop = createDevice('laptop')
  pc.addMcp('centrale', { type: 'streamableHttp', baseUrl: 'https://centrale.example/mcp' })
  await sync(drive, pc, 'windows')
  await sync(drive, laptop, 'windows')

  laptop.mcp.delete('centrale')
  await sync(drive, laptop, 'windows')
  await sync(drive, laptop, 'windows')
  await sync(drive, pc, 'windows')

  expect(laptop.mcp.has('centrale')).toBe(false)
  expect(pc.mcp.has('centrale')).toBe(true)
  expect(drive.doc()?.mcpServers?.map((entry) => entry.name)).toEqual(['centrale'])
})

test('a device that cannot use MCP keeps the shared connections when it saves', async () => {
  const drive = createFakeDrive()
  const pc = createDevice('pc')
  const phone = createDevice('phone', undefined, false)
  pc.addMcp('centrale', { type: 'streamableHttp', baseUrl: 'https://centrale.example/mcp' })
  await sync(drive, pc, 'windows')

  phone.setKey('deepseek', 'sk-telefono')
  await expect(sync(drive, phone, 'android')).resolves.toMatchObject({ uploaded: true })

  expect(drive.doc()?.mcpServers?.map((entry) => entry.name)).toEqual(['centrale'])
  expect(drive.doc()?.providers.map((entry) => entry.providerId)).toEqual(['deepseek'])
})
