import * as z from 'zod'

import { defineRoute } from '../define'

const matisseSyncReportSchema = z.object({
  uploaded: z.number(),
  downloaded: z.number(),
  deletedRemote: z.number(),
  trashedLocal: z.number(),
  failed: z.number()
})

export const matisseSyncStatusSchema = z.object({
  /** False when this build has no Google client secret. */
  available: z.boolean(),
  signedIn: z.boolean(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  syncing: z.boolean(),
  lastSyncAt: z.number().nullable(),
  lastReport: matisseSyncReportSchema.nullable(),
  lastError: z.string().nullable()
})

export type MatisseSyncStatus = z.infer<typeof matisseSyncStatusSchema>

/**
 * Matisse Studio: Google sign-in and conversation sync with the phone through the app's hidden
 * Google Drive folder. `sign_in` opens the system browser and resolves false when it is abandoned.
 */
export const matisseSyncRequestSchemas = {
  'matisse_sync.get_status': defineRoute({ input: z.void(), output: matisseSyncStatusSchema }),
  'matisse_sync.sign_in': defineRoute({ input: z.void(), output: z.boolean() }),
  'matisse_sync.sign_out': defineRoute({ input: z.void(), output: z.void() }),
  'matisse_sync.sync_now': defineRoute({ input: z.void(), output: z.void() })
}

export type MatisseSyncEventSchemas = {
  'matisse_sync.status_changed': MatisseSyncStatus
}
