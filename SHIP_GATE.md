# Ship Gate

**Tags:** `[npm]` `[complex]`

---

## A. Security Baseline

- [x] `[all]` `SECURITY.md` exists (with coordinated disclosure, production TLS/KMS hardening, and `AsyncReplayStore` guidance)
- [x] `[all]` `README.md` includes threat model section
- [x] `[all]` No secrets, tokens, or credentials in source (no tenant root keys shipped in repo or Docker image)
- [x] `[all]` No telemetry by default
- [x] `[all]` Non-root production container (`USER node` in `Dockerfile`), SHA-256 digest-pinned Caddy in `docker-compose.prod.yml`, and GHCR SLSA provenance in `.github/workflows/docker.yml`

## B. Error Handling

- [x] `[all]` Errors follow Structured Error Shape: `{ code, message, hint }` (no raw stack traces in HTTP responses)

## C. Operator Docs

- [x] `[all]` `README.md` is current (`v1.1.2`)
- [x] `[all]` `CHANGELOG.md` is current (`v1.1.2`)
- [x] `[all]` `LICENSE` file present (MIT) + CI-enforced per-file SPDX headers (`scripts/check-spdx.mjs`)
- [x] `[complex]` `HANDBOOK.md`, `site/` Starlight handbook, `GOVERNANCE.md`, `MAINTAINERS.md`, and `ROADMAP.md` current (`v1.1.2`)

## D. Shipping Hygiene

- [x] `[all]` `pnpm verify` script exists (`build` + `test` + `typecheck`), plus `scripts/check-bundle-types.mjs` and `scripts/check-site-version.mjs`
- [x] `[all]` Version in `package.json` and `packages/cognate/package.json` matches release tag (`v1.1.2`, semver active since `v1.0.0`)
- [x] `[all]` Dependency scanning runs in CI (`ci.yml` runs `pnpm audit --prod --audit-level=high`; `pages.yml` runs fail-closed `npm audit --audit-level=high` on `site/`; `release.yml` gates publish on `pnpm audit --prod --audit-level=high`). `.github/dependabot.yml` intentionally configures `open-pull-requests-limit: 0` per organization Scorecard policy so dependency updates are applied in batched, human-reviewed PRs.
- [x] `[npm]` Lockfiles committed (`pnpm-lock.yaml`, `site/package-lock.json`)
- [x] `[npm]` `engines.node` set (`>=22`)
- [x] `[npm]` OIDC Trusted Publishing with pre-publish packed-tarball SLSA attestation (`actions/attest-build-provenance`)

## E. Identity (soft gate)

- [x] `[all]` Logo in `README.md` header
- [x] `[all]` GitHub repo metadata: description, homepage, topics, OpenSSF Scorecard & Best Practices (`#17735`) badges

---

**Hard gates (A–D):** Passing for `v1.1.2`.
**Current status:** `@mcptoolshop/cognate@1.1.2` is published on npm (`506` tests passing across 9 workspace packages). Handbook, landing page, logo, governance docs, and GitHub metadata are live. `@cognate/node` serves 14 HTTP routes (`/health` returns `mode: "api"`).
