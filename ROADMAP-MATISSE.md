# Matisse Studio – Roadmap

Versione personale di Cherry Studio per Sandro: un'app stile Claude, con spazio **Chat** e spazio **Work**,
per Windows (`sandromatisse/cherry-studio`) e Android (`sandromatisse/cherry-studio-app`).
Usa chiavi gratuite (NVIDIA, Gemini, Groq, OpenRouter) e a pagamento (Anthropic, OpenAI).
L'abbonamento Claude non si può collegare: serve una chiave API.

## Come sono organizzati i fork

- `main` resta **identico all'originale** (CherryHQ). Si aggiorna con il pulsante *Sync fork* di GitHub.
- Tutto il nostro lavoro sta sul ramo **`matisse`**. Per prendere le novità dell'originale si unisce `main` in `matisse`.
- Le modifiche nostre devono restare piccole e separate (file nuovi quando possibile), per ridurre i conflitti negli aggiornamenti.
- I workflow dell'originale sono spenti nei fork; i nostri si chiamano `matisse-*.yml`.
- Le build pubblicano nelle Release del fork. Windows si aggiorna da solo da lì (`latest.yml`).
- Identità separata dall'app originale, così possono convivere:
  - Windows: `Matisse Studio`, appId `com.matisse.studio`.
  - Android: `Matisse Studio`, pacchetto `com.matisse.studio`.
- Licenza AGPL-3.0: per uso personale nessun vincolo. Se l'app viene data ad altri, il codice deve restare pubblico (lo è).

## Requisito centrale: cambio automatico con continuità del lavoro

Quando un provider finisce la quota (o dà errore temporaneo), l'app passa da sola al provider successivo della
**catena di riserva** e il lavoro continua dallo stesso punto, senza ripartire.

Come si garantisce:
- Ogni richiesta a un modello contiene già tutta la conversazione (messaggi, file letti, risultati di strumenti e comandi).
  Il cambio rimanda **la stessa richiesta** al provider successivo: il nuovo modello riceve tutto e continua.
- Nel Work il cambio avviene sulla singola richiesta, quindi l'agente non si interrompe e non perde i passi fatti.
- Se il nuovo modello ha un contesto più piccolo, la parte vecchia viene riassunta in automatico.
- Un traduttore interno converte i formati diversi dei provider (chiamate a strumenti, immagini).
- Il "ragionamento" interno di Anthropic non è trasferibile: si perde quello, non il lavoro.
- In ogni risposta si vede quale modello ha risposto e perché c'è stato il cambio (es. "Gemini – NVIDIA esaurito").

## Fasi

### Fase 0 – Basi
- [x] Fork di Cherry Studio (Windows) e Cherry Studio App (Android), workflow dell'originale spenti.
- [x] Identità separata: nome, appId, id installer Windows, aggiornamenti dalle Release del fork.
- [x] Build automatica dell'installer Windows (`matisse-windows.yml`): prima release `v2.2.11001`, aggiornamenti automatici da `latest.yml` verificati.
- [x] Build automatica dell'APK Android firmato con chiave nostra, aggiornamenti OTA di Expo spenti: prima release `v0.7.3-matisse.5`.
      Note di build: Gradle a 8 GB (con 2 GB D8 va in OutOfMemory), R8 spento, solo arm64-v8a, cache ccache per il C++.
- [ ] Build rapide per le modifiche solo JavaScript: riusare l'APK nativo e sostituire solo il bundle JS (pochi minuti).

### Fase 1 – Chat sincronizzata (priorità)
- [ ] Provider gratuiti pronti all'uso: NVIDIA, Groq, OpenRouter (Gemini, Anthropic, OpenAI ci sono già).
- [ ] Catena di riserva configurabile, cambio automatico con continuità (vedi sopra).
- [ ] Sincronizzazione tra PC e telefono su **Google Drive e OneDrive** (a scelta, o entrambi):
      chat, impostazioni e chiavi API (cifrate). Accesso con account Google o Microsoft:
      installi, accedi e trovi tutto.
- [ ] Interfaccia in italiano verificata (le traduzioni esistono già in entrambe le app).

#### Sincronizzazione v1 (24/12/2026)
- Formato comune in `core.ts` (identico nei due repo): un file `session-<id>.json` per conversazione nella
  cartella nascosta dell'app su Drive; unione per id dei messaggi; cancellazione della chat intera propagata.
- Telefono: sessioni Agent; Impostazioni → Sincronizzazione Google Drive. Le chat in arrivo vanno nell'agente
  "Chat sincronizzate". PC: topic della pagina Chat; Impostazioni → Dati → Google Drive.
- Viaggiano testo, ragionamento e link. Non ancora: allegati, passaggi degli strumenti, sessioni Agent del PC,
  provider e chiavi API.
- PC: serve il secret GitHub `GOOGLE_CLIENT_SECRET_WINDOWS` (client secret del client desktop).

