import { describe, expect, it, vi } from 'vitest'

import { MATISSE_PUSH_ORIGIN } from '@shared/utils/matisseCloud'

import { type PhoneAlert, sendPhoneAlert } from '../matissePush'

const alert: PhoneAlert = {
  kind: 'completed',
  title: 'Agent task complete',
  body: 'Bench Log\nAPK built and 38 tests passed.',
  conversationType: 'agent',
  conversationId: 'session-1',
  desktopIdentity: 'pc-identity'
}

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('sendPhoneAlert', () => {
  it('posts the alert with the Google access token and reports delivery', async () => {
    const fetchImpl = vi.fn(async (_input: string, _init: RequestInit) =>
      reply(200, { telefoni: 1, inviati: 1, falliti: 0 })
    )

    await expect(sendPhoneAlert(alert, async () => 'token-a', fetchImpl)).resolves.toBe('sent')

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe(`${MATISSE_PUSH_ORIGIN}/api/push/avvisa`)
    expect(init.headers).toMatchObject({ Authorization: 'Bearer token-a' })
    expect(JSON.parse(String(init.body))).toEqual({
      titolo: 'Agent task complete',
      testo: 'Bench Log\nAPK built and 38 tests passed.',
      gruppo: 'agent:session-1',
      dati: { tipo: 'completed', conversazione: 'agent', id: 'session-1', pc: 'pc-identity' }
    })
  })

  it('retries once with a refreshed token when the first one is refused', async () => {
    const getToken = vi.fn(async (force: boolean) => (force ? 'fresh' : 'stale'))
    const fetchImpl = vi.fn(async (_input: string, init: RequestInit) =>
      (init.headers as Record<string, string>).Authorization === 'Bearer fresh'
        ? reply(200, { telefoni: 2, inviati: 2, falliti: 0 })
        : reply(401, { errore: 'Accesso Google di Matisse Studio richiesto' })
    )

    await expect(sendPhoneAlert(alert, getToken, fetchImpl)).resolves.toBe('sent')

    expect(getToken.mock.calls).toEqual([[false], [true]])
  })

  it('sends nothing when nobody is signed in', async () => {
    const fetchImpl = vi.fn()

    await expect(sendPhoneAlert(alert, async () => null, fetchImpl)).resolves.toBe('signed-out')

    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('tells apart a service without its Firebase key, an account without phones and a failed delivery', async () => {
    await expect(
      sendPhoneAlert(
        alert,
        async () => 't',
        async () => reply(503, { errore: 'x' })
      )
    ).resolves.toBe('not-active')
    await expect(
      sendPhoneAlert(
        alert,
        async () => 't',
        async () => reply(200, { telefoni: 0, inviati: 0, falliti: 0 })
      )
    ).resolves.toBe('no-phones')
    await expect(
      sendPhoneAlert(
        alert,
        async () => 't',
        async () => reply(200, { telefoni: 1, inviati: 0, falliti: 1 })
      )
    ).resolves.toBe('failed')
  })
})
