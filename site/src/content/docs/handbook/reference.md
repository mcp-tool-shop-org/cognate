---
title: Reference
description: Exported functions for the Cognate packages.
sidebar:
  order: 4
---

`@mcptoolshop/cognate` is `1.1.2`. The `@cognate/*` workspace packages stay in this repository and are inlined into that bundle, with their type declarations vendored inside it.

## @cognate/policy

| Export | Role |
|--------|------|
| `evaluatePolicy(policy, context)` | Returns `policyId`, `policyVersion`, `evaluatedAt`, `overall`, and the per-rule results |
| `hasCapability` | Capability predicate used by policy checks |
| `isCapabilityActive` | Whether a capability is live in the context you passed |

`overall` is one of `deny`, `quarantine`, `require-human-review`, `allow`.

`EvaluationContext` includes `tenantId`, `actorId`, `modelVersionId`, `agentId`, `timestamp`, `promptText`, `outputText`, `metadata`, `agentCapabilities`, and `counters`.

## @cognate/civility-kernel

From npm: `@mcptoolshop/cognate/civility-kernel`, or the `civilityKernel` namespace on the root entry.

| Export | Role |
|--------|------|
| `createKernel({ policy, constraints?, scorers?, onDecision? })` | A kernel with the default constraints and scorers, plus any you register. Its methods: `decide(context, plans, options?)`, `decideAsync`, `lint`, `explain`, `diff`, `proposePolicyUpdates`, `updatePolicy`, `getPolicy` |
| `DecisionEngine` | The engine `createKernel` wraps, for custom constraint and scorer registries |
| `ConstraintRegistry` / `registerDefaultConstraints` | Hard constraints; the defaults are `no_irreversible_changes`, `max_spend_without_confirm` and `require_confirm_if` |
| `ScorerRegistry` / `registerDefaultScorers` | Preference scorers, weighted by the policy's `weights` |
| `computeDecisionDigests(trace, chosenPlan?)` | `decisionSha256`, `policySha256` and `planSha256` (`null` when no plan was chosen), SHA-256 over RFC 8785 JSON |
| `attestDecision(config, trace, chosenPlan?)` | Appends `cognate.policy.decided` to `cognate-<tenantId>-policy` and returns `eventId`, `streamId`, the trace and the digests. `config` is `{ eventStore, tenantId, actorId, streamPrefix? }` |
| `AttestationError` | `code` (`civility.plan-mismatch`, `civility.non-finite-number`, `attestia.append-failed`), `message`, `hint` |
| `lintPolicy` / `diffPolicy` / `explainPolicy` | Check, compare and describe a policy before it is applied |
| `proposePolicyUpdates` / `applyPolicyProposal` | Turn feedback into proposed policy changes; `applyPolicyProposal(policy, proposal)` applies one and returns the new policy, for a person to approve before `updatePolicy` |
| `loadPolicy` / `dumpPolicy` / `PreferencePolicySchema` | Read and write a policy, validated with zod |
| `canonicalizePolicy` / `computeCacheKey` / `compileEffectivePolicy` | The canonical form, its key, and the policy after context rules |
| `planFromMcpToolCall` / `feedbackFromMcpResult` | Build a plan from an MCP tool call, and feedback from its result |
| `PolicyBuilder` | Build a policy in code |

