/**
 * Matisse Studio: a chat cannot create files, run commands or build projects, so it hands such work to
 * Lavoro. After the user approves the folder, a Lavoro session opens there with the right agent, gets the
 * whole task (attachments included) and starts at once; the user follows it in Lavoro.
 */
import { mkdir, stat } from 'node:fs/promises'
import path from 'node:path'

import mime from 'mime'

import { application } from '@application'
import { agentSessionService } from '@data/services/AgentSessionService'
import { loggerService } from '@logger'
import type { FileAttachmentRef } from '@main/ai/messages/attachmentTypes'
import { startAgentSessionRun, type StreamListener } from '@main/ai/streamManager'
import { openRouteInMainWindow } from '@main/services/mainWindowNavigation'
import { AGENT_WORKSPACE_TYPE } from '@shared/data/api/schemas/agentWorkspaces'
import type { CherryMessagePart } from '@shared/data/types/message'
import { withCherryMeta } from '@shared/data/types/uiParts'

import { ensureWorkAgent, type WorkAgentRole } from './matisseTools'

const logger = loggerService.withContext('MatisseWork')

/** Attachments read as text and put in the task, so the agent has them without opening files. */
const TEXT_EXTENSIONS = new Set([
  'md',
  'txt',
  'csv',
  'json',
  'xml',
  'yml',
  'yaml',
  'properties',
  'gradle',
  'kts',
  'kt',
  'java',
  'html',
  'css',
  'js',
  'ts',
  'py',
  'bat',
  'cmd',
  'ps1',
  'sh',
  'log',
  'ini'
])
const MAX_INLINE_CHARS = 200_000

export interface WorkFolderEnvironment {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  /** Folders of the app itself, never a place to work in. */
  appFolders: readonly string[]
}

function currentEnvironment(): WorkFolderEnvironment {
  return {
    platform: process.platform,
    env: process.env,
    appFolders: [application.getPath('app.userdata'), application.getPath('app.install')]
  }
}

/**
 * The absolute folder the work may use, normalised (no `..`), or an error the model can relay. A disk root, the
 * operating system's folders and the app's own folders are refused; anything else is the user's to approve.
 */
export function resolveWorkFolder(input: string, environment: WorkFolderEnvironment = currentEnvironment()): string {
  const paths = environment.platform === 'win32' ? path.win32 : path.posix
  const trimmed = input.trim().replace(/^"(.*)"$/, '$1')
  if (!trimmed || !paths.isAbsolute(trimmed)) {
    throw new Error('La cartella di lavoro deve essere un percorso completo, per esempio D:\\Progetti\\MiaApp')
  }
  const folder = paths.resolve(trimmed)
  if (paths.parse(folder).root === folder) {
    throw new Error('Non lavoro nella radice di un disco: indica una cartella dentro il disco')
  }
  const { env } = environment
  const blocked =
    environment.platform === 'win32'
      ? [env.SystemRoot ?? env.windir ?? 'C:\\Windows', env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData]
      : ['/bin', '/sbin', '/usr', '/etc', '/System', '/Library', '/Applications']
  // Windows paths compare without case; a relative result that stays absolute means another drive.
  const fold = (value: string) => (environment.platform === 'win32' ? value.toLowerCase() : value)
  const inside = (parent: string) => {
    const relative = paths.relative(fold(paths.resolve(parent)), fold(folder))
    return relative === '' || (!relative.startsWith('..') && !paths.isAbsolute(relative))
  }
  for (const parent of [...blocked, ...environment.appFolders]) {
    if (parent && inside(parent)) {
      throw new Error(`La cartella ${folder} è del sistema o del programma: scegline una dei tuoi progetti`)
    }
  }
  return folder
}

function extensionOf(name: string): string {
  return path.extname(name).slice(1).toLowerCase()
}

/** The first message of the work: the task, then each attachment inline when it is text, else as a file. */
export async function buildWorkMessage(
  task: string,
  attachments: readonly FileAttachmentRef[]
): Promise<CherryMessagePart[]> {
  const manager = application.get('FileManager')
  const parts: CherryMessagePart[] = [{ type: 'text', text: task.trim() }]
  for (const attachment of attachments) {
    const name = attachment.displayName || attachment.handle
    if (TEXT_EXTENSIONS.has(extensionOf(name))) {
      try {
        const { content } = await manager.read(attachment.fileEntryId, { encoding: 'text' })
        const text =
          content.length > MAX_INLINE_CHARS ? `${content.slice(0, MAX_INLINE_CHARS)}\n[…testo troncato]` : content
        parts.push({ type: 'text', text: `--- Allegato: ${name} ---\n${text}\n--- Fine allegato: ${name} ---` })
        continue
      } catch (error) {
        logger.warn('Attachment not readable as text, passing it as a file', { name, error })
      }
    }
    parts.push(
      withCherryMeta(
        {
          type: 'file',
          url: manager.getUrl(attachment.fileEntryId),
          mediaType: mime.getType(name) ?? 'application/octet-stream',
          filename: name
        },
        { fileEntryId: attachment.fileEntryId }
      )
    )
  }
  return parts
}

export interface StartWorkInput {
  task: string
  folder: string
  agent?: WorkAgentRole
  title?: string
  attachments?: readonly FileAttachmentRef[]
}

export interface StartWorkResult {
  sessionId: string
  agentName: string
  folder: string
  attachments: number
}

const workListener = (sessionId: string): StreamListener => ({
  id: `matisse-work:${sessionId}`,
  onChunk() {},
  onDone() {},
  onPaused() {},
  onError(result) {
    logger.warn('Work session ended with an error', { sessionId, error: result.error.message })
  },
  isAlive: () => true
})

/** Opens a Lavoro session in the approved folder, gives it the task and starts it; then shows it to the user. */
export async function startWorkSession(input: StartWorkInput): Promise<StartWorkResult> {
  const task = input.task.trim()
  if (!task) throw new Error("Manca l'incarico da passare a Lavoro")
  const folder = resolveWorkFolder(input.folder)
  await mkdir(folder, { recursive: true })
  if (!(await stat(folder)).isDirectory()) throw new Error(`${folder} non è una cartella`)

  const agent = await ensureWorkAgent(input.agent ?? 'sviluppatore')
  const workspace = application.get('AgentWorkspaceStorageService').registerWorkspace(folder)
  const title = (input.title?.trim() || task.split('\n')[0]).slice(0, 80)
  const session = agentSessionService.create({
    agentId: agent.id,
    name: title,
    workspace: { type: AGENT_WORKSPACE_TYPE.USER, workspaceId: workspace.id }
  })
  const attachments = input.attachments ?? []
  const started = await startAgentSessionRun({
    sessionId: session.id,
    userParts: await buildWorkMessage(task, attachments),
    listeners: [workListener(session.id)],
    requireIdle: { expectedAgentId: agent.id }
  })
  if (started.mode !== 'started') throw new Error(`Lavoro non è partito (${started.reason})`)
  logger.info('Work handed to Lavoro', { sessionId: session.id, agentId: agent.id, folder })
  openRouteInMainWindow(`/app/agents?sessionId=${encodeURIComponent(session.id)}`)
  return { sessionId: session.id, agentName: agent.name, folder, attachments: attachments.length }
}
