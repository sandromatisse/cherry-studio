import { createBashTool, createPowerShellTool } from '@earendil-works/pi-durable/tools'
import { describe, expect, it, vi } from 'vitest'

import { withDurableShellTimeout } from './durableShellTimeout'
import { PI_POWERSHELL_TIMEOUT_SECONDS } from './piShellTimeout'

type Shell = Parameters<typeof withDurableShellTimeout>[0]
const api = {} as Parameters<Shell['execute']>[1]
const context = {} as Parameters<Shell['execute']>[2]

describe('withDurableShellTimeout', () => {
  // Catches a cold Gradle build killed at two minutes because PowerShell has no background mode.
  it('gives an unmanaged PowerShell call a build-sized default limit and says so', async () => {
    const execute = vi.fn(async (_args: object) => ({ content: [] }))
    const shell = { ...createPowerShellTool(), execute } as unknown as Shell
    const tool = withDurableShellTimeout(shell, undefined, PI_POWERSHELL_TIMEOUT_SECONDS)

    await tool.execute({ command: 'gradle build' }, api, context)
    await tool.execute({ command: 'gradle build', timeout: 30 }, api, context)

    expect(execute.mock.calls.map(([args]) => args)).toEqual([
      { command: 'gradle build', timeout: PI_POWERSHELL_TIMEOUT_SECONDS },
      { command: 'gradle build', timeout: 30 }
    ])
    expect(tool.description).toContain(`default to a ${PI_POWERSHELL_TIMEOUT_SECONDS}-second timeout`)
    expect(PI_POWERSHELL_TIMEOUT_SECONDS).toBeGreaterThanOrEqual(600)
  })

  it('keeps the two-minute default for other unmanaged shells', async () => {
    const execute = vi.fn(async (_args: object) => ({ content: [] }))
    const tool = withDurableShellTimeout({ ...createBashTool(), execute } as unknown as Shell)
    await tool.execute({ command: 'ls' }, api, context)
    expect(execute.mock.calls[0][0]).toEqual({ command: 'ls', timeout: 120 })
  })
})
