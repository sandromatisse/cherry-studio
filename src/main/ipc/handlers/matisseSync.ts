import { net } from 'electron'

import { application } from '@application'
import { providerService } from '@data/services/ProviderService'
import { readProviderBalance } from '@main/services/matisseSync'
import type { matisseSyncRequestSchemas } from '@shared/ipc/schemas/matisseSync'
import type { IpcHandlersFor } from '@shared/ipc/types'

export const matisseSyncHandlers: IpcHandlersFor<typeof matisseSyncRequestSchemas> = {
  'matisse_sync.get_status': async () => application.get('MatisseSyncService').getStatus(),
  'matisse_sync.sign_in': async () => application.get('MatisseSyncService').signIn(),
  'matisse_sync.sign_out': async () => application.get('MatisseSyncService').signOut(),
  'matisse_sync.sync_now': async () => application.get('MatisseSyncService').syncNow(),
  'matisse_sync.list_profiles': async () => application.get('MatisseSyncService').listProfiles(),
  'matisse_sync.switch_profile': async ({ id }) => application.get('MatisseSyncService').switchProfile(id),
  'matisse_sync.add_profile': async () => application.get('MatisseSyncService').addProfile(),
  'matisse_sync.provider_balance': async ({ providerId }) => {
    let apiKey = ''
    try {
      apiKey = providerService.getRotatedApiKey(providerId)
    } catch {
      return null
    }
    return readProviderBalance(providerId, apiKey, async (url, key) => {
      const response = await net.fetch(url, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } })
      return { status: response.status, body: response.ok ? await response.json() : null }
    })
  }
}
