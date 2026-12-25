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

/** One person who uses Matisse Studio on this computer, with their own chats and settings. */
export const matisseProfileSummarySchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  email: z.string().nullable(),
  current: z.boolean()
})

export type MatisseProfileSummary = z.infer<typeof matisseProfileSummarySchema>

/** Money left on a provider account, read from the provider itself. */
export const providerBalanceSchema = z.object({
  providerId: z.string(),
  /** False when the provider says the account cannot serve requests (no credit). */
  available: z.boolean(),
  amounts: z.array(z.object({ currency: z.string(), amount: z.number() })),
  checkedAt: z.number()
})

export type ProviderBalance = z.infer<typeof providerBalanceSchema>

/**
 * Matisse Studio: Google sign-in and conversation sync with the phone through the app's hidden
 * Google Drive folder. `sign_in` opens the system browser and resolves false when it is abandoned.
 */
export const matisseSyncRequestSchemas = {
  'matisse_sync.get_status': defineRoute({ input: z.void(), output: matisseSyncStatusSchema }),
  'matisse_sync.sign_in': defineRoute({ input: z.void(), output: z.boolean() }),
  'matisse_sync.sign_out': defineRoute({ input: z.void(), output: z.void() }),
  'matisse_sync.sync_now': defineRoute({ input: z.void(), output: z.void() }),
  'matisse_sync.list_profiles': defineRoute({ input: z.void(), output: z.array(matisseProfileSummarySchema) }),
  /** Restarts the program on that person's data. */
  'matisse_sync.switch_profile': defineRoute({ input: z.object({ id: z.string() }), output: z.void() }),
  /** Google sign-in for a person; restarts on their data unless it is the person already in use. */
  /** DeepSeek and OpenRouter; null when the provider has no API key. */
  'matisse_sync.provider_balance': defineRoute({
    input: z.object({ providerId: z.string() }),
    output: providerBalanceSchema.nullable()
  }),
  'matisse_sync.add_profile': defineRoute({ input: z.void(), output: z.enum(['cancelled', 'current', 'switching']) })
}

export type MatisseSyncEventSchemas = {
  'matisse_sync.status_changed': MatisseSyncStatus
}
