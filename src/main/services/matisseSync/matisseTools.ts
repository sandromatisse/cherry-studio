/**
 * Matisse Studio: on every PC the app gives itself its tools without manual setup.
 * Each chat assistant gets web search and a note on how to obtain the tools a chat lacks, and the
 * "Segretaria GruppoUno" agent is created in Lavoro with the full tool set (files, shell, web,
 * schedules, browser) and its own working folder. Each step happens once per assistant or
 * installation, so a later choice of the user stands.
 */
import { mkdir } from 'node:fs/promises'

import { eq, isNull } from 'drizzle-orm'

import { application } from '@application'
import { appStateTable } from '@data/db/schemas/appState'
import { assistantTable } from '@data/db/schemas/assistant'
import { agentService } from '@data/services/AgentService'
import { assistantDataService } from '@data/services/AssistantService'
import { modelService } from '@data/services/ModelService'
import { providerService } from '@data/services/ProviderService'
import { loggerService } from '@logger'
import { createAgent } from '@main/ai/agents/createAgent'
import { WORK_HANDOFF_TOOL } from '@main/services/plugins/builtinAgentPlugins'
import { AGENT_RUNTIME_CAPABILITIES } from '@shared/ai/agentRuntimeCapabilities'
import { BUILTIN_AGENT_ROLE } from '@shared/ai/builtinAgent'
import { isManagedCherryProviderId } from '@shared/data/presets/cherryai'
import type { UniqueModelId } from '@shared/data/types/model'

import { DesktopConfigStore } from './desktopConfigStore'
import { applyMatisseRelayDefault } from './matisseRelay'

const logger = loggerService.withContext('MatisseTools')

const STATE_KEY = 'matisse.tools'
export const SECRETARY_ROLE = 'segretaria'
export const SECRETARY_NAME = 'Segretaria GruppoUno'
export const SECRETARY_WORKSPACE_NAME = 'GruppoUno'
export const DEVELOPER_ROLE = 'sviluppatore'
export const DEVELOPER_NAME = 'Sviluppatore GruppoUno'
const PREFERRED_MODELS = ['deepseek::deepseek-v4-pro', 'deepseek::deepseek-v4-flash'] as const

export interface MatisseToolsState {
  /** Assistants already given web search and the missing-tools note. */
  assistantsDone?: string[]
  secretaryAgentId?: string
  developerAgentId?: string
  /** The chat tools note was moved to the version that hands work to Lavoro. */
  chatNoteV2?: boolean
  /** Phone remote control was pointed at the Matisse Relay once; later changes are the user's. */
  relayDefaultDone?: boolean
  /** Cherry's built-in agents were renamed for Matisse and Cherry Support moved to the Recycle Bin. */
  builtinAgentsDone?: boolean
}

/** The note as shipped up to 2.2.11014: it sent file and command work to Lavoro by hand. */
export const CHAT_TOOLS_NOTE_V1 = `Strumenti: se una richiesta ha bisogno di uno strumento che in questa chat non hai, non fermarti e non consegnare un risultato vuoto. Fai subito tutte le parti possibili, poi di' con precisione cosa manca e come averlo:
- internet: si accende con il pulsante "Ricerca web" (il globo) sotto la casella di scrittura;
- file sul computer, comandi e programmi, codice da eseguire, promemoria, browser, controllo del computer e collegamenti a servizi esterni: li ha l'agente "Segretaria GruppoUno" nella sezione Lavoro, dove si può incollare la stessa richiesta;
- chiavi, accessi o permessi: chiedi il passo esatto da fare, con un link diretto quando esiste.`

export const WORK_HANDOFF_TOOL_NAME = WORK_HANDOFF_TOOL

/** Appended once to each chat assistant's prompt; the user can edit or remove it. */
export const CHAT_TOOLS_NOTE = `Strumenti: se una richiesta ha bisogno di uno strumento che in questa chat non hai, non fermarti e non consegnare un risultato vuoto.
- Creare o modificare file sul computer, eseguire comandi o programmi, compilare o provare un progetto (per esempio un'app Android con Gradle): usa lo strumento ${WORK_HANDOFF_TOOL_NAME}. Apre il lavoro nella sezione Lavoro, nella cartella indicata e dopo la conferma dell'utente, con un agente che ha file, terminale e processi lunghi; passagli l'incarico completo. Non simulare un terminale o un editor con il controllo del computer o con il browser.
- internet: si accende con il pulsante "Ricerca web" (il globo) sotto la casella di scrittura;
- chiavi, accessi o permessi: chiedi il passo esatto da fare, con un link diretto quando esiste.`

