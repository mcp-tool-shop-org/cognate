<p align="center">
  <a href="README.ja.md">日本語</a> | <a href="README.md">English</a> | <a href="README.es.md">Español</a> | <a href="README.fr.md">Français</a> | <a href="README.hi.md">हिन्दी</a> | <a href="README.it.md">Italiano</a> | <a href="README.pt-BR.md">Português (BR)</a>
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

<p align="center"><strong>自主智能的结构化治理。</strong></p>

**版本 1.1.2。** 1.1 版本在代理执行操作之前增加了计划选择功能，捆绑了 npm 类型声明，支持可插拔的多副本 `AsyncReplayStore`，强化了 TLS 1.2/1.3 Compose 模板，并强制执行 CI 检查的 SPDX/治理规则。它不会更改 HTTP API、签名请求格式或事件和证明格式，因此 1.0.0 版本的调用者仍然可以正常工作。版本遵循语义版本控制：任何导致上述内容发生变化的更新都将伴随新的主要版本。请参阅 [1.1 中的新功能](#11-版本的新功能)。

Cognate 是构建在 [Attestia](https://github.com/mcp-tool-shop-org/attestia) 之上的 AI 治理层。Attestia 证明某个事件发生了——一个事件、一笔交易、一个状态转换——并将该证明与链绑定。Cognate 使用相同的证明机制来治理 AI 系统：模型被允许做什么、它实际做了什么以及谁授权了它。

Cognate 证明 AI 的真实性：模型谱系、策略决策、代理能力以及提示和输出的完整性。相同的 Merkle 证明。相同的仅追加事件存储。不同的领域。

Attestia、Cognate 和 RepoMesh 是三个产品。Attestia 在这些基本机制之上构建了金融领域（个人保险库、组织金库、注册表）。RepoMesh 是发布网络：签名事件、节点清单和与 XRPL 关联的信任时钟，它拥有自己的 RFC 6962 分布式账本。它不使用 Attestia 的 Merkle 树。当 Cognate 需要证明时，它会调用 Attestia；当它需要检查发布时，它会调用 RepoMesh。`@cognate/repomesh-bridge` 就是该检查。

---

## 1.1 版本的新功能

- **1.1.2：可插拔的`AsyncReplayStore`、增强的 TLS Compose 以及 SPDX 治理。** `@cognate/node` 添加了 `AsyncReplayStore` 和 `verifySignedRequestAsync`，并通过 `ServerContext.replayStore` 连接，以便多副本集群可以使用 Redis/PostgreSQL 来进行 nonce 去重（在单进程部署中，默认使用 `InMemoryReplayStore`），增强了 `Caddyfile` / `docker-compose.prod.yml` / `docker-compose.tls.yml`（TLS 1.2/1.3、`internal: true` 网络、只读根文件系统和租户根目录挂载），在 `SECURITY.md` 中记录了 KMS/Vault DEK 轮换，并添加了 CI 强制的每个文件的 SPDX 标头（`scripts/check-spdx.mjs`、`MAINTAINERS.md`、`GOVERNANCE.md` 和 `ROADMAP.md`）。
- **1.1.1：OpenSSF Scorecard 增强 & `fast-check` 模糊测试。** 在 `civility-kernel`、`model-registry`、`node`、`policy` 和 `prompt-store` 中添加了 5 个确定性的 `fast-check` 属性模糊测试套件，防止 HTTP 响应中泄露堆栈跟踪，使用 `permissions: {}` 和 Sigstore SLSA 构建溯源对 GitHub Actions 进行 SHA 签名固定，并添加了 OpenSSF Scorecard + 最佳实践（`#17735`）徽章。
- **1.1.0：在代理执行操作之前进行计划选择。** `@cognate/civility-kernel`（来自 npm，`@mcptoolshop/cognate/civility-kernel`）获取代理的候选计划，删除任何违反硬性约束的计划，根据策略的偏好权重对剩余的计划进行评分，并返回三种结果之一：`EXECUTE`（包含所选计划）、`ASK_USER` 或 `NO_VALID_PLAN`，并附带说明原因的跟踪信息。这是 [两个阶段](#两个阶段选择一个计划然后对每个事件进行门控) 中的第一个阶段：内核选择计划，而 `@cognate/policy` 仍然在计划运行时控制每个事件。
- **可以记录和证明的决策。** `computeDecisionDigests` 对决策进行哈希处理，其形式与运行预注册的形式相同（`planSha256`、`decisionSha256`），并且 `attestDecision` 将 `cognate.policy.decided` 附加到租户的策略流中，而 `GET /events/:eventId` 已经证明了这一点。事件携带结果以及每个被拒绝的计划违反的规则，而不是计划步骤。给定一个 `decisionId` 和一个 `timestamp`，相同的输入将产生完全相同的跟踪信息。
- **在内核迁移到 Cognate 时所做的三个修复。** 其编译缓存仅基于策略的版本，因此具有相同版本但权重不同的两个策略会得到相同的规则（缓存已删除）。现在可以重现决策。并且，失败的计划的得分为 `null`，而不是负无穷大，因此跟踪信息可以在 JSON 循环中保留。
- **从 npm 解析的类型。** 1.0.0 包的类型声明指向不在 npm 上的工作区包，因此 TypeScript 项目在每个子路径上都无法解析类型。1.1.0 将这些声明包含在包中，并且 CI 将打包的包安装到空项目中，并对从每个入口点进行的导入进行类型检查。

完整的列表请参见 [CHANGELOG.md](CHANGELOG.md)。

### 1.0.0 版本中的内容

- **运行记录。** `@cognate/model-registry` 在启动运行之前对其进行预注册，并在 `cognate-<tenant>-runs` 流中记录其结果。帐户命名标识符仅存储为 SHA-256 摘要，并且运行记录其自身的成本，而不是帐户余额。
- **评估。** 模型版本可以包含任意数量的评估（运行、复制、池化结果），并且转换会引用其所依赖的评估。`requireEvaluationCitations` 设置哪些转换必须引用。批准的版本可以在部署之前被拒绝。
- **租户范围。** `@cognate/node` 上的每个路由都在调用者的租户中运行。记录另一个租户的记录将被拒绝，并且另一个租户的 ID 将获得与缺失的 ID 相同的答案。缺失的 ID 现在是 404，而不是 400。
- **签名请求（破坏性更改）。** 每个写入操作和每个 `GET /events/:eventId` 必须使用调用者的 Ed25519 密钥（`cognate-request-v1`）进行签名，并具有时间戳窗口和重放保护。每个路由上的参与者都是经过验证的签名者。注册代理和批准授权需要 `delegate` 功能，并且由操作员提供的租户根密钥引导每个租户的第一个委托。请参阅 [身份验证和迁移指南](#身份验证和迁移指南)。
- **以简单易懂的方式说明根密钥的权限。** 文档列出了租户根密钥在引导后仍然可以执行的所有操作，并说明从测试种子派生的根密钥绝不能在生产环境中配置。
- **测试工具链。** vitest 4.1.12 和 vite 8.3.5；开发树中的高危和严重漏洞已在根目录中清除，没有忽略或覆盖。

---

## 使命

我们相信，随着 AI 系统的自主性增强，对其进行治理的结构也必须更加严格。智能合约执行。模型推断。但是没有人 *证明* AI 被允许做什么、它实际做了什么以及是否有人类批准。

Cognate 是缺失的层：模型注册表、策略执行、代理身份和确定性审计——所有这些都统一于模型、组织和链中。

### 我们的价值观

- **以真实性为先，而非速度。** 每次模型推理都是追加写入、可重放且可调和的。如果无法证明，则表示它没有发生。
- **由人类批准；由机器验证。** AI 提供建议，模型进行推理，但没有任何内容可以在没有明确的人工授权的情况下进行部署或执行。绝对不会。
- **结构化治理，而非政治治理。** 我们不会对什么是有效的内容进行投票。我们定义了始终成立的不变性——模型身份是明确的，血缘关系是完整的，策略版本是单调的。
- **意图不等于执行。** 声明代理应该做什么，以及让它执行，是两个独立的步骤，具有独立的门控机制。两者之间的差距就是信任之所在。
- **模型是证人，而不是权威。** Attestia 证明。链进行结算。但权威源于结构化规则，而不是任何模型的权重。

---

## 架构

Cognate 消耗 Attestia 的基本组件，并添加了一个 AI 原生的领域层。这些库接收您传递给它们的状态。少数几个调用会超出其范围：`transitionVersion` 和 `feedbackFromMcpResult` 记录当前时间，内核的 `decide` 和 `decideAsync` 读取时钟并生成一个随机 ID，除非您同时传递 `decisionId` 和 `timestamp`，并且 `verifyRelease` 读取时钟和 RepoMesh 日志，通过网络或从本地目录读取。没有其他内容会打开套接字、写入文件或读取时钟。

| 软件包 | 目的 | 状态 |
|---------|---------|--------|
| @cognate/types | 共享 AI 治理领域类型（零依赖） | 已准备就绪 |
| @cognate/policy | 语义策略评估引擎 | 已准备就绪 |
| @cognate/civility-kernel | 计划选择：通过硬性约束过滤候选计划，通过偏好权重对其进行评分，然后执行或询问 | 已准备就绪（1.1.0 版本的新功能） |
| @cognate/model-registry | 模型生命周期、版本控制、评估 | 已准备就绪 |
| @cognate/agent-identity | 代理身份、能力、授权 | 已准备就绪 |
| @cognate/prompt-store | 使用加密事件进行提示/输出记录 | 已准备就绪 |
| @cognate/repomesh-bridge | RepoMesh 在部署之前进行发布检查（`verifyRelease`） | 已准备就绪 |
| @cognate/node | 在端口 4000 上运行 HTTP API 服务器，并使用签名请求和租户范围 | 已准备就绪 |

`@mcptoolshop/cognate` 在 npm 上打包库，并将它们的类型声明包含在其中。`@cognate/node` 在 Docker 镜像中运行。

### 两个阶段：选择一个计划，然后对每个事件进行门控

Cognate 在两个点对代理进行治理。

1. **在它执行之前，`@cognate/civility-kernel` 从计划中进行选择。** 代理提出候选计划。硬性约束会删除违反规则的计划（不可逆转的更改、超出限制的支出）。幸存的计划会根据策略的偏好权重进行评分。如果其不确定性超过策略的阈值，则执行最佳计划，否则代理会询问。如果没有计划能够幸存，则代理会要求用户放宽约束或提供另一个选项。
2. **在它执行时，`@cognate/policy` 对每个事件进行门控。** 每个提示、输出或支出都会对照租户的规则进行检查（内容过滤器、速率和支出限制、能力），并且在匹配的规则中，最严格的规则将生效。

可以记录并哈希一个决策。`attestDecision` 将 `cognate.policy.decided` 追加到租户的策略流中，其中包含摘要和决策的概要，而不是计划步骤。`computeDecisionDigests` 提供 `planSha256` 和 `decisionSha256`，这些是运行预注册（`preRegisterRun`）时请求的内容。给定 `decisionId` 和 `timestamp`，相同的输入将产生完全相同的跟踪记录。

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

策略通过内核自身的循环进行更改，并且在每个步骤中都需要人工批准：`proposePolicyUpdates` 来自反馈，然后是 `diffPolicy`、`lintPolicy` 和 `explainPolicy`，然后应用更改。

### 法规合规性

| 法规 | Cognate 满足 |
|------------|-------------------|
| 欧盟 AI 法案第 12 条 | 在整个系统生命周期内进行追加写入的事件记录 |
| 欧盟 AI 法案第 14(5) 条 | 在验证中识别自然人 |
| NIST AI RMF | 治理、映射、衡量、管理功能 |
| ISO/IEC 42001 | AI 管理系统要求 |

---

## 原则

| 原则 | 实施 |
|-----------|---------------|
| 仅追加写入的记录 | 没有更新，没有删除——只有新的条目 |
| 故障安全 | 策略冲突会停止系统，绝不会静默地恢复 |
| 确定性重放 | 相同的事件始终产生相同的结果 |
| 人工批准门控 | 没有明确批准，就不会部署模型、更改策略或授予能力 |
| 加密提示 | 租户密钥 AES-256-GCM 用于保护隐私；SHA-256 哈希用于确保完整性 |
| 结构化身份 | 明确、不可变、唯一——适用于模型、代理和策略 |

---

## 快速入门

### 使用 npm 中的库

```bash
npm install @mcptoolshop/cognate
```

评估一个策略。引擎不会获取状态或读取时钟。您传递策略和上下文。将其保存为 `quickstart.mjs` 并运行 `node quickstart.mjs`；它会打印 `deny`。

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

每个库都是捆绑包的一个子路径：`@mcptoolshop/cognate/policy`、`/civility-kernel`、`/model-registry`、`/agent-identity`、`/prompt-store`、`/repomesh-bridge` 和 `/types`。下面的示例使用工作区名称（`@cognate/policy` 等），这些是相同的代码。

### 从这个仓库运行 HTTP 服务器

`@cognate/node` 不在 npm 上。从克隆版本运行（Node 22 或更高版本，pnpm 10.28.2）：

```bash
pnpm install
pnpm -r build
node scripts/make-tenant-root.mjs my-tenant
COGNATE_TENANT_ROOTS_PATH="$PWD/tenant-roots.json" node packages/node/dist/index.js
```

然后，从另一个终端，`curl http://127.0.0.1:4000/health` 响应 `"status": "ok"`。`make-tenant-root.mjs` 为租户创建一个新的随机根密钥：`tenant-roots.json` 存储服务器读取的公钥，而 `tenant-root.secret.json` 存储用于对租户的第一个委托进行签名的私有密钥。这两个名称都在 `.gitignore` 中。将 `tenant-root.secret.json` 排除在仓库和任何镜像之外：服务器只需要 `tenant-roots.json`。脚本使该秘密文件仅对其所有者可读，前提是平台支持（在 Windows 上，将其保存在只有您可以读取的文件夹中）。完整形式为 `node scripts/make-tenant-root.mjs <tenantId> [outDir] [--force]`。脚本拒绝替换现有的 `tenant-roots.json` 或 `tenant-root.secret.json`：它不写入任何内容，并以代码 `exists` 退出。仅在有意替换两者时传递 `--force`，因为无法恢复旧的私有密钥。签名请求的内容在 [迁移指南](#身份验证和迁移指南) 中介绍。

### 开发

```bash
pnpm install
pnpm verify        # build + test + typecheck
pnpm test:coverage # full coverage report
```

注册一个模型版本，然后将其应用于生命周期。一个版本会移动 `registered → evaluated → approved → deployed`，它可以是 `rejected` 或 `retired`。`transitionVersion` 移动调用方持有的快照。在 HTTP 服务器上，`approved → deployed` 在注册版本时调用的 `verifyRelease`，并记录在 `repo` 和 `release` 中。未通过的发布将不会部署，并且命名不同发布的请求也不会部署。拒绝会被记录。

评估会附加到一个版本，数量与您拥有的版本一样多：一个运行、它的复制、一个汇总结果。**记录一个评估，然后引用它进行过渡。** `recordEvaluation`（或 `attestEvaluation`，它也会附加 `cognate.evaluation.recorded`）绝不会移动版本本身，因此每次调用都是一次附加操作。过渡的 `evaluationIds` 命名了决策所依据的评估。每个评估都必须在该版本上进行记录，并且 ID 会绑定到过渡的谱系哈希中。即使在部署之前，批准的版本仍然可以被拒绝。过渡是否必须引用是一个设置，`requireEvaluationCitations`：`false`（默认值）、`"decisions"`（批准和拒绝都必须引用）或 `"all"`。HTTP 服务器从 `COGNATE_REQUIRE_EVALUATION_CITATIONS` 读取它，并且拒绝在任何其他值上启动。

在启动之前预先注册一个运行，并在 `cognate-<tenant>-runs` 流上记录其结果。帐户命名标识符（`ggufRepoSha256`、`hostedRepoSha256`、`repoSha256`、`ggufSourceSha256`、`hfRepoSha256`、`githubOwnerSha256`、`emailSha256`、`homePathSha256`）仅存储为 64 个字符的小写十六进制 SHA-256 摘要，并且一个运行会记录它自己的 `cost`（`unitsSpent`、`rate`、`basis`），而不是帐户余额。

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

该镜像运行 `@cognate/node` 并提供治理 API。

**服务器在启动之前需要一个租户根文件。** 在默认 `enforce` 模式下，如果没有该文件，它将拒绝启动，并且镜像中不包含任何根密钥。使用 `node scripts/make-tenant-root.mjs my-tenant` 创建一个（请参阅 [快速入门](#从这个仓库运行-http-服务器)），或者编写自己的 JSON 形式为 `{ "version": 1, "roots": [{ "tenantId", "actorId", "publicKey", "kid" }] }`。已提供的 `docker-compose.yml` 将 `COGNATE_TENANT_ROOTS_PATH` 设置为 `/run/cognate/tenant-roots.json`，并显示挂载点为注释的卷行。使用您文件的主机路径取消注释该行，或者在其旁边添加一个 `docker-compose.override.yml`：

```yaml
services:
  cognate-node:
    volumes:
      - ./tenant-roots.json:/run/cognate/tenant-roots.json:ro
```

如果没有该文件，服务器将以 JSON 错误行的形式在 API 的错误格式中（`auth.missing-tenant-roots`，并带有提示）打印一条错误信息，然后退出，返回代码 1。设置 `COGNATE_DEBUG=1` 以添加堆栈信息。

一旦运行，`/health` 将返回：

```json
{ "status": "ok", "service": "cognate", "mode": "api", "serverTime": "2026-10-24T12:00:00.000Z" }
```

```bash
docker compose up -d
curl http://localhost:4000/health
docker compose down
```

`cognate-data` 卷挂载在 `/app/data`。事件日志为 `/app/data/events.jsonl`。快照为 `/app/data/cognate/registry.json`、`/app/data/cognate/agents.json` 和 `/app/data/cognate/prompts.json`。`GET /events/:eventId` 读取该日志并返回记录的事件，其中包含 Attestia 包含证明和根。调用方发送与写入时相同的已签名的 `cognate-request-v1` 标头。如果 ID 不在此租户的日志中，则表示失败，并且主体不包含任何证明。提示和输出文本不包含在事件中。该路由不调用 RepoMesh。Attestia 的组合在其自己的卷上使用相同的事件日志变量。每个文件只有一个写入器。RepoMesh 的镜像不挂载此日志。`REPOMESH_FAIL_ON` 默认为 `unverified`：只有 PASS 才会部署。将其设置为 `fail` 以允许通过 UNVERIFIED 发布。镜像不设置账本 URL。该镜像由发布工作流程从 `v*` 标签构建，在 npm 包发布后，并推送到 `ghcr.io/mcp-tool-shop-org/cognate`，作为 `X.Y.Z`、`X.Y` 和 `sha-*`。`latest` 仅在 `v*` 标签上移动。

---

## 身份验证和迁移指南

### 1.1.0 中强制执行的内容（自 1.0.0 以来未更改）

- **Ed25519 请求签名 (`cognate-request-v1`)。** 默认情况下 (`signedRequests: "enforce"`)，每个 `POST` 和 `GET /events/:eventId` 必须在 8 行规范请求字符串 (`cognate-request-v1\n<METHOD>\n<PATH>\n<BODY_SHA256>\n<X-Timestamp>\n<X-Nonce>\n<X-Agent-Id>\n<X-Key-Id>`) 中携带 `X-Agent-Id`、`X-Timestamp`、`X-Nonce`、`X-Key-Id` 和 `X-Signature`。 `POST` 请求体必须是 RFC 8785 JCS 规范的 UTF-8 (否则为 `400 auth.body-not-canonical`)。 `kid` 是原始 32 字节 Ed25519 公钥的 64 个小写十六进制字符 SHA-256。
- **有序重放保护和统一的 401 错误。** `X-Timestamp` 必须在服务器时间 (`GET /health`) 的 ±300 秒范围内 (`serverTime`)。内存中的重放存储在签名验证之前检查 `(agentId, nonce)`（只读），仅在签名验证通过后记录，并在整个 600 秒的有效期内保留。每次预签名身份验证失败都会返回一个完全相同的 `401`，其中包含 `code: "auth.unauthenticated"`。
- **参与者绑定 (`403 auth.actor-mismatch`)。** 每个路由 (`transition.actorId`、`evaluation.evaluator`、`grant.requestedBy`、`grant.capability.grantedBy`、`approverId`、`agent.owner`、`prompt.agentId`、`model.owner`、`context.actorId`、`context.agentId` 和 `context.agentCapabilities`) 上的参与者在 RepoMesh 或任何事件追加之前都与经过验证的签名者绑定。
- **权限升级保护和根密钥引导。** 代理注册 (`POST /identity/agents`) 和授权批准 (`POST /identity/grants/:id/approve`) 需要一个活动的 `delegate` 凭证。拒绝自我批准 (`403 auth.self-approval-forbidden`)。除非租户的操作员提供的根公钥 (`tenantRootsPath` 或 `COGNATE_TENANT_ROOTS_PATH`) 引导租户的第一个 `delegate`，否则拒绝预填充的 `agent.capabilities`。根密钥仅在引导时直接生成或批准 `delegate`，而租户没有活动的 `delegate`；按照设计，租户根密钥在引导后保留其恢复能力（它轮换人类或代理主体的密钥，撤销任何主体，并批准非委托授权，并且从受损的根密钥中恢复意味着在已审查的配置中替换它并重新签名租户的委托代理）。轮换密钥会将该主体的权限授予持有新密钥的人，并且根密钥选择新的密钥。因此，在根密钥轮换人类委托的密钥后，根密钥将拥有该委托的权限，包括生成新的委托（注册代理并批准 `delegate` 授权）。如果根密钥撤销所有活动的 `delegate`，则租户再次没有活动的 `delegate`，因此根密钥可以再次直接生成一个。从测试种子派生的根密钥绝不能配置在生产环境中。服务器在启动时拒绝存储库自己的测试根密钥 (`auth.test-only-root-key-forbidden`)，除非测试框架设置了 `allowTestOnlyRoots: true`，但它无法识别从部署外部的任何其他已知种子派生的根密钥。没有租户根密钥存储在存储库或 Docker 镜像中，并且服务器拒绝在 `enforce` 模式下启动，除非操作员提供了根密钥 (`auth.missing-tenant-roots`)。代理主体 (`principal: "agent"`) 不能注册人类主体 (`principal: "human"`) 或授予 `delegate` 授权，并且 `owner` 不能轮换人类主体的密钥。密钥轮换 (`POST /identity/agents/:id/key`) 和撤销 (`POST /identity/agents/:id/revoke`) 会立即使旧的 `kid` 无效。

### 尚未实现，以及当前的限制

- **共享回放存储适配器由操作员提供。** 默认的 `(agentId, nonce)` 回放存储（`InMemoryReplayStore`）是每个 `@cognate/node` 进程中的内存存储；对于多副本部署，应通过 `ServerContext.replayStore` 注入一个共享的 `AsyncReplayStore`（例如，Redis/PostgreSQL）（请参阅 [SECURITY.md](SECURITY.md)）。
- **分离的审批、身份流和离线验证计划在后续版本中发布。** 目前，任何需要授权签名的操作都必须由授权主体直接签名。分离的 `cognate-approval-v1` 审批（允许代理提交包含单独的人工签名的转换）、持久的 `approvalId` 消费、经过验证的 `cognate-<tenant>-identity` 事件流、`submittedBy` / `authorizedBy` 事件字段、独立的离线验证器以及 RepoMesh 根密钥锚定功能，均未包含在 1.1.x 版本中。
- **ID 在所有租户中都是全局唯一的。** 注册一个其他租户已经拥有的 ID 会被拒绝，因为这会产生重复项。

### 将现有的代理迁移到 Ed25519 密钥

#### 1. 生成一个 Ed25519 密钥对

使用 `generateEd25519KeyPair()` 来自 `@cognate/node`（在本仓库中；`@cognate/node` 不在 npm 上）：

```ts
import { generateEd25519KeyPair, createSignedClient } from "@cognate/node";

const keyPair = generateEd25519KeyPair();
// keyPair.publicKey (43-char base64url raw 32-byte key), keyPair.kid (64-char sha256 hex), keyPair.seedHex
```

#### 2. 配置操作员租户根公钥，并引导租户的第一个委托

通过 `COGNATE_TENANT_ROOTS_PATH`（或 `ServerContext.tenantRootsPath` / `ServerContext.tenantRoots`）提供一个 JSON 根密钥文件，并在租户没有活动的 `delegate` 时，使用该租户根密钥对 `POST /identity/agents` 进行签名（或者在启动之前，使用 `publicKey` 和 `kid` 在 `agents.json` 中对代理进行初始化）。在启动时，除非明确设置了 `allowTestOnlyRoots: true`，否则会拒绝 `packages/node/tests/fixtures/` 下的仅用于测试的密钥。

#### 3. 使用 `createSignedClient` 或 `signHttpRequest` 对请求进行签名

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

`createSignedClient` 使用 RFC 8785 JCS 对 JSON 主体进行规范化，对每个请求进行签名，并自动从 `GET /health` 的 `serverTime` 同步时钟偏移，如果时钟偏差导致 `401`，则重试一次。

#### 4. 可选的迁移窗口（`signedRequests: "log"`）

为了在调用者迁移时，暂时接受未签名的非 `/identity/*` 请求，请设置 `COGNATE_SIGNED_REQUESTS=log` 和 `COGNATE_SIGNED_REQUESTS_LOG_UNTIL=<RFC3339 UTC timestamp <= 14 days ahead>`。在 `log` 模式下记录的未签名请求中的事件会携带 `unsigned: true`。

---

## 威胁模型

Cognate 假定以下威胁模型：

1. **推理端点遭到破坏。** 攻击者获得了对模型 API 的访问权限。缓解措施：所有提示和输出都使用加密有效负载和 SHA-256 完整性哈希进行记录。重放操作是确定性的。
2. **恶意代理或伪造的调用者身份。** 缓解措施：每个 HTTP 写入和 `/events/:eventId` 读取操作都使用 Ed25519 签名（`cognate-request-v1`）、±300 秒的时间戳检查以及 600 秒的 nonce 重放存储（默认情况下为 `InMemoryReplayStore`，或者通过 `ServerContext.replayStore` 进行可插拔的 `AsyncReplayStore`，用于多副本部署）；权限具有时间限制、范围限制且可撤销（`POST /identity/agents/:id/revoke`、`POST /identity/agents/:id/key`），并且每个路由都将其主体字段绑定到经过验证的签名者（`403 auth.actor-mismatch`）。限制：分离的多方审批（`cognate-approval-v1`）和离线事件流签名验证不在 1.1.x 版本中。
3. **供应链模型篡改。** 权重或配置在评估后被替换。缓解措施：模型注册表在注册时对权重、配置和清单进行哈希处理，并将 `ModelVersion.repo` 存储为 `sha256:<hex>`。任何偏差都会使版本失效。
4. **通过提示注入绕过策略。** 恶意提示试图规避内容规则。缓解措施：策略评估是确定性的、有版本控制的，并且在推理之前运行。没有提示可以在通过策略检查后执行。
5. **滥用审计日志。** 具有特权的操作员篡改日志。缓解措施：事件存储是追加写入的，并由 Attestia 的 Merkle 树证明支持。篡改会破坏链哈希。
6. **HTTP 服务器上的跨租户访问。** 一个租户的代理访问了另一个租户的记录。缓解措施：每个路由都在经过身份验证的签名者的租户中运行。拒绝命名另一个租户的记录，并回答另一个租户的 ID 为缺失。
7. **滥用或配置错误的租户根密钥。** 根密钥启动一个租户，并在之后保留恢复权限。缓解措施：根密钥不包含在仓库或镜像中，服务器拒绝在没有操作员提供的根密钥的情况下以 `enforce` 模式启动，并且拒绝仓库自己的测试根密钥。限制：根密钥的权限在设计上是广泛的（参见上文），因此操作员必须像对待租户本身一样小心地保存根密钥，并且从受损的根密钥中恢复意味着在经过审查的配置中替换它。

没有遥测或分析。在 HTTP 服务器上部署时，会询问 RepoMesh，以确定命名的版本是否通过。健康状况和其他路由保留在此进程中。安全报告通过 [SECURITY.md](SECURITY.md) 进行。

---

## 状态

版本 1.1.2，正在公开构建。所有软件包均已实现、测试和构建。使用 `npm install @mcptoolshop/cognate` 安装软件包。 `@cognate/*` 名称保留在此仓库中。

| 门控 | 状态 |
|------|--------|
| 构建 | 通过 |
| 测试 | 506 个测试通过（civility-kernel 166 个，node 163 个，model-registry 61 个，policy 50 个，agent-identity 29 个，prompt-store 26 个，repomesh-bridge 9 个，cognate 2 个） |
| 覆盖率 | 行：civility-kernel 的覆盖率为 91.9%，node 的覆盖率为 94.6%，policy 的覆盖率为 97.8%，model-registry 的覆盖率为 99.6%，以及 agent-identity、prompt-store 和 repomesh-bridge 的覆盖率为 100%，这七个软件包中的每个软件包的 vitest 行覆盖率下限均为 90 或更高。 |
| 类型检查 | 清理，并且打包的软件包在 `bundler` 和 `node16` 解析器下的空项目中通过了类型检查。 |
| Docker | 镜像提供治理 API。卷存储事件日志和三个快照。 |
| 出货检查 | 所有硬性门控均通过（16/16 已检查） |

---

由 [mcp-tool-shop](https://mcp-tool-shop.github.io/) 构建
