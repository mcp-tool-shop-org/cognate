<p align="center">
  <a href="README.ja.md">日本語</a> | <a href="README.zh.md">中文</a> | <a href="README.es.md">Español</a> | <a href="README.fr.md">Français</a> | <a href="README.hi.md">हिन्दी</a> | <a href="README.it.md">Italiano</a> | <a href="README.md">English</a>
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

<p align="center"><strong>Governança estrutural para inteligência autônoma.</strong></p>

**Versão 1.1.2.** A versão 1.1 adiciona a seleção de plano antes que um agente aja, declarações de tipo npm agrupadas, suporte plugável para múltiplas réplicas `AsyncReplayStore`, modelos Compose TLS 1.2/1.3 reforçados e verificações SPDX/de governança aplicadas por CI. Não altera nada na API HTTP, no formato de solicitação assinada ou no formato de evento e atestado, portanto, um chamador 1.0.0 continua funcionando. As versões seguem o versionamento semântico: uma alteração que quebre qualquer um desses elementos vem com uma nova versão principal. Consulte [O que há de novo na 1.1](#o-que-há-de-novo-na-11).

Cognate é a camada de governança de IA construída sobre [Attestia](https://github.com/mcp-tool-shop-org/attestia). Attestia prova que algo aconteceu — um evento, uma transação, uma transição de estado — e vincula essa prova a uma cadeia. Cognate usa os mesmos primitivos de atestado para governar sistemas de IA: o que um modelo tinha permissão para fazer, o que ele realmente fez e quem o autorizou.

Cognate atesta a verdade da IA: linhagem do modelo, decisões de política, capacidades do agente e integridade do prompt e da saída. As mesmas provas de Merkle. O mesmo armazenamento de eventos somente de adição. Domínio diferente.

Attestia, Cognate e RepoMesh são três produtos. Attestia implementa o domínio financeiro (cofre pessoal, tesouraria da organização, registrum) com base nesses primitivos. RepoMesh é a rede de lançamento: eventos assinados, manifestos de nó e um relógio de confiança ancorado no XRPL, em seu próprio livro-razão RFC 6962. Não usa a árvore de Merkle do Attestia. Cognate chama o Attestia quando precisa de uma prova e RepoMesh quando precisa que um lançamento seja verificado. `@cognate/repomesh-bridge` é essa verificação.

---

## O que há de novo na 1.1

- **1.1.2: arquitetura modular `AsyncReplayStore`, TLS Compose reforçado e governança SPDX.** `@cognate/node` adiciona `AsyncReplayStore` e `verifySignedRequestAsync`, que são conectados por meio de `ServerContext.replayStore`, para que os clusters com várias réplicas possam realizar a eliminação de duplicatas de valores aleatórios com o Redis/PostgreSQL (com configuração padrão em `InMemoryReplayStore` em implementações de processo único), reforça a segurança de `Caddyfile` / `docker-compose.prod.yml` / `docker-compose.tls.yml` (TLS 1.2/1.3, rede `internal: true`, sistema de arquivos raiz somente leitura e pontos de montagem específicos para cada cliente) e documenta a rotação de chaves de criptografia KMS/Vault em `SECURITY.md`, além de adicionar cabeçalhos SPDX por arquivo, aplicados por meio de CI (`scripts/check-spdx.mjs`, `MAINTAINERS.md`, `GOVERNANCE.md` e `ROADMAP.md`).
- **1.1.1: Reforço da segurança do OpenSSF Scorecard e testes de `fast-check` fuzzing.** Adicionadas 5 suites de testes de fuzzing determinísticos para `fast-check` propriedades em `civility-kernel`, `model-registry`, `node`, `policy` e `prompt-store`, impedido o vazamento de informações da pilha em respostas HTTP, implementadas ações GitHub com SHA fixo em `permissions: {}` e rastreabilidade de construção SLSA do Sigstore, e adicionados os selos OpenSSF Scorecard + Melhores Práticas (`#17735`).
- **1.1.0: Seleção de plano, antes de o agente agir.** `@cognate/civility-kernel` (do npm, `@mcptoolshop/cognate/civility-kernel`) recebe os planos candidatos de um agente, elimina aqueles que violam uma restrição rígida, avalia os restantes com base nos pesos de preferência da política e retorna um de três resultados: `EXECUTE` (com o plano escolhido), `ASK_USER` ou `NO_VALID_PLAN`, com um registo do motivo. É a primeira de [duas etapas](#duas-etapas-escolher-um-plano-e-em-seguida-controlar-cada-evento): o núcleo escolhe o plano e `@cognate/policy` continua a controlar cada evento enquanto o plano é executado.
- **Decisões que podem ser registadas e comprovadas.** `computeDecisionDigests` cria um hash de uma decisão, no formato de um pré-registo de execução (`planSha256`, `decisionSha256`), e `attestDecision` adiciona `cognate.policy.decided` ao fluxo de políticas do utilizador, que `GET /events/:eventId` já comprova. O evento contém o resultado e as regras que cada plano rejeitado violou, nunca os passos do plano. Dado um `decisionId` e um `timestamp`, os mesmos dados de entrada produzem um registo idêntico em bytes.
- **Três correções foram implementadas no kernel durante a sua migração para o Cognate.** O seu cache de compilação baseava-se apenas na versão da política, pelo que duas políticas com a mesma versão, mas pesos diferentes, recebiam as mesmas regras (o cache foi removido). Agora, uma decisão pode ser reproduzida. E um plano com falha recebe uma pontuação de `null` em vez de menos infinito, o que significa que o registo de eventos sobrevive a uma operação de leitura e escrita em formato JSON.
- **Tipos que são resolvidos a partir do npm.** As declarações de tipo do pacote 1.0.0 referiam-se a pacotes do espaço de trabalho que não estavam no npm, portanto, um projeto TypeScript apresentava tipos não resolvidos em cada subcaminho. A versão 1.1.0 inclui essas declarações dentro do pacote, e o CI instala o pacote em um projeto vazio e verifica os tipos de uma importação de cada ponto de entrada.

A lista completa está em [CHANGELOG.md](CHANGELOG.md).

### O que foi incluído na 1.0.0

- **Registros de execução.** `@cognate/model-registry` pré-registra uma execução antes de iniciá-la e registra seu resultado no fluxo `cognate-<tenant>-runs`. Os identificadores de nomenclatura de conta são armazenados apenas como resumos SHA-256, e uma execução registra seu próprio custo, nunca o saldo de uma conta.
- **Avaliações.** Uma versão do modelo carrega qualquer número de avaliações (uma execução, sua replicação, um resultado agrupado), e uma transição cita aquelas em que se baseia. `requireEvaluationCitations` define quais transições devem citar. Uma versão aprovada pode ser rejeitada antes de ser implantada.
- **Escopo do locatário.** Cada rota em `@cognate/node` atua no locatário do chamador. Um registro que nomeia outro locatário é recusado, e o ID de outro locatário obtém a mesma resposta que um ID ausente. Um ID ausente agora é 404, não 400.
- **Solicitações assinadas (quebra a compatibilidade).** Cada gravação e cada `GET /events/:eventId` devem ser assinadas com a chave Ed25519 do chamador (`cognate-request-v1`), com uma janela de tempo e proteção contra repetição. O ator em cada rota é o assinante verificado. O registro de agentes e a aprovação de concessões exigem uma capacidade `delegate`, e uma chave raiz de locatário fornecida pelo operador inicializa o primeiro delegado de cada locatário. Consulte [Guia de autenticação e migração](#autenticação-e-guia-de-migração).
- **Os poderes da chave raiz, em palavras simples.** A documentação lista tudo o que a raiz do locatário ainda pode fazer após a inicialização e diz que uma raiz derivada de uma semente de teste nunca deve ser configurada em produção.
- **Conjunto de ferramentas de teste.** vitest 4.1.12 e vite 8.3.5; os avisos de alto e crítico na árvore de desenvolvimento são limpos na raiz, sem ignorar ou substituir.

---

## Missão

Acreditamos que, à medida que os sistemas de IA ganham autonomia, as estruturas que os governam devem ganhar rigor. Os contratos inteligentes são executados. Os modelos inferem. Mas ninguém *atesta* o que a IA tinha permissão para fazer, o que ela realmente fez e se um humano aprovou.

Cognate é a camada ausente: registro de modelo, aplicação de política, identidade de agente e auditoria determinística — unificados em modelos, organizações e cadeias.

### No que acreditamos

- **A verdade acima da velocidade.** Cada inferência de modelo é apenas de adição, reproduzível e conciliável. Se não puder ser comprovada, não aconteceu.
- **Humanos aprovam; máquinas verificam.** A IA aconselha, os modelos inferem, mas nada é implementado ou age sem autorização humana explícita. Nunca.
- **Governança estrutural, não governança política.** Não votamos sobre o que é válido. Definimos invariantes que se mantêm incondicionalmente — a identidade do modelo é explícita, a linhagem é ininterrupta, a versão da política é monotônica.
- **A intenção não é a execução.** Declarar o que um agente deve fazer e permitir que ele aja são atos separados com portões separados. A lacuna entre eles é onde a confiança reside.
- **Os modelos são testemunhas, não autoridades.** Attestia atesta. As cadeias resolvem. Mas a autoridade emana de regras estruturais, não dos pesos de nenhum modelo.

---

## Arquitetura

Cognate consome primitivas de Attestia e adiciona uma camada de domínio nativa de IA. As bibliotecas recebem o estado que você passa para elas. Algumas chamadas vão além: `transitionVersion` e `feedbackFromMcpResult` registram a hora atual, o `decide` e o `decideAsync` do kernel leem o relógio e criam um ID aleatório, a menos que você passe `decisionId` e `timestamp`, e `verifyRelease` lê o relógio e o RepoMesh do livro-razão, pela rede ou de um diretório local. Nada mais abre um socket, grava um arquivo ou lê o relógio.

| Pacote | Objetivo | Status |
|---------|---------|--------|
| @cognate/types | Tipos de domínio de governança de IA compartilhados (sem dependências) | Pronto |
| @cognate/policy | Mecanismo de avaliação de políticas semânticas | Pronto |
| @cognate/civility-kernel | Seleção de plano: filtrar planos candidatos por restrições rígidas, classificá-los por pesos de preferência e, em seguida, executar ou perguntar | Pronto (novo na versão 1.1.0) |
| @cognate/model-registry | Ciclo de vida do modelo, versionamento, avaliação | Pronto |
| @cognate/agent-identity | Identidade do agente, capacidades, permissões | Pronto |
| @cognate/prompt-store | Registro de prompts/saídas com eventos criptografados | Pronto |
| @cognate/repomesh-bridge | Verificação de lançamento RepoMesh (`verifyRelease`) antes de uma implementação | Pronto |
| @cognate/node | Servidor de API HTTP na porta 4000, com solicitações assinadas e escopo de locatário | Pronto |

`@mcptoolshop/cognate` no npm agrupa as bibliotecas, com suas declarações de tipo dentro. `@cognate/node` é executado na imagem Docker.

### Duas etapas: escolher um plano e, em seguida, controlar cada evento

Cognate governa um agente em dois pontos.

1. **Antes de agir, `@cognate/civility-kernel` escolhe entre os planos.** O agente propõe planos candidatos. Restrições rígidas removem aqueles que violam uma regra (uma mudança irreversível, um gasto acima de um limite). Os sobreviventes são classificados pelos pesos de preferência da política. O plano principal é executado, a menos que sua incerteza esteja acima do limite da política: então o agente pergunta. Se nenhum plano sobreviver, o agente pede à pessoa para relaxar uma restrição ou oferecer outra opção.
2. **Enquanto age, `@cognate/policy` controla cada evento.** Cada prompt, saída ou gasto é verificado em relação às regras do locatário (filtros de conteúdo, limites de taxa e gasto, capacidades) e, das regras que correspondem, a mais rigorosa vence.

Uma decisão pode ser registrada e transformada em hash. `attestDecision` anexa `cognate.policy.decided` ao fluxo de políticas do locatário, carregando resumos e o esboço da decisão, nunca os passos do plano. `computeDecisionDigests` fornece o `planSha256` e o `decisionSha256` que uma pré-inscrição de execução (`preRegisterRun`) solicita. Dado um `decisionId` e um `timestamp`, as mesmas entradas produzem um rastreamento idêntico em bytes.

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

As políticas são alteradas por meio do próprio ciclo do kernel, com um humano aprovando cada etapa: `proposePolicyUpdates` do feedback, depois `diffPolicy`, `lintPolicy` e `explainPolicy` antes que a alteração seja aplicada.

### Alinhamento regulatório

| Regulamentação | Cognate satisfaz |
|------------|-------------------|
| Artigo 12 da Lei de IA da UE | Registro de eventos apenas de adição durante todo o ciclo de vida do sistema |
| Artigo 14(5) da Lei de IA da UE | Identificação de pessoas físicas na verificação |
| NIST AI RMF | Funções de governança, mapeamento, medição e gerenciamento |
| ISO/IEC 42001 | Requisitos do sistema de gerenciamento de IA |

---

## Princípios

| Princípio | Implementação |
|-----------|---------------|
| Registros apenas de adição | Sem ATUALIZAÇÃO, sem EXCLUSÃO — apenas novas entradas |
| Falha segura | Discordância de política interrompe o sistema, nunca se corrige silenciosamente |
| Reprodução determinística | Os mesmos eventos produzem o mesmo estado, sempre |
| Portões de aprovação humana | Nenhum modelo é implementado, nenhuma política é alterada, nenhuma capacidade é concedida sem aprovação explícita |
| Prompts criptografados | Chave do locatário AES-256-GCM para privacidade; hash SHA-256 para integridade |
| Identidade estrutural | Explícita, imutável, única — para modelos, agentes e políticas |

---

## Guia rápido

### Use as bibliotecas do npm

```bash
npm install @mcptoolshop/cognate
```

Avalie uma política. O mecanismo não busca o estado nem lê o relógio. Você passa a política e o contexto. Salve isso como `quickstart.mjs` e execute `node quickstart.mjs`; ele imprime `deny`.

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

Cada biblioteca é um subcaminho do pacote: `@mcptoolshop/cognate/policy`, `/civility-kernel`, `/model-registry`, `/agent-identity`, `/prompt-store`, `/repomesh-bridge` e `/types`. Os exemplos abaixo usam os nomes do espaço de trabalho (`@cognate/policy` e assim por diante), que são o mesmo código.

### Execute o servidor HTTP deste repositório

`@cognate/node` não está no npm. Execute-o a partir de um clone (Node 22 ou mais recente, pnpm 10.28.2):

```bash
pnpm install
pnpm -r build
node scripts/make-tenant-root.mjs my-tenant
COGNATE_TENANT_ROOTS_PATH="$PWD/tenant-roots.json" node packages/node/dist/index.js
```

Em seguida, a partir de outro terminal, `curl http://127.0.0.1:4000/health` responde a `"status": "ok"`. `make-tenant-root.mjs` cria uma nova chave raiz aleatória para o cliente: `tenant-roots.json` contém a chave pública que o servidor lê, e `tenant-root.secret.json` contém a semente privada com a qual você assina o primeiro delegado do cliente. Ambos os nomes estão em `.gitignore`. Mantenha `tenant-root.secret.json` fora do repositório e de qualquer imagem: o servidor precisa apenas de `tenant-roots.json`. O script torna o arquivo secreto legível apenas pelo seu proprietário, onde a plataforma suporta isso (no Windows, mantenha-o em uma pasta que apenas você possa ler). A forma completa é `node scripts/make-tenant-root.mjs <tenantId> [outDir] [--force]`. O script se recusa a substituir um `tenant-roots.json` ou `tenant-root.secret.json` existente: ele não grava nada e sai com o código `exists`. Passe `--force` apenas para substituir ambos intencionalmente, porque a semente privada antiga não pode ser recuperada. O processo de assinatura de solicitações é abordado no [guia de migração](#autenticação-e-guia-de-migração).

### Desenvolver

```bash
pnpm install
pnpm verify        # build + test + typecheck
pnpm test:coverage # full coverage report
```

Registre uma versão do modelo e, em seguida, execute-a ao longo do ciclo de vida. Uma versão avança `registered → evaluated → approved → deployed` e pode ser `rejected` ou `retired`. `transitionVersion` move um instantâneo que o chamador possui. No servidor HTTP, `approved → deployed` chama `verifyRelease` no `repo` e `release` registrados quando a versão foi registrada. Uma versão que não passa não é implantada, nem uma solicitação que nomeia uma versão diferente. A recusa é registrada.

As avaliações são anexadas a uma versão, quantas você tiver: uma execução, sua replicação, um resultado agregado. **Registre uma avaliação e, em seguida, faça a transição, citando-a.** `recordEvaluation` (ou `attestEvaluation`, que também anexa `cognate.evaluation.recorded`) nunca move a própria versão, portanto, cada chamada é uma única anexação. O `evaluationIds` de uma transição nomeia as avaliações nas quais a decisão se baseia. Cada uma deve ser registrada nessa versão, e os IDs são vinculados ao hash da linhagem da transição. Uma versão aprovada ainda pode ser rejeitada antes de ser implantada. Se as transições devem citar é uma configuração, `requireEvaluationCitations`: `false` (o padrão), `"decisions"` (aprovar e rejeitar devem citar) ou `"all"`. O servidor HTTP lê isso de `COGNATE_REQUIRE_EVALUATION_CITATIONS` e se recusa a iniciar com qualquer outro valor.

Pré-registre uma execução antes que ela seja iniciada e registre seu resultado no fluxo `cognate-<tenant>-runs`. Os identificadores de nomeação de conta (`ggufRepoSha256`, `hostedRepoSha256`, `repoSha256`, `ggufSourceSha256`, `hfRepoSha256`, `githubOwnerSha256`, `emailSha256`, `homePathSha256`) são armazenados apenas como resumos hexadecimais de 64 caracteres em letras minúsculas SHA-256, e uma execução registra seu próprio `cost` (`unitsSpent`, `rate`, `basis`) em vez de saldos de conta.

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

A imagem executa `@cognate/node` e fornece a API de governança.

**O servidor precisa de um arquivo de raízes de clientes antes de iniciar.** No modo padrão `enforce`, ele se recusa a iniciar sem um, e nenhuma chave raiz é incluída na imagem. Crie um com `node scripts/make-tenant-root.mjs my-tenant` (veja [Guia de Início Rápido](#execute-o-servidor-http-deste-repositório)), ou escreva seu próprio JSON no formato `{ "version": 1, "roots": [{ "tenantId", "actorId", "publicKey", "kid" }] }`. O `docker-compose.yml` incluído define `COGNATE_TENANT_ROOTS_PATH` como `/run/cognate/tenant-roots.json` e mostra o ponto de montagem como uma linha de volume comentada. Descomente essa linha com o caminho do host do seu arquivo ou adicione um `docker-compose.override.yml` ao lado:

```yaml
services:
  cognate-node:
    volumes:
      - ./tenant-roots.json:/run/cognate/tenant-roots.json:ro
```

Sem o arquivo, o servidor imprime uma linha de erro JSON no formato de erro da API (`auth.missing-tenant-roots`, com uma dica) e sai com o código 1. Defina `COGNATE_DEBUG=1` para adicionar a pilha.

Uma vez que esteja em execução, `/health` retorna:

```json
{ "status": "ok", "service": "cognate", "mode": "api", "serverTime": "2026-10-24T12:00:00.000Z" }
```

```bash
docker compose up -d
curl http://localhost:4000/health
docker compose down
```

O volume `cognate-data` é montado em `/app/data`. O log de eventos é `/app/data/events.jsonl`. Os instantâneos são `/app/data/cognate/registry.json`, `/app/data/cognate/agents.json` e `/app/data/cognate/prompts.json`. `GET /events/:eventId` lê esse log e retorna o evento registrado com uma prova de inclusão do Attestia e a raiz. O chamador envia os mesmos cabeçalhos assinados `cognate-request-v1` como uma gravação. Um ID que não está no log deste cliente é um erro, e o corpo não tem prova. O texto de solicitação e saída não são incluídos no evento. A rota não chama RepoMesh. A composição do Attestia usa a mesma variável de log de eventos em seu próprio volume. Cada arquivo tem um escritor. A imagem RepoMesh não monta este log. `REPOMESH_FAIL_ON` tem como padrão `unverified`: apenas uma versão PASS é implantada. Defina-o como `fail` para permitir que uma versão UNVERIFIED seja implantada. A imagem não define uma URL de livro-razão. A imagem é criada pelo fluxo de trabalho de lançamento a partir de uma tag `v*`, após a publicação do pacote npm, e enviada para `ghcr.io/mcp-tool-shop-org/cognate` como `X.Y.Z`, `X.Y` e `sha-*`. `latest` move apenas em uma tag `v*`.

---

## Autenticação e Guia de Migração

### O que é imposto na versão 1.1.0 (inalterado desde a versão 1.0.0)

- **Assinatura de requisição Ed25519 (`cognate-request-v1`).** Por padrão (`signedRequests: "enforce"`), cada `POST` e `GET /events/:eventId` deve conter `X-Agent-Id`, `X-Timestamp`, `X-Nonce`, `X-Key-Id` e `X-Signature` na string de requisição canônica de 8 linhas (`cognate-request-v1\n<METHOD>\n<PATH>\n<BODY_SHA256>\n<X-Timestamp>\n<X-Nonce>\n<X-Agent-Id>\n<X-Key-Id>`). Os corpos `POST` devem ser JCS canônicos RFC 8785 UTF-8 (`400 auth.body-not-canonical`, caso contrário). `kid` é o hex decimal de 64 caracteres em letras minúsculas SHA-256 da chave pública bruta de 32 bytes Ed25519.
- **Proteção contra repetição ordenada e autenticação uniforme 401.** `X-Timestamp` deve estar dentro de ±300 s do tempo do servidor (`GET /health` expõe `serverTime`). O armazenamento de repetição na memória verifica `(agentId, nonce)` em modo somente leitura antes da verificação da assinatura, registra-o apenas após a verificação da assinatura e o mantém durante todo o período de validade de 600 s. Cada falha de autenticação pré-assinatura retorna um `401` idêntico com `code: "auth.unauthenticated"`.
- **Vinculação do agente (`403 auth.actor-mismatch`).** O agente em cada rota (`transition.actorId`, `evaluation.evaluator`, `grant.requestedBy`, `grant.capability.grantedBy`, `approverId`, `agent.owner`, `prompt.agentId`, `model.owner`, `context.actorId`, `context.agentId` e `context.agentCapabilities`) é vinculado ao assinante verificado antes de RepoMesh ou de qualquer evento ser adicionado.
- **Proteções contra escalada de privilégios e inicialização da chave raiz.** O registro do agente (`POST /identity/agents`) e a aprovação da concessão (`POST /identity/grants/:id/approve`) exigem uma capacidade `delegate` ativa. A autoaprovação é recusada (`403 auth.self-approval-forbidden`). As `agent.capabilities` pré-populadas são recusadas, exceto quando a chave pública raiz fornecida pelo operador do locatário (`tenantRootsPath` ou `COGNATE_TENANT_ROOTS_PATH`) inicializa a primeira `delegate` do locatário. A raiz cria ou aprova uma `delegate` diretamente apenas na inicialização, enquanto o locatário não tem nenhuma `delegate` ativa; por design, a raiz do locatário mantém seus poderes de recuperação após a inicialização (ela rotaciona a chave de um principal humano ou agente, revoga qualquer principal e aprova concessões não delegadas, e a recuperação de uma raiz comprometida significa substituí-la na configuração revisada e ressinar os agentes delegados do locatário). A rotação de uma chave transfere a autoridade desse principal para quem possuir a nova chave, e a raiz escolhe a nova chave. Portanto, após a raiz rotacionar a chave de um delegado humano, a raiz detém a autoridade desse delegado, incluindo a criação de novos delegados (registro de agentes e aprovação de `delegate` concessões). E se a raiz revogar todas as `delegate` ativas, o locatário novamente não terá nenhuma `delegate` ativa, para que a raiz possa novamente criar uma diretamente. Uma raiz derivada de uma semente de teste nunca deve ser configurada em produção. O servidor recusa as próprias chaves raiz de teste do repositório na inicialização (`auth.test-only-root-key-forbidden`), a menos que um conjunto de teste defina `allowTestOnlyRoots: true`, mas não pode reconhecer uma raiz derivada de qualquer outra semente conhecida fora da implantação. Nenhuma chave raiz do locatário é enviada no repositório ou na imagem Docker, e o servidor se recusa a iniciar no modo `enforce` sem as raízes fornecidas pelo operador (`auth.missing-tenant-roots`). Um principal de agente (`principal: "agent"`) não pode registrar um principal humano (`principal: "human"`) ou conceder `delegate`, e um `owner` não pode rotacionar a chave de um principal humano. A rotação de chave (`POST /identity/agents/:id/key`) e a revogação (`POST /identity/agents/:id/revoke`) invalidam imediatamente as antigas `kid`.

### Ainda não, e limites atuais

- **O adaptador de armazenamento de reprodução compartilhado é fornecido pelo operador.** O armazenamento de reprodução padrão `(agentId, nonce)` (`InMemoryReplayStore`) é armazenado na memória por `@cognate/node` processo; em implementações com várias réplicas, deve-se injetar um `AsyncReplayStore` compartilhado (por exemplo, Redis/PostgreSQL) por meio de `ServerContext.replayStore` (veja [SECURITY.md](SECURITY.md)).
- **Aprovações independentes, fluxo de identidade e verificação offline estão planejados para uma versão posterior.** Atualmente, qualquer ação que exija aprovação deve ser assinada diretamente pelo responsável pela autorização. As aprovações independentes `cognate-approval-v1` (que permitem que um agente envie uma transição com uma assinatura humana separada), o consumo durável `approvalId`, o fluxo de eventos autenticado `cognate-<tenant>-identity`, os campos de evento `submittedBy` / `authorizedBy`, o verificador offline independente e a ancoragem da chave raiz RepoMesh não estão presentes na versão 1.1.x.
- **Os IDs são globais em todos os locatários.** Registrar um ID que outro locatário já possui é recusado como um duplicado.

### Migrando agentes existentes para chaves Ed25519

#### 1. Gere um par de chaves Ed25519

Use `generateEd25519KeyPair()` de `@cognate/node` (neste repositório; `@cognate/node` não está no npm):

```ts
import { generateEd25519KeyPair, createSignedClient } from "@cognate/node";

const keyPair = generateEd25519KeyPair();
// keyPair.publicKey (43-char base64url raw 32-byte key), keyPair.kid (64-char sha256 hex), keyPair.seedHex
```

#### 2. Configure as chaves públicas raiz do locatário do operador e inicialize o primeiro delegado do locatário

Forneça um arquivo de chave raiz JSON por meio de `COGNATE_TENANT_ROOTS_PATH` (ou `ServerContext.tenantRootsPath` / `ServerContext.tenantRoots`) e assine `POST /identity/agents` com essa chave raiz do locatário enquanto o locatário não tiver nenhum `delegate` ativo (ou inicialize o agente com `publicKey` e `kid` em `agents.json` antes da inicialização). As chaves de teste somente em `packages/node/tests/fixtures/` são rejeitadas na inicialização, a menos que `allowTestOnlyRoots: true` seja definido explicitamente.

#### 3. Assine as solicitações com `createSignedClient` ou `signHttpRequest`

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

`createSignedClient` normaliza os corpos JSON com RFC 8785 JCS, assina cada solicitação e sincroniza automaticamente o deslocamento do relógio de `GET /health`'s `serverTime` e tenta novamente uma vez se um relógio desalinhado causar um `401`.

#### 4. Janela de migração opcional (`signedRequests: "log"`)

Para aceitar temporariamente solicitações não assinadas `/identity/*` enquanto os chamadores migram, defina `COGNATE_SIGNED_REQUESTS=log` e `COGNATE_SIGNED_REQUESTS_LOG_UNTIL=<RFC3339 UTC timestamp <= 14 days ahead>`. Os eventos registrados a partir de solicitações não assinadas no modo `log` carregam `unsigned: true`.

---

## Modelo de ameaças

Cognate assume o seguinte modelo de ameaças:

1. **Ponto de extremidade de inferência comprometido.** Um atacante obtém acesso à API do modelo. Mitigação: todos os prompts e resultados são registados com cargas úteis criptografadas e hashes de integridade SHA-256. A repetição é determinística.
2. **Agente malicioso ou identidade de chamador falsificada.** Mitigação: cada operação de escrita e leitura HTTP `/events/:eventId` é autenticada com uma assinatura Ed25519 (`cognate-request-v1`), verificação de carimbo de data/hora de ±300 segundos e armazenamento de valores únicos de repetição de 600 segundos (`InMemoryReplayStore` por padrão ou um módulo `AsyncReplayStore` através de `ServerContext.replayStore` para implementações com várias réplicas); as capacidades são limitadas no tempo, limitadas no âmbito e revogáveis (`POST /identity/agents/:id/revoke`, `POST /identity/agents/:id/key`), e cada rota associa os campos do ator do corpo à entidade que assinou e que foi verificada (`403 auth.actor-mismatch`). Limitação: aprovações multipartidárias separadas (`cognate-approval-v1`) e a verificação de assinaturas de fluxo de eventos offline não estão incluídas na versão 1.1.x.
3. **Manipulação do modelo na cadeia de fornecimento.** Os pesos ou configurações são alterados após a avaliação. Mitigação: o registo do modelo calcula os hashes dos pesos, da configuração e do manifesto no momento do registo, e `ModelVersion.repo` é armazenado como `sha256:<hex>`. Qualquer desvio invalida a versão.
4. **Contorno de política através da injeção de prompts.** Um prompt malicioso tenta contornar as regras de conteúdo. Mitigação: a avaliação da política é determinística, com versões e é executada antes da inferência. Nenhum prompt é executado sem que a verificação da política seja aprovada.
5. **Abuso de registos de auditoria por parte de utilizadores internos.** Um operador com privilégios manipula os registos. Mitigação: o armazenamento de eventos é apenas de adição e é suportado por provas de árvore de Merkle da Attestia. A manipulação quebra o hash da cadeia.
6. **Acesso entre inquilinos no servidor HTTP.** Um agente de um inquilino acede aos registos de outro inquilino. Mitigação: cada rota atua no âmbito da entidade que assinou e que foi autenticada. Um registo que referencia outro inquilino é rejeitado, e o ID de outro inquilino é indicado como inexistente.
7. **Uma chave raiz de inquilino mal utilizada ou mal configurada.** A chave raiz inicializa um inquilino e mantém os poderes de recuperação posteriormente. Mitigação: nenhuma chave raiz é incluída no repositório ou na imagem, o servidor recusa iniciar no modo `enforce` sem as chaves raiz fornecidas pelo operador e recusa as próprias chaves raiz de teste do repositório. Limitação: os poderes da raiz são amplos por design (ver acima), pelo que o operador deve guardar a chave raiz com o mesmo cuidado que o próprio inquilino, e a recuperação de uma raiz comprometida implica substituí-la na configuração revista.

Sem telemetria ou análise. Uma implantação no servidor HTTP pergunta RepoMesh se a versão especificada é válida. A saúde e as outras rotas permanecem neste processo. Os relatórios de segurança são enviados para [SECURITY.md](SECURITY.md).

---

## Status

Versão 1.1.2, em construção em ambiente público. Todos os pacotes são implementados, testados e estão sendo construídos. Instale o pacote com `npm install @mcptoolshop/cognate`. Os nomes `@cognate/*` permanecem neste repositório.

| Portão | Status |
|------|--------|
| Construção | Aprovado |
| Testes | 506 aprovados (civility-kernel 166, node 163, model-registry 61, policy 50, agent-identity 29, prompt-store 26, repomesh-bridge 9, cognate 2) |
| Cobertura | Linhas: 91,9% em civility-kernel, 94,6% em node, 97,8% em policy, 99,6% em model-registry e 100% em agent-identity, prompt-store e repomesh-bridge, com um limite mínimo de linhas do vitest de 90 ou superior em cada um desses sete pacotes. |
| Verificação de tipo | Limpo, e o pacote compactado passa na verificação de tipo em um projeto vazio usando `bundler` e `node16` para resolução. |
| Docker | A imagem serve a API de governança. O volume contém o log de eventos e os três snapshots. |
| Verificação de envio | Todos os portões obrigatórios são aprovados (16/16 verificado). |

---

Construído por [mcp-tool-shop](https://mcp-tool-shop.github.io/).
