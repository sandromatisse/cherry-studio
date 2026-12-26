import { net } from 'electron'

import { application } from '@application'
import { loggerService } from '@logger'
import type { ConversationCompletedEvent, ConversationUnsuccessfulEvent } from '@main/ai/streamManager'
import type { ApprovalRequestedEvent } from '@main/ai/types'
import { stripCitationMarkers } from '@main/ai/utils/citationIds'
import { BaseService, DependsOn, Injectable, Phase, ServicePhase } from '@main/core/lifecycle'
import { t } from '@main/i18n'
import { resolveNotificationConversationName } from '@main/services/notificationActivation'
import { extractAgentSessionId, isAgentSessionTopic } from '@shared/ai/agentSessionTopic'
import type { ConversationNavigationTarget } from '@shared/types/navigation'

import { type PhoneAlert, type PhoneAlertResult, sendPhoneAlert } from './matissePush'

const logger = loggerService.withContext('MatissePushService')

/** Seconds without keyboard or mouse after which the user counts as away from the PC. */
const AWAY_AFTER_SECONDS = 120
/** Several approvals in a row for one conversation make a single phone alert. */
const APPROVAL_QUIET_MS = 60_000

const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' })

/**
 * Matisse Studio: when the user is away from the PC, Lavoro results and pending approvals also reach
 * the phones signed in with the same Google account, through the Matisse alert service.
 */
@Injectable('MatissePushService')
@DependsOn([
  'AgentSessionRuntimeService',
  'AiStreamManager',
  'MatisseSyncService',
  'PowerService',
  'RemoteAccessService'
])
@ServicePhase(Phase.WhenReady)
export class MatissePushService extends BaseService {
  private readonly lastApproval = new Map<string, number>()
  private lastResult: PhoneAlertResult | null = null
  private desktopIdentity: Promise<string | null> | null = null

  protected onInit(): void {
    const streams = application.get('AiStreamManager')
    this.registerDisposable(streams.onConversationCompleted((event) => this.handleCompleted(event)))
    this.registerDisposable(streams.onConversationUnsuccessful((event) => this.handleUnsuccessful(event)))
    this.registerDisposable(streams.onApprovalRequested((event) => this.handleApproval(event)))
    this.registerDisposable(
      application.get('AgentSessionRuntimeService').onApprovalRequested((event) => this.handleApproval(event))
    )
  }

  private isUserAway(): boolean {
    return application.get('PowerService').getSystemIdleState(AWAY_AFTER_SECONDS) !== 'active'
  }

  private handleCompleted({ topicId, responseText }: ConversationCompletedEvent): void {
    if (!isAgentSessionTopic(topicId) || !this.isUserAway()) return
    const target = this.target(topicId)
    const name = resolveNotificationConversationName(target, t('notification.completion.agent'))
    const lastSentence = [...sentenceSegmenter.segment(stripCitationMarkers(responseText ?? '').trim())]
      .at(-1)
      ?.segment.trim()
    this.send({
      kind: 'completed',
      title: t('notification.completion.agent'),
      body: lastSentence ? `${name}\n${lastSentence}` : name,
      ...target
    })
  }

  private handleUnsuccessful({ topicId, status }: ConversationUnsuccessfulEvent): void {
    if (status === 'cancelled' || !isAgentSessionTopic(topicId) || !this.isUserAway()) return
    const target = this.target(topicId)
    this.send({
      kind: 'failed',
      title: t(status === 'failed' ? 'notification.result.failed' : 'notification.result.interrupted'),
      body: resolveNotificationConversationName(target),
      ...target
    })
  }

  private handleApproval({ topicId, requestedAt }: ApprovalRequestedEvent): void {
    if (!this.isUserAway()) return
    const previous = this.lastApproval.get(topicId)
    this.lastApproval.set(topicId, requestedAt)
    if (previous !== undefined && requestedAt - previous < APPROVAL_QUIET_MS) return
    const target = this.target(topicId)
    this.send({
      kind: 'approval',
      title: t(
        target.conversationType === 'agent'
          ? 'notification.action_required.agent'
          : 'notification.action_required.assistant'
      ),
      body: resolveNotificationConversationName(target),
      ...target
    })
  }

  private target(topicId: string): ConversationNavigationTarget {
    return isAgentSessionTopic(topicId)
      ? { conversationType: 'agent', conversationId: extractAgentSessionId(topicId) }
      : { conversationType: 'assistant', conversationId: topicId }
  }

  // The phone matches this against its paired PCs to open the conversation the alert is about.
  private pcIdentity(): Promise<string | null> {
    this.desktopIdentity ??= application
      .get('RemoteAccessService')
      .getConnectionEndpoints()
      .then(({ desktopIdentity }) => desktopIdentity)
      .catch((error) => {
        this.desktopIdentity = null
        logger.warn('Remote identity unavailable for phone alerts', error as Error)
        return null
      })
    return this.desktopIdentity
  }

  private send(alert: PhoneAlert): void {
    const sync = application.get('MatisseSyncService')
    void this.pcIdentity()
      .then((desktopIdentity) =>
        sendPhoneAlert(
          { ...alert, desktopIdentity },
          (force) => sync.getGoogleAccessToken(force),
          (input, init) => net.fetch(input, init)
        )
      )
      .then((result) => this.report(result))
      .catch((error) => logger.warn('Phone alert failed', error as Error))
  }

  // Repeated outcomes (nobody signed in, no phone yet) are logged once, not on every turn.
  private report(result: PhoneAlertResult): void {
    if (result === this.lastResult && result !== 'sent') return
    this.lastResult = result
    if (result === 'sent') logger.debug('Phone alert sent')
    else logger.info('Phone alert not delivered', { result })
  }
}
