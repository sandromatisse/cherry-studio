import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { setupTestDatabase } from '@test-helpers/db'

import '@data/services/AgentGlobalSkillService'
import { MockMainPreferenceServiceUtils } from '@test-mocks/main/PreferenceService'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const startAgentSessionRun = vi.hoisted(() => vi.fn())
const openRouteInMainWindow = vi.hoisted(() => vi.fn())
vi.mock('@main/ai/streamManager/api/startAgentSessionRun', () => ({ startAgentSessionRun }))
vi.mock('@main/services/mainWindowNavigation', () => ({ openRouteInMainWindow }))

import { application } from '@application'
import { agentSessionService } from '@data/services/AgentSessionService'
import { agentWorkspaceService } from '@data/services/AgentWorkspaceService'

import { DesktopConfigStore } from '../desktopConfigStore'
import { DEVELOPER_NAME, SECRETARY_NAME } from '../matisseTools'
import { buildWorkMessage, resolveWorkFolder, startWorkSession, type WorkFolderEnvironment } from '../matisseWork'

const windows: WorkFolderEnvironment = {
  platform: 'win32',
  env: {
    SystemRoot: 'C:\\Windows',
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    ProgramData: 'C:\\ProgramData'
  },
  appFolders: ['C:\\Users\\Sandro\\AppData\\Roaming\\CherryStudio', 'C:\\Program Files\\Matisse Studio']
}

describe('resolveWorkFolder', () => {
  // Catches a hand-over into a place that is not a project: the approval card must show a real, normalised folder.
  it('accepts a project folder and writes it without ".." segments', () => {
    expect(resolveWorkFolder('D:\\Superpowers\\local-tasks\\TestCodingAndroidGruppoUno\\B', windows)).toBe(
      'D:\\Superpowers\\local-tasks\\TestCodingAndroidGruppoUno\\B'
    )
    expect(resolveWorkFolder(' "D:\\Prove\\A\\..\\B" ', windows)).toBe('D:\\Prove\\B')
    expect(resolveWorkFolder('/home/sandro/progetti/app', { platform: 'linux', env: {}, appFolders: [] })).toBe(
      '/home/sandro/progetti/app'
    )
  })

  it('refuses relative paths, disk roots, system folders and the app’s own folders', () => {
    for (const folder of [
      'progetti\\app',
      'D:\\',
      'c:\\windows\\Temp\\x',
      'C:\\Program Files\\Android',
      'C:\\PROGRAMDATA\\x',
      'C:\\Users\\Sandro\\AppData\\Roaming\\CherryStudio\\Data',
      'C:\\Program Files\\Matisse Studio'
    ]) {
      expect(() => resolveWorkFolder(folder, windows), folder).toThrow()
    }
    expect(() => resolveWorkFolder('/usr/local/src', { platform: 'darwin', env: {}, appFolders: [] })).toThrow()
  })
})

describe('buildWorkMessage', () => {
  const get = vi.mocked(application.get)
  const originalGet = get.getMockImplementation()!
  afterEach(() => get.mockImplementation(originalGet))

  // Catches an agent that starts without the instructions the user attached in the chat.
  it('puts text attachments inside the task and passes other files as files', async () => {
    const manager = {
      read: vi.fn(async () => ({ content: '# Incarico\nCrea Bench Log', mime: 'text/markdown' })),
      getUrl: (id: string) => `file:///files/${id}`
    }
    get.mockImplementation((name) => (name === 'FileManager' ? (manager as never) : originalGet(name)))

    const parts = await buildWorkMessage('Esegui l’incarico allegato', [
      { fileEntryId: '0190f000-0000-7000-8000-000000000001', handle: 'INCARICO_B.md', displayName: 'INCARICO_B.md' },
      { fileEntryId: '0190f000-0000-7000-8000-000000000002', handle: 'schema.png', displayName: 'schema.png' }
    ])

    expect(parts[0]).toEqual({ type: 'text', text: 'Esegui l’incarico allegato' })
    expect(parts[1]).toEqual({
      type: 'text',
      text: '--- Allegato: INCARICO_B.md ---\n# Incarico\nCrea Bench Log\n--- Fine allegato: INCARICO_B.md ---'
    })
    expect(parts[2]).toMatchObject({
      type: 'file',
      url: 'file:///files/0190f000-0000-7000-8000-000000000002',
      mediaType: 'image/png',
      filename: 'schema.png'
    })
    expect(manager.read).toHaveBeenCalledTimes(1)
  })
})

