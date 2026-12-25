import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import type { Model } from '@shared/data/types/model'

import { SelectedModelsTrigger } from '../SelectedModelsTrigger'

vi.mock('@renderer/utils/matisseBuild', () => ({ IS_MATISSE_BUILD: true, isCherryAccountProvider: () => false }))
vi.mock('@renderer/components/Avatar/ModelAvatar', () => ({ default: () => <span data-testid="model-logo" /> }))
vi.mock('@renderer/data/hooks/useDataApi', () => ({
  useQuery: () => ({
    data: {
      buckets: [{ groupBy: 'model', providerId: 'deepseek', modelId: 'deepseek-v4-pro', totalCost: 0.25 }],
      totals: {},
      other: {}
    }
  })
}))
vi.mock('@renderer/ipc', () => ({ ipcApi: { request: vi.fn(async () => null) } }))

const deepseek = {
  id: 'deepseek::deepseek-v4-pro',
  providerId: 'deepseek',
  apiModelId: 'deepseek-v4-pro',
  name: 'DeepSeek V4 Pro',
  capabilities: [],
  supportsStreaming: true,
  isEnabled: true,
  isHidden: false
} satisfies Model

describe('SelectedModelsTrigger in Matisse builds', () => {
  it('shows what the assistant model has cost when the pointer rests on its name in the chat composer', async () => {
    render(
      <SelectedModelsTrigger
        models={[]}
        assistantModel={deepseek}
        providers={[]}
        fallbackLabel="DeepSeek V4 Pro"
        onModelsChange={() => undefined}
        onRestore={() => undefined}
      />
    )

    await userEvent.hover(screen.getAllByText('DeepSeek V4 Pro')[0])

    expect(await screen.findAllByText(/0[.,]25/, {}, { timeout: 2000 })).toHaveLength(3)
  })

  it('shows the cost when the pointer rests on the model logo of the compact composer button', async () => {
    render(
      <SelectedModelsTrigger
        models={[deepseek]}
        assistantModel={deepseek}
        providers={[]}
        fallbackLabel="DeepSeek V4 Pro"
        compactLabel
        onModelsChange={() => undefined}
        onRestore={() => undefined}
      />
    )

    await userEvent.hover(screen.getByTestId('model-logo'))

    expect(await screen.findAllByText(/0[.,]25/, {}, { timeout: 2000 })).toHaveLength(3)
  })
})
