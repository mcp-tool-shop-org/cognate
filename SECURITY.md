# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| latest 1.x | :white_check_mark: |
| < 1.0 | :x: |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Report suspected vulnerabilities privately through one of the following channels:

- **GitHub Private Vulnerability Reporting (preferred):** [https://github.com/mcp-tool-shop-org/cognate/security/advisories/new](https://github.com/mcp-tool-shop-org/cognate/security/advisories/new)
- **Email:** [64996768+mcp-tool-shop@users.noreply.github.com](mailto:64996768+mcp-tool-shop@users.noreply.github.com)

Please include:
- Affected package(s) and version(s)
- Description of the vulnerability and potential impact
- Minimal reproduction steps or proof-of-concept

### Coordinated Disclosure & Response Timeline

| Stage | Target |
| ----- | ------ |
| Acknowledge report | Within 48 hours |
| Triage & severity assessment | Within 7 days |
| Release patched version & coordinated advisory | Within 30 days |

We follow coordinated vulnerability disclosure and credit reporters (unless anonymity is requested) once a fix is published.

## Design Principles

- No telemetry or outbound analytics by default.
- No secrets, tokens, or credentials are shipped in source.
- All errors follow a structured shape (code, message, hint) — no raw stack traces leak to operators.
- Encryption uses tenant-specific keys; the framework never holds master keys.

## What Is Enforced (`v1.1.2`)

- **Ed25519 request signing (`cognate-request-v1`).** `@cognate/node` defaults to `signedRequests: "enforce"`. Every `POST` and `GET /events/:eventId` must carry `X-Agent-Id`, `X-Timestamp`, `X-Nonce`, `X-Key-Id`, and `X-Signature` signed with Ed25519 (`node:crypto`) over the 8-line canonical request string (`cognate-request-v1\n<METHOD>\n<PATH>\n<BODY_SHA256>\n<X-Timestamp>\n<X-Nonce>\n<X-Agent-Id>\n<X-Key-Id>`). Request bodies must be RFC 8785 JCS-canonical UTF-8 (`400 auth.body-not-canonical` otherwise). Every pre-signature authentication failure returns a byte-identical `401` with `code: "auth.unauthenticated"`.
- **Replay protection and clock window.** `X-Timestamp` must be within ±300 s of server time (`GET /health` returns `serverTime`). Nonces are checked read-only before signature verification, inserted only after signature verification succeeds, and retained across the full 600 s validity span.
- **Actor binding and privilege-escalation guards.** Every route binds its body actor fields (`transition.actorId`, `evaluation.evaluator`, `grant.requestedBy`, `grant.capability.grantedBy`, `approverId`, `agent.owner`, `prompt.agentId`, `model.owner`, `context.actorId`, `context.agentId`, and `context.agentCapabilities`) to the verified signer (`403 auth.actor-mismatch`) before RepoMesh or any Attestia append. Agent registration and grant approval require `delegate`; self-approval is refused (`403 auth.self-approval-forbidden`); `principal: "agent"` cannot register `principal: "human"` or grant `delegate`; an `owner` cannot rotate a human principal's key; and an operator-supplied tenant root public key (`tenantRootsPath` or `COGNATE_TENANT_ROOTS_PATH`; no root keys ship in the repository or image) mints or approves a `delegate` directly only at bootstrap, while the tenant has no active `delegate`; by design, the tenant root keeps its recovery powers after bootstrap (it rotates a human or agent principal's key, revokes any principal, and approves non-delegate grants, and recovery from a compromised root means replacing it in the reviewed config and re-signing the tenant's delegate agents). Rotating a key hands that principal's authority to whoever holds the new key, and the root chooses the new key. So after the root rotates a human delegate's key, the root holds that delegate's authority, including minting new delegates (registering agents and approving `delegate` grants). And if the root revokes every active `delegate`, the tenant again has no active `delegate`, so the root can again mint one directly. A root derived from a test seed must never be configured in production. The server refuses the repository's own test root keys at startup (`auth.test-only-root-key-forbidden`) unless a test harness sets `allowTestOnlyRoots: true`, but it cannot recognise a root derived from any other seed known outside the deployment.
- **Sunset-gated `log` mode.** Starting in `signedRequests: "log"` requires `signedRequestsLogUntil` (`COGNATE_SIGNED_REQUESTS_LOG_UNTIL`) set to a future RFC 3339 UTC timestamp at most 14 days away. `/identity/*` routes enforce signatures even in `log` mode, unsigned requests are refused after the sunset passes, and events recorded from unsigned requests in `log` mode carry `unsigned: true`.

## Production Deployment Hardening (TLS, Multi-Replica Replay Store, KMS)

- **TLS 1.2+/1.3 termination & non-root container (`Dockerfile`, `docker-compose.prod.yml`, `docker-compose.tls.yml`):** `@cognate/node` runs as unprivileged `USER node` (uid 1000) inside the container, listens on HTTP port 4000, and must never be exposed directly over cleartext networks. The shipped production Compose files terminate TLS 1.2/1.3 in a SHA-256 digest-pinned `caddy:2.9.1-alpine` reverse proxy (`Caddyfile`), apply strict security headers (HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, CSP), and isolate `cognate-node` on an `internal: true` Docker network with `read_only: true`, `cap_drop: [ALL]`, and `no-new-privileges:true`.
- **Pluggable replay store for horizontal scaling (`AsyncReplayStore`):** By default, `@cognate/node` uses an in-memory 600 s `(agentId, nonce)` replay store (`createReplayStore()`), which is safe only for a single replica or sticky-per-agent routing. Multi-replica deployments must pass a shared `replayStore` implementing `AsyncReplayStore` (backed by Redis, SQLite, or another shared atomic store) into `createCognateServer({ replayStore })` so a signed request cannot be replayed across replicas within the 600 s window.
- **External KMS key wrapping & rotation (`COGNATE_TENANT_ROOTS_PATH` and `@cognate/prompt-store`):**
  - Keep `allowTestOnlyRoots: false` (default) in production; mount the operator-reviewed `tenant-roots.json` public-key manifest read-only (`/run/secrets/tenant-roots.json`) provisioned from versioned infrastructure-as-code or a secrets manager, while storing the corresponding Ed25519 private signing keys exclusively in an external KMS/HSM (AWS KMS, GCP Cloud KMS, or HashiCorp Vault Transit).
  - For `@cognate/prompt-store`, wrap per-tenant 256-bit AES-256-GCM Data Encryption Keys (DEKs) with a KMS Key Encryption Key (KEK) using envelope encryption rather than storing static plaintext keys on disk. Rotate tenant DEKs on a scheduled cadence (e.g., 90 days) by issuing a new key ID for new prompt/output appends while retaining KMS-decryptable retired DEK versions solely for historical audit replay.

## Known Limitations & Roadmap

- **Default replay store is in-memory.** The default `(agentId, nonce)` replay store (`createReplayStore()`) lives in memory on a single `@cognate/node` process; multi-instance deployments must supply a shared `AsyncReplayStore` via `ServerContext.replayStore` (or enforce single-replica / sticky routing).
- **Detached approvals, identity stream, and offline verification are planned on the roadmap.** In `v1.1.2`, any sign-off-gated action must be signed directly by the authorizing principal. Detached `cognate-approval-v1` approvals (where an agent submits an action carrying a separate human approval signature), durable `approvalId` replay tracking, the attested `cognate-<tenant>-identity` event stream, `submittedBy` / `authorizedBy` event fields, the standalone offline verifier, and RepoMesh root-key anchoring are tracked in [ROADMAP.md](ROADMAP.md).
- **Ids are global across tenants.** A duplicate id is refused across tenants, which shows that the id is taken.
