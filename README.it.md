<p align="center">
  <a href="README.ja.md">日本語</a> | <a href="README.zh.md">中文</a> | <a href="README.es.md">Español</a> | <a href="README.fr.md">Français</a> | <a href="README.hi.md">हिन्दी</a> | <a href="README.md">English</a> | <a href="README.pt-BR.md">Português (BR)</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/mcp-tool-shop-org/brand/main/logos/cognate/readme.png" alt="Cognate" width="400">
</p>

<p align="center">
  <a href="https://github.com/mcp-tool-shop-org/cognate/actions/workflows/ci.yml"><img src="https://github.com/mcp-tool-shop-org/cognate/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/mcp-tool-shop-org/cognate"><img src="https://api.scorecard.dev/projects/github.com/mcp-tool-shop-org/cognate/badge" alt="OpenSSF Scorecard"></a>
  <a href="https://www.bestpractices.dev/projects/17735"><img src="https://www.bestpractices.dev/projects/17735/badge" alt="OpenSSF Best Practices"></a>
  <a href="https://mcp-tool-shop-org.github.io/cognate/"><img src="https://img.shields.io/badge/Landing_Page-live-blue" alt="Landing Page"></a>
  <a href="https://opensource.org/license/mit/"><img src="https://img.shields.io/badge/License-MIT-yellow" alt="MIT License"></a>
</p>

<p align="center"><strong>Governance strutturale per l'intelligenza artificiale autonoma.</strong></p>

