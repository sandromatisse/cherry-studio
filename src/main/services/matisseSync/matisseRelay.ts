import { application } from '@application'
import { MATISSE_RELAY_ORIGIN } from '@shared/utils/matisseCloud'
import { isOfficialRelayOrigin } from '@shared/utils/officialRelay'

export { MATISSE_RELAY_ORIGIN }

/**
 * Points phone remote control at the Matisse Relay instead of the Cherry one, which needs a Cherry
 * account. A relay address the user chose is kept. Returns whether anything changed.
 */
export async function applyMatisseRelayDefault(): Promise<boolean> {
  const preferences = application.get('PreferenceService')
  const origin = preferences.get('feature.remote_access.relay_origin')
  const mode = preferences.get('feature.remote_access.relay_mode')
  if (origin && !isOfficialRelayOrigin(origin) && mode !== 'official') return false
  await preferences.setMultiple({
    'feature.remote_access.relay_mode': 'custom',
    'feature.remote_access.relay_origin': MATISSE_RELAY_ORIGIN,
    'feature.remote_access.relay_enabled': true
  })
  return true
}
