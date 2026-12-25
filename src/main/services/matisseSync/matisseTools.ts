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
import { assistantDataService } from '@data/services/AssistantService'
import { modelService } from '@data/services/ModelService'
import { providerService } from '@data/services/ProviderService'
import { loggerService } from '@logger'
import { createAgent } from '@main/ai/agents/createAgent'
import { AGENT_RUNTIME_CAPABILITIES } from '@shared/ai/agentRuntimeCapabilities'
import type { UniqueModelId } from '@shared/data/types/model'

const logger = loggerService.withContext('MatisseTools')

const STATE_KEY = 'matisse.tools'
export const SECRETARY_ROLE = 'segretaria'
export const SECRETARY_NAME = 'Segretaria GruppoUno'
export const SECRETARY_WORKSPACE_NAME = 'GruppoUno'
const PREFERRED_MODELS = ['deepseek::deepseek-v4-pro', 'deepseek::deepseek-v4-flash'] as const

export interface MatisseToolsState {
  /** Assistants already given web search and the missing-tools note. */
  assistantsDone?: string[]
  secretaryAgentId?: string
}

/** Appended once to each chat assistant's prompt; the user can edit or remove it. */
export const CHAT_TOOLS_NOTE = `Strumenti: se una richiesta ha bisogno di uno strumento che in questa chat non hai, non fermarti e non consegnare un risultato vuoto. Fai subito tutte le parti possibili, poi di' con precisione cosa manca e come averlo:
- internet: si accende con il pulsante "Ricerca web" (il globo) sotto la casella di scrittura;
- file sul computer, comandi e programmi, codice da eseguire, promemoria, browser, controllo del computer e collegamenti a servizi esterni: li ha l'agente "Segretaria GruppoUno" nella sezione Lavoro, dove si può incollare la stessa richiesta;
- chiavi, accessi o permessi: chiedi il passo esatto da fare, con un link diretto quando esiste.`

export const SECRETARY_INSTRUCTIONS = `Sei la segretaria digitale di GruppoUno, laboratorio di riparazione di computer e cellulari a Settimo Torinese (via Peschiera 1 angolo via Goito, sito www.gruppouno.it). Il titolare è Sandro, tecnico esperto anche di microsaldatura. Lavori per lui, per il papà e per la moglie.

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
  if (state.secretaryAgentId) return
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

let running: Promise<void> | null = null

/** Safe to call often: each step is skipped once done, and failures are retried on the next call. */
export function ensureMatisseTools(): Promise<void> {
  running ??= (async () => {
    const state = readState()
    try {
      equipAssistants(state)
    } catch (error) {
      logger.warn('Could not equip the chat assistants', error as Error)
    }
    try {
      await ensureSecretaryOnce(state)
    } catch (error) {
      logger.warn('Could not create the secretary agent', error as Error)
    }
  })().finally(() => {
    running = null
  })
  return running
}
