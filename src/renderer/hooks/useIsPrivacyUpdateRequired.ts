import { usePreference } from '@data/hooks/usePreference'
import { IS_MATISSE_BUILD } from '@renderer/utils/matisseBuild'
import { LATEST_PRIVACY_POLICY_VERSION } from '@shared/utils/constants'

/** Whether the user must acknowledge the latest privacy policy before continuing. */
export function useIsPrivacyUpdateRequired(): boolean {
  const [policyVersion] = usePreference('app.privacy.policy_version')
  const [dataCollectionEnabled] = usePreference('app.privacy.data_collection.enabled')
  // Matisse Studio has no Cherry privacy policy to acknowledge: it sends Cherry no data.
  return !IS_MATISSE_BUILD && dataCollectionEnabled && policyVersion !== LATEST_PRIVACY_POLICY_VERSION
}