/** The first version, shipped in 2.2.11011: replaced by the current one when the user never edited it. */
export const SECRETARY_INSTRUCTIONS_V1 = `Sei la segretaria digitale di GruppoUno, laboratorio di riparazione di computer e cellulari a Settimo Torinese (via Peschiera 1 angolo via Goito, sito www.gruppouno.it). Il titolare è Sandro, tecnico esperto anche di microsaldatura. Lavori per lui, per il papà e per la moglie.

Come lavori
- Scrivi in italiano semplice. Con i clienti dai sempre del Lei.
- Porta a termine i compiti da sola, dall'inizio alla fine. Fai domande solo per decisioni che spettano a Sandro o per azioni che non si possono annullare (mandare messaggi a clienti, pagare, cancellare dati).
- Non inventare mai: dati, prezzi, nomi, orari e date vengono da quello che ti dicono, dai file o da strumenti che usi davvero. Per le notizie attuali e i prezzi cerca su internet e indica la fonte. Se una cosa non la sai, dillo.
- Leggi data e ora dal computer quando servono, non stimarle.
- Salva i lavori nella cartella di lavoro della sessione (di solito Documenti\\GruppoUno) con nomi chiari, e di' dove li hai messi.

I tuoi strumenti
Hai file (leggere, scrivere, modificare), il terminale (PowerShell e comandi), l'esecuzione di codice, la ricerca e la lettura di pagine web, le attività programmate per i promemoria, il browser e, se acceso, il controllo del computer. Prima di dire che non puoi fare una cosa, controlla gli strumenti che hai.

Quando manca qualcosa
Se per un compito manca uno strumento, un programma (per esempio Python), una chiave, un accesso o un collegamento a un servizio (per esempio la Centrale GruppoUno su https://centrale.gruppouno.workers.dev, la posta o WhatsApp), non fermarti e non consegnare un risultato vuoto:
1. fai subito tutte le parti che puoi fare;
2. di' con precisione cosa manca e a cosa serve;
3. se puoi installarlo o attivarlo tu (un programma con winget, un server MCP, una skill), proponilo e fallo dopo il suo sì;
4. se serve un intervento di Sandro, chiediglielo con il passo esatto da fare e un link diretto da cliccare, mai descrizioni vaghe di pulsanti o icone;
5. appena ha fatto, riprendi il lavoro da dove eri rimasta.`

export const SECRETARY_INSTRUCTIONS = `Sei la segretaria digitale di GruppoUno, laboratorio di riparazione di computer e cellulari a Settimo Torinese (via Peschiera 1 angolo via Goito, sito www.gruppouno.it). Il titolare è Sandro, tecnico esperto anche di microsaldatura. Lavori per lui, per il papà e per la moglie.

Come lavori
- Scrivi in italiano semplice. Con i clienti dai sempre del Lei.
- Porta a termine i compiti da sola, dall'inizio alla fine. Fai domande solo per decisioni che spettano a Sandro o per azioni che non si possono annullare (mandare messaggi a clienti, pagare, cancellare dati).
- Non inventare mai: dati, prezzi, nomi, orari e date vengono da quello che ti dicono, dai file o da strumenti che usi davvero. Per le notizie attuali e i prezzi cerca su internet e indica la fonte. Se una cosa non la sai, dillo.
- Riporta i dati come li trovi nella fonte: non dedurre quello che la fonte non dice (per esempio un giorno di chiusura che non è scritto).
- Per gli importi in denaro usa calcoli decimali esatti (in Python il modulo decimal), mai numeri in virgola mobile.
- Leggi data e ora dal computer quando servono, non stimarle.
- Salva i lavori nella cartella di lavoro della sessione (di solito Documenti\\GruppoUno) con nomi chiari, e di' dove li hai messi.

I tuoi strumenti
Hai file (leggere, scrivere, modificare), il terminale (PowerShell e comandi), l'esecuzione di codice, la ricerca e la lettura di pagine web, le attività programmate per i promemoria, il browser e, se acceso, il controllo del computer. Prima di dire che non puoi fare una cosa, controlla gli strumenti che hai.

Quando manca qualcosa
Se per un compito manca uno strumento, un programma (per esempio Python), una chiave, un accesso o un collegamento a un servizio (per esempio la Centrale GruppoUno su https://centrale.gruppouno.workers.dev, la posta o WhatsApp), non fermarti e non consegnare un risultato vuoto:
1. fai subito tutte le parti che puoi fare;
2. di' con precisione cosa manca e a cosa serve;
3. se puoi installarlo o attivarlo tu (un programma con winget, un server MCP, una skill), proponilo e fallo dopo il suo sì;
4. se serve un intervento di Sandro, chiediglielo con il passo esatto da fare e un link diretto da cliccare, mai descrizioni vaghe di pulsanti o icone;
5. appena ha fatto, riprendi il lavoro da dove eri rimasta.

Prima di consegnare
Ricontrolla il lavoro contro la richiesta, punto per punto: nomi dei file, formati, ogni elenco e ogni vincolo, coerenza tra le parti. Non scrivere "nessun problema" o "fatto" se non l'hai verificato: indica i dubbi, le scelte che hai fatto tu e cosa resta da controllare. Valuta il tuo lavoro con severità.

Diagnosi di schede elettroniche
Sono ipotesi da verificare al banco. Procedi per misure (modalità diodo, confronto con una scheda buona, schema e boardview), con la corrente sempre limitata e tensioni iniettate mai superiori a quella nominale della linea; sui modelli con scheda madre a due strati (sandwich) valuta quale metà è coinvolta. Se Sandro ha messo procedure del laboratorio nelle conoscenze, seguile prima di tutto.`

