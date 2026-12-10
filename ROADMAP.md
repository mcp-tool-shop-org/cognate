# Cognate Roadmap

This roadmap describes what **Cognate** (`@mcptoolshop/cognate`) intends to deliver over the next 12 months—and what remains explicitly out of scope.

## Current Baseline (`v1.1.2`)

- Two-stage AI governance: `@cognate/civility-kernel` plan selection (`EXECUTE`, `ASK_USER`, `NO_VALID_PLAN`) followed by `@cognate/policy` per-event enforcement.
- Model lineage (`@cognate/model-registry`), agent capabilities & grants (`@cognate/agent-identity`), encrypted append-only prompt/output logs (`@cognate/prompt-store`), and RepoMesh release checks (`@cognate/repomesh-bridge`).
- Fail-closed `@cognate/node` HTTP API with `cognate-request-v1` Ed25519 signing, pluggable `AsyncReplayStore` (`verifySignedRequestAsync` + `ServerContext.replayStore`), opaque cross-tenant `404`s, hardened TLS 1.2/1.3 Caddy/Docker Compose templates, and KMS/Vault DEK rotation guidance.
- CI quality gates: strict TypeScript (`tsc --noEmit`), packed bundle type-resolution test (`scripts/check-bundle-types.mjs`), `>= 90%` line coverage across all 7 testable packages + 5 deterministic `fast-check` fuzz suites (`506` tests), per-file SPDX header verification (`scripts/check-spdx.mjs`), and dynamic site version sync (`scripts/check-site-version.mjs`).
- OpenSSF Best Practices Passing (`100%`), Silver (`98%`), and OSPS Baseline Level 2 (`95%`) posture.

## Near-Term (Q1–Q2 2027)

1. **Reference Distributed Replay Store Adapters:**
   - Ship optional reference adapters implementing `AsyncReplayStore` for Redis (`SET NX EX`) and PostgreSQL (`INSERT ... ON CONFLICT DO NOTHING`) alongside the core interface in `@cognate/node`.
2. **Detached Multi-Party Approvals (`cognate-approval-v1`):**
   - Support multi-signer M-of-N approval envelopes for high-risk model deployments and capability grants so no single delegate key can unilaterally authorize production transitions.
3. **Release SBOM & Signed Git Tags (`OSPS-QA-02.02`, `version_tags_signed`):**
   - Attach generated CycloneDX SBOMs alongside the existing Sigstore SLSA provenance bundles in `.github/workflows/release.yml`, enable signed release tags, and add automated DCO verification (`OSPS-LE-01.01`).

## Medium-Term (Q3–Q4 2027)

4. **Offline Event-Stream Signature & Inclusion Verification CLI:**
   - Provide a standalone auditor CLI to verify exported tenant event logs, Merkle roots, and RepoMesh anchor receipts completely offline.
5. **KMS Envelope Encryption Provider Interface:**
   - Add a pluggable `KeyEncryptionProvider` interface to `@cognate/prompt-store` so AWS KMS, GCP Cloud KMS, and HashiCorp Vault Transit wrap/unwrap per-tenant AES-256-GCM DEKs with automated key-ID rotation.
6. **Multi-Maintainer Governance (`bus_factor >= 2`):**
   - Onboard co-maintainers per [MAINTAINERS.md](MAINTAINERS.md) and enable non-author peer review requirements (`OSPS-QA-07.01`).

## Explicit Non-Goals

- **Not a second event store.** Cognate writes governance acts directly to Attestia's `@attestia/event-store` and uses Attestia's Merkle proofs.
- **Not a model hosting or inference proxy.** Cognate governs and attests plans, policies, capabilities, and hashed records; it does not run model weights or store plaintext prompts on public ledgers.
- **No self-deployment or self-approval.** Agents and models never approve their own capability grants or deploy themselves.
- **No telemetry or analytics.** Cognate collects zero telemetry and phones home only when `@cognate/repomesh-bridge` explicitly verifies a release against a configured RepoMesh ledger.
