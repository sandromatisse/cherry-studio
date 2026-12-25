import { MockMainPreferenceServiceUtils } from '@test-mocks/main/PreferenceService'
import { beforeEach, describe, expect, it } from 'vitest'

import { OFFICIAL_RELAY_ORIGINS } from '@shared/utils/officialRelay'

import { applyMatisseRelayDefault, MATISSE_RELAY_ORIGIN } from '../matisseRelay'

const relay = () => ({
  mode: MockMainPreferenceServiceUtils.getPreferenceValue('feature.remote_access.relay_mode'),
  origin: MockMainPreferenceServiceUtils.getPreferenceValue('feature.remote_access.relay_origin'),
  enabled: MockMainPreferenceServiceUtils.getPreferenceValue('feature.remote_access.relay_enabled')
})

describe('applyMatisseRelayDefault', () => {
  beforeEach(() => {
    MockMainPreferenceServiceUtils.resetMocks()
  })

  it('moves a fresh install from the Cherry Relay to the Matisse Relay and turns it on', async () => {
    expect(relay()).toEqual({ mode: 'auto', origin: '', enabled: false })

    await expect(applyMatisseRelayDefault()).resolves.toBe(true)

    expect(relay()).toEqual({ mode: 'custom', origin: MATISSE_RELAY_ORIGIN, enabled: true })
  })

  it('replaces the Cherry Relay when it was chosen explicitly', async () => {
    MockMainPreferenceServiceUtils.setPreferenceValue('feature.remote_access.relay_mode', 'official')
    MockMainPreferenceServiceUtils.setPreferenceValue(
      'feature.remote_access.relay_origin',
      OFFICIAL_RELAY_ORIGINS.global
    )

    await expect(applyMatisseRelayDefault()).resolves.toBe(true)

    expect(relay()).toEqual({ mode: 'custom', origin: MATISSE_RELAY_ORIGIN, enabled: true })
  })

  it('keeps a relay address the user entered', async () => {
    MockMainPreferenceServiceUtils.setPreferenceValue('feature.remote_access.relay_mode', 'custom')
    MockMainPreferenceServiceUtils.setPreferenceValue('feature.remote_access.relay_origin', 'https://relay.example.com')

    await expect(applyMatisseRelayDefault()).resolves.toBe(false)

    expect(relay()).toEqual({ mode: 'custom', origin: 'https://relay.example.com', enabled: false })
  })
})
