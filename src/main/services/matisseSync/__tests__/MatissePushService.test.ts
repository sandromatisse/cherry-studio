import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ConversationCompletedEvent, ConversationUnsuccessfulEvent } from '@main/ai/streamManager'
import type { ApprovalRequestedEvent } from '@main/ai/types'
import { buildAgentSessionTopicId } from '@shared/ai/agentSessionTopic'

const mocks = vi.hoisted(() => ({
  completed: undefined as ((event: ConversationCompletedEvent) => void) | undefined,
  unsuccessful: undefined as ((event: ConversationUnsuccessfulEvent) => void) | undefined,
  streamApproval: undefined as ((event: ApprovalRequestedEvent) => void) | undefined,
  agentApproval: undefined as ((event: ApprovalRequestedEvent) => void) | undefined,
  idleState: 'idle' as 'active' | 'idle' | 'locked',
  send: vi.fn(async (..._args: unknown[]) => 'sent' as const)
}))

const listen = (set: (listener: never) => void) => (listener: never) => {
  set(listener)
  return { dispose: () => undefined }
}

vi.mock('@application', () => ({
  application: {
    get: (name: string) =>
      ({
        AiStreamManager: {
          onConversationCompleted: listen((l) => (mocks.completed = l)),
          onConversationUnsuccessful: listen((l) => (mocks.unsuccessful = l)),
          onApprovalRequested: listen((l) => (mocks.streamApproval = l))
        },
        AgentSessionRuntimeService: { onApprovalRequested: listen((l) => (mocks.agentApproval = l)) },
        PowerService: { getSystemIdleState: () => mocks.idleState },
        MatisseSyncService: { getGoogleAccessToken: async () => 'token' },
        RemoteAccessService: { getConnectionEndpoints: async () => ({ desktopIdentity: 'pc-1', endpoints: [] }) }
      })[name]
  }
}))
vi.mock('@main/i18n', () => ({ t: (key: string) => key }))
vi.mock('@main/services/notificationActivation', () => ({
  resolveNotificationConversationName: (target: { conversationId: string }) => `Sessione ${target.conversationId}`
}))
vi.mock('../matissePush', () => ({ sendPhoneAlert: mocks.send }))

const { MatissePushService } = await import('../MatissePushService')

const agentTopic = buildAgentSessionTopicId('s1')

describe('MatissePushService', () => {
  beforeAll(async () => {
    await new MatissePushService()._doInit()
  })

  beforeEach(() => {
    mocks.send.mockClear()
    mocks.idleState = 'idle'
  })

  it('sends a finished Lavoro session to the phone when the user is away', async () => {
    mocks.completed?.({ topicId: agentTopic, turnId: 't1', completedAt: 1, responseText: 'Ho finito. APK creata.' })
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1))

    expect(mocks.send.mock.calls[0][0]).toEqual({
      kind: 'completed',
      title: 'notification.completion.agent',
      body: 'Sessione s1\nAPK creata.',
      conversationType: 'agent',
      conversationId: 's1',
      desktopIdentity: 'pc-1'
    })
  })

  it('stays quiet while the user is at the PC and for ordinary chats', async () => {
    mocks.idleState = 'active'
    mocks.completed?.({ topicId: agentTopic, turnId: 't1', completedAt: 1 })
    mocks.agentApproval?.({ topicId: agentTopic, approvalId: 'a1', requestedAt: 1 })
    mocks.idleState = 'idle'
    mocks.completed?.({ topicId: 'chat-topic', turnId: 't2', completedAt: 2 })
    mocks.unsuccessful?.({ topicId: agentTopic, resultId: 'r', status: 'cancelled', finishedAt: 3, durationMs: 1 })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('makes one alert for approvals requested in a row', async () => {
    mocks.agentApproval?.({ topicId: agentTopic, approvalId: 'a1', requestedAt: 1_000 })
    mocks.agentApproval?.({ topicId: agentTopic, approvalId: 'a2', requestedAt: 5_000 })
    mocks.streamApproval?.({ topicId: 'chat-topic', approvalId: 'a3', requestedAt: 6_000 })
    mocks.agentApproval?.({ topicId: agentTopic, approvalId: 'a4', requestedAt: 200_000 })
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(3))

    expect(mocks.send.mock.calls.map(([alert]) => (alert as { conversationId: string }).conversationId)).toEqual([
      's1',
      'chat-topic',
      's1'
    ])
    expect(mocks.send.mock.calls[1][0]).toMatchObject({
      kind: 'approval',
      title: 'notification.action_required.assistant'
    })
  })

  it('reports a failed Lavoro session', async () => {
    mocks.unsuccessful?.({ topicId: agentTopic, resultId: 'r', status: 'failed', finishedAt: 3, durationMs: 1 })
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1))

    expect(mocks.send.mock.calls[0][0]).toMatchObject({ kind: 'failed', title: 'notification.result.failed' })
  })
})