#### APK dall'app (24/12/2026)
- Connettore GitHub del telefono con `push_files`/`create_or_update_file`/`delete_file` e guida "Officina".
- `officina`: le app possono contenere solo i sorgenti (`app/src/main/...`); la build aggiunge Gradle da
  `_modello`. Verificato con `prova-sorgenti-v2`.

#### Accesso Google (progetto creato il 24/12/2026)
- Progetto Google Cloud `matisse-studio` (proprietario colangelosandro@gmail.com), API Google Drive abilitata.
- Permessi richiesti: `drive.appdata` (cartella nascosta dell'app su Drive), `openid`, `email`, `profile`. Tutti non sensibili.
- Client OAuth (gli ID non sono segreti):
  - Android: `41783515072-cvrvmklqmqjabt6b4c8o0oper984bkhs.apps.googleusercontent.com`
    (pacchetto `com.matisse.studio`, SHA-1 `8F:F9:34:FD:6E:59:07:67:AC:B9:30:08:DF:A6:8E:3C:60:20:D8:DB`).
  - Windows (Applicazione desktop): `41783515072-uotfc43gj8l8a6i5ldbmkud4gltpa35c.apps.googleusercontent.com`.
    Il client secret non è nel repository: quando serve se ne genera uno nuovo dalla console e va
    nel secret GitHub `GOOGLE_CLIENT_SECRET_WINDOWS`.
- Stato: **Test**, con un solo utente di prova. In Test Google fa rifare l'accesso ogni 7 giorni.
  Per pubblicare serve completare il Branding: home page e pagina privacy pubbliche (su gruppouno.it).
- OneDrive: un account Microsoft personale non può più registrare app senza un tenant Entra
  (account Azure gratuito, con verifica tramite carta). Rimandato.

### Fase 2 – Work su Windows con modelli gratuiti
- Scoperta (dic 2026): oltre al motore Claude Code, Cherry Studio 2.2.11 ha il motore agenti **Pi Durable**, che usa
  i provider configurati in Cherry con i protocolli OpenAI (completions/responses), Anthropic e Google, e gestisce
  già il cambio di modello a metà sessione (`src/main/ai/runtime/piDurable/README.md`).
- [ ] Verificare in pratica il Work con Pi Durable e NVIDIA / Gemini / Groq.
- [ ] Solo se serve: traduttore interno Anthropic ⇄ OpenAI per il motore Claude Code.
- [ ] Stessa catena di riserva e continuità della chat.
- [ ] Cartella di lavoro locale, file, comandi, skill e MCP: già presenti in Cherry Studio, da verificare.

### Fase 3 – Work sul telefono
- [ ] L'agente lavora su una cartella di Google Drive o OneDrive: legge e scrive file (niente comandi).
- Da valutare: Cherry Studio ha già il "telecomando dal telefono" (Phone Remote) per guidare il PC acceso dal telefono.

### Fase 4 – MCP e skill sul telefono
- [ ] Connettori MCP remoti (quelli locali richiedono Node/Python, non disponibili su Android).
- [ ] Skill sincronizzate dal cloud.

### Fase 5 – Compila
- [ ] Pulsante "Compila": il progetto va all'Officina (`sandromatisse/officina`) e torna il link dell'APK.

### Fase 6 – Extra
- [ ] Dettatura vocale, allegati e immagini, ricerca web, memoria.

### Chat → Lavoro (dicembre 2026)
- [x] La chat non ha file né terminale: lo strumento `start_work_session` (plugin `builtin.work`) passa il lavoro a Lavoro, nella cartella che l'utente approva sulla scheda di conferma, con l'incarico completo e gli allegati, e apre la sessione.
- [x] Agente "Sviluppatore GruppoUno" in Lavoro per codice, build e test: corregge gli errori e riprova da solo.
- [x] PowerShell in Lavoro: limite predefinito di 15 minuti invece di 2, così una build Gradle non viene interrotta a metà.

### Telefono collegato al PC (dicembre 2026)
- [x] Collegamento fuori casa: Cherry Relay autogestito (open source, `CherryHQ/cherry-studio-relay-server`) sull'account Cloudflare di GruppoUno, `https://centrale-collegamento.gruppouno.workers.dev`. Al primo avvio Matisse lo imposta e lo accende; la pagina "Controllo dal telefono" non propone più Cherry Relay né l'accesso Cherry, e il link per scaricare l'app punta alle release Android di Matisse.
- [x] Avvisi sul telefono: worker `centrale-avvisi` (stesso database D1 della Centrale) con Firebase Cloud Messaging del progetto `matisse-avvisi`. Il telefono si registra con il suo accesso Google; il PC, quando l'utente non lo usa da 2 minuti, avvisa a fine lavoro in Lavoro, se un lavoro non riesce e quando serve una conferma.

## Limiti noti
- I modelli gratuiti sono più deboli come agenti; con chiavi Anthropic/OpenAI la qualità sale, ma si paga a consumo.
- Le quote gratuite dei provider cambiano spesso: l'app le legge dagli errori dei provider, non le tiene fisse.
