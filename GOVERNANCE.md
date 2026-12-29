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
- [ ] `pnpm audit --prod --audit-level=high` reports zero high/critical production advisories (and `site/` passes `npm audit --audit-level=high` in `.github/workflows/pages.yml`)
- [ ] Non-author peer review is required once `>= 2` active maintainers are onboarded (targeting `>= 50%` non-author review for OpenSSF Silver/Gold)

## Dependency Update & Scorecard Policy

- Production and site dependencies are audited in CI (`ci.yml`, `pages.yml`, and `release.yml`).
- `.github/dependabot.yml` intentionally sets `open-pull-requests-limit: 0` across all ecosystems per organization OpenSSF Scorecard policy so automated PR spam is disabled and dependency/action bumps are curated in reviewed batches.

## Licensing & Developer Certificate of Origin (OSPS-LE-01.01)

- Cognate is licensed under the [MIT License](LICENSE).
- Every tracked `.ts`/`.mjs` source file begins with `Copyright (c) 2026 MCP Tool Shop` and `SPDX-License-Identifier: MIT`, verified in CI (`scripts/check-spdx.mjs`).
- Contributors are encouraged to sign off commits under the **Developer Certificate of Origin (DCO 1.1)** via `git commit -s` (`Signed-off-by: Name <email>`). Note: automated DCO status-check enforcement is not yet active in `ci.yml` and is tracked on [ROADMAP.md](ROADMAP.md).

## Reproducible Builds & Provenance Verification (`build_reproducible`)

- Dependencies are pinned in `pnpm-lock.yaml` (`pnpm install --frozen-lockfile`) and GitHub Actions workflows are SHA-pinned with `persist-credentials: false`.
- Production containers run as non-root `USER node` (`Dockerfile`), and production TLS ingress templates (`docker-compose.prod.yml`, `docker-compose.tls.yml`, `Caddyfile`) pin `caddy:2.9.1-alpine` by SHA-256 digest and isolate `@cognate/node` on an `internal: true` Docker network.
- Releases pack and attest the `@mcptoolshop/cognate` tarball with Sigstore SLSA build provenance (`actions/attest-build-provenance`) before publishing via npm OIDC Trusted Publishing, and attach SLSA build provenance to pushed GHCR container digests in `.github/workflows/docker.yml`. To verify a local rebuild from a tagged release:

```bash
git checkout v<version>
pnpm install --frozen-lockfile
pnpm build
node scripts/check-bundle-types.mjs
pnpm --filter @mcptoolshop/cognate pack
sha256sum mcptoolshop-cognate-*.tgz
```
