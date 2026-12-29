# RFC-010 — AI Governance Extension

**Status:** Implemented (`v1.1.2` baseline)
**Author:** MCP Tool Shop
**Created:** 2026-09-28
**Updated:** 2026-12-29
**Target:** Cognate v1.1.2
**Depends on:** `@mcptoolshop/attestia` (`^2.1.3`) and `@mcptoolshop/repomesh` (`^2.3.1`)

---

## Summary

Extend Attestia's proof primitives into an AI-native domain: plan selection, policy evaluation, model lifecycle and governed run records, agent identity with Ed25519 request signing and W3C VC 2.0 export, and encrypted prompt/output attestation. Cognate sits beside Attestia's financial domains rather than inside them. It appends governance events directly to Attestia's `@attestia/event-store` and uses Attestia's Merkle inclusion proofs without maintaining a second event store. Release checks delegate to RepoMesh (`@mcptoolshop/repomesh`), which keeps its own RFC 6962 ledger and XRPL trust clock.

---

## Motivation

As AI agents gain autonomy, organizations need cryptographically verifiable records of what a model or agent was permitted to do, what it actually did, and who authorized it. Attestia proves that an event, transaction, or state transition happened on an append-only event store with Merkle proofs. Cognate proves AI truth on those same primitives while keeping RepoMesh separate as the release verification network.

Regulatory drivers:
- EU AI Act Article 12: automatic recording of events over system lifetime
- EU AI Act Article 14(5): identification of natural persons in verification
- NIST AI RMF: Govern · Map · Measure · Manage
- ISO/IEC 42001: AI management system requirements

---

## Architecture

Cognate ships as eight workspace packages plus the bundled npm package `@mcptoolshop/cognate` (which inlines the seven libraries and vendors their type declarations; `@cognate/node` runs from the repository or the GHCR container image):

```
┌─────────────────────────────────────────────────────────────────────────┐
│                             COGNATE v1.1.2                              │
│                                                                         │
│  ┌──────────────────────┐   Stage 1: Plan selection before acting       │
│  │ @cognate/civility-   │   EXECUTE | ASK_USER | NO_VALID_PLAN          │
│  │ kernel               │   computeDecisionDigests / attestDecision     │
│  └──────────┬───────────┘                                               │
│             │                                                           │
│  ┌──────────▼───────────┐   Stage 2: Per-event semantic policy gate     │
│  │ @cognate/policy      │   deny > quarantine > require-human-review    │
│  │                      │   > allow (pure, fail-closed, ReDoS-bounded)  │
│  └──────────┬───────────┘                                               │
│             │                                                           │
│  ┌──────────▼──────────┐ ┌─────────────────────┐ ┌───────────────────┐  │
│  │ @cognate/           │ │ @cognate/           │ │ @cognate/         │  │
│  │ model-registry      │ │ agent-identity      │ │ prompt-store      │  │
│  │ Models, versions,   │ │ Ed25519 keys,       │ │ Append-only       │  │
│  │ evals & run records │ │ grants & W3C VC 2.0 │ │ AES-256-GCM log   │  │
│  └──────────┬──────────┘ └──────────┬──────────┘ └─────────┬─────────┘  │
│             └───────────────────────┼──────────────────────┘            │
│  ┌──────────────────────────────────▼────────────────────────────────┐  │
│  │ @cognate/types  (shared domain types & hashed-identifier guards)  │  │
│  └──────────────────────────────────┬────────────────────────────────┘  │
│                                     │                                   │
│  ┌──────────────────────────────────▼────────────────────────────────┐  │
│  │ @cognate/node  (HTTP API on :4000, cognate-request-v1 Ed25519     │  │
│  │ signing, tenant scoping, ReplayStore/AsyncReplayStore, /events)   │  │
│  └────────────────┬────────────────────────────────┬─────────────────┘  │
│                   │                                │                    │
│   ┌───────────────▼────────────────┐   ┌───────────▼─────────────────┐  │
│   │ @mcptoolshop/attestia          │   │ @cognate/repomesh-bridge    │  │
│   │ event-store · proof            │   │ → @mcptoolshop/repomesh     │  │
│   │ (JSONL log + Merkle proofs)    │   │ (RFC 6962 release ledger)   │  │
│   └────────────────────────────────┘   └─────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## Domain Model

### Two-Stage Agent & Policy Governance

1. **Plan selection (`@cognate/civility-kernel`):** Before an agent acts, `createKernel().decide(context, plans, options?)` filters candidate plans against hard constraints (`no_irreversible_changes`, `max_spend_without_confirm`, `require_confirm_if`, plus custom constraints), scores surviving plans by policy preference weights, and returns `EXECUTE`, `ASK_USER` (when uncertainty exceeds `uncertaintyThreshold`), or `NO_VALID_PLAN`. Passing `{ decisionId, timestamp }` makes traces byte-reproducible. `computeDecisionDigests` produces RFC 8785 JCS SHA-256 digests (`decisionSha256`, `policySha256`, `planSha256`); `attestDecision` records `cognate.policy.decided` without ever writing plan steps to the log.
2. **Per-event policy evaluation (`@cognate/policy`):** `evaluatePolicy(policy, context)` evaluates pure rules against each event with caller-supplied timestamps. Precedence is `deny > quarantine > require-human-review > allow`. Regex patterns are guarded against catastrophic backtracking (length/nesting rejection and a 100 ms `node:vm` timeout that fails closed to `deny`).

| Rule Type | Example |
|-----------|---------|
| `content-filter` | Block prompts matching keywords or regex patterns |
| `capability-limit` | Require active agent capabilities or bounded spend |
| `rate-limit` | Enforce threshold metrics over `callsInWindow` / `spendInWindow` |
| `guardrail` | Evaluate custom safety thresholds or content conditions |
| `composite` | Combine conditions with `composite-and` / `composite-or` |

### Model Registry & Governed Run Records

A `Model` is a named entity owned by an actor; each `ModelVersion` records immutable `weightsHash`, `configHash`, `manifestHash`, `datasetRefs`, and optional RepoMesh `repo` (`sha256:<64 hex>`) and `release` bindings.

```
registered ──► evaluated ──► approved ──► deployed ──► retired
                   │             │
                   └──► rejected ◄──┘ (approval withdrawal before deploy)
