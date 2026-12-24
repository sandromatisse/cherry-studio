/**
 * Matisse Studio: sincronizzazione delle conversazioni tra PC e telefono tramite la cartella
 * nascosta dell'app su Google Drive (appDataFolder). Ogni conversazione è un file JSON.
 *
 * Questo file è identico nei due repository (cherry-studio e cherry-studio-app): ogni app fornisce
 * solo l'accesso ai propri dati (`SyncStore`), il token Google e dove salvare lo stato.
 */

export const SYNC_FORMAT = 'matisse-sync'
export const SYNC_VERSION = 1

export type SyncPart =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'source-url'; url: string; title?: string }

export type SyncRole = 'user' | 'assistant' | 'system'
export type SyncStatus = 'success' | 'error' | 'interrupted'

export interface SyncMessage {
  id: string
  /** null for the first message of the conversation. */
  parentId: string | null
  role: SyncRole
  status: SyncStatus
  createdAt: number
  updatedAt: number
  parts: SyncPart[]
}

export interface SyncSession {
  format: typeof SYNC_FORMAT
  v: number
  id: string
  name: string
  nameEdited: boolean
  createdAt: number
  lastActivityAt: number
  /** Leaf of the visible branch; null when the conversation has no message. */
  activeNodeId: string | null
  /** Device that wrote this version, e.g. "android" or "windows". */
  origin: string
  deleted?: boolean
  messages: SyncMessage[]
}

/** Cheap local description used to skip conversations that did not change since the last sync. */
export interface LocalSessionSummary {
  id: string
  /** Any string that changes when the conversation's messages, name or deletion state change. */
  fingerprint: string
  /** True when the conversation is in the trash. */
  trashed: boolean
}

/** Each app implements this on top of its own database. */
export interface SyncStore {
  listSessions(): Promise<LocalSessionSummary[]>
  getSummary(id: string): Promise<LocalSessionSummary | null>
  /** Null when the conversation is missing or empty. Only finished messages are exported. */
  exportSession(id: string): Promise<SyncSession | null>
  /** Creates the conversation or adds the messages it lacks. Never removes local messages. */
  applyRemote(session: SyncSession): Promise<void>
  /** Moves the conversation to the trash after it was deleted on another device. */
  trashSession(id: string): Promise<void>
}

export interface SyncRecord {
  fileId: string
  remoteModified: string
  /** Content hash of the remote file, or "deleted". */
  remoteHash: string
  /** Local fingerprint at the last sync, or "deleted". */
  localFingerprint: string
}

export interface SyncState {
  version: 1
  records: Record<string, SyncRecord>
}

export interface SyncStateStore {
  load(): Promise<SyncState>
  save(state: SyncState): Promise<void>
}

export interface SyncReport {
  uploaded: number
  downloaded: number
  deletedRemote: number
  trashedLocal: number
  failed: number
}

export interface DriveFile {
  id: string
  name: string
  modifiedTime: string
  appProperties?: Record<string, string>
}

export class DriveError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
    this.name = 'DriveError'
  }
}

/** Each app supplies its own HTTP transport (the phone routes requests through its HTTP module). */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

const DRIVE_API = 'https://www.googleapis.com/drive/v3/files'
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files'
const FILE_FIELDS = 'id,name,modifiedTime,appProperties'
const BOUNDARY = 'matisse_sync_boundary'

/** Minimal Google Drive v3 client restricted to the app's hidden folder. */
export class DriveAppDataClient {
  constructor(
    private readonly getAccessToken: (forceRefresh: boolean) => Promise<string>,
    private readonly fetchImpl: FetchLike
  ) {}

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    for (let attempt = 0; ; attempt += 1) {
      const token = await this.getAccessToken(attempt > 0)
      const headers = {
        ...(init.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${token}`
      }
      const response = await this.fetchImpl(url, { ...init, headers })
      if (response.status === 401 && attempt === 0) continue
      if (!response.ok) {
        const body = await response.text().catch(() => '')
        throw new DriveError(response.status, `Google Drive ${response.status}: ${body.slice(0, 300)}`)
      }
      return response
    }
  }

  async list(): Promise<DriveFile[]> {
    const files: DriveFile[] = []
    let pageToken: string | undefined
    do {
      const params = new URLSearchParams({
        spaces: 'appDataFolder',
        pageSize: '1000',
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        q: 'trashed = false'
      })
      if (pageToken) params.set('pageToken', pageToken)
      const response = await this.request(`${DRIVE_API}?${params.toString()}`)
      const body = (await response.json()) as { files?: DriveFile[]; nextPageToken?: string }
      files.push(...(body.files ?? []))
      pageToken = body.nextPageToken
    } while (pageToken)
    return files
  }

  async download(fileId: string): Promise<string> {
    const response = await this.request(`${DRIVE_API}/${encodeURIComponent(fileId)}?alt=media`)
    return response.text()
  }

  private multipart(metadata: object, content: string): string {
    return (
      `--${BOUNDARY}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
      `--${BOUNDARY}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${content}\r\n--${BOUNDARY}--`
    )
  }

  async create(name: string, content: string, appProperties: Record<string, string>): Promise<DriveFile> {
    const response = await this.request(`${DRIVE_UPLOAD}?uploadType=multipart&fields=${FILE_FIELDS}`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${BOUNDARY}` },
      body: this.multipart({ name, parents: ['appDataFolder'], appProperties }, content)
    })
    return (await response.json()) as DriveFile
  }

  async update(fileId: string, content: string, appProperties: Record<string, string>): Promise<DriveFile> {
    const response = await this.request(
      `${DRIVE_UPLOAD}/${encodeURIComponent(fileId)}?uploadType=multipart&fields=${FILE_FIELDS}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': `multipart/related; boundary=${BOUNDARY}` },
        body: this.multipart({ appProperties }, content)
      }
    )
    return (await response.json()) as DriveFile
  }
}

