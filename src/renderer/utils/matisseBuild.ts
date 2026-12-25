import { isManagedCherryProviderId } from '@shared/data/presets/cherryai'

/**
 * Matisse Studio builds (RENDERER_VITE_MATISSE_BUILD) leave the Cherry account out: no sign-in, no subscription
 * offers and no Cherry models, and they add their own touches such as the spending hint on the model.
 */
export const IS_MATISSE_BUILD = import.meta.env.RENDERER_VITE_MATISSE_BUILD === 'true'

/** The Matisse Studio phone app: the latest signed APK published by the Android workflow. */
export const MATISSE_ANDROID_DOWNLOAD_URL = 'https://github.com/sandromatisse/cherry-studio-app/releases/latest'

/** Providers that only work with a Cherry account. */
export function isCherryAccountProvider(providerId: string): boolean {
  return isManagedCherryProviderId(providerId) || providerId.startsWith('cherryai')
}