```

- **Evaluations:** `recordEvaluation` / `attestEvaluation` attach any number of `Evaluation` records to a non-closed version without mutating lifecycle state. Transitions cite evaluations via `evaluationIds` (enforced via `requireEvaluationCitations`: `false | "decisions" | "all"`), and cited IDs are bound into the lineage hash (`buildTransitionProof`).
- **Deploy gate:** On `@cognate/node`, transitioning `approved → deployed` invokes `@cognate/repomesh-bridge` (`verifyRelease`) against the version's recorded `repo` and `release` and records `cognate.release.checked`. A release that fails verification does not deploy.
- **Governed run records:** `preRegisterRun` / `attestRunPreRegistered` record `RunPreRegistration` (`planSha256`, `decisionSha256`, `caps`, `plannedCard`, `approvedBy`, `registeredAt`) before execution; `recordRunOutcome` / `attestRunCompleted` close out `RunOutcome` (`status`: `in_progress | completed | cancelled | lost`, optional `retirement`, `outcomeSha256`, and per-run `cost` with `unitsSpent`, `rate`, `basis`). Both enforce `validateHashedIdentifiers`: account-naming identifiers must be 64-character lowercase hex SHA-256 digests, and account balance fields are forbidden at compile time and runtime.

### Agent Identity & W3C VC 2.0 Export

- Agents carry an Ed25519 `publicKey` (43-char base64url raw 32-byte key), derived `kid` (`sha256(rawPublicKey)`), `principal: "human" | "agent"`, `owner`, `status` (`active | suspended | revoked`), and `revokedKids`.
- Capability grants follow `requestGrant` (`status: "pending"`) → `approveGrant` or `rejectGrant`, plus `revokeCapability`. Self-approval (`approverId === grant.agentId`) is refused.
- Privilege escalation guards on `@cognate/node` enforce `delegate`-gated agent registration and grant approval, prohibit `principal: "agent"` from registering humans or granting `delegate`, prohibit owners from rotating a human principal's key, and restrict operator-supplied tenant root keys (`COGNATE_TENANT_ROOTS_PATH`) to bootstrapping the initial `delegate` while retaining recovery powers (key rotation, revocation, non-delegate grant approval).
- Approved grants can be exported as unsigned W3C Verifiable Credentials v2.0 (`exportGrantAsVC`, `attachProof`, `verifyProofStructure`, `canonicalizeCredential`, `hashCanonical`), or via `POST /identity/grants/:id/vc`.

### Prompt / Output Store

- Prompts and outputs are appended to an immutable store (`logPrompt` / `logOutput`, `attestLogPrompt` / `attestLogOutput`).
- Payloads are encrypted with tenant-keyed AES-256-GCM (`encrypt` / `decrypt`, `serializePayload` / `deserializePayload`), while SHA-256 `plaintextHash` (`hashPlaintext`) is stored for integrity. Plaintext prompt and output text are never written to Attestia events and are withheld if ever encountered during proof generation.

---

## Event Catalog (Shipped `v1.1.2` Events)

Cognate v1.1.2 emits **10** `cognate.*` domain events onto tenant-scoped Attestia streams (`cognate-<tenantId>-<suffix>`). All events use Attestia's `DomainEvent` shape (`type`, `metadata: { eventId, timestamp, actor, correlationId, source, causationId? }`, `payload`). Against `@mcptoolshop/attestia@^2.1.3`, `metadata.source` is currently `"external"` (migration to Attestia 2.2+'s dedicated `"cognate"` source is tracked alongside the Attestia upgrade).

| Event Type | Stream | Producer | Purpose |
|------------|--------|----------|---------|
| `cognate.policy.evaluated` | `cognate-<tenantId>-policy` | `@cognate/node` (`handlePolicy`) | Records policy evaluation verdict and matched/blocking rule IDs (no prompt text) |
| `cognate.policy.decided` | `cognate-<tenantId>-policy` | `@cognate/civility-kernel` (`attestDecision`) | Records plan selection outcome, RFC 8785 digests, and violated constraint IDs (no plan steps) |
| `cognate.evaluation.recorded` | `cognate-<tenantId>-evaluations` | `@cognate/model-registry` (`attestEvaluation`) | Records an evaluation attachment on a model version |
| `cognate.model.version.registered` | `cognate-<tenantId>-transitions` | `@cognate/model-registry` (`attestRegisterVersion`) | Records initial `registered` version creation with verified signer |
| `cognate.model.transitioned` | `cognate-<tenantId>-transitions` | `@cognate/model-registry` (`attestTransitionVersion`) | Records a lifecycle transition and any cited `evaluationIds` |
| `cognate.run.preregistered` | `cognate-<tenantId>-runs` | `@cognate/model-registry` (`attestRunPreRegistered`) | Records a hashed pre-registration before run launch |
| `cognate.run.completed` | `cognate-<tenantId>-runs` | `@cognate/model-registry` (`attestRunCompleted`) | Records a run outcome and per-run cost (no account balances) |
| `cognate.release.checked` | `cognate-<tenantId>-releases` | `@cognate/node` (`checkDeploy`) | Records a RepoMesh release verification check on `approved → deployed` |
| `cognate.prompt.logged` | `cognate-<tenantId>-prompts` | `@cognate/prompt-store` (`attestLogPrompt`) | Records prompt metadata and `plaintextHash` (never plaintext) |
| `cognate.output.logged` | `cognate-<tenantId>-outputs` | `@cognate/prompt-store` (`attestLogOutput`) | Records output metadata and `plaintextHash` (never plaintext) |

*(Note: Early v0.1.0 drafts proposed 18 `ai.*` event names and four RFC-003 intent types; those were superseded by the 10 `cognate.*` events and explicit approval/transition APIs shipped in v1.0.0–v1.1.2.)*

---

## Proof Verification & HTTP Protocol (`@cognate/node`)

- **Request signing (`cognate-request-v1`):** Every `POST` and `GET /events/:eventId` requires `X-Agent-Id`, `X-Timestamp` (±300 s), `X-Nonce` (600 s replay protection via default `createReplayStore()` or operator-supplied `AsyncReplayStore`), `X-Key-Id` (`kid`), and Ed25519 `X-Signature` over an 8-line canonical request string with RFC 8785 JCS-canonical UTF-8 POST bodies (`400 auth.body-not-canonical` otherwise) and a uniform `401 auth.unauthenticated` pre-signature refusal.
- **Tenant scoping:** Every route executes in the verified signer's tenant, binds body actor fields to the signer (`403 auth.actor-mismatch`), and returns opaque `404` responses for foreign-tenant IDs.
- **Inclusion proofs (`GET /events/:eventId`):** `proveRecordedEvent` sorts stored events by `globalPosition`, checks tenant stream visibility, withholds any event containing plaintext keys, builds an Attestia `MerkleTree` over event leaf hashes (`hashAttestation` in v1.1.2 on Attestia `^2.1.3`), verifies the inclusion proof against the tree root, and returns `{ event, proof, root, leafCount }`. Cryptographic tree construction (RFC 6962 domain separation / odd-leaf promotion) is owned by `@mcptoolshop/attestia/proof`; external verifiers must match the Attestia proof algorithm version in use.
- **HTTP surface:** 14 routes across `/health`, `/events/:eventId`, `/policy/evaluate`, `/registry/*`, `/identity/*`, and `/prompts/*` (enumerated in [SCORECARD.md](../SCORECARD.md) and the [handbook reference](../site/src/content/docs/handbook/reference.md)).

---

## Compliance Mapping

| Regulation | Attestia Primitive | Cognate Implementation |
|------------|-------------------|------------------------|
| EU AI Act Art 12 (logs) | Append-only JSONL event store & Merkle proofs | 10 `cognate.*` events + AES-256-GCM prompt/output store |
| EU AI Act Art 14(5) (human verification) | Signed actor-bound transitions | `approveGrant` (no self-approval) + human-gated `model-registry` transitions + `ASK_USER` kernel outcome |
| NIST AI RMF Govern | Immutable event log & verification | `@cognate/civility-kernel` hard constraints + `@cognate/policy` fail-closed rules |
| NIST AI RMF Map | — | `@cognate/model-registry` (models, versions, dataset refs) + `@cognate/agent-identity` |
| NIST AI RMF Measure | Deterministic replay & inclusion proofs | Multi-evaluation citations (`evaluationIds`) + `RunPreRegistration` / `RunOutcome` |
| NIST AI RMF Manage | External release & proof verification | RepoMesh `verifyRelease` deploy gate (`cognate.release.checked`) + key rotation/revocation |
| ISO/IEC 42001 | Verifiable governance evidence | Hashed model/decision/run records + W3C VC 2.0 capability grant export |

---

## Security Considerations

- Prompt/output encryption is **tenant-keyed** (AES-256-GCM); private tenant keys and Ed25519 signing keys are never stored in source or container images.
- Model weights hashes are recorded at registration (`weightsHash`, `configHash`, `manifestHash`); weights themselves live in external storage.
- `@cognate/node` runs as unprivileged `USER node` (uid 1000) in production containers behind TLS 1.2/1.3 reverse proxy termination (`docker-compose.prod.yml` with digest-pinned Caddy on an `internal: true` network).
- Policy evaluation is **pure** with ReDoS bounds (length/nesting checks + 100 ms VM timeout failing closed to `deny`).

---

## Planned / Out of Scope for v1.1.2

The following items from early design explorations are not shipped in v1.1.2 and remain tracked on [ROADMAP.md](../ROADMAP.md):

1. Detached multi-party approvals (`cognate-approval-v1`) and attested `cognate-<tenantId>-identity` streams.
2. Standalone offline event-stream & Merkle verification CLI.
3. Reference Redis/PostgreSQL `AsyncReplayStore` adapters and KMS envelope encryption providers.
4. Upgrading `@mcptoolshop/attestia` to `>=2.2.0` (`source: "cognate"` and `hashStoredEventLeaf` alignment).

---

## References

- [HANDBOOK.md](../HANDBOOK.md) · [SCORECARD.md](../SCORECARD.md) · [SECURITY.md](../SECURITY.md) · [ROADMAP.md](../ROADMAP.md)
- EU AI Act Article 12, 14
- NIST AI RMF 1.0
- ISO/IEC 42001:2023
- W3C Verifiable Credentials Data Model v2.0
- RFC 8785 (JSON Canonicalization Scheme)