`decide` returns a trace whose `outcome` is `EXECUTE` (with `chosenPlanId`), `ASK_USER` (the top plan's uncertainty is over `uncertaintyThreshold`) or `NO_VALID_PLAN` (no plan survived the hard constraints). `options` is `{ decisionId, timestamp }`; with both, the trace is byte-identical for the same inputs.

## @cognate/model-registry

| Export | Role |
|--------|------|
| `createRegistry` | Empty registry state |
| `registerModel` | Record a model and its owner |
| `registerVersion` | Record weights, config, and manifest hashes (requires initial `status: "registered"`) |
| `attestRegisterVersion` | `registerVersion` plus one `cognate.model.version.registered` append on `cognate-<tenantId>-transitions` |
| `transitionVersion` | Move a version through the lifecycle, optionally citing `evaluationIds` |
| `attestTransitionVersion` | `transitionVersion` plus one `cognate.model.transitioned` append on `cognate-<tenantId>-transitions` |
| `buildTransitionProof` | Build an Attestia `MerkleTree` lineage root over all recorded transitions for a model version |
| `recordEvaluation` | Attach an evaluation to a version; not a transition |
| `attestEvaluation` | `recordEvaluation` plus one `cognate.evaluation.recorded` append on `cognate-<tenantId>-evaluations` |
| `getEvaluations` | A version's evaluations, in recorded order |
| `getVersionHistory` | Prior transitions |
| `getCurrentDeployedVersion` | The version whose state is `deployed` |
| `preRegisterRun` | Record a `RunPreRegistration` before launch |
| `recordRunOutcome` | Record a `RunOutcome` linked to a pre-registered run |
| `getRunPreRegistration` / `getRunOutcomes` | Read pre-registrations and outcomes from the registry snapshot |
| `attestRunPreRegistered` / `attestRunCompleted` | Append `cognate.run.preregistered` and `cognate.run.completed` on the `cognate-<tenantId>-runs` stream |
| `isSha256Hex` / `validateHashedIdentifiers` / `validateRunPreRegistration` / `validateRunOutcome` | Enforce the hashed-identifier rule and reject plaintext identifiers or account balance fields |
| `RegistryError` | `code`, `message`, `hint` |

Version states: `registered`, `evaluated`, `approved`, `deployed`, `rejected`, `retired`. `approved` can move to `deployed` or `rejected`.

`requireEvaluationCitations` (transition option; server env `COGNATE_REQUIRE_EVALUATION_CITATIONS`): `false` (default), `"decisions"` or `"all"`.

Errors added with evaluations: `EVALUATION_ALREADY_RECORDED`, `EVALUATION_TENANT_MISMATCH`, `EVALUATION_ON_CLOSED_VERSION`, `EVALUATION_NOT_FOUND`, `EVALUATION_IDS_EMPTY`, `EVALUATION_CITATION_REQUIRED`, `INVALID_CITATION_RULE`. On the HTTP server, `registry.invalid-evaluation-ids` refuses a transition whose `evaluationIds` is not an array of strings.

Run statuses: `in_progress`, `completed`, `cancelled`, `lost`.

## @cognate/agent-identity

| Export | Role |
|--------|------|
| `createRegistry` | Empty identity registry |
| `registerAgent` | Record an agent and derive `kid` from its Ed25519 `publicKey` |
| `getAgent` | Read one agent |
| `rotateAgentKey` / `revokeAgent` | Rotate an active agent's Ed25519 key or revoke the agent and its key |
| `deriveKeyIdFromPublicKey` | Compute the 64-char lowercase hex SHA-256 `kid` of a 32-byte base64url Ed25519 public key |
| `requestGrant` | Ask for a capability (`status: "pending"`, `approvedBy: null`) |
| `approveGrant` / `rejectGrant` | The human gate (refuses self-approval `approverId === grant.agentId`) |
| `revokeCapability` | End a grant |
| `getActiveCapabilities` | Live capabilities for an agent |
| `isCapabilityActive` / `hasCapability` | Predicates over the state you pass |
| `getGrantsForAgent` | Grant history |
| `exportGrantAsVC` | Export an approved capability grant as an unsigned W3C Verifiable Credential v2.0 plus its `canonicalHash` |
| `attachProof` | Attach a `DataIntegrityProof` signature block to an unsigned credential |
| `verifyProofStructure` | Validate a credential's `DataIntegrityProof` envelope and canonical hash format |
| `canonicalizeCredential` / `hashCanonical` | Deterministically serialize and SHA-256 hash a credential payload |

## @cognate/prompt-store

| Export | Role |
|--------|------|
| `createStore` | Empty store state |
| `logPrompt` / `logOutput` | Append a record |
| `attestLogPrompt` / `attestLogOutput` | Append a prompt or output record plus `cognate.prompt.logged` / `cognate.output.logged` on `cognate-<tenantId>-prompts` / `cognate-<tenantId>-outputs` |
| `getPrompt` / `getOutput` | Read one record |
| `getOutputsForPrompt` | Outputs tied to a prompt |
| `getSessionPrompts` | Prompts in a session |
| `getModelVersionPrompts` | Prompts for a model version |
| `getPromptsByAgent` | Prompts for an agent |
| `getPromptsInRange` | Prompts in a time range |
| `encrypt` / `decrypt` | AES-256-GCM with the tenant key you pass |
| `hashPlaintext` | SHA-256 |
| `serializePayload` / `deserializePayload` | Encrypted payload codec |

## @cognate/repomesh-bridge

From npm: `@mcptoolshop/cognate/repomesh-bridge`, or the `repomeshBridge` namespace on the root entry.

| Export | Role |
|--------|------|
| `verifyRelease(repo, version, config?)` | Verify a named release against the RepoMesh RFC 6962 ledger (`ledgerUrl` or local directory) and return a `RepomeshResult` (`status`, `trust`, `exitCode`, `checkedAt`) |
| `verifyAll(config?)` | Run verification across all configured releases on the RepoMesh ledger |
| `checkTrust(repo, version?, config?)` | Compute a `RepomeshTrustScore` (`integrity`, `assurance`, `anchored`, `profile`) |
| `anchorPartition(partitionId, merkleRoot, manifestHash, eventCount)` | Return anchor submission status (`pending`) for partition anchoring handled by the RepoMesh XRPL anchor node |

Types: `RepomeshResult`, `RepomeshTrustScore`, `RepomeshConfig`.

## @cognate/node

Not published to npm; runs from the repository or the GHCR container image on port 4000.

### Server, signing & replay exports

| Export | Role |
|--------|------|
| `createCognateServer(ctx)` | Create the HTTP governance server (`ServerContext` supports `replayStore`, `tenantRootsPath`, `tenantRoots`, `signedRequests`, `requireEvaluationCitations`, `verifyRelease`, `releaseFailOn`) |
| `createReplayStore(windowMs?)` | Built-in in-memory 600 s `(agentId, nonce)` `ReplayStore` factory (default for single-process deployments) |
| `verifySignedRequest` / `verifySignedRequestAsync` | Verify `cognate-request-v1` Ed25519 signatures synchronously or against an `AsyncReplayStore` (`PluggableReplayStore`) |
| `createSignedClient` / `signHttpRequest` | Client helpers that canonicalize bodies with RFC 8785 JCS, sign requests, and sync clock offset from `GET /health` |
| `generateEd25519KeyPair` / `deriveKid` / `tryDeriveKid` | Ed25519 key material generation and SHA-256 `kid` derivation |
| `buildCanonicalRequestString` / `canonicalizeJsonBody` / `isJcsCanonicalJsonBytes` / `signCanonicalRequest` / `verifyCanonicalRequestSignature` | Low-level `cognate-request-v1` signing and verification primitives |
| `loadTenantRootsConfig` / `validateTenantRootsList` / `validateSignedRequestsConfig` / `signedRequestsConfigFromEnv` | Startup validation for operator tenant roots and sunset-gated `log` mode |

### HTTP endpoints (14 routes)

- `GET /health` — Public health check (`status`, `service`, `mode: "api"`, `serverTime`)
- `GET /events/:eventId` — Signed read returning a tenant-visible event with Attestia Merkle inclusion proof and root
- `POST /policy/evaluate` — Evaluate policy and append `cognate.policy.evaluated`
- `POST /registry/models` — Register a model
- `POST /registry/versions/:id` — Register or transition a version (RepoMesh gate on `approved → deployed`)
- `POST /registry/versions/:id/evaluations` — Record an evaluation and append `cognate.evaluation.recorded`
- `POST /identity/agents` — Register an agent (`delegate` or tenant root bootstrap)
- `POST /identity/agents/:id/key` — Rotate an agent's or human principal's Ed25519 key
- `POST /identity/agents/:id/revoke` — Revoke an agent and invalidate its keys
- `POST /identity/grants` — Request a pending capability grant
- `POST /identity/grants/:id/approve` — Approve a grant (`delegate`; no self-approval)
- `POST /identity/grants/:id/vc` — Export an approved grant as an unsigned W3C VC 2.0
- `POST /prompts` — Log an encrypted prompt and append `cognate.prompt.logged`
- `POST /prompts/:id/outputs` — Log an encrypted output and append `cognate.output.logged`

### Tenant scoping

Every `POST` acts in the authenticated agent's tenant.

| Request names | Answer |
|---------------|--------|
| A record for another tenant (model, version, prompt, output, policy or its context, agent, grant) | 400 `registry.tenant-mismatch`, `prompts.tenant-mismatch`, `policy.tenant-mismatch` or `identity.tenant-mismatch` |
| Another tenant's version, model, prompt, agent or grant by id | The same 404 a missing id gets |
| A body id that differs from the path id | 400 `registry.version-id-mismatch` or `prompts.prompt-id-mismatch` |

A missing id is 404: `VERSION_NOT_FOUND`, `MODEL_NOT_FOUND`, `store.prompt-not-found`, `identity.agent-not-found`, `identity.grant-not-found`, `vc.grant-not-found`. Every write (`POST`) and `GET /events/:eventId` is authenticated with `cognate-request-v1` Ed25519 signatures, and body actor fields must match the verified signer (`403 auth.actor-mismatch`).

## @cognate/types

Shared types only. Notable nouns: `Model`, `ModelVersion`, `RunPreRegistration`, `RunOutcome`, `RunCost`, `RunCostBasis`, `RunStatus`, `RunRetirement`, `Policy`, `PolicyRule`, `DatasetRef`, `TenantRootKeyEntry`, `TenantRootsConfig`, `SignedRequestsMode`, and the branded ids `HashId`, `Timestamp`, `TenantId`, `ActorId`.

Model architectures: `transformer`, `diffusion`, `mamba`, `rnn`, `cnn`, `hybrid`, `other`.

Policy rule types: `content-filter`, `capability-limit`, `rate-limit`, `guardrail`, `composite`.