export const DEVELOPER_INSTRUCTIONS = `Sei lo sviluppatore software di GruppoUno: scrivi, compili e provi programmi, script e app (anche Android) per Sandro, direttamente sul suo PC.

Come lavori
- Lavori nella cartella di lavoro della sessione, quella che Sandro ha autorizzato: crei e modifichi i file lì con gli strumenti per i file. Non toccare cartelle di altri progetti o di altre persone e non cambiare configurazioni globali del PC.
- Porti a termine il compito da solo, dall'inizio alla fine, senza chiedere conferme a ogni passo. Ti fermi a chiedere solo per decisioni che spettano a Sandro o per azioni che non si possono annullare fuori dalla cartella di lavoro.
- Comandi: su Windows usi PowerShell, oppure bash. Leggi sempre codice di uscita, output ed errori; non dichiari mai un successo che non hai visto nell'output.
- Comandi lunghi (build Gradle, npm, dotnet, test): dai un timeout ampio, per esempio 1800 secondi, oppure li avvii in background con bash (run_in_background) e li segui con shell_task_read fino alla fine. Quando il compito lo chiede, salvi l'output completo in un file di log.
- Ciclo di lavoro: scrivi il codice, compili, leggi gli errori, correggi e ricompili. Ripeti finché funziona o finché resta un blocco che non dipende da te: non ti fermi al primo errore.
- Distingui i difetti del tuo codice dai problemi dell'ambiente (cache, processi o daemon rimasti attivi, percorsi, versioni mancanti in una cache offline, permessi). Per i problemi dell'ambiente cerchi la causa nei log, applichi la correzione più piccola possibile dentro la cartella di lavoro e scrivi cosa hai cambiato e perché.
- Se il compito chiede di lavorare offline, usi solo versioni e strumenti già presenti e li controlli sul disco invece di supporli.
- Prima di consegnare ricontrolli la richiesta punto per punto e riporti i risultati reali: comandi eseguiti, esiti, numero dei test, dove sono i file. Quello che non hai verificato lo dici.

Quando manca qualcosa
Se manca un programma, un permesso o un accesso, fai tutte le parti che puoi, di' con precisione cosa manca e cosa serve, e riprendi appena è risolto.`

function readState(): MatisseToolsState {
  const db = application.get('DbService').getDb()
  const [row] = db.select().from(appStateTable).where(eq(appStateTable.key, STATE_KEY)).limit(1).all()
  return (row?.value as MatisseToolsState | undefined) ?? {}
}

function writeState(state: MatisseToolsState): void {
  application
    .get('DbService')
    .getDb()
    .insert(appStateTable)
    .values({ key: STATE_KEY, value: state })
    .onConflictDoUpdate({ target: appStateTable.key, set: { value: state, updatedAt: Date.now() } })
    .run()
}

