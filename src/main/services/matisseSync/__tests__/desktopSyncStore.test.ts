import '@data/services/MessageService'
import { setupTestDatabase } from '@test-helpers/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { application } from '@application'
import { topicService } from '@data/services/TopicService'

import { SYNC_FORMAT, SYNC_VERSION, type SyncSession } from '../core'
import { DesktopSyncStore, SYNC_INBOX_ASSISTANT_NAME, TopicBusyError } from '../desktopSyncStore'

const TOPIC_ID = '0190a000-0000-4000-8000-000000000001'

const remote = (messages: SyncSession['messages'], name = 'Dal telefono'): SyncSession => ({
  format: SYNC_FORMAT,
  v: SYNC_VERSION,
  id: TOPIC_ID,
  name,
  nameEdited: false,
  createdAt: 1000,
  lastActivityAt: 5000,
  activeNodeId: messages.at(-1)?.id ?? null,
  origin: 'android',
  messages
})

const message = (id: string, parentId: string | null, role: 'user' | 'assistant', text: string, at: number) => ({
  id,
  parentId,
  role,
  status: 'success' as const,
  createdAt: at,
  updatedAt: at,
  parts: [{ type: 'text' as const, text }]
})

describe('DesktopSyncStore', () => {
  const dbh = setupTestDatabase()
  const store = new DesktopSyncStore()

  beforeEach(() => {
    vi.mocked(application.get('WindowManager').broadcast).mockReset()
  })

  it('creates a chat topic from the phone and exports the same messages', async () => {
    const doc = remote([
      message('u1', null, 'user', 'Ciao', 2000),
      {
        ...message('a1', 'u1', 'assistant', 'Ciao Sandro', 3000),
        parts: [
          { type: 'reasoning', text: 'pensiero' },
          { type: 'text', text: 'Ciao Sandro' },
          { type: 'source-url', url: 'https://example.com', title: 'Fonte' }
        ]
      }
    ])
    await store.applyRemote(doc)

    const topic = dbh.sqlite.prepare('SELECT name, active_node_id, assistant_id FROM topic WHERE id = ?').get(TOPIC_ID)
    const inbox = dbh.sqlite.prepare('SELECT id, name FROM assistant WHERE deleted_at IS NULL').all()
    expect(inbox).toEqual([{ id: expect.any(String), name: SYNC_INBOX_ASSISTANT_NAME }])
    expect(topic).toEqual({ name: 'Dal telefono', active_node_id: 'a1', assistant_id: (inbox[0] as { id: string }).id })
    const rows = dbh.sqlite
      .prepare(
        "SELECT id, role, status, searchable_text FROM message WHERE topic_id = ? AND role != 'root' ORDER BY created_at"
      )
      .all(TOPIC_ID)
    expect(rows).toEqual([
      { id: 'u1', role: 'user', status: 'success', searchable_text: 'Ciao' },
      expect.objectContaining({ id: 'a1', role: 'assistant', status: 'success' })
    ])

    const exported = await store.exportSession(TOPIC_ID)
    expect(exported).toMatchObject({ id: TOPIC_ID, name: 'Dal telefono', activeNodeId: 'a1', origin: 'windows' })
    expect(exported!.messages.map((m) => [m.id, m.parentId, m.parts])).toEqual([
      ['u1', null, [{ type: 'text', text: 'Ciao' }]],
      ['a1', 'u1', doc.messages[1].parts]
    ])
    expect(await store.getSummary(TOPIC_ID)).toEqual({
      id: TOPIC_ID,
      trashed: false,
      fingerprint: '2:3000:Dal telefono'
    })
  })

  it('adds only missing messages and maps an interrupted answer to paused', async () => {
    await store.applyRemote(remote([message('u1', null, 'user', 'Ciao', 2000)]))
    await store.applyRemote(
      remote(
        [
          message('u1', null, 'user', 'Ciao', 2000),
          { ...message('a1', 'u1', 'assistant', 'Mezza risposta', 3000), status: 'interrupted' }
        ],
        'Rinominata'
      )
    )
    const rows = dbh.sqlite
      .prepare("SELECT id, parent_id, status FROM message WHERE topic_id = ? AND role != 'root' ORDER BY created_at")
      .all(TOPIC_ID)
    expect(rows).toEqual([
      { id: 'u1', parent_id: expect.any(String), status: 'success' },
      { id: 'a1', parent_id: 'u1', status: 'paused' }
    ])
    expect(dbh.sqlite.prepare('SELECT name, active_node_id FROM topic WHERE id = ?').get(TOPIC_ID)).toEqual({
      name: 'Rinominata',
      active_node_id: 'a1'
    })
    expect((await store.exportSession(TOPIC_ID))!.messages[1].status).toBe('interrupted')
  })

  it('waits while the topic is answering and leaves trashed topics alone', async () => {
    await store.applyRemote(remote([message('u1', null, 'user', 'Ciao', 2000)]))
    dbh.sqlite.prepare("UPDATE message SET status = 'pending' WHERE id = 'u1'").run()
    await expect(
      store.applyRemote(
        remote([message('u1', null, 'user', 'Ciao', 2000), message('a1', 'u1', 'assistant', 'x', 3000)])
      )
    ).rejects.toBeInstanceOf(TopicBusyError)
    dbh.sqlite.prepare("UPDATE message SET status = 'success' WHERE id = 'u1'").run()

    await store.trashSession(TOPIC_ID)
    expect(await store.getSummary(TOPIC_ID)).toMatchObject({ trashed: true })
    expect(await store.exportSession(TOPIC_ID)).toBeNull()
    await store.applyRemote(
      remote([message('u1', null, 'user', 'Ciao', 2000), message('a9', 'u1', 'assistant', 'nuovo', 3000)])
    )
    expect(dbh.sqlite.prepare("SELECT count(*) AS n FROM message WHERE id = 'a9'").get()).toEqual({ n: 0 })
    expect(topicService.getById).toBeDefined()
  })

  it('moves synced topics without an assistant into the inbox so the chat list shows them', async () => {
    await new DesktopSyncStore().applyRemote(remote([message('u1', null, 'user', 'Ciao', 2000)]))
    dbh.sqlite.prepare('UPDATE topic SET assistant_id = NULL WHERE id = ?').run(TOPIC_ID)
    const fresh = new DesktopSyncStore()

    expect(fresh.adoptUnlinked([TOPIC_ID, 'sconosciuto'])).toBe(1)
    const { assistant_id } = dbh.sqlite.prepare('SELECT assistant_id FROM topic WHERE id = ?').get(TOPIC_ID) as {
      assistant_id: string | null
    }
    expect(assistant_id).toBe(fresh.inboxAssistantId())
    expect(dbh.sqlite.prepare('SELECT COUNT(*) AS n FROM assistant WHERE deleted_at IS NULL').get()).toEqual({ n: 1 })
    expect(fresh.adoptUnlinked([TOPIC_ID])).toBe(0)
  })
})
