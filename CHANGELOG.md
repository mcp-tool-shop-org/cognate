# Changelog

All notable changes to Cognate are documented in this file.

## [1.2.0] - 2026-12-29

Minor release hardening VC 2.0 canonicalization, capability/scope authorization, Ed25519 single-flight replay protection, incremental Merkle proof indexing, HAMT persistent prompt storage, non-root Docker + GHCR SLSA provenance, WCAG 2.2 AA docs site, and upgrading to `@mcptoolshop/attestia@^2.3.0` and `@mcptoolshop/repomesh@^2.6.0`.

### Added

- **Upgraded Attestia 2.3 & RepoMesh 2.6 integration (`@cognate/repomesh-bridge`, `@cognate/node`):** Upgraded to `@mcptoolshop/attestia@^2.3.0` and `@mcptoolshop/repomesh@^2.6.0`, removed obsolete ambient `repomesh.d.ts`, wired `computeVerifyAllResult`, `createVerifyContext`, `failOn`, and offline run-attestation builders, and standardized all 5 Cognate event producers to emit `"cognate"` (`hashStoredEventLeaf` for hash-chained logs) ([#37](https://github.com/mcp-tool-shop-org/cognate/pull/37), [#38](https://github.com/mcp-tool-shop-org/cognate/pull/38)).
- **Persistent HAMT prompt store, OCC & incremental proof index (`@cognate/prompt-store`, `@cognate/node`):** Added 32-way HAMT `PersistentMap` prompt store, canonical `COGNATE_STREAM_SUFFIXES` (including `"runs"`), optimistic concurrency `expectedVersion`, two-level FIFO tenant/slice locks, dirty-slice async coalesced snapshots (zero writes on `/vc`), and `O(log N)` incremental `EventProofIndex` ([#37](https://github.com/mcp-tool-shop-org/cognate/pull/37), [#38](https://github.com/mcp-tool-shop-org/cognate/pull/38)).
- **Release & GHCR provenance parity (`release.yml`, `docker.yml`):** Added Atlas, SPDX, site-version, and `pnpm audit --prod` gates in `release.yml`, packed and SLSA-attested the tarball before `npm publish`, removed the duplicate `release: published` Docker trigger, and emitted GHCR SLSA build provenance attestations ([#36](https://github.com/mcp-tool-shop-org/cognate/pull/36)).

### Security

- **VC 2.0 recursive canonicalization & full route capability authorization (`@cognate/agent-identity`, `@cognate/node`):** Fixed VC 2.0 recursive canonicalization with 15-field tamper regression + Ed25519 sign/verify, added synchronous single-flight Ed25519 replay guards, and enforced full capability/scope/constraint authorization across all 14 routes ([#37](https://github.com/mcp-tool-shop-org/cognate/pull/37), [#38](https://github.com/mcp-tool-shop-org/cognate/pull/38)).
- **Non-root container & zero site advisories (`Dockerfile`, `site/`):** Switched `@cognate/node` container to non-root `USER node`, digest-pinned Caddy, resolved all Starlight site advisories to `0 vulnerabilities`, and repaired strict-UTF-8 `node.json` matching RepoMesh byte-for-byte ([#36](https://github.com/mcp-tool-shop-org/cognate/pull/36), [#37](https://github.com/mcp-tool-shop-org/cognate/pull/37)).

### Fixed

- **WCAG 2.2 AA site accessibility, coverage & docs reconciliation (`site/`, `packages/node/`, `specs/`):** Delivered WCAG 2.2 AA contrast, Search override, keyboard-scrollable code/tables, and `logo.alt: ''` across all 8 site pages; raised `@cognate/node` coverage floor from `84%` to `92%` (`96.04%` stmts / `93.12%` branch); switched to deterministic fake timers; pinned `check-bundle-types.mjs`; and reconciled RFC-010, handbook, and governance docs ([#36](https://github.com/mcp-tool-shop-org/cognate/pull/36)–[#38](https://github.com/mcp-tool-shop-org/cognate/pull/38)).

## [1.1.2] - 2026-12-10

Patch release adding distributed replay-store extensibility, hardened TLS 1.2/1.3 reverse-proxy Compose templates, KMS/DEK rotation docs, per-file SPDX CI enforcement, and OpenSSF governance artifacts. No breaking changes to the HTTP API, signed-request format, or event and attestation formats.

### Security & Ops

- **Pluggable distributed `AsyncReplayStore`** ([#33](https://github.com/mcp-tool-shop-org/cognate/pull/33)):
  - Added `AsyncReplayStore` interface and `verifySignedRequestAsync` in `@cognate/node`, wired through `ServerContext.replayStore` with cross-replica replay regression tests (`packages/node/tests/replay-store.test.ts`). Single-process deployments keep the built-in in-memory `createReplayStore()` as the default; multi-replica clusters can back nonce deduplication with Redis/PostgreSQL.
- **Hardened TLS 1.2/1.3 Compose & Caddy templates** ([#33](https://github.com/mcp-tool-shop-org/cognate/pull/33)):
  - Hardened `Caddyfile` (`protocols tls1.2 tls1.3`, HSTS, CSP, `X-Content-Type-Options`, `X-Frame-Options`, `Permissions-Policy`), `docker-compose.prod.yml`, and `docker-compose.tls.yml` (`internal: true` network, `read_only: true`, `cap_drop: [ALL]`, read-only `COGNATE_TENANT_ROOTS_PATH` mount).
  - Documented TLS termination, shared replay stores, and external KMS/Vault DEK rotation in `SECURITY.md` and `site/src/content/docs/handbook/security.md`.
- **Per-file SPDX headers & governance documentation** ([#34](https://github.com/mcp-tool-shop-org/cognate/pull/34)):
  - Added `scripts/check-spdx.mjs` enforcing `Copyright (c) 2026 MCP Tool Shop` and `SPDX-License-Identifier: MIT` across all tracked `.ts`/`.mjs` files in CI.
  - Added `MAINTAINERS.md`, `GOVERNANCE.md`, and `ROADMAP.md`, and updated `CONTRIBUTING.md` for OpenSSF Silver/Gold & OSPS Baseline Level 2 readiness.

### Fixed

- **Dynamic landing-page version binding**: bound `site/src/site-config.ts` to root `package.json`, triggered `pages.yml` on `package.json`, and added `scripts/check-site-version.mjs` CI drift guard.
- **Monorepo publish surface hygiene**: marked internal inlined `@cognate/*` workspace packages `"private": true` so `shipcheck pack` Gate H verifies only the published `@mcptoolshop/cognate` bundle tarball.

### Docs

- Synced `README.md`, Starlight handbook (`index.md`, `whats-new.md`), and all 7 translated READMEs for `v1.1.2` (`506` tests).

## [1.1.1] - 2026-12-08

Patch release hardening OpenSSF Scorecard compliance, supply-chain pinning, property fuzzing, and HTTP error handling. No changes to the HTTP API, signed-request format, or event and attestation formats.

### Security

- **Prevent stack trace exposure in `@cognate/node` HTTP responses** (`#31`): errors returned from routes and server handlers omit internal stack traces and raw exception details.
- **Dependency advisory remediation** (`#25`, `#28`): added `pnpm-workspace.yaml` overrides for `ws` (`>=8.0.0 <8.23.0` -> `8.23.1`) and `esbuild` (`>=0.27.3 <0.28.1` -> `0.28.2`), and bumped `astro` in `site/` to `^7.4.14`.
- **OpenSSF Scorecard & supply-chain hardening** (`#29`, `#30`, `#31`): added `.github/workflows/scorecard.yml`, `.github/dependabot.yml`, `CONTRIBUTING.md`, SHA-pinned GitHub Actions, `persist-credentials: false`, explicit least-privilege workflow `permissions`, hardened `Dockerfile` / `SECURITY.md`, and added the OpenSSF Best Practices badge.

### Tests

- **Property-based fuzzing suites** (`#30`): added `fast-check` fuzz suites across `civility-kernel`, `model-registry`, `node`, `policy`, and `prompt-store`.

### CI

- **Release & CI improvements** (`#24`, `#26`, `#27`, `#30`): added `workflow_dispatch` fallback to `release.yml`, staged immutable draft GitHub Releases with Sigstore SLSA build provenance (`actions/attest-build-provenance`), gated `docker.yml` push on tag refs after release success, and pinned Atlas `1.28.0`.

## [1.1.0] - 2026-10-28

1.1.0 adds plan selection before an agent acts, alongside the existing gate on each event, and fixes the bundle's type declarations for npm consumers. Nothing in the HTTP API, the signed-request format or the event and attestation format changes, so a 1.0.0 caller keeps working.

### Added

- **`@cognate/civility-kernel`, plan selection before an agent acts** (`@mcptoolshop/cognate/civility-kernel`, and the `civilityKernel` namespace on the root entry). It filters candidate plans by hard constraints, scores the rest by preference weights, and returns `EXECUTE` with the chosen plan, `ASK_USER`, or `NO_VALID_PLAN`, with a trace of why. It is imported from `@mcptoolshop/civility-kernel@1.1.0` (the archived `prototypes` monorepo at `3359fd0`) with its 143 tests and its changelog, and fixed on the way in:
  - **The compile cache keyed on the policy's version only**, so two policies with the same version and context but different weights or constraints got the first one's compiled policy. The module-level cache is gone: every compile is computed fresh and returns its own object. `computeCacheKey` now covers the whole policy in RFC 8785 canonical form.
  - **Decisions can be reproduced.** `decide` and `decideAsync` (and the kernel's wrappers) take optional `{ decisionId, timestamp }`; with both, the same inputs give a byte-identical trace. Without them, a random UUID and the current time are used, as before.
  - **A failed plan's `utility` is `null`, not `-Infinity`.** `JSON.stringify` and RFC 8785 write `-Infinity` as `null`, so a trace didn't survive a JSON round-trip unchanged.
- **`attestDecision` and `computeDecisionDigests`.** `computeDecisionDigests(trace, chosenPlan?)` returns `decisionSha256`, `policySha256` and `planSha256` (SHA-256 over RFC 8785 JSON, 64 lowercase hex characters), the form `preRegisterRun` accepts for `planSha256` and `decisionSha256`. It refuses a plan the trace didn't choose, and any non-finite number. `attestDecision(config, trace, chosenPlan?)` appends `cognate.policy.decided` to `cognate-<tenantId>-policy` with the digests and the decision's outline (outcome, chosen plan id, context rules that fired, constraint ids each failed plan broke), never plan steps or constraint reasons, and returns nothing unless the append succeeds. The event is on a stream `GET /events/:eventId` already proves, and a test proves one with `proveRecordedEvent`.
- `zod` is a runtime dependency of `@mcptoolshop/cognate`, for the kernel's policy and constraint validation.

### Fixed

- **`@mcptoolshop/cognate`'s type declarations resolve for npm consumers.** The bundle inlines the `@cognate/*` workspace packages and attestia into its JS, but its `.d.ts` files still imported them by name, and none of them installs with the bundle: a TypeScript consumer got unresolved types on every subpath. The published 1.0.0 has the same defect. The build now copies each imported package's own compiled declarations into `dist/_types/` and points the imports there (`packages/cognate/scripts/vendor-types.mjs`); the JS output is unchanged. The only modules the declarations still import are the bundle's runtime dependencies (`zod`; `@mcptoolshop/repomesh` is declared but not imported by any declaration).

### Tests

- `@cognate/civility-kernel`: 164 tests (143 ported, 21 new), coverage 91.9% of lines, floor 90. `@cognate/node`: an inclusion-proof test for an attested decision. The bundle smoke test checks the new subpath and namespace.
- `scripts/check-bundle-types.mjs`, a CI step: it packs the bundle as `release.yml` publishes it, installs it into an empty project with only `typescript` and `@types/node`, and runs strict `tsc --noEmit` under `moduleResolution` `bundler` and `node16` on a file importing a type and a value from the root entry and every subpath. It also fails if an entry declaration mentions `@cognate/`, or any declaration imports a module that is neither relative nor a runtime dependency. On the build before this fix it fails (54 type errors across the two settings); after it, it passes.
- 490 tests pass across the workspace (civility-kernel 164, node 157, model-registry 58, policy 47, agent-identity 29, prompt-store 24, repomesh-bridge 9, cognate 2). Line coverage is 91.9% in civility-kernel, 94.3% in node, 93.4% in policy, 99.6% in model-registry and 100% in agent-identity, prompt-store and repomesh-bridge, and each of those seven packages has a vitest line floor of 90 or above, which meets the org's 90% bar. `@cognate/types` holds types only, and the bundle is covered by its smoke tests.

### Docs

- The README, the handbook, HANDBOOK.md and the landing page are brought current for 1.1.0: a "What's new in 1.1.0" section and handbook entry, civility-kernel in the package tables, the architecture page and the reference, the `./civility-kernel` subpath in every list of subpaths, the two stages (choose a plan, then gate each event), and the measured test counts and coverage.

### CI

- `ci.yml` runs on a push that changes any `.mjs` file (`"**/*.mjs"` in `on.push.paths`), so a change to `packages/cognate/scripts/vendor-types.mjs` or `scripts/check-bundle-types.mjs` alone is tested.

## [1.0.0] - 2026-10-25

The first release since 0.1.8. 0.2.0 and 0.3.0 were never published separately; their changes, listed here and under 0.2.0, ship in 1.0.0. From 1.0, versions follow semantic versioning: a change that breaks the HTTP API, the signed-request format or the event and attestation format comes with a new major version.

### Fixed

- **`docker compose up` and a bare `node dist/index.js` no longer die on an uncaught error when the tenant roots file is missing.** A configuration error at startup now prints one JSON line on stderr in the API's error shape (`{"ok":false,"error":{"code","message","hint"}}`) and exits 1, with no stack trace unless `COGNATE_DEBUG=1` or `--debug` is set. `docker-compose.yml` sets `COGNATE_TENANT_ROOTS_PATH` and shows, as a commented volume, how to mount an operator-supplied roots file; no root key ships in the repository or image.

### Docs

- The README, the handbook and the landing page are brought current for 1.0.0: a "What's new in 1.0.0" section and handbook page, the version and status, all seven packages (with `@cognate/repomesh-bridge` and `@cognate/node`), test counts and measured coverage (316 tests at release), and a threat-model entry for the tenant root key. The authentication sections say what 1.0.0 enforces and what is not in it yet, without internal PR labels.
- **A quickstart that runs.** The README's npm example (`npm install @mcptoolshop/cognate`, then a policy evaluated from `@mcptoolshop/cognate/policy`) prints `deny` as written. `scripts/make-tenant-root.mjs <tenantId>` makes a new random tenant root key (`tenant-roots.json` and `tenant-root.secret.json`, both gitignored; it refuses to replace either file unless `--force` is given, since the old private seed cannot be recovered), so the server starts from a clone in three commands, and the Docker section gives the `docker-compose.override.yml` that mounts the roots file. The landing page's install and code cards use the npm names, and the docs say `@cognate/node` runs from the repository or the image, not from npm.
- SECURITY.md and the handbook: the latest 1.x release receives security fixes; versions before 1.0 do not.
- The README, SECURITY.md and the handbook say what rotating a human principal's key means: after the tenant root rotates a human delegate's key, the root holds that delegate's authority, including minting new delegates. They also say the root rotates a human or agent principal's key and revokes any principal, and that revoking every active `delegate` leaves the tenant with no active `delegate`, when the root can mint one directly. They say a root derived from a test seed must never be configured in production, and that startup refuses only the repository's own test root keys.

### Tests

- `@cognate/policy` enforces the org's 90% line-coverage floor. It measures 93.4% (coverage 93.4%, floor 90, target 90).

### Security

- **Ed25519 request signing (`cognate-request-v1`), replay protection, actor binding, and privilege-escalation guards on `@cognate/node` (PR a).**
  - **Request signing (`packages/node/src/middleware/signature.ts`).** Every write (`POST`) and every authenticated read (`GET /events/:eventId`) requires five headers (`X-Agent-Id`, `X-Timestamp`, `X-Nonce`, `X-Key-Id`, `X-Signature`) and an Ed25519 signature (`node:crypto`) over the 8-line `cognate-request-v1` canonical UTF-8 string (`cognate-request-v1\n<METHOD>\n<PATH>\n<BODY_SHA256>\n<X-Timestamp>\n<X-Nonce>\n<X-Agent-Id>\n<X-Key-Id>`). Header and path fields obey a strict single-line ASCII grammar (`X-Timestamp` is `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$`; `normalizeRequestPathname` normalizes the request pathname once before signed-path rules and route dispatch, refusing dot segments, backslashes, double encoding, and percent-encoded `.`, `/`, or `\` with `400 auth.invalid-path`). Request bodies are buffered as raw bytes under a 1 MiB limit before `JSON.parse`, verified to be RFC 8785 JCS-canonical (`400 auth.body-not-canonical` otherwise), and hashed over those exact bytes. `kid` is the 64-character lowercase hex SHA-256 of the raw 32-byte Ed25519 public key.
  - **Ordered replay protection and uniform 401.** Timestamps must fall within ±300 s of server time, and capability expiry, grant `approvedAt`, and policy `evaluatedAt` are evaluated using server time rather than request body timestamps. The in-memory replay store checks `(agentId, nonce)` read-only via a single `O(1)` lookup and expiry comparison before signature verification, inserts it and prunes expired entries in `recordVerified` only after verification succeeds (so an invalid signature cannot burn a nonce), and retains it inclusively through `max(now, timestamp) + 300 s` across the full 600 s validity span. Early authentication refusals after header grammar validation execute one `O(1)` replay-store lookup and one dummy Ed25519 verification against a fixed dummy public key, and every pre-signature authentication failure returns the same byte-identical `401` body (`code: "auth.unauthenticated"`).
  - **Actor binding across all routes (`403 auth.actor-mismatch`) and version registration attestation.** The actor recorded by every route is derived from the verified signer and checked before RepoMesh or any Attestia append: `POST /registry/versions/:id` (requires initial `status: "registered"` with `400 INVALID_INITIAL_VERSION_STATUS`, appends `cognate.model.version.registered` with the signer as actor on registration, and binds `transition.actorId` on transitions), `POST /registry/versions/:id/evaluations` (`evaluation.evaluator`), `POST /identity/grants` (`grant.requestedBy` and `grant.capability.grantedBy`), `POST /identity/grants/:id/approve` (`approverId`), `POST /identity/agents` (`agent.owner`), `POST /prompts` (`prompt.agentId`, defaulting `null` to the signer, and recording `actorId` on `cognate.prompt.logged` and `cognate.output.logged`), `POST /registry/models` (`model.owner`), and `POST /policy/evaluate` (`context.actorId`, `context.agentId`, and `context.agentCapabilities` checked against the identity registry at server time). Under PR (a), any sign-off-gated action must be signed by the authorizing principal itself; detached `cognate-approval-v1` approvals land in PR (b).
  - **Privilege escalation guards (Ruling 5a–5e) and tenant root key bootstrap.**
    - `5a`: `POST /identity/agents` requires `delegate`, refuses pre-populated `agent.capabilities` (`403 auth.capabilities-not-allowed`) except during the tenant root key's bootstrap of the tenant's first `delegate`, refuses registering any `agent.id` matching a configured tenant root `actorId` (`403 auth.reserved-root-actor-id`), and requires a valid 43-character base64url Ed25519 `publicKey`.
    - `5b`: `POST /identity/grants/:id/approve` requires an active `delegate` capability at server time, refuses self-approval (`approverId === grant.agentId`, `403 auth.self-approval-forbidden`), and sets `capability.grantedBy = approverId`.
    - `5c`: A `principal: "agent"` cannot register a `principal: "human"` record (`403 auth.escalation-forbidden`).
    - `5d`: A `principal: "agent"` cannot request or approve a `delegate` capability grant (`403 auth.escalation-forbidden`).
    - `5e`: Key rotation (`POST /identity/agents/:id/key`) and revocation (`POST /identity/agents/:id/revoke`) are enforced; an `owner` cannot rotate a `principal: "human"`'s key (`403 auth.escalation-forbidden`), and rotated-out/revoked `kid`s are immediately refused (`401 auth.unauthenticated`).
    - Operator-supplied per-tenant root public keys are loaded via `tenantRootsPath` or `COGNATE_TENANT_ROOTS_PATH` (`loadTenantRootsConfig`; no root keys ship in the repository or Docker image, startup in `enforce` mode requires operator-supplied roots with distinct `actorId`s, configured public keys are checked against all test fixture derivations as well as the entry's own tenant id, and test-only fixture keys require the context option `allowTestOnlyRoots: true` and log a startup warning when accepted). Root keys are resolved before agent records and mint or approve a `delegate` capability directly only at bootstrap while the tenant has no active `delegate` (`403 auth.bootstrap-already-completed` thereafter), while keeping their standing recovery powers after bootstrap (rotating a human or agent principal's key, revoking any principal, and approving non-delegate grants).
  - **Sunset-gated `log` mode.** `signedRequests` defaults to `"enforce"`. Starting in `"log"` mode requires `signedRequestsLogUntil` (`COGNATE_SIGNED_REQUESTS_LOG_UNTIL`) set to a future RFC 3339 UTC timestamp at most 14 days away; unsigned requests are refused after sunset, `/identity/*` routes require signatures even in `"log"` mode, and unsigned events in `"log"` mode are marked `unsigned: true` with a sanitized warning (`{ method, pathname, agentId, code }`).
  - **Hashed-identifier value checks.** Plaintext account-naming values on `agent.id`, `agent.owner`, `agent.name`, `model.owner`, `model.name`, `transition.actorId`, `evaluation.evaluator`, `grant.requestedBy`, `approverId`, and `policy.approvedBy` are refused (`400 PLAINTEXT_ACCOUNT_IDENTIFIER`) while the `owner` property key on `Agent` and `Model` remains allowed, and `ModelVersion.repo` must be stored as `sha256:<64 lowercase hex>`.
  - **Clock-offset sync and Node client signing helper.** `GET /health` returns `serverTime`, and `signHttpRequest` / `createSignedClient` (`packages/node/src/client.ts`) canonicalize bodies with JCS, sign requests, sync clock offset from `/health`, and retry once on `401`.

### Changed (breaking)

- **Unsigned HTTP writes and `/events/:eventId` reads are refused by default (`401 auth.unauthenticated`).** Callers must register an Ed25519 `publicKey` on each `Agent` and sign requests with `cognate-request-v1` headers (`signHttpRequest` / `createSignedClient`), or configure a temporary `signedRequests: "log"` window (at most 14 days via `COGNATE_SIGNED_REQUESTS_LOG_UNTIL`) for non-`/identity/*` routes during migration.
- **`ModelVersion.repo` must be a `sha256:<64 lowercase hex>` digest.** Plaintext `owner/repo` strings on `ModelVersion.repo` are rejected with `PLAINTEXT_ACCOUNT_IDENTIFIER`.
- **`json-canonicalize` is a direct dependency of `@cognate/node` and `@cognate/types`.**

### Security (earlier in this release)

- **`@cognate/node` scopes every route to the authenticated agent's tenant.** Before, a caller authenticated in one
  tenant could act in another: transition its versions, record evaluations on them, register models and versions in
  it, log prompts and outputs and policy decisions to its event streams, and register agents and grants in it. Routes
  either took the tenant from the request body or never compared it with the stored record. Now every POST acts in
  the caller's tenant (`packages/node/src/tenant.ts`):
  - A record that names another tenant is refused with 400: `registry.tenant-mismatch` (model, version),
    `prompts.tenant-mismatch` (prompt, output), `policy.tenant-mismatch` (the context and the policy) and
    `identity.tenant-mismatch` (agent, grant).
  - An id that belongs to another tenant gets exactly the answer a missing id gets, so the caller can't learn that it
    exists. That covers a version (transition, evaluation), the model a new version names, the prompt an output
    names, the agent a grant names, and a grant to approve or export.
  - The refusal comes before RepoMesh is asked and before anything is appended.
  - The path id and the body id must agree when registering a version (`registry.version-id-mismatch`) and when
    logging an output (`prompts.prompt-id-mismatch`).
- **Tenant scoping on its own was not enough.** It still took the caller's identity as given. The signed requests
  above, in this same release, make the server verify who the caller is.
- **Ids are global across tenants.** Registering a model, version, prompt, output, agent or grant whose id another
  tenant already holds is refused as a duplicate, which still shows that the id is taken.
- **A tenant's first agent is seeded, not posted.** Every POST needs an existing agent, and an agent registers agents
  only into its own tenant, so a new tenant's first agent goes into the agents snapshot (`COGNATE_AGENT_REGISTRY_PATH`,
  `/app/data/cognate/agents.json` in Docker) before the server starts.

### Added

- **A model version can carry any number of evaluations, and a decision cites the ones it rests on.** Before, the only
  way to record an evaluation was the `registered → evaluated` transition, so a second evaluation (a replication, a
  pooled result) had nowhere to go: `evaluated → evaluated` was refused. A decision built on a run and a replication
  that disagreed couldn't be recorded.
  - `@cognate/model-registry`: `recordEvaluation`, `getEvaluations` and `attestEvaluation`, using the `Evaluation`
    type from `@cognate/types`. `attestEvaluation` appends `cognate.evaluation.recorded` to
    `cognate-<tenant>-evaluations`, and returns the new state only after the append succeeds. It refuses an
    evaluation whose tenant isn't the config's, as the runs path does. Recording is not a transition. A rejected or
    retired version takes no more evaluations.
  - `transitionVersion` and `attestTransitionVersion` take an optional `{ evaluationIds }`. Each cited id must be an
    evaluation recorded on that version, and the list can't be empty. The ids are recorded on the transition, sent in
    the event, and bound into its lineage hash. A transition that cites nothing is recorded, sent and hashed exactly as
    before.
  - `@cognate/node`: `POST /registry/versions/:id/evaluations` records an evaluation (201, with the event id). It
    checks the agent, that the evaluation names this version, and that the evaluation's tenant is the caller's and
    the version's. `POST /registry/versions/:id` passes `evaluationIds` through, and refuses one that is not an array
    of strings (`registry.invalid-evaluation-ids`) rather than dropping it. Evaluation events get inclusion proofs from
    `GET /events/:eventId`. Snapshot reload keeps recorded evaluations, so a citation still resolves after a restart.
    It keeps the pre-registered runs and run outcomes too, which reload had also dropped.
  - **Record an evaluation, then transition citing it.** Recording never moves the version, so every call is one
    append and the log can't be left half-written.
  - **`requireEvaluationCitations`, a setting:** `false` (default: no citations required, so every existing caller
    keeps working), `"decisions"` (moves to `approved` or `rejected` must cite) or `"all"` (every transition must).
    It's a transition option in model-registry and `ServerContext.requireEvaluationCitations` in node. The entry
    point reads it from `COGNATE_REQUIRE_EVALUATION_CITATIONS` and refuses to start on any other value.
  - New error codes: `EVALUATION_ALREADY_RECORDED`, `EVALUATION_TENANT_MISMATCH`, `EVALUATION_ON_CLOSED_VERSION`,
    `EVALUATION_NOT_FOUND`, `EVALUATION_IDS_EMPTY`, `EVALUATION_CITATION_REQUIRED` and `INVALID_CITATION_RULE`.

### Changed

- **`@cognate/node` answers a missing id with 404, not 400:** `VERSION_NOT_FOUND`, `MODEL_NOT_FOUND`,
  `store.prompt-not-found`, `identity.agent-not-found`, `identity.grant-not-found` and `vc.grant-not-found`. The
  codes and bodies are unchanged.
- **Test toolchain: vitest 1.6 to 4.1.12, with vite 8.3.5 declared as its peer.** It clears the high and critical
  advisories in the dev tree (vitest, vite, tinypool, source-map-js) with no ignores or overrides; `pnpm audit
  --audit-level high` over the whole tree is clean. Every test passes unchanged, and the coverage floors are
  unchanged. vitest 4 measures coverage differently, so the figures moved (node lines 93.59 to 90.85).
- **An approved version can be rejected before it is deployed** (`approved → rejected`), for example when a
  replication reverses the evaluation the approval rested on. Deployed and retired versions are unchanged.
- `@cognate/node` enforces the org's 90% line-coverage floor. It measures 93.0%. `@cognate/model-registry` keeps
  the 98% floor set with the run records, and measures 98.8% with evaluations.

## [0.2.0] - 2026-10-24

Not published separately; these changes ship in 1.0.0.

### Added

- **`RunPreRegistration` and `RunOutcome` types in `@cognate/types`.** `RunPreRegistration` records `planSha256`, `decisionSha256`, `caps`, `plannedCard`, `approvedBy`, `registeredAt`, and optional SHA-256 identifier fields (`ggufRepoSha256`, `hostedRepoSha256`, `repoSha256`, `ggufSourceSha256`, `hfRepoSha256`, `githubOwnerSha256`, `ownerSha256`, `repoOwnerSha256`, `githubUserSha256`, `hfOwnerSha256`, `usernameSha256`, `accountSha256`, `emailSha256`, `authorEmailSha256`, `homePathSha256`). `RunOutcome` records `status` (`in_progress`, `completed`, `cancelled`, `lost`), optional `retirement` (`RunRetirement`: `reason: string`, optional `retiredAt`, `retiredBy`, `sha256`) and `retirementReason?: string | null`, `startedAt`, `endedAt`, `recordedAt`, `outcomeSha256`, and `cost` (`unitsSpent`, `rate`, `basis: "rate_x_runtime" | "measured" | "estimate" | "pending" | "zero"`). A run never records account balances (`startBalance`, `endBalance`, or any `*balance*` key): a persistent account balance across runs is a fingerprint of the operator's billing account, whereas the run's own `unitsSpent`, `rate`, and `basis` record only what the run consumed. Compile-time guards (`ForbiddenPlaintextIdentifierKey`, `ForbiddenAccountBalanceKey`, `ForbidPlaintextAccountFields`) reject plaintext account-naming keys and balance fields at the type level.
- **Hashed-identifier enforcement (`isSha256Hex`, `validateHashedIdentifiers`, `validateRunPreRegistration`, `validateRunOutcome`) and pure run lifecycle functions (`preRegisterRun`, `recordRunOutcome`, `getRunPreRegistration`, `getRunOutcomes`) in `@cognate/model-registry`.** Every account-naming field on a run record must be a 64-character lowercase hex SHA-256 digest. Records carrying unhashed field keys (`ggufRepo`, `gguf_source`, `hostedRepo`, `hfRepo`, `repo`, `githubOwner`, `owner`, `repoOwner`, `githubUser`, `hfOwner`, `username`, `user`, `author`, `account`, `email`, `authorEmail`, `homePath`, `handle`), plaintext string values containing HuggingFace/GitHub owner-repo slugs, email addresses, `@handle` tokens, or OS home paths, or any key containing `balance` (`cost.basis === "balance"`, `startBalance`, `endBalance`, `startingBalance`, `remainingBalance`, etc.) are rejected with `RegistryError`. `recordRunOutcome` requires an existing `RunPreRegistration` in the registry snapshot (`PREREGISTRATION_NOT_FOUND`) and refuses any transition out of a terminal state (`completed`, `cancelled`, `lost` -> `INVALID_RUN_TRANSITION`).
- **`attestRunPreRegistered` and `attestRunCompleted` in `@cognate/model-registry`.** Both validate the run record and append `cognate.run.preregistered` and `cognate.run.completed` events to the `cognate-${tenantId}-runs` stream on Attestia's `EventStore` (`source: "external"`). Stateless `attestRunCompleted(config, outcome, preRegistration)` requires the `RunPreRegistration` argument (`PREREGISTRATION_NOT_FOUND` if omitted).

## [0.1.8] - 2026-10-14

### Security

- **`/policy/evaluate` can no longer be made to hang on a pattern.** The policy's regex `pattern` comes from the request body and ran on the server's event loop with no bound, so a pattern such as `(a+)+$` against a long run of `a` blocked every request. A pattern longer than 1,000 characters, a backreference, and a repeated group that contains a repetition (`(a+)+`, `((ab)+)*`) are now rejected before they run, and any other match is stopped after 100 ms. A rejected pattern does not match, as an invalid pattern already did, with the reason in the rule result. A pattern stopped by the time limit fails closed: the whole evaluation is `deny`, whatever the rule's action, with `regex timed out` in the reason and `timedOut` on the rule result, because someone who controls only the text can make a legitimate pattern time out. Ordinary patterns, including repeated alternations such as `(foo|bar)+`, are unchanged, and the text is not capped. `@cognate/policy` gains `@types/node` as a dev dependency for `node:vm`. (CodeQL `js/regex-injection`.)

## [0.1.7] - 2026-10-01

### Added
- `GET /events/:eventId` reads Attestia's log and returns the recorded event, an inclusion proof, and the root. The caller sends the same agent headers as a write. An id that is not in this tenant's log is a miss, and the body has no proof. The route does not call RepoMesh. An event that holds prompt or output text is not returned.

## [0.1.6] - 2026-10-01

### Added
- The HTTP server appends four acts to Attestia's JSONL log: a policy evaluation (a denial is an event), a version transition, a prompt, and an output. The response includes the event id. A failed append fails the call, and the prompt or transition is not kept.
- The registry, the grants, and the prompts snapshot to `COGNATE_MODEL_REGISTRY_PATH`, `COGNATE_AGENT_REGISTRY_PATH`, and `COGNATE_PROMPT_STORE_PATH`. Docker mounts those files, plus `ATTESTIA_EVENTS_FILE`, on `cognate-data`.
- Moving a version from `approved` to `deployed` on the HTTP server calls RepoMesh `verifyRelease` on the `repo` and `release` recorded on the version. A release that does not pass does not deploy, and a request that names a different release does not deploy either. The refusal is appended as `cognate.release.checked`. `transitionVersion` stays inside the state machine. `REPOMESH_FAIL_ON` defaults to `unverified` (only a PASS deploys); `fail` also allows UNVERIFIED. The image does not set a ledger URL.

## [0.1.5] - 2026-10-01

### Changed
- Model-registry and prompt-store appends write an Attestia `DomainEvent` (`source: "external"`) through the published `EventStore` type. The local `EventStore` interface and the `MerkleTree` `@ts-ignore` are gone.
- READMEs, the handbook, and the package description name Attestia, Cognate, and RepoMesh as three products. RepoMesh keeps its own ledger. `@cognate/repomesh-bridge` is the release check.

## [0.1.1] — 2026-09-28

### Added
- `@mcptoolshop/cognate` on npm. One package bundles types, policy, model-registry, agent-identity, and prompt-store. The `@cognate/*` names stay in the repo.
- `release.yml` publishes that package on a version tag through Trusted Publishing.

## [0.1.0] — 2026-09-28

### Added
- Initial scaffold with 5 packages: types, policy, model-registry, agent-identity, prompt-store.
- Pure-function policy evaluation engine with composite AND/OR, threshold, regex, and keyword rules.
- Model lifecycle state machine (registered → evaluated → approved → deployed → retired).
- Agent identity registry with capability grants, approvals, and revocations.
- Encrypted prompt/output store with AES-256-GCM utilities.
- Docker compose with persistent volumes.
- Multi-stage Dockerfile. Package builds call `pnpm exec tsc`, pnpm is pinned to 10.28.2, and the image serves `/health` until the governance HTTP API exists.
- GitHub Actions CI for build, test, typecheck, and dependency audit.
- GHCR publish workflow on GitHub release.
