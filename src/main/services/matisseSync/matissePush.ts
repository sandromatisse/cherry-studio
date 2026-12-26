import { MATISSE_PUSH_ORIGIN } from '@shared/utils/matisseCloud'

export interface PhoneAlert {
  title: string
  body: string
  kind: 'completed' | 'failed' | 'approval'
  conversationType: 'assistant' | 'agent'
  conversationId: string
  /** This PC's remote-access identity, so the phone opens the conversation on the right paired PC. */
  desktopIdentity?: string | null
}

export type PhoneAlertResult = 'sent' | 'no-phones' | 'not-active' | 'signed-out' | 'failed'

type Fetch = (input: string, init: RequestInit) => Promise<Response>

/**
 * Asks the Matisse alert service to notify the phones signed in with the same Google account.
 * `getToken(true)` must return a refreshed Google access token, or null when nobody is signed in.
 */
export async function sendPhoneAlert(
  alert: PhoneAlert,
  getToken: (forceRefresh: boolean) => Promise<string | null>,
  fetchImpl: Fetch
): Promise<PhoneAlertResult> {
  const body = JSON.stringify({
    titolo: alert.title,
    testo: alert.body,
    gruppo: `${alert.conversationType}:${alert.conversationId}`,
    dati: {
      tipo: alert.kind,
      conversazione: alert.conversationType,
      id: alert.conversationId,
      ...(alert.desktopIdentity ? { pc: alert.desktopIdentity } : {})
    }
  })
  for (const forceRefresh of [false, true]) {
    const token = await getToken(forceRefresh)
    if (!token) return 'signed-out'
    const response = await fetchImpl(`${MATISSE_PUSH_ORIGIN}/api/push/avvisa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body,
      signal: AbortSignal.timeout(15_000)
    })
    // An expired access token is refused once; a fresh one decides.
    if (response.status === 401 && !forceRefresh) continue
    if (response.status === 503) return 'not-active'
    if (!response.ok) return 'failed'
    const result = (await response.json()) as { inviati?: number; telefoni?: number }
    return result.telefoni ? (result.inviati ? 'sent' : 'failed') : 'no-phones'
  }
  return 'failed'
}