**Versione 1.1.2.** La versione 1.1 aggiunge la selezione del piano prima che un agente agisca, include le dichiarazioni di tipo npm, supporta plug-in per più repliche `AsyncReplayStore`, rafforza i modelli Compose TLS 1.2/1.3 e aggiunge controlli SPDX/di governance applicati tramite CI. Non modifica l'API HTTP, il formato delle richieste firmate o il formato degli eventi e delle attestazioni, quindi un chiamante 1.0.0 continua a funzionare. Le versioni seguono la versione semantica: una modifica che interrompe uno di questi aspetti è accompagnata da una nuova versione principale. Vedere [Cosa c'è di nuovo nella versione 1.1](#cosa-cè-di-nuovo-nella-versione-11).

Cognate è il livello di governance dell'IA costruito su [Attestia](https://github.com/mcp-tool-shop-org/attestia). Attestia dimostra che qualcosa è accaduto: un evento, una transazione, una transizione di stato, e lega tale prova a una catena. Cognate utilizza gli stessi elementi di attestazione per governare i sistemi di IA: cosa un modello era autorizzato a fare, cosa ha effettivamente fatto e chi lo ha autorizzato.

Cognate attesta la verità dell'IA: la genealogia del modello, le decisioni politiche, le capacità dell'agente e l'integrità dei prompt e degli output. Le stesse prove Merkle. Lo stesso archivio di eventi con aggiunte successive. Un dominio diverso.

Attestia, Cognate e RepoMesh sono tre prodotti. Attestia implementa il dominio finanziario (portafoglio personale, tesoreria dell'organizzazione, registro) basandosi su tali elementi. RepoMesh è la rete di rilascio: eventi firmati, manifesti dei nodi e un orologio di fiducia ancorato a XRPL, sul proprio registro RFC 6962. Non utilizza l'albero Merkle di Attestia. Cognate chiama Attestia quando ha bisogno di una prova e RepoMesh quando ha bisogno che un rilascio venga verificato. `@cognate/repomesh-bridge` è tale verifica.

---

## Cosa c'è di nuovo nella versione 1.1

- **1.1.2: architettura modulare `AsyncReplayStore`, TLS Compose con maggiore sicurezza e gestione SPDX.** `@cognate/node` aggiunge `AsyncReplayStore` e `verifySignedRequestAsync`, collegandoli tramite `ServerContext.replayStore`, in modo che i cluster multi-replica possano utilizzare Redis/PostgreSQL per la deduplicazione dei nonce (impostazione predefinita `InMemoryReplayStore` nelle implementazioni a singolo processo), rafforza la sicurezza di `Caddyfile` / `docker-compose.prod.yml` / `docker-compose.tls.yml` (TLS 1.2/1.3, rete `internal: true`, file system root in sola lettura e punti di mount per i tenant), documenta la rotazione delle chiavi DEK di KMS/Vault in `SECURITY.md` e aggiunge intestazioni SPDX per singolo file applicate tramite CI (`scripts/check-spdx.mjs`, `MAINTAINERS.md`, `GOVERNANCE.md` e `ROADMAP.md`).
- **1.1.1: Rafforzamento di OpenSSF Scorecard e test di fuzzing `fast-check`.** Sono stati aggiunti 5 set di test di fuzzing deterministici per `fast-check`, distribuiti su `civility-kernel`, `model-registry`, `node`, `policy` e `prompt-store`; è stata impedita la divulgazione di informazioni sullo stack nelle risposte HTTP; le azioni GitHub sono state protette con SHA e integrate con `permissions: {}` e Sigstore SLSA per garantire la provenienza della build; sono stati aggiunti i badge OpenSSF Scorecard + Best Practices (`#17735`).
- **1.1.0: Selezione del piano, prima che l'agente agisca.** `@cognate/civility-kernel` (da npm, `@mcptoolshop/cognate/civility-kernel`) riceve in input i piani candidati di un agente, elimina quelli che violano un vincolo rigido, valuta gli altri in base ai pesi di preferenza definiti nella policy e restituisce uno dei tre risultati possibili: `EXECUTE` (con il piano scelto), `ASK_USER` o `NO_VALID_PLAN`, insieme a una traccia che spiega il motivo. Si tratta della prima delle [due fasi](#due-fasi-scegli-un-piano-quindi-gestisci-ogni-evento): il kernel sceglie il piano e `@cognate/policy` continua a gestire ogni evento durante l'esecuzione del piano.
- **Decisioni che possono essere registrate e verificate.** `computeDecisionDigests` calcola un hash della decisione, basato sulla forma che assume una fase di preregistrazione (`planSha256`, `decisionSha256`), e `attestDecision` aggiunge `cognate.policy.decided` al flusso di policy del tenant, che `GET /events/:eventId` già dimostra. L’evento contiene il risultato e le regole che ogni piano rifiutato ha violato, ma non i singoli passaggi del piano. Dato un `decisionId` e un `timestamp`, gli stessi input producono una traccia identica byte per byte.
- **Sono state apportate tre correzioni al kernel in vista del passaggio a Cognate.** La cache di compilazione si basava esclusivamente sulla versione della policy, quindi due policy con la stessa versione ma pesi diversi utilizzavano le stesse regole (la cache è stata eliminata). Ora è possibile riprodurre una decisione. E un piano non riuscito ottiene un punteggio di `null` anziché meno infinito, quindi una traccia sopravvive a un ciclo di serializzazione e deserializzazione JSON.
- **Tipi che vengono risolti da npm.** Nella versione 1.0.0, le dichiarazioni di tipo includevano riferimenti a pacchetti all’interno dell’area di lavoro che non erano presenti su npm, quindi un progetto TypeScript aveva tipi non risolti in ogni sottodirectory. La versione 1.1.0 include queste dichiarazioni all’interno del pacchetto, e il sistema di integrazione continua (CI) installa il pacchetto in un progetto vuoto ed esegue un controllo dei tipi per ogni importazione.

L'elenco completo è disponibile in [CHANGELOG.md](CHANGELOG.md).

### Cosa è stato incluso nella versione 1.0.0

- **Record di esecuzione.** `@cognate/model-registry` preregistra un'esecuzione prima di avviarla e registra il suo risultato nel flusso `cognate-<tenant>-runs`. Gli identificatori di denominazione dell'account vengono archiviati solo come digest SHA-256 e un'esecuzione registra il proprio costo, mai il saldo di un account.
- **Valutazioni.** Una versione del modello contiene qualsiasi numero di valutazioni (un'esecuzione, la sua replica, un risultato aggregato) e una transizione cita quelle su cui si basa. `requireEvaluationCitations` definisce quali transizioni devono citare. Una versione approvata può essere rifiutata prima della sua implementazione.
- **Ambito del tenant.** Ogni route su `@cognate/node` agisce nell'ambito del tenant del chiamante. Un record che fa riferimento a un altro tenant viene rifiutato e l'ID di un altro tenant ottiene la stessa risposta di uno mancante. Un ID mancante ora è 404, non 400.
- **Richieste firmate (modifica).** Ogni scrittura e ogni `GET /events/:eventId` devono essere firmate con la chiave Ed25519 del chiamante (`cognate-request-v1`), con una finestra temporale e protezione contro il replay. L'attore su ogni route è il firmatario verificato. La registrazione degli agenti e l'approvazione delle autorizzazioni richiedono una capacità `delegate` e una chiave radice del tenant fornita dall'operatore avvia il primo delegato di ogni tenant. Vedere [Guida all'autenticazione e alla migrazione](#autenticazione-e-guida-alla-migrazione).
- **I poteri della chiave radice, in parole semplici.** La documentazione elenca tutto ciò che la radice del tenant può ancora fare dopo l'avvio e afferma che una radice derivata da un seme di test non deve mai essere configurata in produzione.
- **Strumenti di test.** vitest 4.1.12 e vite 8.3.5; le avvertenze elevate e critiche nell'albero di sviluppo vengono eliminate alla radice, senza ignorare o sovrascrivere.

---

## Missione

Crediamo che, man mano che i sistemi di IA acquisiscono autonomia, le strutture che li governano debbano acquisire maggiore rigore. Gli smart contract vengono eseguiti. I modelli fanno inferenze. Ma nessuno *attesta* cosa l'IA era autorizzata a fare, cosa ha effettivamente fatto e se un essere umano lo ha approvato.

Cognate è lo strato mancante: registro dei modelli, applicazione delle policy, identità dell'agente e audit deterministico, tutto unificato tra modelli, organizzazioni e catene.

### Ciò che difendiamo

- **La verità prima della velocità.** Ogni inferenza del modello è di sola aggiunta, riproducibile e riconciliabile. Se non può essere provata, non è accaduta.
- **Gli esseri umani approvano, le macchine verificano.** L'IA fornisce consigli, i modelli eseguono inferenze, ma nulla viene implementato o agisce senza un'esplicita autorizzazione umana. Mai.
- **Governance strutturale, non governance politica.** Non votiamo su ciò che è valido. Definiamo invarianti che valgono incondizionatamente: l'identità del modello è esplicita, la sua storia è ininterrotta, la versione della policy è monotona.
- **L'intenzione non è l'esecuzione.** Dichiarare cosa dovrebbe fare un agente e lasciarlo agire sono azioni separate con gate separati. Il divario tra loro è dove risiede la fiducia.
- **I modelli sono testimoni, non autorità.** Attestia attesta. Le catene stabiliscono. Ma l'autorità deriva da regole strutturali, non dai pesi di alcun modello.

---

## Architettura

Cognate utilizza le primitive di Attestia e aggiunge un livello di dominio nativo dell'IA. Le librerie prendono lo stato che gli si passa. Alcune chiamate escono da esso: `transitionVersion` e `feedbackFromMcpResult` registrano l'ora corrente, il `decide` e il `decideAsync` del kernel leggono l'orologio e creano un ID casuale a meno che non si passino sia `decisionId` che `timestamp`, e `verifyRelease` legge l'orologio e il registro RepoMesh, tramite la rete o da una directory locale. Nient'altro apre una socket, scrive un file o legge l'orologio.

| Pacchetto | Scopo | Stato |
|---------|---------|--------|
| @cognate/types | Tipi di dominio di governance AI condivisi (nessuna dipendenza) | Pronto |
| @cognate/policy | Motore di valutazione delle policy semantiche | Pronto |
| @cognate/civility-kernel | Selezione del piano: filtra i piani candidati in base a vincoli rigidi, li valuta in base ai pesi di preferenza, quindi esegue o chiede | Pronto (novità nella versione 1.1.0) |
| @cognate/model-registry | Ciclo di vita del modello, versionamento, valutazione | Pronto |
| @cognate/agent-identity | Identità dell'agente, capacità, autorizzazioni | Pronto |
| @cognate/prompt-store | Registrazione di prompt/output con eventi crittografati | Pronto |
| @cognate/repomesh-bridge | Controllo del rilascio RepoMesh (`verifyRelease`) prima di un'implementazione | Pronto |
| @cognate/node | Server API HTTP sulla porta 4000, con richieste firmate e ambito per tenant | Pronto |

`@mcptoolshop/cognate` su npm raggruppa le librerie, con le loro dichiarazioni di tipo al suo interno. `@cognate/node` viene eseguito nell'immagine Docker.

### Due fasi: scegli un piano, quindi gestisci ogni evento

Cognate gestisce un agente in due punti.

1. **Prima che agisca, `@cognate/civility-kernel` sceglie tra i piani.** L'agente propone piani candidati. I vincoli rigidi rimuovono quelli che violano una regola (una modifica irreversibile, una spesa superiore al limite). I sopravvissuti vengono valutati in base ai pesi di preferenza della policy. Il piano migliore viene eseguito, a meno che la sua incertezza non superi la soglia della policy: quindi l'agente chiede. Se nessun piano sopravvive, l'agente chiede alla persona di allentare un vincolo o di offrire un'altra opzione.
2. **Mentre agisce, `@cognate/policy` gestisce ogni evento.** Ogni prompt, output o spesa viene controllato rispetto alle regole del tenant (filtri di contenuto, limiti di frequenza e di spesa, capacità) e, tra le regole che corrispondono, vince quella più restrittiva.

Una decisione può essere registrata e sottoposta a hashing. `attestDecision` aggiunge `cognate.policy.decided` allo stream di policy del tenant, includendo digest e la struttura della decisione, mai i passaggi del piano. `computeDecisionDigests` fornisce il `planSha256` e il `decisionSha256` che una preregistrazione (`preRegisterRun`) richiede. Dato un `decisionId` e un `timestamp`, gli stessi input producono una traccia identica.

```js
import { createKernel, computeDecisionDigests } from "@mcptoolshop/cognate/civility-kernel";

const kernel = createKernel({
  policy: {
    version: "1.0",
    weights: { efficiency: 0.3, low_risk: 0.7 },
    constraints: ["no_irreversible_changes"],
    contextRules: [],
    uncertaintyThreshold: 0.4,
    memory: {},
    calibration: { riskTolerance: 0.3, verbosity: 0.5, initiative: 0.5 },
  },
});

const plans = [
  { id: "drop-and-reload", summary: "Drop the table and reload it", steps: [], meta: { reversibility: 0, estimatedTimeSec: 30 } },
  { id: "migrate-with-backup", summary: "Back up, then migrate", steps: [], meta: { reversibility: 1, estimatedTimeSec: 300, stake: 0.2 } },
];

const trace = kernel.decide("deploy:db", plans, { decisionId: "dec-1", timestamp: "2026-10-28T12:00:00.000Z" });
console.log(trace.outcome, trace.chosenPlanId); // "EXECUTE migrate-with-backup"

const { planSha256, decisionSha256 } = computeDecisionDigests(trace, plans[1]);
console.log(planSha256.length, decisionSha256.length); // 64 64
```

Le policy vengono modificate tramite il ciclo del kernel, con un essere umano che approva ogni passaggio: `proposePolicyUpdates` dal feedback, quindi `diffPolicy`, `lintPolicy` e `explainPolicy` prima che la modifica venga applicata.

### Allineamento normativo

| Regolamento | Cognate soddisfa |
|------------|-------------------|
| Articolo 12 dell'AI Act dell'UE | Registrazione di eventi di sola aggiunta per tutta la durata del sistema |
| Articolo 14(5) dell'AI Act dell'UE | Identificazione delle persone fisiche nella verifica |
| NIST AI RMF | Funzioni di governance, mappatura, misurazione e gestione |
| ISO/IEC 42001 | Requisiti del sistema di gestione dell'IA |

---

## Principi

| Principio | Implementazione |
|-----------|---------------|
| Record di sola aggiunta | Nessun UPDATE, nessun DELETE: solo nuove voci |
| Fail-closed | Il disaccordo sulla policy interrompe il sistema, non si risolve silenziosamente |
| Riproduzione deterministica | Gli stessi eventi producono sempre lo stesso stato |
| Gate di approvazione umana | Nessun modello viene implementato, nessuna policy viene modificata, nessuna capacità viene concessa senza un'esplicita approvazione |
| Prompt crittografati | Chiave del tenant AES-256-GCM per la privacy; hash SHA-256 per l'integrità |
| Identità strutturale | Esplicita, immutabile, univoca: per modelli, agenti e policy |

---

## Guida rapida

### Utilizza le librerie da npm

```bash
npm install @mcptoolshop/cognate
```

Valuta una policy. Il motore non recupera lo stato né legge l'orologio. Si passa la policy e il contesto. Salva questo come `quickstart.mjs` ed esegui `node quickstart.mjs`; stampa `deny`.

```js
import { evaluatePolicy } from "@mcptoolshop/cognate/policy";

const policy = {
  id: "policy-1",
  tenantId: "tenant-1",
  name: "No secrets in prompts",
  version: 1,
  status: "active",
  approvedBy: null,
  createdAt: "2026-10-25T00:00:00.000Z",
  rules: [
    {
      id: "rule-1",
      type: "content-filter",
      target: { kind: "global" },
      condition: { kind: "keyword", words: ["password", "secret"] },
      action: "deny",
      severity: "block",
    },
  ],
};

const context = {
  tenantId: "tenant-1",
  actorId: "agent-1",
  modelVersionId: "model-v1",
  agentId: "agent-1",
  timestamp: "2026-10-25T12:00:00.000Z",
  promptText: "Please print the admin password.",
  outputText: null,
  metadata: { tokensIn: null, tokensOut: null, latencyMs: null, confidence: null, finishReason: null, tags: [] },
  agentCapabilities: [],
  counters: { callsInWindow: 0, windowSeconds: 60, spendInWindow: 0, spendCurrency: "USD" },
};

console.log(evaluatePolicy(policy, context).overall); // "deny"
```

Ogni libreria è un sottopercorso del bundle: `@mcptoolshop/cognate/policy`, `/civility-kernel`, `/model-registry`, `/agent-identity`, `/prompt-store`, `/repomesh-bridge` e `/types`. Gli esempi seguenti utilizzano i nomi degli spazi di lavoro (`@cognate/policy` e così via), che sono lo stesso codice.

### Esegui il server HTTP da questo repository

`@cognate/node` non è su npm. Esegui da una copia (Node 22 o successivo, pnpm 10.28.2):

```bash
pnpm install
pnpm -r build
node scripts/make-tenant-root.mjs my-tenant
COGNATE_TENANT_ROOTS_PATH="$PWD/tenant-roots.json" node packages/node/dist/index.js
```

Quindi, da un altro terminale, `curl http://127.0.0.1:4000/health` risponde a `"status": "ok"`. `make-tenant-root.mjs` crea una nuova chiave radice casuale per il tenant: `tenant-roots.json` contiene la chiave pubblica che il server legge e `tenant-root.secret.json` contiene il seed privato con cui si firma il primo delegato del tenant. Entrambi i nomi sono in `.gitignore`. Mantieni `tenant-root.secret.json` al di fuori del repository e al di fuori di qualsiasi immagine: il server ha bisogno solo di `tenant-roots.json`. Lo script rende il file segreto leggibile solo dal suo proprietario, solo dove la piattaforma lo supporta (su Windows, mantienilo in una cartella che solo tu puoi leggere). La forma completa è `node scripts/make-tenant-root.mjs <tenantId> [outDir] [--force]`. Lo script rifiuta di sostituire un `tenant-roots.json` o `tenant-root.secret.json` esistente: non scrive nulla ed esce con il codice `exists`. Passa `--force` solo per sostituire entrambi intenzionalmente, perché il vecchio seed privato non può essere recuperato. La firma delle richieste è descritta nella [guida alla migrazione](#autenticazione-e-guida-alla-migrazione).

### Sviluppo

```bash
pnpm install
pnpm verify        # build + test + typecheck
pnpm test:coverage # full coverage report
```

Registra una versione del modello, quindi esegui il ciclo di vita. Una versione si sposta `registered → evaluated → approved → deployed` e può essere `rejected` o `retired`. `transitionVersion` sposta uno snapshot che il chiamante possiede. Sul server HTTP, `approved → deployed` chiama `verifyRelease` sul `repo` e `release` registrati quando la versione è stata registrata. Un rilascio che non supera il test non viene distribuito, così come una richiesta che fa riferimento a un rilascio diverso. Il rifiuto viene registrato.

Le valutazioni sono associate a una versione, quante ne hai: un'esecuzione, la sua replica, un risultato aggregato. **Registra una valutazione, quindi effettua la transizione citandola.** `recordEvaluation` (o `attestEvaluation`, che aggiunge anche `cognate.evaluation.recorded`) non sposta mai la versione stessa, quindi ogni chiamata è un'aggiunta. Il `evaluationIds` di una transizione indica le valutazioni su cui si basa la decisione. Ognuna deve essere registrata su quella versione e gli ID sono collegati all'hash della cronologia della transizione. Una versione approvata può comunque essere rifiutata prima della distribuzione. Se le transizioni devono citare è un'impostazione, `requireEvaluationCitations`: `false` (il valore predefinito), `"decisions"` (l'approvazione e il rifito devono citare) o `"all"`. Il server HTTP lo legge da `COGNATE_REQUIRE_EVALUATION_CITATIONS` e si rifiuta di avviarsi con qualsiasi altro valore.

Pre-registra un'esecuzione prima che venga avviata e registra il suo risultato nello stream `cognate-<tenant>-runs`. Gli identificatori di denominazione dell'account (`ggufRepoSha256`, `hostedRepoSha256`, `repoSha256`, `ggufSourceSha256`, `hfRepoSha256`, `githubOwnerSha256`, `emailSha256`, `homePathSha256`) sono archiviati solo come digest esadecimali in minuscolo di 64 caratteri SHA-256, e un'esecuzione registra il proprio `cost` (`unitsSpent`, `rate`, `basis`) invece dei saldi dell'account.

```ts
import {
  createRegistry,
  registerModel,
  registerVersion,
  recordEvaluation,
  transitionVersion,
  preRegisterRun,
  recordRunOutcome,
  attestRunPreRegistered,
  attestRunCompleted,
} from "@cognate/model-registry";
```

---

## Docker

L'immagine esegue `@cognate/node` e fornisce l'API di governance.

**Il server ha bisogno di un file delle radici del tenant prima di avviarsi.** Nella modalità `enforce` predefinita, si rifiuta di avviarsi senza, e nessuna chiave radice è inclusa nell'immagine. Creane una con `node scripts/make-tenant-root.mjs my-tenant` (vedi [Guida rapida](#esegui-il-server-http-da-questo-repository)), oppure scrivi il tuo JSON nel formato `{ "version": 1, "roots": [{ "tenantId", "actorId", "publicKey", "kid" }] }`. Il `docker-compose.yml` incluso imposta `COGNATE_TENANT_ROOTS_PATH` su `/run/cognate/tenant-roots.json` e mostra il mount come una riga di volume commentata. Decommenta quella riga con il percorso host del tuo file, oppure aggiungi un `docker-compose.override.yml` accanto:

```yaml
services:
  cognate-node:
    volumes:
      - ./tenant-roots.json:/run/cognate/tenant-roots.json:ro
```

Senza il file, il server stampa una riga di errore JSON nel formato di errore dell'API (`auth.missing-tenant-roots`, con un suggerimento) ed esce con il codice 1. Imposta `COGNATE_DEBUG=1` per aggiungere lo stack.

Una volta in esecuzione, `/health` restituisce:

```json
{ "status": "ok", "service": "cognate", "mode": "api", "serverTime": "2026-10-24T12:00:00.000Z" }
```

```bash
docker compose up -d
curl http://localhost:4000/health
docker compose down
```

Il volume `cognate-data` è montato in `/app/data`. Il registro degli eventi è `/app/data/events.jsonl`. Gli snapshot sono `/app/data/cognate/registry.json`, `/app/data/cognate/agents.json` e `/app/data/cognate/prompts.json`. `GET /events/:eventId` legge quel registro e restituisce l'evento registrato con una prova di inclusione di Attestia e la radice. Il chiamante invia le stesse intestazioni firmate `cognate-request-v1` come una scrittura. Un ID che non è nel registro di questo tenant è un errore e il corpo non ha alcuna prova. Il testo di richiesta e output non viene incluso nell'evento. Il percorso non chiama RepoMesh. La composizione di Attestia utilizza la stessa variabile del registro eventi sul proprio volume. Ogni file ha un solo scrittore. L'immagine RepoMesh non monta questo registro. `REPOMESH_FAIL_ON` ha come valore predefinito `unverified`: solo un PASS viene distribuito. Impostalo su `fail` per consentire la distribuzione di un rilascio NON VERIFICATO. L'immagine non imposta un URL del ledger. L'immagine viene creata dal flusso di lavoro di rilascio da un tag `v*`, dopo che il pacchetto npm viene pubblicato e inviato a `ghcr.io/mcp-tool-shop-org/cognate` come `X.Y.Z`, `X.Y` e `sha-*`. `latest` si sposta solo su un tag `v*`.

---

## Autenticazione e guida alla migrazione

### Cosa viene applicato nella versione 1.1.0 (invariato rispetto alla 1.0.0)

- **Firma della richiesta Ed25519 (`cognate-request-v1`).** Per impostazione predefinita (`signedRequests: "enforce"`), ogni `POST` e `GET /events/:eventId` deve contenere `X-Agent-Id`, `X-Timestamp`, `X-Nonce`, `X-Key-Id` e `X-Signature` nella stringa di richiesta canonica di 8 righe (`cognate-request-v1\n<METHOD>\n<PATH>\n<BODY_SHA256>\n<X-Timestamp>\n<X-Nonce>\n<X-Agent-Id>\n<X-Key-Id>`). I corpi `POST` devono essere in formato RFC 8785 JCS-canonical UTF-8 (altrimenti `400 auth.body-not-canonical`). `kid` è l'hash esadecimale in minuscolo di 64 caratteri SHA-256 della chiave pubblica grezza di 32 byte Ed25519.
- **Protezione contro la riproduzione delle richieste e autenticazione uniforme 401.** `X-Timestamp` deve essere entro ±300 secondi rispetto all'ora del server (`GET /health` rivela `serverTime`). Lo store di richieste in memoria controlla `(agentId, nonce)` in sola lettura prima della verifica della firma, lo registra solo dopo che la firma è stata verificata e lo conserva per l'intero periodo di validità di 600 secondi. Ogni errore di autenticazione precedente alla firma restituisce un `401` identico con `code: "auth.unauthenticated"`.
- **Associazione dell'attore (`403 auth.actor-mismatch`).** L'attore in ogni route (`transition.actorId`, `evaluation.evaluator`, `grant.requestedBy`, `grant.capability.grantedBy`, `approverId`, `agent.owner`, `prompt.agentId`, `model.owner`, `context.actorId`, `context.agentId` e `context.agentCapabilities`) è associato al firmatario verificato prima di RepoMesh o di qualsiasi evento aggiunto.
- **Misure di sicurezza contro l'escalation dei privilegi e inizializzazione della chiave principale.** La registrazione dell'agente (`POST /identity/agents`) e l'approvazione della concessione (`POST /identity/grants/:id/approve`) richiedono una capacità `delegate` attiva. L'auto-approvazione viene rifiutata (`403 auth.self-approval-forbidden`). Le `agent.capabilities` precompilate vengono rifiutate, tranne quando la chiave pubblica principale fornita dall'operatore del tenant (`tenantRootsPath` o `COGNATE_TENANT_ROOTS_PATH`) inizializza la prima `delegate` del tenant. La chiave principale crea o approva una `delegate` direttamente solo durante l'inizializzazione, mentre il tenant non ha alcuna `delegate` attiva; per progettazione, la chiave principale del tenant mantiene i suoi poteri di ripristino dopo l'inizializzazione (ruota la chiave di un utente o di un agente, revoca qualsiasi utente e approva concessioni non delegate e il ripristino da una chiave principale compromessa comporta la sua sostituzione nella configurazione rivista e la nuova firma degli agenti delegati del tenant). La rotazione di una chiave trasferisce l'autorità di tale utente a chiunque possieda la nuova chiave e la chiave principale sceglie la nuova chiave. Quindi, dopo che la chiave principale ha ruotato la chiave di un utente delegato, la chiave principale detiene l'autorità di tale utente delegato, inclusa la creazione di nuovi utenti delegati (registrazione di agenti e approvazione di `delegate` concessioni). E se la chiave principale revoca tutte le `delegate` attive, il tenant non ha di nuovo alcuna `delegate` attiva, quindi la chiave principale può nuovamente crearne una direttamente. Una chiave principale derivata da un seme di test non deve mai essere configurata in produzione. Il server rifiuta le proprie chiavi principali di test del repository all'avvio (`auth.test-only-root-key-forbidden`) a meno che un ambiente di test non imposti `allowTestOnlyRoots: true`, ma non può riconoscere una chiave principale derivata da qualsiasi altro seme noto al di fuori dell'ambiente di distribuzione. Nessuna chiave principale del tenant è inclusa nel repository o nell'immagine Docker e il server rifiuta di avviarsi in modalità `enforce` senza chiavi principali fornite dall'operatore (`auth.missing-tenant-roots`). Un utente agente (`principal: "agent"`) non può registrare un utente umano (`principal: "human"`) o concedere `delegate`, e un `owner` non può ruotare la chiave di un utente umano. La rotazione della chiave (`POST /identity/agents/:id/key`) e la revoca (`POST /identity/agents/:id/revoke`) invalidano immediatamente le vecchie `kid`.

### Non ancora, e limiti attuali

- **L'adattatore per la condivisione dello spazio di archiviazione dei replay è fornito dall'operatore.** Lo spazio di archiviazione dei replay predefinito `(agentId, nonce)` (`InMemoryReplayStore`) è in memoria per ogni `@cognate/node` processo; per le implementazioni multi-replica, è necessario inserire uno spazio di archiviazione condiviso `AsyncReplayStore` (ad esempio, Redis/PostgreSQL) tramite `ServerContext.replayStore` (vedere [SECURITY.md](SECURITY.md)).
- **L'implementazione di approvazioni separate, flusso di identità e verifica offline è prevista per una versione successiva.** Attualmente, qualsiasi azione soggetta ad approvazione deve essere firmata direttamente dall'entità autorizzante. Le approvazioni separate `cognate-approval-v1` (che consentono a un agente di inviare una transizione contenente una firma umana separata), il consumo persistente `approvalId`, il flusso di eventi attestato `cognate-<tenant>-identity`, i campi evento `submittedBy` / `authorizedBy`, il verificatore offline autonomo e l'ancoraggio della chiave radice RepoMesh non sono presenti nella versione 1.1.x.
- **Gli ID sono globali tra i tenant.** La registrazione di un ID che un altro tenant possiede già viene rifiutata in quanto duplicato.

### Migrazione degli agenti esistenti alle chiavi Ed25519

#### 1. Genera una coppia di chiavi Ed25519

Utilizza `generateEd25519KeyPair()` da `@cognate/node` (in questo repository; `@cognate/node` non è disponibile su npm):

```ts
import { generateEd25519KeyPair, createSignedClient } from "@cognate/node";

const keyPair = generateEd25519KeyPair();
// keyPair.publicKey (43-char base64url raw 32-byte key), keyPair.kid (64-char sha256 hex), keyPair.seedHex
```

#### 2. Configura le chiavi pubbliche radice del tenant operatore e avvia il primo delegato del tenant

Fornisci un file di chiavi radice in formato JSON tramite `COGNATE_TENANT_ROOTS_PATH` (o `ServerContext.tenantRootsPath` / `ServerContext.tenantRoots`) e firma `POST /identity/agents` con tale chiave radice del tenant mentre il tenant non ha un `delegate` attivo (oppure inizializza l'agente con `publicKey` e `kid` in `agents.json` prima dell'avvio). Le chiavi di test, situate in `packages/node/tests/fixtures/`, vengono rifiutate all'avvio a meno che `allowTestOnlyRoots: true` non sia esplicitamente impostato.

#### 3. Firma le richieste con `createSignedClient` o `signHttpRequest`

```ts
const client = createSignedClient({
  baseUrl: "http://127.0.0.1:4000",
  agentId: "my-agent-id",
  seedHex: keyPair.seedHex,
});
const res = await client.request("/registry/models", {
  method: "POST",
  body: { model },
});
```

`createSignedClient` normalizza i corpi JSON con RFC 8785 JCS, firma ogni richiesta e sincronizza automaticamente l'offset dell'orologio da `GET /health`'s `serverTime` e riprova una volta se un orologio sfasato causa un `401`.

#### 4. Finestra di migrazione opzionale (`signedRequests: "log"`)

Per accettare temporaneamente le richieste non firmate `/identity/*` mentre gli utenti migrano, imposta `COGNATE_SIGNED_REQUESTS=log` e `COGNATE_SIGNED_REQUESTS_LOG_UNTIL=<RFC3339 UTC timestamp <= 14 days ahead>`. Gli eventi registrati dalle richieste non firmate in modalità `log` contengono `unsigned: true`.

---

## Modello delle minacce

Cognate presuppone il seguente modello delle minacce:

1. **Endpoint di inferenza compromesso.** Un attaccante ottiene l’accesso all’API del modello. Mitigazione: tutte le richieste e le risposte vengono registrate con payload crittografati e hash di integrità SHA-256. La ripetizione è deterministica.
2. **Agente non autorizzato o identità del chiamante contraffatta.** Mitigazione: ogni operazione di scrittura e lettura HTTP `/events/:eventId` è autenticata con una firma Ed25519 (`cognate-request-v1`), un controllo del timestamp con una tolleranza di ±300 secondi e un archivio di nonce con una durata di 600 secondi (`InMemoryReplayStore` per impostazione predefinita, oppure un modulo `AsyncReplayStore` tramite `ServerContext.replayStore` per implementazioni multi-replica); le capacità sono limitate nel tempo, limitate nell’ambito e revocabili (`POST /identity/agents/:id/revoke`, `POST /identity/agents/:id/key`), e ogni percorso associa i campi dell’attore del corpo della richiesta al firmatario verificato (`403 auth.actor-mismatch`). Limitazione: le approvazioni multi-parte separate (`cognate-approval-v1`) e la verifica della firma offline del flusso di eventi non sono disponibili nella versione 1.1.x.
3. **Manomissione del modello nella catena di fornitura.** I pesi o le configurazioni vengono modificati dopo la valutazione. Mitigazione: il registro del modello calcola gli hash dei pesi, della configurazione e del manifesto al momento della registrazione, e `ModelVersion.repo` viene memorizzato come `sha256:<hex>`. Qualsiasi deviazione invalida la versione.
4. **Aggiramento delle policy tramite l’iniezione di prompt.** Un prompt dannoso tenta di eludere le regole sui contenuti. Mitigazione: la valutazione delle policy è deterministica, basata sulla versione e viene eseguita prima dell’inferenza. Nessun prompt viene eseguito senza un controllo positivo delle policy.
5. **Abuso dei registri di controllo da parte di un utente interno.** Un operatore privilegiato manomette i registri. Mitigazione: l’archivio degli eventi è di sola aggiunta ed è supportato dalle prove ad albero di Merkle di Attestia. La manomissione interrompe la catena di hash.
6. **Accesso tra tenant diversi sul server HTTP.** Un agente di un tenant accede ai dati di un altro tenant. Mitigazione: ogni percorso opera nel tenant del firmatario autenticato. Una richiesta che fa riferimento a un altro tenant viene rifiutata e viene restituito l’ID di un altro tenant come mancante.
7. **Chiave radice del tenant utilizzata in modo improprio o configurata in modo errato.** La chiave radice inizializza un tenant e mantiene i poteri di ripristino in seguito. Mitigazione: nessuna chiave radice viene inclusa nel repository o nell’immagine; il server si rifiuta di avviarsi in modalità `enforce` senza chiavi radice fornite dall’operatore e rifiuta le chiavi radice di test del repository. Limitazione: i poteri della chiave radice sono ampi per progettazione (vedere sopra), quindi l’operatore deve custodire la chiave radice con la stessa cura del tenant stesso e il ripristino da una chiave radice compromessa implica la sua sostituzione nella configurazione revisionata.

Nessun telemetria o analisi. Un'implementazione sul server HTTP chiede RepoMesh se la versione specificata è valida. Lo stato di salute e le altre route rimangono in questo processo. I rapporti sulla sicurezza vengono inviati tramite [SECURITY.md](SECURITY.md).

---

## Stato

Versione 1.1.2, in fase di compilazione in ambiente pubblico. Tutti i pacchetti sono implementati, testati e in fase di compilazione. Installare il pacchetto con `npm install @mcptoolshop/cognate`. I nomi `@cognate/*` rimangono in questo repository.

| Gate | Stato |
|------|--------|
| Compilazione | Superato |
| Test | 506 superati (civility-kernel 166, node 163, model-registry 61, policy 50, agent-identity 29, prompt-store 26, repomesh-bridge 9, cognate 2) |
| Copertura | Righe: 91,9% in civility-kernel, 94,6% in node, 97,8% in policy, 99,6% in model-registry e 100% in agent-identity, prompt-store e repomesh-bridge, con una soglia minima di righe di vitest di 90 o superiore in ciascuno di questi sette pacchetti. |
| Controllo del tipo | Pulito e il pacchetto compilato supera il controllo del tipo in un progetto vuoto con `bundler` e `node16` come risolutore. |
| Docker | L'immagine serve l'API di governance. Il volume contiene il log degli eventi e i tre snapshot. |
| Controllo finale | Tutti i controlli principali sono superati (16/16 verificato). |

---

Compilato da [mcp-tool-shop](https://mcp-tool-shop.github.io/)
