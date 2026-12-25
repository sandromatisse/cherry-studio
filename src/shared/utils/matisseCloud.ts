/**
 * Matisse Studio's own Relay on the GruppoUno Cloudflare account (self-hosted Cherry Relay, no account
 * needed). The desktop listens there so a paired phone reaches it from any network.
 */
export const MATISSE_RELAY_ORIGIN = 'https://centrale-collegamento.gruppouno.workers.dev'

/**
 * Phone alerts on the GruppoUno Cloudflare account: phones register there and the desktop asks it to
 * notify them (Firebase Cloud Messaging). Both sides sign in with the Matisse Google account.
 */
export const MATISSE_PUSH_ORIGIN = 'https://centrale-avvisi.gruppouno.workers.dev'
