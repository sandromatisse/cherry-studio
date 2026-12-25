import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import type { Model } from '@shared/data/types/model'

import { ModelSpendTooltip } from '../ModelSpendTooltip'

vi.mock('@renderer/utils/matisseBuild', () => ({ IS_MATISSE_BUILD: true, isCherryAccountProvider: () => false }))

const spent = {
  buckets: [
    {
      groupBy: 'model',
      providerId: 'deepseek',
      modelId: 'deepseek-v4-pro',
      totalCost: 0.0123,
      unpricedRequestCount: 0
    }
  ],
  totals: {},
  other: {}
}
vi.mock('@renderer/data/hooks/useDataApi', () => ({ useQuery: () => ({ data: spent }) }))
vi.mock('@renderer/ipc', () => ({
  ipcApi: { request: vi.fn(async () => ({ available: true, amounts: [{ currency: 'USD', amount: 4.5 }] })) }
}))

const model = { id: 'deepseek::deepseek-v4-pro', providerId: 'deepseek', name: 'DeepSeek V4 Pro' } as unknown as Model

describe('ModelSpendTooltip in Matisse builds', () => {
  it('shows the spending and the credit left when the pointer rests on the model name', async () => {
    render(
      <ModelSpendTooltip model={model} label="DeepSeek V4 Pro | DeepSeek">
        <span>DeepSeek V4 Pro</span>
      </ModelSpendTooltip>
    )

    await userEvent.hover(screen.getByText('DeepSeek V4 Pro'))

    expect(await screen.findByText('DeepSeek V4 Pro | DeepSeek', {}, { timeout: 2000 })).toBeInTheDocument()
    expect(screen.getAllByText(/0[.,]0123/)).toHaveLength(3)
    expect(await screen.findByText(/4[.,]50/)).toBeInTheDocument()
  })
})
