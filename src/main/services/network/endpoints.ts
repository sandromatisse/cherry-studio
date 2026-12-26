import { RELEASE_HISTORY_URL } from '@main/services/AppUpdaterService'
import { resolveCherryCloudApiOrigin } from '@main/services/cherryCloud/CherryCloudService'
import { DIAGNOSTIC_UPLOAD_URL } from '@main/services/diagnostics'
import { resolveRegistryBaseUrl } from '@main/services/ProviderRegistryUpdaterService'
import { IS_MATISSE_MAIN_BUILD } from '@main/utils/matisseBuild'

import type { NetworkEndpoint } from './types'

const MATISSE_UPDATE_FEED_URL = 'https://github.com/sandromatisse/cherry-studio/releases/latest/download/latest.yml'

/** Built-in URLs use their owning services' resolution, including the updater's country detection. */
export async function builtinEndpoints(): Promise<readonly NetworkEndpoint[]> {
  // Matisse Studio updates from its own GitHub releases and never talks to Cherry Cloud or Cherry's diagnostics.
  if (IS_MATISSE_MAIN_BUILD) {
    return [
      { id: 'update', url: MATISSE_UPDATE_FEED_URL },
      { id: 'registry', url: `${await resolveRegistryBaseUrl()}/manifest.json` }
    ]
  }
  return [
    { id: 'update', url: RELEASE_HISTORY_URL },
    { id: 'registry', url: `${await resolveRegistryBaseUrl()}/manifest.json` },
    { id: 'cloud', url: resolveCherryCloudApiOrigin() },
    { id: 'diagnostics', url: DIAGNOSTIC_UPLOAD_URL }
  ]
}
