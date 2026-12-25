import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { app, net, safeStorage } from 'electron'

import { application } from '@application'
import { loggerService } from '@logger'
import { BaseService, Injectable, Phase, ServicePhase } from '@main/core/lifecycle'
import { CHERRY_HOME } from '@main/core/paths/constants'
import { getNormalizedExecutablePath } from '@main/core/preboot/userDataLocation'
import { bootConfigService } from '@main/data/bootConfig'
import type { MatisseProfileSummary, MatisseSyncStatus } from '@shared/ipc/schemas/matisseSync'

import { type ConfigSyncState, runConfigSync } from './configSync'
import { DriveAppDataClient, runSync, type SyncRecord, type SyncReport } from './core'
import { DesktopConfigStore } from './desktopConfigStore'
import { DesktopSyncStore } from './desktopSyncStore'
import { GoogleAuth, type GoogleTokens, SignInRequiredError } from './googleAuth'
import { ensureMatisseTools } from './matisseTools'
import { type StartWorkInput, type StartWorkResult, startWorkSession } from './matisseWork'
import {
  addProfile,
  findProfileByEmail,
  readProfileRegistry,
  registerCurrentProfile,
  writeProfileRegistry
} from './profiles'

const logger = loggerService.withContext('MatisseSyncService')
const PERIODIC_MS = 5 * 60 * 1000
const FIRST_SYNC_DELAY_MS = 15 * 1000
const PROFILES_FILE = path.join(CHERRY_HOME, 'matisse-profiles.json')
const PROFILES_FOLDER = 'Matisse Studio Profili'

interface PersistedState {
  version: 1
  records: Record<string, SyncRecord>
  /** Agreement on providers, keys and default model, shared through the account. */
  config?: ConfigSyncState
  email: string | null
  name: string | null
  /** Refresh token encrypted with the OS keychain (safeStorage), base64. */
  refreshToken: string | null
  lastSyncAt: number | null
  lastReport: SyncReport | null
}

const EMPTY: PersistedState = {
  version: 1,
  records: {},
  email: null,
  name: null,
  refreshToken: null,
  lastSyncAt: null,
  lastReport: null
}

/** Matisse Studio: Google sign-in and conversation sync with the phone through Google Drive. */
@Injectable('MatisseSyncService')
@ServicePhase(Phase.WhenReady)
export class MatisseSyncService extends BaseService {
  private readonly auth = new GoogleAuth(import.meta.env.MAIN_VITE_GOOGLE_CLIENT_SECRET ?? '')
  private persisted: PersistedState = { ...EMPTY }
  private accessToken: { value: string; expiresAt: number } | null = null
  private running: Promise<void> | null = null
  private abort: AbortController | null = null
  private signInAbort: AbortController | null = null
  private status: MatisseSyncStatus = {
    available: false,
    signedIn: false,
    email: null,
    name: null,
    syncing: false,
    lastSyncAt: null,
    lastReport: null,
    lastError: null
  }

  private get stateFile(): string {
    return application.getPath('app.userdata.data', 'matisse-sync.json')
  }

  protected async onInit(): Promise<void> {
    try {
      this.persisted = { ...EMPTY, ...(JSON.parse(await readFile(this.stateFile, 'utf8')) as PersistedState) }
    } catch {
      this.persisted = { ...EMPTY }
    }
    this.status = {
      ...this.status,
      available: this.auth.available,
      signedIn: this.persisted.refreshToken !== null,
      email: this.persisted.email,
      name: this.persisted.name,
      lastSyncAt: this.persisted.lastSyncAt,
      lastReport: this.persisted.lastReport
    }
    this.registerInterval(() => this.syncInBackground(), PERIODIC_MS)
    const first = setTimeout(() => {
      void ensureMatisseTools()
      this.syncInBackground()
    }, FIRST_SYNC_DELAY_MS)
    this.registerDisposable(() => clearTimeout(first))
  }

  protected async onStop(): Promise<void> {
    this.signInAbort?.abort()
    this.abort?.abort()
    await this.running?.catch(() => undefined)
  }

  getStatus(): MatisseSyncStatus {
    return this.status
  }

  /** Hands work a chat cannot do (files, commands, builds) to a Lavoro session in an approved folder. */
  startWork(input: StartWorkInput): Promise<StartWorkResult> {
    return startWorkSession(input)
  }