describe('startWorkSession', () => {
  setupTestDatabase()
  let root: string
  const getPath = vi.mocked(application.getPath)
  const get = vi.mocked(application.get)
  const originalGetPath = getPath.getMockImplementation()!
  const originalGet = get.getMockImplementation()!

  beforeEach(async () => {
    MockMainPreferenceServiceUtils.resetMocks()
    startAgentSessionRun.mockReset().mockResolvedValue({ mode: 'started' })
    openRouteInMainWindow.mockReset()
    root = mkdtempSync(join(tmpdir(), 'matisse-work-'))
    getPath.mockImplementation((key, filename) =>
      key === 'sys.documents' || key === 'feature.agents.data'
        ? join(root, key, filename ?? '')
        : key === 'app.userdata' || key === 'app.install'
          ? join(root, key)
          : originalGetPath(key, filename)
    )
    const storage = {
      registerWorkspace: (path: string, options: { name?: string }) =>
        agentWorkspaceService.findOrCreateByPath(path, options)
    }
    get.mockImplementation((name) => (name === 'AgentWorkspaceStorageService' ? (storage as never) : originalGet(name)))
    await new DesktopConfigStore().applyProviders([
      {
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
    ])
  })

  afterEach(() => {
    getPath.mockImplementation(originalGetPath)
    get.mockImplementation(originalGet)
    rmSync(root, { recursive: true, force: true })
  })

  // Catches the failure seen in the Android test: the task stayed in a chat that has no files or terminal.
  it('opens a Lavoro session of the developer in the approved folder, starts it and shows it', async () => {
    const folder = join(root, 'Prove', 'B')

    const result = await startWorkSession({ task: 'Crea l’app Bench Log\nE compilala', folder })

    expect(statSync(folder).isDirectory()).toBe(true)
    expect(result).toMatchObject({ agentName: DEVELOPER_NAME, folder, attachments: 0 })
    const session = agentSessionService.getById(result.sessionId)
    expect(session.name).toBe('Crea l’app Bench Log')
    expect(session.workspace).toMatchObject({ type: 'user' })
    expect(agentWorkspaceService.getById(session.workspaceId).path).toBe(folder)
    expect(startAgentSessionRun).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: result.sessionId,
        userParts: [{ type: 'text', text: 'Crea l’app Bench Log\nE compilala' }],
        requireIdle: { expectedAgentId: session.agentId }
      })
    )
    expect(startAgentSessionRun.mock.calls[0][0].headless).toBeUndefined()
    expect(openRouteInMainWindow).toHaveBeenCalledWith(`/app/agents?sessionId=${result.sessionId}`)

    const again = await startWorkSession({ task: 'Ufficio', folder, agent: 'segretaria' })
    expect(again.agentName).toBe(SECRETARY_NAME)
    expect(agentSessionService.getById(again.sessionId).workspaceId).toBe(session.workspaceId)
  })

  it('reports a run that did not start instead of claiming the work moved', async () => {
    startAgentSessionRun.mockResolvedValue({ mode: 'not-started', reason: 'busy' })
    await expect(startWorkSession({ task: 'x', folder: join(root, 'P') })).rejects.toThrow(/non è partito \(busy\)/)
    expect(openRouteInMainWindow).not.toHaveBeenCalled()
  })
})
