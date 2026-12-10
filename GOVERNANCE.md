# Governance

This document defines the governance model, code review standards, licensing/DCO rules, and reproducible build verification steps for **Cognate** (`mcp-tool-shop-org/cognate`) (OSPS-GV-01.02, OSPS-LE-01.01).

## Core AI Governance Invariants

Every change to Cognate must preserve its structural invariants enforced in code:

1. **Plans before actions:** `@cognate/civility-kernel` evaluates hard constraints and scores candidate plans before execution (`EXECUTE`, `ASK_USER`, or `NO_VALID_PLAN`).
2. **No self-deployment or self-approval:** Models cannot self-deploy, and agent capability grants reject `approverId === grant.agentId`.
3. **Fail-closed & tenant-isolated:** Policy disagreements halt execution; every `@cognate/node` write and `/events/:eventId` read requires `cognate-request-v1` Ed25519 signatures with RFC 8785 JCS canonical bodies, actor-to-signer binding (`403 auth.actor-mismatch`), and opaque cross-tenant `404` responses.
4. **No plaintext leakage to public ledgers:** `validateHashedIdentifiers` rejects plaintext identifiers or account balance fields before recording or emitting to RepoMesh.
5. **Single proof substrate:** Cognate appends governance acts directly into Attestia's `@attestia/event-store` without maintaining a second event store.

## Decision-Making & Emeritus Process

- **Lead Maintainer:** Holds decision authority on breaking API/protocol changes, security advisories, and releases.
- **Co-Maintainers (as onboarded):** Share PR review, issue triage, dependency hygiene, and non-author peer review duties.
- **Emeritus Policy:** Maintainers inactive for 12+ months or stepping down move to Emeritus status, with privileged repository/release access revoked promptly.

## Code Review Standards (`code_review_standards`)

All pull requests targeting `main` must satisfy:

- [ ] `pnpm verify` (`pnpm build && pnpm test && pnpm typecheck`) passes under strict TypeScript
- [ ] `pnpm test:coverage` passes across all tested packages (`>= 90%` line floors + all 5 `fast-check` fuzz suites)
- [ ] `node scripts/check-bundle-types.mjs` passes (packed `@mcptoolshop/cognate` declaration resolution check)
- [ ] `node scripts/check-spdx.mjs` passes (per-file `Copyright` + `SPDX-License-Identifier: MIT` headers)
- [ ] `npx --yes @dogfood-lab/atlas@1.28.0 check` passes
- [ ] `pnpm audit --prod --audit-level=high` reports zero high/critical production advisories
- [ ] Non-author peer review is required once `>= 2` active maintainers are onboarded (targeting `>= 50%` non-author review for OpenSSF Silver/Gold)

## Licensing & Developer Certificate of Origin (OSPS-LE-01.01)

- Cognate is licensed under the [MIT License](LICENSE).
- Every tracked `.ts`/`.mjs` source file begins with `Copyright (c) 2026 MCP Tool Shop` and `SPDX-License-Identifier: MIT`, verified in CI.
- Contributors certify their right to submit changes under the **Developer Certificate of Origin (DCO 1.1)** via `git commit -s` (`Signed-off-by: Name <email>`).

## Reproducible Builds & Provenance Verification (`build_reproducible`)

- Dependencies are pinned in `pnpm-lock.yaml` (`pnpm install --frozen-lockfile`) and GitHub Actions workflows are SHA-pinned with `persist-credentials: false`.
- Production TLS ingress templates (`docker-compose.prod.yml`, `docker-compose.tls.yml`, `Caddyfile`) pin reverse-proxy versions and isolate `@cognate/node` on an `internal: true` Docker network.
- Releases publish `@mcptoolshop/cognate` with npm OIDC provenance and Sigstore SLSA build provenance (`actions/attest-build-provenance`). To verify a local rebuild from a tagged release:

```bash
git checkout v<version>
pnpm install --frozen-lockfile
pnpm build
node scripts/check-bundle-types.mjs
pnpm --filter @mcptoolshop/cognate pack
sha256sum mcptoolshop-cognate-*.tgz
```
