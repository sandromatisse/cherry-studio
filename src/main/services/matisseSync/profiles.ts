import fs from 'node:fs'
import path from 'node:path'

/**
 * Matisse Studio people on one computer. Each person is a separate Electron userData directory,
 * so chats, settings and API keys never mix; switching relaunches on another directory.
 * The list lives next to BootConfig, outside every userData directory, so all of them see it.
 */
export interface MatisseProfile {
  id: string
  email: string | null
  name: string | null
  dataPath: string
}

export interface MatisseProfileRegistry {
  version: 1
  profiles: MatisseProfile[]
}

export interface ProfileIdentity {
  email: string | null
  name: string | null
}

const EMPTY: MatisseProfileRegistry = { version: 1, profiles: [] }

export function sameDirectory(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  const normalize = (value: string) => {
    const resolved = path.resolve(value).replace(/[\\/]+$/, '')
    return platform === 'win32' || platform === 'darwin' ? resolved.toLowerCase() : resolved
  }
  return normalize(a) === normalize(b)
}

export function readProfileRegistry(file: string): MatisseProfileRegistry {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<MatisseProfileRegistry>
    if (parsed.version !== 1 || !Array.isArray(parsed.profiles)) return { ...EMPTY, profiles: [] }
    const profiles = parsed.profiles.filter(
      (profile): profile is MatisseProfile =>
        typeof profile?.id === 'string' && typeof profile.dataPath === 'string' && path.isAbsolute(profile.dataPath)
    )
    return { version: 1, profiles }
  } catch {
    return { ...EMPTY, profiles: [] }
  }
}

export function writeProfileRegistry(file: string, registry: MatisseProfileRegistry): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.tmp`
  fs.writeFileSync(temporary, JSON.stringify(registry, null, 2), 'utf8')
  fs.renameSync(temporary, file)
}

/** A readable folder name: the part of the email before @, made safe for every file system. */
export function profileSlug(identity: ProfileIdentity, taken: ReadonlySet<string>): string {
  const base =
    (identity.email?.split('@')[0] ?? identity.name ?? 'persona')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'persona'
  let slug = base
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`
  return slug
}

/**
 * Makes sure the running directory is in the list and carries the Google identity it is signed in
 * with. The first directory ever registered is the person who already used the program.
 */
export function registerCurrentProfile(
  registry: MatisseProfileRegistry,
  currentDir: string,
  identity: ProfileIdentity,
  platform: NodeJS.Platform = process.platform
): { registry: MatisseProfileRegistry; current: MatisseProfile } {
  const index = registry.profiles.findIndex((profile) => sameDirectory(profile.dataPath, currentDir, platform))
  if (index >= 0) {
    const existing = registry.profiles[index]
    const current = {
      ...existing,
      email: identity.email ?? existing.email,
      name: identity.name ?? existing.name
    }
    const profiles = [...registry.profiles]
    profiles[index] = current
    return { registry: { version: 1, profiles }, current }
  }
  const current: MatisseProfile = {
    id: profileSlug(identity, new Set(registry.profiles.map((profile) => profile.id))),
    email: identity.email,
    name: identity.name,
    dataPath: currentDir
  }
  return { registry: { version: 1, profiles: [...registry.profiles, current] }, current }
}

export function findProfileByEmail(registry: MatisseProfileRegistry, email: string | null): MatisseProfile | undefined {
  if (!email) return undefined
  const wanted = email.toLowerCase()
  return registry.profiles.find((profile) => profile.email?.toLowerCase() === wanted)
}

/** Adds a person whose data will live in `<profilesRoot>/<slug>`. */
export function addProfile(
  registry: MatisseProfileRegistry,
  identity: ProfileIdentity,
  profilesRoot: string
): { registry: MatisseProfileRegistry; profile: MatisseProfile } {
  const id = profileSlug(identity, new Set(registry.profiles.map((profile) => profile.id)))
  const profile: MatisseProfile = {
    id,
    email: identity.email,
    name: identity.name,
    dataPath: path.join(profilesRoot, id)
  }
  return { registry: { version: 1, profiles: [...registry.profiles, profile] }, profile }
}