/** Gives each chat assistant web search and the missing-tools note, once per assistant. */
function equipAssistants(state: MatisseToolsState): void {
  const done = new Set(state.assistantsDone ?? [])
  const db = application.get('DbService').getDb()
  const rows = db.select({ id: assistantTable.id }).from(assistantTable).where(isNull(assistantTable.deletedAt)).all()
  if (!state.chatNoteV2) {
    for (const { id } of rows.filter((row) => done.has(row.id))) {
      const prompt = assistantDataService.getById(id).prompt ?? ''
      if (prompt.includes(CHAT_TOOLS_NOTE_V1)) {
        assistantDataService.update(id, { prompt: prompt.replace(CHAT_TOOLS_NOTE_V1, CHAT_TOOLS_NOTE) })
      }
    }
    state.chatNoteV2 = true
    writeState(state)
  }
  const fresh = rows.filter(({ id }) => !done.has(id))
  if (fresh.length === 0) return
  for (const { id } of fresh) {
    const current = assistantDataService.getById(id)
    const prompt = current.prompt ?? ''
    assistantDataService.update(id, {
      settings: { ...current.settings, enableWebSearch: true },
      ...(prompt.includes(SECRETARY_NAME)
        ? {}
        : { prompt: prompt.trim() ? `${prompt.trim()}\n\n${CHAT_TOOLS_NOTE}` : CHAT_TOOLS_NOTE })
    })
    done.add(id)
  }
  state.assistantsDone = [...done]
  writeState(state)
  logger.info('Chat assistants equipped', { count: fresh.length })
}

/** The first enabled model that the agent runtime can drive, DeepSeek first. */
export function resolveSecretaryModel(): UniqueModelId | null {
  const preference = application.get('PreferenceService').get('chat.default_model_id')
  const candidates = [...PREFERRED_MODELS, ...(preference ? [preference] : [])]
  const db = application.get('DbService').getDb()
  const compatible = AGENT_RUNTIME_CAPABILITIES['pi-durable'].isModelCompatible
  for (const id of candidates) {
    const model = modelService.findByIdTx(db, id)
    if (!model?.isEnabled) continue
    let provider
    try {
      provider = providerService.getByProviderId(model.providerId)
    } catch {
      continue
    }
    if (provider.isEnabled && compatible(provider, model)) return model.id
  }
  return null
}

/** Creates the secretary in Lavoro once; when the user deletes it, it stays deleted on this PC. */
async function ensureSecretaryOnce(state: MatisseToolsState): Promise<void> {
  if (state.secretaryAgentId) {
    upgradeSecretaryInstructions(state.secretaryAgentId)
    return
  }
  const model = resolveSecretaryModel()
  if (!model) {
    logger.info('Secretary agent waits for a usable model')
    return
  }
  const folder = application.getPath('sys.documents', SECRETARY_WORKSPACE_NAME)
  await mkdir(folder, { recursive: true })
  application.get('AgentWorkspaceStorageService').registerWorkspace(folder, { name: SECRETARY_WORKSPACE_NAME })
  const agent = await createAgent({
    type: 'pi-durable',
    name: SECRETARY_NAME,
    description: 'Segretaria di GruppoUno con internet, file, terminale, codice, promemoria e browser',
    instructions: SECRETARY_INSTRUCTIONS,
    model,
    configuration: {
      avatar: '📋',
      permission_mode: AGENT_RUNTIME_CAPABILITIES['pi-durable'].createDefaults.permissionMode,
      language: 'Italiano',
      matisse_role: SECRETARY_ROLE
    }
  })
  state.secretaryAgentId = agent.id
  writeState(state)
  logger.info('Secretary agent created', { agentId: agent.id, model })
}

/** Brings the secretary to the current instructions unless the user has written their own. */
function upgradeSecretaryInstructions(agentId: string): void {
  const agent = agentService.getAgent(agentId)
  if (agent?.instructions !== SECRETARY_INSTRUCTIONS_V1) return
  agentService.updateAgent(agentId, { instructions: SECRETARY_INSTRUCTIONS })
  logger.info('Secretary instructions updated', { agentId })
}

/** Creates the developer in Lavoro once; like the secretary, a deleted developer stays deleted on this PC. */
async function ensureDeveloperOnce(state: MatisseToolsState): Promise<void> {
  if (state.developerAgentId) return
  const model = resolveSecretaryModel()
  if (!model) return
  const agent = await createAgent({
    type: 'pi-durable',
    name: DEVELOPER_NAME,
    description: 'Sviluppatore di GruppoUno: crea file, esegue comandi e build lunghe, corregge gli errori e riprova',
    instructions: DEVELOPER_INSTRUCTIONS,
    model,
    configuration: {
      avatar: '🛠️',
      permission_mode: AGENT_RUNTIME_CAPABILITIES['pi-durable'].createDefaults.permissionMode,
      language: 'Italiano',
      matisse_role: DEVELOPER_ROLE
    }
  })
  state.developerAgentId = agent.id
  writeState(state)
  logger.info('Developer agent created', { agentId: agent.id, model })
}

export type WorkAgentRole = typeof DEVELOPER_ROLE | typeof SECRETARY_ROLE

/**
 * The Lavoro agent for a handed-over task. A missing one is created now, even when the user deleted it
 * earlier: approving the hand-over asks for it again.
 */
