#!/usr/bin/env node
// Matisse: al momento della build sostituisce il nome dell'app nelle traduzioni.
// I file nel repository restano uguali all'originale, così gli aggiornamenti da Cherry Studio non creano conflitti.
// Uso: node scripts/matisse/rebrand.mjs [--solo-cherry] [--nomi-agenti] [--overrides file.json] <cartella-traduzioni> [...]
// overrides: { "it-it": { "chiave.del.testo": "testo nuovo" } } per i testi da riscrivere, non solo rinominare.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const NAME = 'Matisse Studio'
// Testi che parlano dei servizi di Cherry (account, cloud, abbonamenti, relay): restano come sono.
const SKIP_KEY = /(^|\.)(account|cloud|subscription|relay|billing)(\.|$)|login|sign_?in|cherry_?cloud|cherryai/i
const STUDIO = /Cherry Studio/g
// "Cherry" da solo, ma non nomi di servizi o funzioni (Cherry AI, Cherry Cloud, Cherry Support, ...).
const SOLO = /\bCherry\b(?! ?(Studio|AI|Cloud|Relay|Plus|IN\b|Support|Doctor|Assistant|Remote))/g

// Nomi degli agenti incorporati (--nomi-agenti): in Matisse si chiamano come l'app.
const AGENTI = [
  [/Cherry Assistant/g, 'Assistente Matisse'],
  [/Cherry Support/g, 'Supporto Matisse'],
  [/Cherry Doctor/g, 'Dottore Matisse']
]
const args = process.argv.slice(2)
const solo = args.includes('--solo-cherry')
const agenti = args.includes('--nomi-agenti')
const oi = args.indexOf('--overrides')
const overrides = oi >= 0 ? JSON.parse(readFileSync(args[oi + 1], 'utf8')) : {}
const dirs = args.filter((a, i) => !a.startsWith('--') && (oi < 0 || i !== oi + 1))
if (dirs.length === 0) {
  console.error('Uso: rebrand.mjs [--solo-cherry] <cartella-traduzioni> [...]')
  process.exit(2)
}

let files = 0
let changed = 0
function walk(node, path) {
  if (typeof node === 'string') {
    if (SKIP_KEY.test(path)) return node
    let out = node.replace(STUDIO, NAME)
    if (solo) out = out.replace(SOLO, NAME)
    if (agenti) for (const [re, nome] of AGENTI) out = out.replace(re, nome)
    if (out !== node) changed++
    return out
  }
  if (Array.isArray(node)) return node.map((v, i) => walk(v, `${path}.${i}`))
  if (node && typeof node === 'object') {
    const res = {}
    for (const [k, v] of Object.entries(node)) res[k] = walk(v, path ? `${path}.${k}` : k)
    return res
  }
  return node
}

for (const dir of dirs) {
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const p = join(dir, f)
    const text = readFileSync(p, 'utf8')
    const data = walk(JSON.parse(text), '')
    for (const [key, value] of Object.entries(overrides[f.replace(/\.json$/, '')] ?? {})) {
      if (key in data) data[key] = value
      else {
        const parts = key.split('.')
        let node = data
        for (const part of parts.slice(0, -1)) node = node?.[part]
        if (node && parts.at(-1) in node) node[parts.at(-1)] = value
        else continue
      }
      changed++
    }
    const out = JSON.stringify(data, null, 2) + (text.endsWith('\n') ? '\n' : '')
    if (out !== text) writeFileSync(p, out)
    files++
  }
}
console.log(`Matisse: ${changed} testi rinominati in ${files} file di traduzione`)