  private emit(patch: Partial<MatisseSyncStatus>): void {
    this.status = { ...this.status, ...patch }
    application.get('IpcApiService').broadcast('matisse_sync.status_changed', this.status)
  }

  private async save(): Promise<void> {
    const temporary = `${this.stateFile}.tmp`
    await writeFile(temporary, JSON.stringify(this.persisted), 'utf8')
    await rename(temporary, this.stateFile)
  }

  async signIn(): Promise<boolean> {
    if (!this.auth.available) throw new Error('This build has no Google client secret')
    if (!safeStorage.isEncryptionAvailable()) throw new Error('The system keychain is not available')
    this.signInAbort?.abort()
    const abort = new AbortController()
    this.signInAbort = abort
    const tokens = await this.auth.signIn(abort.signal)
    if (!tokens) return false
    if (this.persisted.email && this.persisted.email !== tokens.email) this.persisted.records = {}
    this.persisted.email = tokens.email
    this.persisted.name = tokens.name
    this.persisted.refreshToken = safeStorage.encryptString(tokens.refreshToken).toString('base64')
    this.accessToken = { value: tokens.accessToken, expiresAt: tokens.expiresAt }
    await this.save()
    this.emit({ signedIn: true, email: tokens.email, name: tokens.name, lastError: null })
    this.syncInBackground()
    return true
  }

  /** People who use Matisse Studio on this computer; the running one is marked current. */
  listProfiles(): MatisseProfileSummary[] {
    const { registry, current } = this.registeredProfiles()
    return registry.profiles.map((profile) => ({
      id: profile.id,
      name: profile.name,
      email: profile.email,
      current: profile.id === current.id
    }))
  }

  /** Restarts the program on another person's data. */
  switchProfile(id: string): void {
    const { registry, current } = this.registeredProfiles()
    const target = registry.profiles.find((profile) => profile.id === id)
    if (!target) throw new Error(`Unknown profile ${id}`)
    if (target.id !== current.id) this.openProfile(target.dataPath)
  }

  /**
   * Signs in a person with Google and restarts on their data, creating it the first time. Their
   * Google sign-in is stored in the new data so their chats download on the first start.
   */
  async addProfile(): Promise<'cancelled' | 'current' | 'switching'> {
    if (!this.auth.available) throw new Error('This build has no Google client secret')
    if (!safeStorage.isEncryptionAvailable()) throw new Error('The system keychain is not available')
    this.signInAbort?.abort()
    const abort = new AbortController()
    this.signInAbort = abort
    const tokens = await this.auth.signIn(abort.signal)
    if (!tokens) return 'cancelled'
    const { registry, current } = this.registeredProfiles()
    const known = findProfileByEmail(registry, tokens.email)
    if (known?.id === current.id) return 'current'
    let target = known
    if (!target) {
      const added = addProfile(registry, tokens, path.join(app.getPath('appData'), PROFILES_FOLDER))
      writeProfileRegistry(PROFILES_FILE, added.registry)
      target = added.profile
    }
    this.seedProfileSignIn(target.dataPath, tokens)
    this.openProfile(target.dataPath)
    return 'switching'
  }

  private registeredProfiles() {
    const before = readProfileRegistry(PROFILES_FILE)
    const result = registerCurrentProfile(before, application.getPath('app.userdata'), {
      email: this.persisted.email,
      name: this.persisted.name
    })
    if (JSON.stringify(result.registry) !== JSON.stringify(before)) writeProfileRegistry(PROFILES_FILE, result.registry)
    return result
  }

