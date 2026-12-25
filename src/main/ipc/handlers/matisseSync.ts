import { application } from '@application'
import type { matisseSyncRequestSchemas } from '@shared/ipc/schemas/matisseSync'
import type { IpcHandlersFor } from '@shared/ipc/types'

export const matisseSyncHandlers: IpcHandlersFor<typeof matisseSyncRequestSchemas> = {
  'matisse_sync.get_status': async () => application.get('MatisseSyncService').getStatus(),
  'matisse_sync.sign_in': async () => application.get('MatisseSyncService').signIn(),
  'matisse_sync.sign_out': async () => application.get('MatisseSyncService').signOut(),
  'matisse_sync.sync_now': async () => application.get('MatisseSyncService').syncNow(),
  'matisse_sync.list_profiles': async () => application.get('MatisseSyncService').listProfiles(),
  'matisse_sync.switch_profile': async ({ id }) => application.get('MatisseSyncService').switchProfile(id),
  'matisse_sync.add_profile': async () => application.get('MatisseSyncService').addProfile()
}
