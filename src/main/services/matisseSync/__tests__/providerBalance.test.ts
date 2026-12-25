import { describe, expect, it, vi } from 'vitest'

import { parseDeepseekBalance, parseOpenRouterBalance, readProviderBalance } from '../providerBalance'

describe('provider balance', () => {
  it('reads DeepSeek and OpenRouter credit', () => {
    expect(
      parseDeepseekBalance({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '4.82' }] })
    ).toEqual({ available: true, amounts: [{ currency: 'USD', amount: 4.82 }] })
    expect(parseOpenRouterBalance({ data: { total_credits: 5, total_usage: 5 } })).toEqual({
      available: false,
      amounts: [{ currency: 'USD', amount: 0 }]
    })
  })

  it('asks the provider with the stored key, skips missing keys and reports refusals', async () => {
    const fetchJson = vi.fn(async () => ({ status: 200, body: { is_available: false, balance_infos: [] } }))
    await expect(readProviderBalance('deepseek', ' sk-1 ', fetchJson, 9)).resolves.toEqual({
      providerId: 'deepseek',
      available: false,
      amounts: [],
      checkedAt: 9
    })
    expect(fetchJson).toHaveBeenCalledWith('https://api.deepseek.com/user/balance', 'sk-1')
    await expect(readProviderBalance('deepseek', '', fetchJson)).resolves.toBeNull()
    await expect(readProviderBalance('deepseek', 'sk-2', async () => ({ status: 402, body: {} }))).rejects.toThrow(
      'The provider answered 402'
    )
  })
})