  private seedProfileSignIn(dataPath: string, tokens: GoogleTokens): void {
    const dataFolder = path.relative(application.getPath('app.userdata'), application.getPath('app.userdata.data'))
    const file = path.join(dataPath, dataFolder, 'matisse-sync.json')
    let state: PersistedState = { ...EMPTY }
    try {
      state = { ...EMPTY, ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<PersistedState>) }
    } catch {
      // A new person: no sync state yet.
    }
    if (state.email && state.email !== tokens.email) state.records = {}
    state.email = tokens.email
    state.name = tokens.name
    state.refreshToken = safeStorage.encryptString(tokens.refreshToken).toString('base64')
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(`${file}.tmp`, JSON.stringify(state), 'utf8')
    renameSync(`${file}.tmp`, file)
  }

  private openProfile(dataPath: string): void {
    mkdirSync(dataPath, { recursive: true })
    const exe = getNormalizedExecutablePath()
    const previous = bootConfigService.get('app.user_data_path') ?? {}
    bootConfigService.set('app.user_data_path', { ...previous, [exe]: dataPath })
    bootConfigService.persist()
    logger.info('Switching Matisse Studio profile', { dataPath })
    // Leave time for the IPC reply to reach the window before the process exits.
    setTimeout(() => application.relaunch(), 300)
  }

  async signOut(): Promise<void> {
    this.abort?.abort()
    await this.running?.catch(() => undefined)
    const refreshToken = this.decryptRefreshToken()
    if (refreshToken) await this.auth.revoke(refreshToken)
    this.persisted = { ...EMPTY }
    this.accessToken = null
    await this.save()
    this.emit({ signedIn: false, email: null, name: null, lastSyncAt: null, lastReport: null, lastError: null })
  }

  private decryptRefreshToken(): string | null {
    if (!this.persisted.refreshToken) return null
    try {
      return safeStorage.decryptString(Buffer.from(this.persisted.refreshToken, 'base64'))
    } catch {
      return null
    }
  }

  /** A Google access token for Matisse services (phone alerts), or null when nobody is signed in. */
  async getGoogleAccessToken(forceRefresh = false): Promise<string | null> {
    if (!this.persisted.refreshToken || !this.auth.available) return null
    try {
      return await this.getAccessToken(forceRefresh)
    } catch (error) {
      if (error instanceof SignInRequiredError) return null
      throw error
    }
  }

  private async getAccessToken(forceRefresh: boolean): Promise<string> {
    if (!forceRefresh && this.accessToken && this.accessToken.expiresAt > Date.now()) return this.accessToken.value
    const refreshToken = this.decryptRefreshToken()
    if (!refreshToken) throw new SignInRequiredError()
    const fresh = await this.auth.refresh(refreshToken)
    this.accessToken = { value: fresh.accessToken, expiresAt: fresh.expiresAt }
    return fresh.accessToken
  }

  private syncInBackground(): void {
    if (!this.persisted.refreshToken || !this.auth.available) return
    void this.syncNow().catch(() => undefined)
  }

  syncNow(): Promise<void> {
    this.running ??= this.runOnce().finally(() => {
      this.running = null
      this.abort = null
    })
    return this.running
  }

  private async runOnce(): Promise<void> {
    if (!this.persisted.refreshToken) return
    const abort = new AbortController()
    this.abort = abort
    this.emit({ syncing: true })
    try {
      const drive = new DriveAppDataClient(
        (force) => this.getAccessToken(force),
        (input, init) => net.fetch(input, init)
      )
      // Keys and providers first, so a new PC can answer before its chats arrive.
      try {
        const config: ConfigSyncState = this.persisted.config ?? { items: {} }
        const result = await runConfigSync({ drive, store: new DesktopConfigStore(), state: config, origin: 'windows' })
        this.persisted.config = config
        if (result.applied || result.removed || result.uploaded) logger.info('Settings synced', { ...result })
        // Keys that just arrived can make the secretary agent creatable on a new PC.
        await ensureMatisseTools()
      } catch (error) {
        if (abort.signal.aborted || error instanceof SignInRequiredError) throw error
        logger.warn('Settings sync failed', error as Error)
      }
      const store = new DesktopSyncStore()
      const report = await runSync({
        drive,
        store,
        origin: 'windows',
        signal: abort.signal,
        state: {
          load: async () => ({ version: 1, records: { ...this.persisted.records } }),
          save: async (state) => {
            this.persisted.records = state.records
          }
        },
        onError: (sessionId, error) => logger.warn('Conversation sync failed', { sessionId, error: String(error) })
      })
      store.adoptUnlinked(Object.keys(this.persisted.records))
      this.persisted.lastSyncAt = Date.now()
      this.persisted.lastReport = report
      await this.save()
      this.emit({ syncing: false, lastSyncAt: this.persisted.lastSyncAt, lastReport: report, lastError: null })
    } catch (error) {
      logger.warn('Matisse sync failed', error as Error)
      this.emit({
        syncing: false,
        lastError:
          error instanceof SignInRequiredError
            ? 'sign-in-required'
            : error instanceof Error
              ? error.message
              : String(error)
      })
      if (!abort.signal.aborted) throw error
    }
  }
}
