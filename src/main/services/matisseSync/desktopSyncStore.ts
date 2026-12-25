import { randomUUID } from 'node:crypto'

import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'

import { application } from '@application'
import { notifyDataApiDataChange } from '@data/dataApiDataChange'
import { assistantTable } from '@data/db/schemas/assistant'
import { messageTable } from '@data/db/schemas/message'
import { topicTable } from '@data/db/schemas/topic'
import { assistantDataService } from '@data/services/AssistantService'
import { messageService } from '@data/services/MessageService'
import { topicService } from '@data/services/TopicService'
import { insertWithOrderKey } from '@data/services/utils/orderKey'
import type { CherryMessagePart } from '@shared/data/types/message'

import {
  type LocalSessionSummary,
  SYNC_FORMAT,
  SYNC_VERSION,
  type SyncMessage,
  type SyncPart,
  type SyncSession,
  type SyncStatus,
  type SyncStore
} from './core'

const HTTP_URL = /^https?:\/\//i

/** Conversations from other devices are grouped under this assistant, like the phone's inbox agent. */
export const SYNC_INBOX_ASSISTANT_NAME = 'Chat sincronizzate'

/** The topic is generating an answer right now; its new messages are merged on a later pass. */
export class TopicBusyError extends Error {
  constructor(topicId: string) {
    super(`Topic ${topicId} is answering`)
    this.name = 'TopicBusyError'
  }
}

function toSyncStatus(status: string): SyncStatus {
  if (status === 'error') return 'error'
  if (status === 'paused') return 'interrupted'
  return 'success'
}

export function toSyncParts(parts: readonly CherryMessagePart[]): SyncPart[] {
  const out: SyncPart[] = []
  for (const part of parts) {
    if (part.type === 'text') out.push({ type: 'text', text: part.text })
    else if (part.type === 'reasoning' && part.text) out.push({ type: 'reasoning', text: part.text })
    else if (part.type === 'source-url')
      out.push({ type: 'source-url', url: part.url, ...(part.title ? { title: part.title } : {}) })
    else if (part.type === 'file') out.push({ type: 'text', text: `📎 ${part.filename ?? part.mediaType}` })
  }
  return out
}

export function fromSyncParts(parts: readonly SyncPart[]): CherryMessagePart[] {
  const out: CherryMessagePart[] = []
  for (const part of parts) {
    if (part.type === 'text') out.push({ type: 'text', text: part.text, state: 'done' })
    else if (part.type === 'reasoning') out.push({ type: 'reasoning', text: part.text, state: 'done' })
    else if (HTTP_URL.test(part.url))
      out.push({
        type: 'source-url',
        sourceId: randomUUID(),
        url: part.url,
        ...(part.title ? { title: part.title } : {})
      })
  }
  return out
}

/** Chat topics of the PC ("Chat" page) exchanged with the phone's conversations. */
export class DesktopSyncStore implements SyncStore {
  /** The chat list shows topics per assistant, so synced topics need one. */
  inboxAssistantId(): string {
    const found = application
      .get('DbService')
      .getDb()
      .select({ id: assistantTable.id })
      .from(assistantTable)
      .where(and(eq(assistantTable.name, SYNC_INBOX_ASSISTANT_NAME), isNull(assistantTable.deletedAt)))
      .get()
    if (found) return found.id
    const created = assistantDataService.create({ name: SYNC_INBOX_ASSISTANT_NAME, emoji: '📱' })
    assistantDataService.notifyReadModelChange([created.id], 'membership')
    return created.id
  }

  /** Moves synced topics that have no assistant into the inbox so the chat list shows them. */
  adoptUnlinked(topicIds: readonly string[]): number {
    if (topicIds.length === 0) return 0
    const db = application.get('DbService').getDb()
    const orphans = db
      .select({ id: topicTable.id })
      .from(topicTable)
      .where(and(inArray(topicTable.id, [...topicIds]), isNull(topicTable.assistantId), isNull(topicTable.deletedAt)))
      .all()
      .map((row) => row.id)
    if (orphans.length === 0) return 0
    const inbox = this.inboxAssistantId()
    application.get('DbService').withWriteTx((tx) =>
      tx
        .update(topicTable)
        .set({ assistantId: inbox })
        .where(and(inArray(topicTable.id, orphans), isNull(topicTable.assistantId)))
        .run()
    )
    topicService.notifyReadModelChange(orphans, 'membership')
    return orphans.length
  }

  private summaries(onlyId?: string): LocalSessionSummary[] {
    const t = topicTable
    const m = messageTable
    const db = application.get('DbService').getDb()
    const rows = db
      .select({
        id: t.id,
        name: t.name,
        deletedAt: t.deletedAt,
        count: sql<number>`count(${m.id})`,
        latest: sql<number | null>`max(${m.updatedAt})`
      })
      .from(t)
      .leftJoin(m, and(eq(m.topicId, t.id), ne(m.role, 'root'), ne(m.status, 'pending')))
      .where(onlyId ? eq(t.id, onlyId) : undefined)
      .groupBy(t.id)
      .all()
    return rows.map((row) => ({
      id: row.id,
      trashed: row.deletedAt !== null,
      fingerprint: `${row.count}:${row.latest ?? 0}:${row.name}`
    }))
  }

  async listSessions(): Promise<LocalSessionSummary[]> {
    return this.summaries()
  }

