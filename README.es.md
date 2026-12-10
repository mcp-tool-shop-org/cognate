<p align="center">
  <a href="README.ja.md">日本語</a> | <a href="README.zh.md">中文</a> | <a href="README.md">English</a> | <a href="README.fr.md">Français</a> | <a href="README.hi.md">हिन्दी</a> | <a href="README.it.md">Italiano</a> | <a href="README.pt-BR.md">Português (BR)</a>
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

<p align="center"><strong>Gobernanza estructural para la inteligencia autónoma.</strong></p>

**Versión 1.1.2.** La versión 1.1 agrega la selección de planes antes de que un agente actúe, declaraciones de tipo npm empaquetadas, soporte `AsyncReplayStore` multi-réplica conectable, plantillas de Compose TLS 1.2/1.3 reforzadas y comprobaciones de SPDX/gobernanza aplicadas por CI. No cambia nada en la API HTTP, el formato de solicitud firmada o el formato de evento y atestación, por lo que un cliente 1.0.0 seguirá funcionando. Las versiones siguen la versión semántica: un cambio que rompa cualquiera de estos elementos vendrá con una nueva versión principal. Consulte [Qué hay de nuevo en 1.1](#qué-hay-de-nuevo-en-11).

Cognate es la capa de gobernanza de IA construida sobre [Attestia](https://github.com/mcp-tool-shop-org/attestia). Attestia demuestra que algo sucedió: un evento, una transacción, una transición de estado, y vincula esa prueba a una cadena. Cognate utiliza los mismos primitivos de atestación para gobernar los sistemas de IA: qué se le permitió hacer a un modelo, qué hizo realmente y quién lo autorizó.

Cognate atestigua la verdad de la IA: linaje del modelo, decisiones de política, capacidades del agente e integridad de las indicaciones y los resultados. Las mismas pruebas de Merkle. El mismo almacén de eventos de solo anexión. Un dominio diferente.

Attestia, Cognate y RepoMesh son tres productos. Attestia implementa el dominio financiero (bóveda personal, tesorería de la organización, registro) sobre esos primitivos. RepoMesh es la red de lanzamiento: eventos firmados, manifiestos de nodos y un reloj de confianza anclado en XRPL, en su propio libro mayor RFC 6962. No utiliza el árbol de Merkle de Attestia. Cognate llama a Attestia cuando necesita una prueba, y a RepoMesh cuando necesita que se verifique un lanzamiento. `@cognate/repomesh-bridge` es esa verificación.

---

## Qué hay de nuevo en 1.1

- **1.1.2: `AsyncReplayStore` modular, TLS Compose reforzado y gobernanza SPDX.** `@cognate/node` añade `AsyncReplayStore` y `verifySignedRequestAsync`, que se conectan a través de `ServerContext.replayStore`, para que los clústeres con múltiples réplicas puedan realizar la deduplicación de valores aleatorios con Redis/PostgreSQL (por defecto, `InMemoryReplayStore` en implementaciones de un solo proceso), refuerza `Caddyfile` / `docker-compose.prod.yml` / `docker-compose.tls.yml` (TLS 1.2/1.3, red `internal: true`, sistema de archivos raíz de solo lectura y puntos de montaje de inquilinos), documenta la rotación de DEK de KMS/Vault en `SECURITY.md` y añade encabezados SPDX por archivo aplicados mediante CI (`scripts/check-spdx.mjs`, `MAINTAINERS.md`, `GOVERNANCE.md` y `ROADMAP.md`).
- **1.1.1: Refuerzo de OpenSSF Scorecard y pruebas de `fast-check`.** Se añadieron 5 conjuntos de pruebas de propiedades `fast-check` deterministas en `civility-kernel`, `model-registry`, `node`, `policy` y `prompt-store`, se evitó la filtración de rastros de pila en las respuestas HTTP, se anclaron las acciones de GitHub con SHA mediante `permissions: {}` y el origen de compilación SLSA de Sigstore, y se añadieron insignias de OpenSSF Scorecard + Mejores prácticas (`#17735`).
- **1.1.0: Selección de plan, antes de que actúe un agente.** `@cognate/civility-kernel` (de npm, `@mcptoolshop/cognate/civility-kernel`) toma los planes candidatos de un agente, elimina los que incumplen una restricción estricta, califica el resto según los pesos de preferencia de la política y devuelve uno de tres resultados: `EXECUTE` (con el plan elegido), `ASK_USER` o `NO_VALID_PLAN`, con un registro del motivo. Es el primero de [dos pasos](#dos-etapas-elegir-un-plan-y-luego-controlar-cada-evento): el núcleo elige el plan y `@cognate/policy` sigue controlando cada evento mientras se ejecuta el plan.
- **Decisiones que se pueden registrar y verificar.** `computeDecisionDigests` calcula el hash de una decisión en el formato que adopta un preregistro de ejecución (`planSha256`, `decisionSha256`), y `attestDecision` añade `cognate.policy.decided` al flujo de políticas del inquilino, lo cual `GET /events/:eventId` ya verifica. El evento contiene el resultado y las reglas que incumplió cada plan rechazado, pero no los pasos del plan. Dados un `decisionId` y un `timestamp`, las mismas entradas producen un registro idéntico en bytes.
- **Tres correcciones realizadas en el núcleo al pasar a Cognate.** Su caché de compilación se basaba únicamente en la versión de la política, por lo que dos políticas con una versión, pero con pesos diferentes, obtenían las mismas reglas (la caché ha desaparecido). Ahora se puede reproducir una decisión. Y un plan fallido obtiene una puntuación de `null` en lugar de menos infinito, por lo que un registro sobrevive a un ciclo de ida y vuelta de JSON.
- **Tipos que se resuelven desde npm.** Las declaraciones de tipo del paquete 1.0.0 apuntaban a paquetes de espacio de trabajo que no están en npm, por lo que un proyecto TypeScript obtenía tipos no resueltos en cada subruta. La versión 1.1.0 incluye esas declaraciones dentro del paquete, y el CI instala el paquete en un proyecto vacío y realiza una comprobación de tipos mediante una importación desde cada entrada.

La lista completa está en [CHANGELOG.md](CHANGELOG.md).

### Qué se incluyó en 1.0.0

- **Registros de ejecución.** `@cognate/model-registry` pre-registra una ejecución antes de lanzarla y registra su resultado en el flujo `cognate-<tenant>-runs`. Los identificadores de nomenclatura de cuentas se almacenan solo como resúmenes SHA-256, y una ejecución registra su propio costo, nunca el saldo de una cuenta.
- **Evaluaciones.** Una versión del modelo contiene cualquier número de evaluaciones (una ejecución, su replicación, un resultado agrupado), y una transición cita las evaluaciones en las que se basa. `requireEvaluationCitations` establece qué transiciones deben citar. Una versión aprobada se puede rechazar antes de su implementación.
- **Ámbito del inquilino.** Cada ruta en `@cognate/node` actúa en el inquilino del llamante. Se rechaza un registro que nombra a otro inquilino, y la identificación de otro inquilino obtiene la misma respuesta que una identificación faltante. Una identificación faltante ahora es 404, no 400.
- **Solicitudes firmadas (cambio importante).** Cada escritura y cada `GET /events/:eventId` deben estar firmadas con la clave Ed25519 del llamante (`cognate-request-v1`), con una ventana de tiempo y protección contra reproducción. El actor en cada ruta es el firmante verificado. El registro de agentes y la aprobación de subvenciones requieren una capacidad `delegate`, y una clave raíz de inquilino suministrada por el operador inicia el primer delegado de cada inquilino. Consulte [Guía de autenticación y migración](#guía-de-autenticación-y-migración).
- **Los poderes de la clave raíz, en palabras sencillas.** La documentación enumera todo lo que la raíz del inquilino aún puede hacer después del inicio, y dice que una raíz derivada de una semilla de prueba nunca debe configurarse en producción.
- **Herramienta de prueba.** vitest 4.1.12 y vite 8.3.5; se eliminan los avisos de alta y crítica en el árbol de desarrollo en la raíz, sin ignorar ni anular.

---

## Misión

Creemos que a medida que los sistemas de IA adquieren autonomía, las estructuras que los gobiernan deben adquirir rigor. Los contratos inteligentes se ejecutan. Los modelos infieren. Pero nadie *atestigua* lo que se le permitió hacer a la IA, lo que realmente hizo y si un humano lo aprobó.

Cognate es la capa que falta: registro de modelos, aplicación de políticas, identidad de agentes y auditoría determinista, todo unificado en modelos, organizaciones y cadenas.

### Nuestros principios

- **La verdad por encima de la velocidad.** Cada inferencia de modelo es de solo agregado, reproducible y conciliable. Si no se puede probar, no sucedió.
- **Los humanos aprueban; las máquinas verifican.** La IA aconseja, los modelos infieren, pero nada se implementa ni actúa sin la autorización explícita de un humano. Nunca.
- **Gobernanza estructural, no gobernanza política.** No votamos sobre lo que es válido. Definimos invariantes que se cumplen incondicionalmente: la identidad del modelo es explícita, la línea de descendencia es ininterrumpida, la versión de la política es monótona.
- **La intención no es la ejecución.** Declarar lo que un agente debe hacer y permitirle actuar son actos separados con puertas de enlace separadas. La brecha entre ellos es donde reside la confianza.
- **Los modelos son testigos, no autoridades.** Attestia da testimonio. Las cadenas resuelven. Pero la autoridad emana de las reglas estructurales, no de los pesos de ningún modelo.

---

## Arquitectura

Cognate consume los primitivos de Attestia y agrega una capa de dominio nativa de IA. Las bibliotecas toman el estado que les pasas. Algunas llamadas se extienden más allá de él: `transitionVersion` y `feedbackFromMcpResult` marcan la hora actual, el `decide` y el `decideAsync` del kernel leen el reloj y crean un ID aleatorio a menos que pases tanto `decisionId` como `timestamp`, y `verifyRelease` lee el reloj y el RepoMesh del libro mayor, a través de la red o desde un directorio local. Nada más abre un socket, escribe un archivo o lee el reloj.

| Paquete | Propósito | Estado |
|---------|---------|--------|
| @cognate/types | Tipos de dominio de gobernanza de IA compartidos (cero dependencias) | Listo |
| @cognate/policy | Motor de evaluación de políticas semánticas | Listo |
| @cognate/civility-kernel | Selección de planes: filtrar los planes candidatos por restricciones estrictas, calificarlos por pesos de preferencia y luego ejecutar o preguntar | Listo (nuevo en la versión 1.1.0) |
| @cognate/model-registry | Ciclo de vida del modelo, control de versiones, evaluación | Listo |
| @cognate/agent-identity | Identidad del agente, capacidades, permisos | Listo |
| @cognate/prompt-store | Registro de indicaciones/salidas con eventos cifrados | Listo |
| @cognate/repomesh-bridge | Verificación de la versión RepoMesh (`verifyRelease`) antes de una implementación | Listo |
| @cognate/node | Servidor de API HTTP en el puerto 4000, con solicitudes firmadas y alcance de inquilino | Listo |

`@mcptoolshop/cognate` en npm agrupa las bibliotecas, con sus declaraciones de tipo en su interior. `@cognate/node` se ejecuta en la imagen de Docker.

### Dos etapas: elegir un plan y luego controlar cada evento

Cognate gobierna a un agente en dos puntos.

1. **Antes de que actúe, `@cognate/civility-kernel` elige entre los planes.** El agente propone planes candidatos. Las restricciones estrictas eliminan los que infringen una regla (un cambio irreversible, un gasto que supera un límite). Los que sobreviven se califican según los pesos de preferencia de la política. El plan superior se ejecuta, a menos que su incertidumbre supere el umbral de la política: entonces el agente pregunta. Si ningún plan sobrevive, el agente le pide a la persona que relaje una restricción u ofrezca otra opción.
2. **Mientras actúa, `@cognate/policy` controla cada evento.** Cada indicación, salida o gasto se verifica con las reglas del inquilino (filtros de contenido, límites de frecuencia y gasto, capacidades), y de las reglas que coinciden, la más estricta gana.

Se puede registrar y generar un hash de una decisión. `attestDecision` agrega `cognate.policy.decided` al flujo de políticas del inquilino,
llevando los resúmenes y el esquema de la decisión, nunca los pasos del plan. `computeDecisionDigests` proporciona el `planSha256` y
`decisionSha256` que una preinscripción de ejecución (`preRegisterRun`) solicita. Dados un `decisionId` y un `timestamp`, las mismas
entradas producen un rastreo idéntico en bytes.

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

Los cambios en las políticas se realizan a través del propio ciclo del kernel, con un humano que aprueba cada paso: `proposePolicyUpdates` a partir de
la retroalimentación, luego `diffPolicy`, `lintPolicy` y `explainPolicy` antes de que se aplique el cambio.

### Alineación regulatoria

| Regulación | Cognate cumple con |
|------------|-------------------|
| Artículo 12 de la Ley de IA de la UE | Registro de eventos de solo agregado durante toda la vida útil del sistema |
| Artículo 14(5) de la Ley de IA de la UE | Identificación de personas físicas en la verificación |
| NIST AI RMF | Funciones de gobernanza, mapeo, medición y gestión |
| ISO/IEC 42001 | Requisitos del sistema de gestión de la IA |

---

## Principios

| Principio | Implementación |
|-----------|---------------|
| Registros de solo agregado | Sin ACTUALIZAR, sin ELIMINAR, solo nuevas entradas |
| Falla de forma segura | El desacuerdo de la política detiene el sistema, nunca se corrige en silencio |
| Reproducción determinista | Los mismos eventos producen el mismo estado, siempre |
| Puertas de aprobación humana | Ningún modelo se implementa, ningún cambio de política, ningún permiso de capacidad sin aprobación explícita |
| Indicaciones cifradas | AES-256-GCM con clave de inquilino para la privacidad; SHA-256 hash para la integridad |
| Identidad estructural | Explícita, inmutable, única: para modelos, agentes y políticas |

---

## Guía de inicio rápido

### Utilice las bibliotecas de npm

```bash
npm install @mcptoolshop/cognate
```

Evalúe una política. El motor no recupera el estado ni lee el reloj. Pasa la política y el contexto. Guarde esto como `quickstart.mjs` y ejecute `node quickstart.mjs`; imprime `deny`.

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

Cada biblioteca es una subruta del paquete: `@mcptoolshop/cognate/policy`, `/civility-kernel`, `/model-registry`, `/agent-identity`, `/prompt-store`, `/repomesh-bridge` y `/types`. Los ejemplos siguientes utilizan los nombres de espacio de trabajo (`@cognate/policy` y así sucesivamente), que son el mismo código.

### Ejecute el servidor HTTP desde este repositorio

`@cognate/node` no está en npm. Ejecútelo desde un clon (Node 22 o posterior, pnpm 10.28.2):

```bash
pnpm install
pnpm -r build
node scripts/make-tenant-root.mjs my-tenant
COGNATE_TENANT_ROOTS_PATH="$PWD/tenant-roots.json" node packages/node/dist/index.js
```

Luego, desde otra terminal, `curl http://127.0.0.1:4000/health` responde a `"status": "ok"`. `make-tenant-root.mjs` crea una nueva clave raíz aleatoria para el cliente: `tenant-roots.json` contiene la clave pública que lee el servidor, y `tenant-root.secret.json` contiene la semilla privada con la que se firma el primer delegado del cliente. Ambos nombres están en `.gitignore`. Mantenga `tenant-root.secret.json` fuera del repositorio y de cualquier imagen: el servidor solo necesita `tenant-roots.json`. El script hace que el archivo secreto sea legible solo por su propietario, donde la plataforma lo admita (en Windows, guárdelo en una carpeta a la que solo usted pueda acceder). La forma completa es `node scripts/make-tenant-root.mjs <tenantId> [outDir] [--force]`. El script se niega a reemplazar un `tenant-roots.json` o `tenant-root.secret.json` existente: no escribe nada y sale con el código `exists`. Pase `--force` solo para reemplazar ambos a propósito, porque la semilla privada antigua no se puede recuperar. La firma de las solicitudes se trata en la [guía de migración](#guía-de-autenticación-y-migración).

### Desarrollar

```bash
pnpm install
pnpm verify        # build + test + typecheck
pnpm test:coverage # full coverage report
```

Registre una versión del modelo y, a continuación, ejecútela a lo largo de su ciclo de vida. Una versión avanza `registered → evaluated → approved → deployed` y puede ser `rejected` o `retired`. `transitionVersion` mueve una instantánea que posee el llamador. En el servidor HTTP, `approved → deployed` llama a `verifyRelease` en el `repo` y `release` registrados cuando se registró la versión. Una versión que no pasa no se implementa, y tampoco se implementa una solicitud que especifique una versión diferente. El rechazo se registra.

Las evaluaciones se adjuntan a una versión, tantas como tenga: una ejecución, su replicación, un resultado agrupado. **Registre una evaluación y, a continuación, realice la transición citándola.** `recordEvaluation` (o `attestEvaluation`, que también agrega `cognate.evaluation.recorded`) nunca mueve la versión en sí, por lo que cada llamada es una adición. El `evaluationIds` de una transición especifica las evaluaciones en las que se basa la decisión. Cada una debe registrarse en esa versión, y los ID se vinculan al hash de la línea de tiempo de la transición. Una versión aprobada aún puede rechazarse antes de su implementación. Si las transiciones deben citar es una configuración, `requireEvaluationCitations`: `false` (el valor predeterminado), `"decisions"` (la aprobación y el rechazo deben citar) o `"all"`. El servidor HTTP lo lee de `COGNATE_REQUIRE_EVALUATION_CITATIONS` y se niega a iniciarse con cualquier otro valor.

Pre-registre una ejecución antes de que se inicie y registre su resultado en el flujo `cognate-<tenant>-runs`. Los identificadores de nombres de cuenta (`ggufRepoSha256`, `hostedRepoSha256`, `repoSha256`, `ggufSourceSha256`, `hfRepoSha256`, `githubOwnerSha256`, `emailSha256`, `homePathSha256`) se almacenan solo como resúmenes hexadecimales en minúsculas de 64 caracteres SHA-256, y una ejecución registra su propio `cost` (`unitsSpent`, `rate`, `basis`) en lugar de los saldos de la cuenta.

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

La imagen ejecuta `@cognate/node` y proporciona la API de gobernanza.

**El servidor necesita un archivo de raíces de clientes antes de iniciarse.** En el modo `enforce` predeterminado, se niega a iniciarse sin él, y no se incluye ninguna clave raíz en la imagen. Cree uno con `node scripts/make-tenant-root.mjs my-tenant` (consulte [Guía de inicio rápido](#ejecute-el-servidor-http-desde-este-repositorio)), o escriba su propio JSON del formato `{ "version": 1, "roots": [{ "tenantId", "actorId", "publicKey", "kid" }] }`. El `docker-compose.yml` incluido establece `COGNATE_TENANT_ROOTS_PATH` en `/run/cognate/tenant-roots.json` y muestra el montaje como una línea de volumen comentada. Descomente esa línea con la ruta del host de su archivo, o agregue un `docker-compose.override.yml` junto a ella:

```yaml
services:
  cognate-node:
    volumes:
      - ./tenant-roots.json:/run/cognate/tenant-roots.json:ro
```

Sin el archivo, el servidor imprime una línea de error JSON en el formato de error de la API (`auth.missing-tenant-roots`, con una pista) y sale con el código 1. Establezca `COGNATE_DEBUG=1` para agregar la pila.

Una vez que se está ejecutando, `/health` devuelve:

```json
{ "status": "ok", "service": "cognate", "mode": "api", "serverTime": "2026-10-24T12:00:00.000Z" }
```

```bash
docker compose up -d
curl http://localhost:4000/health
docker compose down
```

El volumen `cognate-data` se monta en `/app/data`. El registro de eventos es `/app/data/events.jsonl`. Las instantáneas son `/app/data/cognate/registry.json`, `/app/data/cognate/agents.json` y `/app/data/cognate/prompts.json`. `GET /events/:eventId` lee ese registro y devuelve el evento registrado con una prueba de inclusión de Attestia y la raíz. El llamador envía los mismos encabezados firmados `cognate-request-v1` que una escritura. Un ID que no está en el registro de este cliente es un error, y el cuerpo no tiene ninguna prueba. El texto de la solicitud y la salida permanecen fuera del evento. La ruta no llama a RepoMesh. La composición de Attestia utiliza la misma variable de registro de eventos en su propio volumen. Cada archivo tiene un escritor. La imagen de RepoMesh no monta este registro. `REPOMESH_FAIL_ON` tiene como valor predeterminado `unverified`: solo una versión PASS se implementa. Establézcalo en `fail` para permitir que se implemente una versión NO VERIFICADA. La imagen no establece una URL de libro mayor. La imagen se crea mediante el flujo de trabajo de lanzamiento a partir de una etiqueta `v*`, después de que se publica el paquete npm y se envía a `ghcr.io/mcp-tool-shop-org/cognate` como `X.Y.Z`, `X.Y` y `sha-*`. `latest` solo se mueve en una etiqueta `v*`.

---

## Guía de autenticación y migración

### Qué se aplica en 1.1.0 (sin cambios desde 1.0.0)

- **Firma de solicitud Ed25519 (`cognate-request-v1`).** De forma predeterminada (`signedRequests: "enforce"`), cada `POST` y `GET /events/:eventId` debe incluir `X-Agent-Id`, `X-Timestamp`, `X-Nonce`, `X-Key-Id` y `X-Signature` en la cadena de solicitud canónica de 8 líneas (`cognate-request-v1\n<METHOD>\n<PATH>\n<BODY_SHA256>\n<X-Timestamp>\n<X-Nonce>\n<X-Agent-Id>\n<X-Key-Id>`). Los cuerpos `POST` deben ser JCS canónicos RFC 8785 UTF-8 (`400 auth.body-not-canonical`, de lo contrario). `kid` es el hexadecimal en minúsculas de 64 caracteres SHA-256 de la clave pública de 32 bytes Ed25519 sin procesar.
- **Protección contra repetición ordenada y autenticación uniforme 401.** `X-Timestamp` debe estar dentro de ±300 s del tiempo del servidor (`GET /health` expone `serverTime`). El almacén de repetición en memoria comprueba `(agentId, nonce)` en modo de solo lectura antes de la verificación de la firma, lo registra solo después de que la firma se verifica y lo conserva durante todo el período de validez de 600 s. Cada fallo de autenticación previo a la firma devuelve un `401` idéntico con `code: "auth.unauthenticated"`.
- **Vinculación del agente (`403 auth.actor-mismatch`).** El agente en cada ruta (`transition.actorId`, `evaluation.evaluator`, `grant.requestedBy`, `grant.capability.grantedBy`, `approverId`, `agent.owner`, `prompt.agentId`, `model.owner`, `context.actorId`, `context.agentId` y `context.agentCapabilities`) está vinculado al firmante verificado antes de RepoMesh o cualquier evento adjunto.
- **Protecciones contra la escalada de privilegios y el arranque de la clave raíz.** El registro del agente (`POST /identity/agents`) y la aprobación de la concesión (`POST /identity/grants/:id/approve`) requieren una capacidad `delegate` activa. Se rechaza la autoaprobación (`403 auth.self-approval-forbidden`). Se rechazan los `agent.capabilities` preconfigurados, excepto cuando la clave pública raíz proporcionada por el operador del arrendatario (`tenantRootsPath` o `COGNATE_TENANT_ROOTS_PATH`) inicia el primer `delegate` del arrendatario. La raíz crea o aprueba un `delegate` directamente solo durante el arranque, mientras que el arrendatario no tiene ninguna `delegate` activa; por diseño, la raíz del arrendatario conserva sus capacidades de recuperación después del arranque (rota la clave de un principal humano o de agente, revoca cualquier principal, aprueba las concesiones no delegadas y la recuperación de una raíz comprometida implica reemplazarla en la configuración revisada y volver a firmar los agentes delegados del arrendatario). Rotar una clave transfiere la autoridad de ese principal a quien posea la nueva clave, y la raíz elige la nueva clave. Por lo tanto, después de que la raíz rote la clave de un delegado humano, la raíz tiene la autoridad de ese delegado, incluida la creación de nuevos delegados (registro de agentes y aprobación de las concesiones `delegate`). Y si la raíz revoca todas las `delegate` activas, el arrendatario vuelve a no tener ninguna `delegate` activa, por lo que la raíz puede volver a crear una directamente. Una raíz derivada de una semilla de prueba nunca debe configurarse en producción. El servidor rechaza las propias claves raíz de prueba del repositorio al inicio (`auth.test-only-root-key-forbidden`), a menos que un conjunto de pruebas establezca `allowTestOnlyRoots: true`, pero no puede reconocer una raíz derivada de cualquier otra semilla conocida fuera del entorno de implementación. Ninguna clave raíz del arrendatario se incluye en el repositorio o en la imagen de Docker, y el servidor se niega a iniciarse en modo `enforce` sin las raíces proporcionadas por el operador (`auth.missing-tenant-roots`). Un principal de agente (`principal: "agent"`) no puede registrar un principal humano (`principal: "human"`) ni conceder `delegate`, y un `owner` no puede rotar la clave de un principal humano. La rotación de claves (`POST /identity/agents/:id/key`) y la revocación (`POST /identity/agents/:id/revoke`) invalidan inmediatamente las antiguas `kid`.

### Aún no, y límites actuales

- **El adaptador de almacenamiento de reproducción compartido es proporcionado por el operador.** El almacenamiento de reproducción predeterminado `(agentId, nonce)` (`InMemoryReplayStore`) es de tipo memoria para cada `@cognate/node` proceso; en las implementaciones con múltiples réplicas, se debe inyectar un `AsyncReplayStore` compartido (por ejemplo, Redis/PostgreSQL) a través de `ServerContext.replayStore` (consulte [SECURITY.md](SECURITY.md)).
- **Las aprobaciones independientes, el flujo de identidades y la verificación sin conexión están previstos para una versión posterior.** Actualmente, cualquier acción que requiera aprobación debe ser firmada directamente por el responsable de la autorización. Las aprobaciones independientes `cognate-approval-v1` (que permiten a un agente enviar una transición que contenga una firma humana separada), el consumo persistente `approvalId`, el flujo de eventos autenticado `cognate-<tenant>-identity`, los campos de eventos `submittedBy` / `authorizedBy`, el verificador independiente sin conexión y el anclaje de la clave raíz RepoMesh no están incluidos en la versión 1.1.x.
- **Los ID son globales para todos los inquilinos.** Registrar un ID que ya tenga otro inquilino se rechaza por ser un duplicado.

### Migración de agentes existentes a claves Ed25519

#### 1. Genere un par de claves Ed25519

Utilice `generateEd25519KeyPair()` de `@cognate/node` (en este repositorio; `@cognate/node` no está en npm):

```ts
import { generateEd25519KeyPair, createSignedClient } from "@cognate/node";

const keyPair = generateEd25519KeyPair();
// keyPair.publicKey (43-char base64url raw 32-byte key), keyPair.kid (64-char sha256 hex), keyPair.seedHex
```

#### 2. Configure las claves públicas raíz del inquilino del operador e inicialice el primer delegado del inquilino

Proporcione un archivo de clave raíz JSON a través de `COGNATE_TENANT_ROOTS_PATH` (o `ServerContext.tenantRootsPath` / `ServerContext.tenantRoots`) y firme `POST /identity/agents` con esa clave raíz del inquilino mientras el inquilino no tiene un `delegate` activo (o inicialice el agente con `publicKey` y `kid` en `agents.json` antes del inicio). Las claves de prueba que se encuentran en `packages/node/tests/fixtures/` se rechazan al inicio, a menos que `allowTestOnlyRoots: true` se establezca explícitamente.

#### 3. Firme las solicitudes con `createSignedClient` o `signHttpRequest`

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

`createSignedClient` estandariza los cuerpos JSON con RFC 8785 JCS, firma cada solicitud y sincroniza automáticamente la diferencia horaria desde `GET /health`'s `serverTime` y vuelve a intentarlo una vez si un reloj desajustado causa un `401`.

#### 4. Ventana de migración opcional (`signedRequests: "log"`)

Para aceptar temporalmente solicitudes no `/identity/*` sin firmar mientras los llamantes migran, establezca `COGNATE_SIGNED_REQUESTS=log` y `COGNATE_SIGNED_REQUESTS_LOG_UNTIL=<RFC3339 UTC timestamp <= 14 days ahead>`. Los eventos registrados a partir de solicitudes sin firmar en el modo `log` llevan `unsigned: true`.

---

## Modelo de amenazas

Cognate asume el siguiente modelo de amenazas:

1. **Punto final de inferencia comprometido.** Un atacante obtiene acceso a la API del modelo. Mitigación: todas las indicaciones y salidas se registran con cargas útiles cifradas y hashes de integridad SHA-256. La repetición es determinista.
2. **Agente malicioso o identidad de llamante falsificada.** Mitigación: cada operación de escritura y lectura HTTP `/events/:eventId` se autentica con una firma Ed25519 (`cognate-request-v1`), una comprobación de marca de tiempo de ±300 s y un almacén de repetición de nonce de 600 s (`InMemoryReplayStore` por defecto, o un `AsyncReplayStore` configurable a través de `ServerContext.replayStore` para implementaciones multi-réplica); las capacidades tienen una duración limitada, un alcance limitado y son revocables (`POST /identity/agents/:id/revoke`, `POST /identity/agents/:id/key`), y cada ruta vincula sus campos de actor del cuerpo al firmante verificado (`403 auth.actor-mismatch`). Limitación: las aprobaciones multi-parte independientes (`cognate-approval-v1`) y la verificación de firmas de flujo de eventos fuera de línea no están incluidas en la versión 1.1.x.
3. **Manipulación del modelo en la cadena de suministro.** Los pesos o las configuraciones se intercambian después de la evaluación. Mitigación: el registro del modelo calcula los hashes de los pesos, la configuración y el manifiesto en el momento del registro, y `ModelVersion.repo` se almacena como `sha256:<hex>`. Cualquier desviación invalida la versión.
4. **Omisión de la política mediante la inyección de indicaciones.** Una indicación adversaria intenta eludir las reglas de contenido. Mitigación: la evaluación de la política es determinista, tiene versiones y se ejecuta antes de la inferencia. Ninguna indicación se ejecuta sin una comprobación de política satisfactoria.
5. **Abuso de los registros de auditoría por parte de un usuario interno.** Un operador con privilegios manipula los registros. Mitigación: el almacén de eventos solo permite añadir datos y está respaldado por las pruebas de árbol de Merkle de Attestia. La manipulación rompe la cadena de hashes.
6. **Acceso entre inquilinos en el servidor HTTP.** Un agente de un inquilino accede a los registros de otro inquilino. Mitigación: cada ruta actúa en el inquilino del firmante autenticado. Se rechaza una solicitud de registro que haga referencia a otro inquilino, y se indica que el ID de otro inquilino no está disponible.
7. **Una clave raíz de inquilino mal utilizada o mal configurada.** La clave raíz inicializa un inquilino y conserva los poderes de recuperación posteriormente. Mitigación: no se incluye ninguna clave raíz en el repositorio ni en la imagen; el servidor se niega a iniciarse en modo `enforce` sin las raíces proporcionadas por el operador, y se niega a utilizar las propias claves raíz de prueba del repositorio. Limitación: los poderes de la raíz son amplios por diseño (véase arriba), por lo que el operador debe custodiar la clave raíz con el mismo cuidado que el propio inquilino, y la recuperación de una raíz comprometida implica reemplazarla en la configuración revisada.

No hay telemetría ni análisis. Al implementar en el servidor HTTP, se pregunta RepoMesh si la versión especificada cumple con los requisitos. La salud y las otras rutas permanecen en este proceso. Los informes de seguridad se envían a través de [SECURITY.md](SECURITY.md).

---

## Estado

Versión 1.1.2, compilación en público. Todos los paquetes están implementados, probados y en proceso de compilación. Instale el paquete con `npm install @mcptoolshop/cognate`. Los nombres `@cognate/*` permanecen en este repositorio.

| Puerta de enlace | Estado |
|------|--------|
| Compilación | Superado |
| Pruebas | 506 pruebas superadas (civility-kernel 166, node 163, model-registry 61, policy 50, agent-identity 29, prompt-store 26, repomesh-bridge 9, cognate 2) |
| Cobertura | Líneas: 91,9 % en civility-kernel, 94,6 % en node, 97,8 % en policy, 99,6 % en model-registry, y 100 % en agent-identity, prompt-store y repomesh-bridge, con un umbral de líneas de vitest de 90 o superior en cada uno de esos siete paquetes. |
| Verificación de tipos | Limpio, y el paquete empaquetado pasa la verificación de tipos en un proyecto vacío utilizando `bundler` y `node16` para la resolución de dependencias. |
| Docker | La imagen sirve la API de gobernanza. El volumen contiene el registro de eventos y las tres instantáneas. |
| Comprobación de envío | Todas las puertas de enlace obligatorias se superan (16/16 comprobado) |

---

Compilado por [mcp-tool-shop](https://mcp-tool-shop.github.io/)
