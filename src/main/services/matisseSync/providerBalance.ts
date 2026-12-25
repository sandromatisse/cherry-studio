import type { ProviderBalance } from '@shared/ipc/schemas/matisseSync'

type Parsed = Pick<ProviderBalance, 'available' | 'amounts'>

const toNumber = (value: unknown) => {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value))
  return Number.isFinite(parsed) ? parsed : null
}

/** DeepSeek: GET /user/balance, one entry per currency the account was topped up in. */
export function parseDeepseekBalance(body: unknown): Parsed {
  const data = body as { is_available?: unknown; balance_infos?: { currency?: unknown; total_balance?: unknown }[] }
  const amounts: Parsed['amounts'] = []
  for (const info of Array.isArray(data?.balance_infos) ? data.balance_infos : []) {
    const amount = toNumber(info?.total_balance)
    if (typeof info?.currency === 'string' && amount !== null) amounts.push({ currency: info.currency, amount })
  }
  return { available: data?.is_available === true, amounts }
}

/** OpenRouter: GET /api/v1/credits, credits bought minus credits used, in US dollars. */
export function parseOpenRouterBalance(body: unknown): Parsed {
  const data = (body as { data?: { total_credits?: unknown; total_usage?: unknown } })?.data
  const credits = toNumber(data?.total_credits)
  const usage = toNumber(data?.total_usage)
  if (credits === null || usage === null) return { available: false, amounts: [] }
  const amount = Math.round((credits - usage) * 10_000) / 10_000
  return { available: amount > 0, amounts: [{ currency: 'USD', amount }] }
}

export const BALANCE_SOURCES: Record<string, { url: string; parse(body: unknown): Parsed }> = {
  deepseek: { url: 'https://api.deepseek.com/user/balance', parse: parseDeepseekBalance },
  openrouter: { url: 'https://openrouter.ai/api/v1/credits', parse: parseOpenRouterBalance }
}

/** Null when there is no API key; throws when the provider refuses the request. */
export async function readProviderBalance(
  providerId: string,
  apiKey: string,
  fetchJson: (url: string, apiKey: string) => Promise<{ status: number; body: unknown }>,
  now = Date.now()
): Promise<ProviderBalance | null> {
  const source = BALANCE_SOURCES[providerId]
  if (!source) throw new Error(`Balance is not available for ${providerId}`)
  const key = apiKey.trim()
  if (!key) return null
  const response = await fetchJson(source.url, key)
  if (response.status < 200 || response.status >= 300) throw new Error(`The provider answered ${response.status}`)
  return { providerId, ...source.parse(response.body), checkedAt: now }
}