  async getSummary(id: string): Promise<LocalSessionSummary | null> {
    return this.summaries(id)[0] ?? null
  }

  async exportSession(id: string): Promise<SyncSession | null> {
    const db = application.get('DbService').getDb()
    const topic = db.select().from(topicTable).where(eq(topicTable.id, id)).get()
    if (!topic || topic.deletedAt !== null) return null
    // Messages deleted here stay in the export: the other device keeps them, and this one never
    // re-inserts a known id, so both export the same set and nobody uploads again.
    const rows = db
      .select({
        id: messageTable.id,
        parentId: messageTable.parentId,
        role: messageTable.role,
        status: messageTable.status,
        data: messageTable.data,
        createdAt: messageTable.createdAt,
        updatedAt: messageTable.updatedAt
      })
      .from(messageTable)
      .where(and(eq(messageTable.topicId, id), ne(messageTable.status, 'pending')))
      .orderBy(asc(messageTable.createdAt), asc(messageTable.id))
      .all()
    const root = rows.find((row) => row.role === 'root')?.id ?? null
    const messages: SyncMessage[] = rows
      .filter((row) => row.role !== 'root')
      .map((row) => ({
        id: row.id,
        parentId: row.parentId === root ? null : row.parentId,
        role: row.role as SyncMessage['role'],
        status: toSyncStatus(row.status),
        createdAt: Number(row.createdAt),
        updatedAt: Number(row.updatedAt),
        parts: toSyncParts(row.data.parts ?? [])
      }))
    if (messages.length === 0) return null
    const ids = new Set(messages.map((message) => message.id))
    return {
      format: SYNC_FORMAT,
      v: SYNC_VERSION,
      id,
      name: topic.name,
      nameEdited: topic.isNameManuallyEdited,
      createdAt: Number(topic.createdAt),
      lastActivityAt: Number(topic.lastActivityAt),
      activeNodeId: topic.activeNodeId && ids.has(topic.activeNodeId) ? topic.activeNodeId : messages.at(-1)!.id,
      origin: 'windows',
      messages
    }
  }

  async applyRemote(doc: SyncSession): Promise<void> {
    const dbService = application.get('DbService')
    const inbox = this.inboxAssistantId()
    const result = dbService.withWriteTx((tx) => {
      const existing = tx.select().from(topicTable).where(eq(topicTable.id, doc.id)).get()
      if (existing?.deletedAt != null) return null
      const local = existing
        ? tx
            .select({ id: messageTable.id, status: messageTable.status })
            .from(messageTable)
            .where(eq(messageTable.topicId, doc.id))
            .all()
        : []
      if (local.some((row) => row.status === 'pending')) throw new TopicBusyError(doc.id)
      const known = new Set(local.map((row) => row.id))
      const incoming = doc.messages.filter((message) => !known.has(message.id))

      let root: string
      if (!existing) {
        insertWithOrderKey(
          tx,
          topicTable,
          {
            id: doc.id,
            name: doc.name,
            isNameManuallyEdited: doc.nameEdited,
            assistantId: inbox,
            groupId: null,
            activeNodeId: null,
            lastActivityAt: doc.lastActivityAt,
            createdAt: doc.createdAt,
            updatedAt: doc.createdAt
          },
          { pkColumn: topicTable.id, position: 'first', scope: isNull(topicTable.deletedAt) }
        )
        root = messageService.createRootMessageTx(tx, doc.id)
      } else {
        root = messageService.getRootMessageIdTx(tx, doc.id)
      }
      for (const message of incoming) {
        const parentId = message.parentId && known.has(message.parentId) ? message.parentId : root
        messageService.insertPromotedMessageTx(tx, {
          id: message.id,
          topicId: doc.id,
          parentId,
          role: message.role,
          data: { parts: fromSyncParts(message.parts) },
          status: message.status === 'interrupted' ? 'paused' : message.status,
          siblingsGroupId: 0,
          modelId: null,
          createdAt: message.createdAt,
          updatedAt: message.updatedAt
        })
        known.add(message.id)
      }
      const takeName = !existing || doc.nameEdited || !existing.isNameManuallyEdited
      const activeNodeId =
        incoming.length > 0
          ? doc.activeNodeId && known.has(doc.activeNodeId)
            ? doc.activeNodeId
            : incoming.at(-1)!.id
          : (existing?.activeNodeId ?? null)
      tx.update(topicTable)
        .set({
          ...(takeName ? { name: doc.name, isNameManuallyEdited: doc.nameEdited } : {}),
          activeNodeId,
          lastActivityAt: Math.max(Number(existing?.lastActivityAt ?? 0), doc.lastActivityAt)
        })
        .where(eq(topicTable.id, doc.id))
        .run()
      return { created: !existing, changed: !existing || incoming.length > 0 || takeName }
    })
    if (!result?.changed) return
    topicService.notifyReadModelChange([doc.id], result.created ? 'membership' : 'projection')
    notifyDataApiDataChange([
      { endpoint: '/topics/:topicId/messages', kind: 'membership', routeParams: { topicId: doc.id } },
      { endpoint: '/topics/:topicId/tree', routeParams: { topicId: doc.id } }
    ])
  }

  async trashSession(id: string): Promise<void> {
    topicService.delete(id)
  }
}