/** 64-bit FNV-1a over UTF-16 code units, as hex. Change detection only, not security. */
export function hashText(text: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193 ^ text.length
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ c, 0x0100019d) >>> 0
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
}

/**
 * Hash of what both apps preserve through a round trip: the name and the set of message ids.
 * Platform-specific details stay out of it, so two devices never upload the same content back and forth.
 */
export function sessionHash(session: Pick<SyncSession, 'name' | 'messages'>): string {
  const ids = session.messages.map((message) => message.id).sort()
  return hashText(JSON.stringify([session.name, ids]))
}

export function fileNameFor(sessionId: string): string {
  return `session-${sessionId}.json`
}

function sessionIdOf(file: DriveFile): string | null {
  if (file.appProperties?.sid) return file.appProperties.sid
  const match = /^session-(.+)\.json$/.exec(file.name)
  return match ? match[1] : null
}

/** Validates a downloaded document; returns null for anything that is not a usable conversation. */
export function parseSyncSession(text: string): SyncSession | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const doc = value as Partial<SyncSession>
  if (doc.format !== SYNC_FORMAT || typeof doc.id !== 'string' || !Array.isArray(doc.messages)) return null
  if (typeof doc.v !== 'number' || doc.v > SYNC_VERSION) return null
  const messages: SyncMessage[] = []
  for (const raw of doc.messages as unknown[]) {
    if (!raw || typeof raw !== 'object') continue
    const m = raw as Partial<SyncMessage>
    if (typeof m.id !== 'string' || !['user', 'assistant', 'system'].includes(m.role as string)) continue
    const parts: SyncPart[] = []
    for (const p of Array.isArray(m.parts) ? (m.parts as unknown[]) : []) {
      if (!p || typeof p !== 'object') continue
      const part = p as Record<string, unknown>
      if ((part.type === 'text' || part.type === 'reasoning') && typeof part.text === 'string') {
        parts.push({ type: part.type, text: part.text })
      } else if (part.type === 'source-url' && typeof part.url === 'string') {
        parts.push({
          type: 'source-url',
          url: part.url,
          ...(typeof part.title === 'string' ? { title: part.title } : {})
        })
      }
    }
    const createdAt = typeof m.createdAt === 'number' ? m.createdAt : 0
    messages.push({
      id: m.id,
      parentId: typeof m.parentId === 'string' ? m.parentId : null,
      role: m.role as SyncRole,
      status: m.status === 'error' || m.status === 'interrupted' ? m.status : 'success',
      createdAt,
      updatedAt: typeof m.updatedAt === 'number' ? m.updatedAt : createdAt,
      parts
    })
  }
  return {
    format: SYNC_FORMAT,
    v: doc.v,
    id: doc.id,
    name: typeof doc.name === 'string' ? doc.name : '',
    nameEdited: doc.nameEdited === true,
    createdAt: typeof doc.createdAt === 'number' ? doc.createdAt : Date.now(),
    lastActivityAt: typeof doc.lastActivityAt === 'number' ? doc.lastActivityAt : Date.now(),
    activeNodeId: typeof doc.activeNodeId === 'string' ? doc.activeNodeId : null,
    origin: typeof doc.origin === 'string' ? doc.origin : '',
    ...(doc.deleted === true ? { deleted: true } : {}),
    messages: orderMessages(messages)
  }
}

/**
 * Orders messages so every parent precedes its children; a message whose parent is absent from
 * the document keeps its parent id (it may exist locally) and keeps its time order.
 */
export function orderMessages(messages: readonly SyncMessage[]): SyncMessage[] {
  const byId = new Map(messages.map((message) => [message.id, message]))
  const sorted = [...byId.values()].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
  const out: SyncMessage[] = []
  const placed = new Set<string>()
  const visiting = new Set<string>()
  const place = (message: SyncMessage) => {
    if (placed.has(message.id) || visiting.has(message.id)) return
    visiting.add(message.id)
    const parent = message.parentId ? byId.get(message.parentId) : undefined
    if (parent) place(parent)
    visiting.delete(message.id)
    placed.add(message.id)
    out.push(message)
  }
  for (const message of sorted) place(message)
  return out
}

