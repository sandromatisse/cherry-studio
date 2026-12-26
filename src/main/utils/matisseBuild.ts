/**
 * Matisse Studio builds (MAIN_VITE_MATISSE_BUILD) never contact Cherry's servers: no announcements,
 * analytics, community config or Cherry release history.
 */
export const IS_MATISSE_MAIN_BUILD = import.meta.env.MAIN_VITE_MATISSE_BUILD === 'true'

/** Product name shown by the main process (tray, terminal titles, exported notes). */
export const APP_DISPLAY_NAME = IS_MATISSE_MAIN_BUILD ? 'Matisse Studio' : 'Cherry Studio'

const MATISSE_NAMES: ReadonlyArray<readonly [RegExp, string]> = [
  [/Cherry Assistant|Cherry 小助手/g, 'Assistente Matisse'],
  [/Cherry Support/g, 'Supporto Matisse'],
  [/Cherry Doctor/g, 'Dottore Matisse'],
  [/Cherry Studio/g, 'Matisse Studio']
]

/** Built-in agent names and instructions as Matisse Studio presents them; unchanged in Cherry builds. */
export function brandBuiltinText<T extends string | undefined>(text: T): T {
  if (!IS_MATISSE_MAIN_BUILD || text === undefined) return text
  return MATISSE_NAMES.reduce<string>((out, [pattern, name]) => out.replace(pattern, name), text) as T
}
