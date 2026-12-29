# Cognate Scorecard (`v1.1.2`)

## Build Status

| Package | Build | Tests | Line Coverage |
|---------|-------|-------|---------------|
| `@cognate/types` | Passing | N/A (types only) | N/A |
| `@cognate/policy` | Passing | 50 pass | **97.8%** (floor >= 90%) |
| `@cognate/civility-kernel` | Passing | 166 pass | **91.9%** (floor >= 90%) |
| `@cognate/model-registry` | Passing | 61 pass | **99.6%** (floor >= 98%) |
| `@cognate/agent-identity` | Passing | 29 pass | **100%** (floor >= 90%) |
| `@cognate/prompt-store` | Passing | 26 pass | **100%** (floor >= 90%) |
| `@cognate/repomesh-bridge` | Passing | 9 pass | **100%** (floor >= 90%) |
| `@cognate/node` | Passing | 163 pass | **94.6%** (floor >= 90%) |
| `@mcptoolshop/cognate` | Passing | 2 pass (bundle smoke + `check-bundle-types.mjs`) | N/A |

**Total:** **506 passing tests** (including 5 deterministic `fast-check` fuzz suites across `civility-kernel`, `model-registry`, `node`, `policy`, and `prompt-store`).

## Shipcheck Status

**Pass rate: 100% (16/16)** — All hard gates pass.

## Docker & Supply-Chain Status

- `Dockerfile`: Multi-stage Node 22 build, explicit per-package build order (`@mcptoolshop/cognate` bundle filter), `/app/data` chowned to `node:node`, runs as unprivileged `USER node` (uid 1000).
- `docker-compose.yml`: Local development stack with `cognate-data` persistent volume and operator-mounted `COGNATE_TENANT_ROOTS_PATH`.
- `docker-compose.prod.yml` / `docker-compose.tls.yml`: Production TLS 1.2/1.3 ingress with SHA-256 digest-pinned `caddy:2.9.1-alpine`, `internal: true` Docker network, `read_only: true`, `cap_drop: [ALL]`, and `no-new-privileges:true`.
- GHCR publish workflow (`.github/workflows/docker.yml`): Invoked via `workflow_call` from `release.yml` after npm publish succeeds (no duplicate `release: published` trigger) and attaches SLSA build provenance (`actions/attest-build-provenance`) to pushed GHCR digests.
- Release workflow (`.github/workflows/release.yml`): Runs CI security/quality parity gates (`atlas check`, `check-spdx.mjs`, `check-site-version.mjs`, `pnpm audit --prod --audit-level=high`), packs and attests the tarball before `npm publish --provenance --access public` via OIDC Trusted Publishing, and stages an immutable-release-safe draft GitHub Release.
- Dependency scanning & Dependabot posture: `ci.yml` runs `pnpm audit --prod --audit-level=high`; `pages.yml` runs a fail-closed `npm audit --audit-level=high` gate on `site/`. `.github/dependabot.yml` intentionally sets `open-pull-requests-limit: 0` per organization Scorecard policy, with dependency updates curated manually in reviewed PRs.

## Attestia Integration

| Package | Integration | Event Types | Status |
|---------|-------------|-------------|--------|
| `@cognate/civility-kernel` | `attestDecision`, `computeDecisionDigests` | `cognate.policy.decided` | Ready |
| `@cognate/model-registry` | `attestRegisterVersion`, `attestTransitionVersion`, `attestEvaluation`, `attestRunPreRegistered`, `attestRunCompleted`, `buildTransitionProof` | `cognate.model.version.registered`, `cognate.model.transitioned`, `cognate.evaluation.recorded`, `cognate.run.preregistered`, `cognate.run.completed` | Ready |
| `@cognate/prompt-store` | `attestLogPrompt`, `attestLogOutput` | `cognate.prompt.logged`, `cognate.output.logged` | Ready |
| `@cognate/node` | `handlePolicy`, `checkDeploy`, `proveRecordedEvent` | `cognate.policy.evaluated`, `cognate.release.checked`, Merkle inclusion proofs (`GET /events/:eventId`) | Ready |

## REST API Endpoints (14 Routes)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/health` | Public | Health check (`{ status: "ok", service: "cognate", mode: "api", serverTime }`) |
| `GET` | `/events/:eventId` | Signed | Read a tenant-visible recorded event with Attestia Merkle inclusion proof and root |
| `POST` | `/policy/evaluate` | Signed | Evaluate policy against context and append `cognate.policy.evaluated` |
| `POST` | `/registry/models` | Signed | Register a model |
| `POST` | `/registry/versions/:id` | Signed | Register a model version or transition a version (with optional `evaluationIds`; RepoMesh gate on `approved → deployed`) |
| `POST` | `/registry/versions/:id/evaluations` | Signed | Record an evaluation on a model version and append `cognate.evaluation.recorded` |
| `POST` | `/identity/agents` | Signed | Register an agent (requires `delegate` capability or tenant root bootstrap) |
| `POST` | `/identity/agents/:id/key` | Signed | Rotate an agent's or human principal's Ed25519 public key |
| `POST` | `/identity/agents/:id/revoke` | Signed | Revoke an agent and invalidate its key(s) |
| `POST` | `/identity/grants` | Signed | Request a pending capability grant |
| `POST` | `/identity/grants/:id/approve` | Signed | Approve a capability grant (requires `delegate`; refuses self-approval) |
| `POST` | `/identity/grants/:id/vc` | Signed | Export an approved capability grant as an unsigned W3C Verifiable Credential v2.0 |
| `POST` | `/prompts` | Signed | Log an encrypted prompt and append `cognate.prompt.logged` |
| `POST` | `/prompts/:id/outputs` | Signed | Log an encrypted output for a prompt and append `cognate.output.logged` |

## npm Publish Status

| Package | Version | Status |
|---------|---------|--------|
| `@mcptoolshop/cognate` | `1.1.2` | Published (OIDC Trusted Publishing + SLSA build provenance) |

## Handbook

Live at: <https://mcp-tool-shop-org.github.io/cognate/handbook/>

## Repos

| Repo | URL | Status |
|------|-----|--------|
| Attestia | <https://github.com/mcp-tool-shop-org/attestia> | Platform layer (`@mcptoolshop/attestia`) |
| RepoMesh | <https://github.com/mcp-tool-shop-org/repomesh> | Release verification ledger (`@mcptoolshop/repomesh`) |
| Cognate | <https://github.com/mcp-tool-shop-org/cognate> | **v1.1.2 · Shipcheck 100%** |
