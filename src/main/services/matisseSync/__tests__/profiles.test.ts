import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  addProfile,
  findProfileByEmail,
  type MatisseProfileRegistry,
  profileSlug,
  readProfileRegistry,
  registerCurrentProfile,
  sameDirectory,
  writeProfileRegistry
} from '../profiles'

const sandroDir = 'C:\\Users\\Sandro\\AppData\\Roaming\\CherryStudio'
const empty: MatisseProfileRegistry = { version: 1, profiles: [] }

describe('Matisse profiles', () => {
  it('registers the running data folder once and keeps its Google identity current', () => {
    const first = registerCurrentProfile(empty, sandroDir, { email: null, name: null }, 'win32')
    expect(first.current).toEqual({ id: 'persona', email: null, name: null, dataPath: sandroDir })

    const signedIn = registerCurrentProfile(
      first.registry,
      sandroDir.toLowerCase() + '\\',
      { email: 'colangelosandro@gmail.com', name: 'Sandro Colangelo' },
      'win32'
    )
    expect(signedIn.registry.profiles).toHaveLength(1)
    expect(signedIn.current).toMatchObject({
      id: 'persona',
      email: 'colangelosandro@gmail.com',
      name: 'Sandro Colangelo'
    })
  })

  it('gives every new person a separate folder named after their email', () => {
    const { registry } = registerCurrentProfile(empty, sandroDir, {
      email: 'colangelosandro@gmail.com',
      name: 'Sandro'
    })
    const root = path.join(os.tmpdir(), 'Matisse Studio Profili')
    const papa = addProfile(registry, { email: 'Papà.Colangelo@gmail.com', name: 'Papà' }, root)
    expect(papa.profile).toEqual({
      id: 'papa-colangelo',
      email: 'Papà.Colangelo@gmail.com',
      name: 'Papà',
      dataPath: path.join(root, 'papa-colangelo')
    })
    expect(findProfileByEmail(papa.registry, 'papà.colangelo@gmail.com')?.id).toBe('papa-colangelo')
    expect(findProfileByEmail(papa.registry, null)).toBeUndefined()
    expect(profileSlug({ email: 'papa.colangelo@libero.it', name: null }, new Set(['papa-colangelo']))).toBe(
      'papa-colangelo-2'
    )
    expect(profileSlug({ email: null, name: '***' }, new Set())).toBe('persona')
  })

  it('reads a damaged or missing list as empty and writes it atomically', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matisse-profiles-'))
    const file = path.join(dir, 'matisse-profiles.json')
    expect(readProfileRegistry(file)).toEqual(empty)
    fs.writeFileSync(file, '{ non json')
    expect(readProfileRegistry(file)).toEqual(empty)
    const registry: MatisseProfileRegistry = {
      version: 1,
      profiles: [{ id: 'sandro', email: 'a@b.it', name: 'Sandro', dataPath: path.join(dir, 'sandro') }]
    }
    writeProfileRegistry(file, registry)
    expect(readProfileRegistry(file)).toEqual(registry)
    fs.writeFileSync(file, JSON.stringify({ version: 1, profiles: [{ id: 'x', dataPath: 'relativo' }] }))
    expect(readProfileRegistry(file).profiles).toEqual([])
  })

  it('compares folders without case only where the file system ignores it', () => {
    expect(sameDirectory('C:\\Dati\\Matisse', 'c:\\dati\\matisse\\', 'win32')).toBe(true)
    expect(sameDirectory('/home/sandro/Matisse', '/home/sandro/matisse', 'linux')).toBe(false)
  })
})
