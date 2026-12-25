import { describe, expect, it } from 'vitest'

import type { AiUsageRecordStatsResponse } from '@shared/data/api/schemas/aiUsageRecords'
import type { Model } from '@shared/data/types/model'

import { formatSpend, pickModelSpend, spendRanges } from '../ModelSpendTooltip'

const model = { id: 'deepseek::deepseek-v4-pro', providerId: 'deepseek', name: 'DeepSeek V4 Pro' } as unknown as Model
const metrics = {
  costCurrency: 'USD' as const,
  totalCost: 0.1234,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalTokens: 0,
  totalNoCacheTokens: 0,
  totalCacheReadTokens: 0,
  totalCacheWriteTokens: 0,
  recordCount: 3,
  requestCount: 3,
  turnCount: 3,
  estimatedRequestCount: 0,
  unpricedRequestCount: 0
}

describe('model spending hint', () => {
  it('takes the cost of this provider and model only, and reads nothing spent as zero', () => {
    const data = {
      buckets: [
        {
          groupBy: 'model',
          providerId: 'openrouter',
          providerName: 'OpenRouter',
          modelId: 'deepseek-v4-pro',
          ...metrics,
          totalCost: 9
        },
        {
          groupBy: 'model',
          providerId: 'deepseek',
          providerName: 'DeepSeek',
          modelId: 'deepseek-v4-pro',
          ...metrics,
          unpricedRequestCount: 1
        }
      ],
      totals: metrics,
      other: metrics
    } as AiUsageRecordStatsResponse

    expect(pickModelSpend(data, model)).toEqual({ cost: 0.1234, unpriced: true })
    expect(pickModelSpend({ ...data, buckets: [] }, model)).toEqual({ cost: 0, unpriced: false })
    expect(pickModelSpend(undefined, model)).toBeUndefined()
  })

  it('counts the session from when the app opened, the day from midnight and the month from its first day', () => {
    const now = new Date(2026, 11, 25, 19, 30).getTime()
    const openedAt = new Date(2026, 11, 25, 9, 15).getTime()

    expect(spendRanges(now, openedAt)).toEqual({
      session: openedAt,
      day: new Date(2026, 11, 25).getTime(),
      month: new Date(2026, 11, 1).getTime()
    })
  })

  it('writes small costs with four decimals in the reader language, so they never read as zero', () => {
    expect(formatSpend(0.0123, 'USD', 'it-IT')).toBe('0,0123 USD')
    expect(formatSpend(3.5, 'USD', 'it-IT')).toBe('3,50 USD')
  })
})