export interface RunSyncOptions {
  drive: DriveAppDataClient
  store: SyncStore
  state: SyncStateStore
  origin: string
  signal?: AbortSignal
  onError?: (sessionId: string, error: unknown) => void
}

/** One full pass: downloads remote changes, uploads local ones and propagates deletions. */
export async function runSync({
  drive,
  store,
  state: stateStore,
  origin,
  signal,
  onError
}: RunSyncOptions): Promise<SyncReport> {
  const report: SyncReport = {
    uploaded: 0,
    downloaded: 0,
    deletedRemote: 0,
    trashedLocal: 0,
    failed: 0
  }
  const state = await stateStore.load()
  const remote = new Map<string, DriveFile>()
  for (const file of await drive.list()) {
    const id = sessionIdOf(file)
    if (!id) continue
    const known = remote.get(id)
    // Two devices creating the same conversation at once leave two files; keep the newest.
    if (!known || known.modifiedTime < file.modifiedTime) remote.set(id, file)
  }
  const local = new Map((await store.listSessions()).map((summary) => [summary.id, summary]))
  const ids = new Set([...local.keys(), ...remote.keys(), ...Object.keys(state.records)])

  for (const id of ids) {
    signal?.throwIfAborted()
    try {
      await syncOne(id)
    } catch (error) {
      if (signal?.aborted) throw error
      report.failed += 1
      onError?.(id, error)
    }
  }
  await stateStore.save(state)
  return report

  async function syncOne(id: string): Promise<void> {
    const record = state.records[id]
    const file = remote.get(id)
    let summary = local.get(id) ?? null
    let remoteHash = record?.remoteHash
    let applied = false
    const remoteChanged =
      !!file && (!record || record.fileId !== file.id || record.remoteModified !== file.modifiedTime)

    if (file && remoteChanged) {
      const doc = parseSyncSession(await drive.download(file.id))
      if (!doc) {
        state.records[id] = {
          fileId: file.id,
          remoteModified: file.modifiedTime,
          remoteHash: 'invalid',
          localFingerprint: summary?.fingerprint ?? 'absent'
        }
        return
      }
      if (doc.deleted) {
        if (summary && !summary.trashed) {
          await store.trashSession(id)
          report.trashedLocal += 1
        }
        state.records[id] = {
          fileId: file.id,
          remoteModified: file.modifiedTime,
          remoteHash: 'deleted',
          localFingerprint: 'deleted'
        }
        return
      }
      remoteHash = sessionHash(doc)
      if (!summary?.trashed) {
        await store.applyRemote(doc)
        applied = true
        report.downloaded += 1
        summary = await store.getSummary(id)
      }
    }

    // Deleted here after an earlier sync: leave a tombstone so other devices delete it too.
    if (record && file && record.remoteHash !== 'deleted' && (!summary || summary.trashed)) {
      const tombstone: SyncSession = {
        format: SYNC_FORMAT,
        v: SYNC_VERSION,
        id,
        name: '',
        nameEdited: false,
        createdAt: Date.now(),
        lastActivityAt: Date.now(),
        activeNodeId: null,
        origin,
        deleted: true,
        messages: []
      }
      const updated = await drive.update(file.id, JSON.stringify(tombstone), {
        sid: id,
        deleted: '1'
      })
      state.records[id] = {
        fileId: file.id,
        remoteModified: updated.modifiedTime,
        remoteHash: 'deleted',
        localFingerprint: 'deleted'
      }
      report.deletedRemote += 1
      return
    }
    if (!summary || summary.trashed) {
      if (file && remoteChanged) {
        state.records[id] = {
          fileId: file.id,
          remoteModified: file.modifiedTime,
          remoteHash: remoteHash ?? 'unknown',
          localFingerprint: summary ? summary.fingerprint : 'absent'
        }
      }
      return
    }
    if (record?.remoteHash === 'deleted' && !remoteChanged) return

    const localChanged = applied || !record || record.localFingerprint !== summary.fingerprint
    if (!localChanged) {
      if (file && remoteChanged)
        state.records[id] = {
          ...record,
          fileId: file.id,
          remoteModified: file.modifiedTime,
          remoteHash: remoteHash ?? record.remoteHash
        }
      return
    }
    const doc = await store.exportSession(id)
    if (!doc) return
    const hash = sessionHash(doc)
    let fileId = file?.id
    let remoteModified = file?.modifiedTime ?? ''
    if (!file || hash !== remoteHash) {
      const content = JSON.stringify({ ...doc, origin })
      const written = file
        ? await drive.update(file.id, content, { sid: id })
        : await drive.create(fileNameFor(id), content, { sid: id })
      fileId = written.id
      remoteModified = written.modifiedTime
      remoteHash = hash
      report.uploaded += 1
    }
    state.records[id] = {
      fileId: fileId!,
      remoteModified,
      remoteHash: remoteHash ?? hash,
      localFingerprint: summary.fingerprint
    }
  }
}
