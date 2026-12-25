import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { net, shell } from 'electron'

/** Google "Desktop app" OAuth client of the matisse-studio project; the id is public by design. */
export const GOOGLE_CLIENT_ID = '41783515072-uotfc43gj8l8a6i5ldbmkud4gltpa35c.apps.googleusercontent.com'
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SCOPES = 'openid email profile https://www.googleapis.com/auth/drive.appdata'
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000

export class SignInRequiredError extends Error {
  constructor(message = 'sign-in-required') {
    super(message)
    this.name = 'SignInRequiredError'
  }
}

export interface GoogleTokens {
  accessToken: string
  expiresAt: number
  refreshToken: string
  email: string | null
  name: string | null
}

function base64url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function decodeIdToken(idToken: string | undefined): { email: string | null; name: string | null } {
  try {
    const payload = JSON.parse(Buffer.from(idToken!.split('.')[1], 'base64url').toString('utf8')) as {
      email?: string
      name?: string
    }
    return { email: payload.email ?? null, name: payload.name ?? null }
  } catch {
    return { email: null, name: null }
  }
}

const PAGE = (title: string) =>
  `<!doctype html><meta charset="utf-8"><title>Matisse Studio</title>` +
  `<body style="font-family:system-ui;display:grid;place-items:center;height:90vh"><h2>${title}</h2></body>`

/** Desktop OAuth with PKCE and a loopback redirect, as Google recommends for installed apps. */
export class GoogleAuth {
  constructor(private readonly clientSecret: string) {}

  get available(): boolean {
    return this.clientSecret.length > 0
  }

  async signIn(signal: AbortSignal): Promise<GoogleTokens | null> {
    const verifier = base64url(randomBytes(32))
    const challenge = base64url(createHash('sha256').update(verifier).digest())
    const state = base64url(randomBytes(16))
    let server: Server | undefined
    try {
      const { code, redirectUri } = await new Promise<{ code: string | null; redirectUri: string }>(
        (resolve, reject) => {
          let redirectUri = ''
          const timer = setTimeout(() => resolve({ code: null, redirectUri }), SIGN_IN_TIMEOUT_MS)
          signal.addEventListener('abort', () => {
            clearTimeout(timer)
            resolve({ code: null, redirectUri })
          })
          server = createServer((request, response) => {
            const url = new URL(request.url ?? '/', redirectUri)
            if (url.pathname !== '/') {
              response.writeHead(404).end()
              return
            }
            const ok = url.searchParams.get('state') === state && url.searchParams.has('code')
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
            response.end(
              PAGE(
                ok
                  ? 'Accesso completato: puoi tornare a Matisse Studio. / Signed in: you can go back to Matisse Studio.'
                  : 'Accesso annullato o non valido. / Sign-in cancelled or invalid.'
              )
            )
            clearTimeout(timer)
            resolve({ code: ok ? url.searchParams.get('code') : null, redirectUri })
          })
          server.on('error', reject)
          server.listen(0, '127.0.0.1', () => {
            redirectUri = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`
            const params = new URLSearchParams({
              client_id: GOOGLE_CLIENT_ID,
              redirect_uri: redirectUri,
              response_type: 'code',
              scope: SCOPES,
              code_challenge: challenge,
              code_challenge_method: 'S256',
              state,
              access_type: 'offline',
              prompt: 'select_account consent'
            })
            void shell.openExternal(`${AUTH_URL}?${params.toString()}`).catch(reject)
          })
        }
      )
      if (!code) return null
      const body = await this.token({
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code'
      })
      if (!body.refresh_token) throw new Error('Google did not return a refresh token')
      return {
        accessToken: body.access_token,
        expiresAt: Date.now() + (body.expires_in - 60) * 1000,
        refreshToken: body.refresh_token,
        ...decodeIdToken(body.id_token)
      }
    } finally {
      server?.close()
    }
  }

  async refresh(refreshToken: string): Promise<{ accessToken: string; expiresAt: number }> {
    const body = await this.token({ refresh_token: refreshToken, grant_type: 'refresh_token' })
    return { accessToken: body.access_token, expiresAt: Date.now() + (body.expires_in - 60) * 1000 }
  }

  async revoke(refreshToken: string): Promise<void> {
    await net
      .fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refreshToken)}`, { method: 'POST' })
      .catch(() => undefined)
  }

  private async token(params: Record<string, string>): Promise<{
    access_token: string
    expires_in: number
    refresh_token?: string
    id_token?: string
  }> {
    const response = await net.fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: GOOGLE_CLIENT_ID, client_secret: this.clientSecret, ...params }).toString()
    })
    const text = await response.text()
    if (!response.ok) {
      if (text.includes('invalid_grant')) throw new SignInRequiredError()
      throw new Error(`Google token ${response.status}: ${text.slice(0, 200)}`)
    }
    return JSON.parse(text)
  }
}