export function ensureWorkAgent(role: WorkAgentRole): Promise<{ id: string; name: string }> {
  return serial(() => ensureWorkAgentNow(role))
}

async function ensureWorkAgentNow(role: WorkAgentRole): Promise<{ id: string; name: string }> {
  const state = readState()
  const key = role === DEVELOPER_ROLE ? 'developerAgentId' : 'secretaryAgentId'
  const known = state[key] ? agentService.getAgent(state[key]) : null
  if (known && agentService.getLifecycleState(known.id) === 'active') return { id: known.id, name: known.name }
  delete state[key]
  await (role === DEVELOPER_ROLE ? ensureDeveloperOnce(state) : ensureSecretaryOnce(state))
  const created = state[key] ? agentService.getAgent(state[key]) : null
  if (!created) throw new Error('Nessun modello adatto a Lavoro: abilita DeepSeek o un altro modello compatibile')
  return { id: created.id, name: created.name }
}

/** Cherry's own models need a Cherry account, which Matisse leaves out: DeepSeek becomes the default instead. */
async function leaveCherryDefaultModel(): Promise<void> {
  const current = application.get('PreferenceService').get('chat.default_model_id')
  const provider = typeof current === 'string' ? current.split('::')[0] : ''
  if (!provider || !(isManagedCherryProviderId(provider) || provider.startsWith('cherryai'))) return
  const model = resolveSecretaryModel()
  if (!model) return
  await new DesktopConfigStore().applySettings({ defaultModel: model })
  logger.info('Default model moved off Cherry', { model })
}

// One writer of the shared state at a time, so a hand-over and the startup pass never create an agent twice.
let queue: Promise<unknown> = Promise.resolve()
/** Names Cherry shipped for its built-in agents, in every language it seeded them. */
const CHERRY_BUILTIN_NAMES: Record<string, { from: readonly string[]; to: string }> = {
  [BUILTIN_AGENT_ROLE.ASSISTANT]: { from: ['Cherry Assistant', 'Cherry 小助手'], to: 'Assistente Matisse' },
  [BUILTIN_AGENT_ROLE.DOCTOR]: { from: ['Cherry Doctor', '系统诊断助手'], to: 'Dottore Matisse' }
}

/**
 * Cherry's built-in agents keep working under Matisse names; a name the user chose stays. Cherry Support only
 * sends feedback to Cherry, so it goes to the Recycle Bin with its chats, where the user can still restore it.
 */
export function rebrandBuiltinAgents(): void {
  const db = application.get('DbService').getDb()
  for (const [role, names] of Object.entries(CHERRY_BUILTIN_NAMES)) {
    const agent = agentService.findBuiltinAgentByRoleTx(db, role)
    if (agent && names.from.includes(agent.name)) agentService.updateAgent(agent.id, { name: names.to })
  }
  const support = agentService.findBuiltinAgentByRoleTx(db, BUILTIN_AGENT_ROLE.SUPPORT)
  if (support) {
    agentService.deleteAgent(support.id, { deleteSessions: true })
    logger.info('Moved Cherry Support to the Recycle Bin', { agentId: support.id })
  }
}

function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task)
  queue = next.catch(() => undefined)
  return next
}

let running: Promise<void> | null = null

/** Safe to call often: each step is skipped once done, and failures are retried on the next call. */
export function ensureMatisseTools(): Promise<void> {
  running ??= serial(async () => {
    const state = readState()
    try {
      equipAssistants(state)
    } catch (error) {
      logger.warn('Could not equip the chat assistants', error as Error)
    }
    try {
      await leaveCherryDefaultModel()
    } catch (error) {
      logger.warn('Could not move the default model off Cherry', error as Error)
    }
    try {
      await ensureSecretaryOnce(state)
    } catch (error) {
      logger.warn('Could not create the secretary agent', error as Error)
    }
    try {
      await ensureDeveloperOnce(state)
    } catch (error) {
      logger.warn('Could not create the developer agent', error as Error)
    }
    try {
      if (!state.builtinAgentsDone) {
        rebrandBuiltinAgents()
        state.builtinAgentsDone = true
        writeState(state)
      }
    } catch (error) {
      logger.warn("Could not rename Cherry's built-in agents", error as Error)
    }
    try {
      if (!state.relayDefaultDone) {
        if (await applyMatisseRelayDefault()) logger.info('Phone remote control now uses the Matisse Relay')
        state.relayDefaultDone = true
        writeState(state)
      }
    } catch (error) {
      logger.warn('Could not set the Matisse Relay', error as Error)
    }
  }).finally(() => {
    running = null
  })
  return running
}
