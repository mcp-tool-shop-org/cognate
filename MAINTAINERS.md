# Maintainers

This document lists the maintainers of **Cognate** (`mcp-tool-shop-org/cognate`) and the roles authorized to access sensitive repository and release resources (OSPS-GV-01.01, OSPS-GV-01.02).

## Active Maintainers

| Maintainer | GitHub Handle | Role | Scope |
| --- | --- | --- | --- |
| Mike Frilot | `@mcp-tool-shop` | Lead Maintainer & Release Manager | AI governance invariants, civility kernel, security advisories, npm/Docker releases |

## Sensitive Resource Access (OSPS-GV-01.01)

| Resource | Authorized Role(s) | Authentication & Safeguards |
| --- | --- | --- |
| GitHub repository `mcp-tool-shop-org/cognate` (Admin / Settings / Branch Protection) | Organization Owners / Lead Maintainer | Mandatory GitHub 2FA (`require_2FA`), protected `main` with CI status checks |
| npm package `@mcptoolshop/cognate` | GitHub Actions OIDC Trusted Publishing (`release.yml`) | Short-lived OIDC tokens with npm provenance and SLSA `actions/attest-build-provenance` |
| Container image `ghcr.io/mcp-tool-shop-org/cognate` | GitHub Actions `GITHUB_TOKEN` (`docker.yml`) | Job-scoped `packages: write`, top-level `permissions: {}` |
| Tenant root & prompt encryption keys | Deployment Operators (never stored in repo or image) | `COGNATE_TENANT_ROOTS_PATH` mounted read-only; private Ed25519 keys and AES-256-GCM DEKs managed in external KMS/HSM |
| Security disclosure inbox | Lead Maintainer / Security Team | GitHub Private Vulnerability Reporting per [SECURITY.md](SECURITY.md) |

## Two-Factor Authentication Requirement (`require_2FA`)

All maintainers, collaborators with write access, and organization members in `mcp-tool-shop-org` **must** enable Two-Factor Authentication (2FA) on their GitHub accounts (hardware security key or TOTP). Organization-wide 2FA enforcement is active.

## Becoming a Maintainer

Contributors with sustained, high-craft contributions across Cognate's governance packages are eligible for co-maintainer nomination to raise the bus factor (`bus_factor >= 2`) and establish reciprocal non-author peer reviews. See [GOVERNANCE.md](GOVERNANCE.md).
