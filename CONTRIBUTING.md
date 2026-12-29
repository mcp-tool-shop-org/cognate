# Contributing to Cognate

Thank you for contributing to **Cognate** (`@mcptoolshop/cognate`).

## Prerequisites

- **Node.js** `>= 22`
- **pnpm** `10.28.2` (via `corepack enable`)

## Local Development & Verification

```bash
pnpm install --frozen-lockfile
pnpm verify                       # build + tests (including property-based fuzz suites) + strict typecheck
pnpm test:coverage                # run Vitest coverage gates (>= 90% line floor across packages)
node scripts/check-bundle-types.mjs
```

If you add, move, or rename directories or workspace boundaries, update `atlas/boundaries.yaml` if needed and regenerate the Atlas map before opening a pull request:

```bash
npx --yes @dogfood-lab/atlas@1.28.0 map
npx --yes @dogfood-lab/atlas@1.28.0 check
```

## Pull Request Guidelines

- Look for issues labeled **`good first issue`** for self-contained starter tasks.
- Sign off commits under the Developer Certificate of Origin (`git commit -s`, encouraged by policy; automated CI enforcement is tracked on [ROADMAP.md](ROADMAP.md)).
- Keep changes focused, deterministic, and covered by unit and/or `fast-check` property-based tests.
- Maintain strict TypeScript (`tsc --noEmit`) with zero unused locals/parameters and `>= 90%` line coverage across governed packages.
- Ensure every new `.ts`/`.mjs` file carries the Copyright + `SPDX-License-Identifier: MIT` header (`node scripts/check-spdx.mjs`).
- Never commit secrets, tenant root keys (`tenant-roots.json`, `tenant-root.secret.json`), personal identifiers, or local machine paths.
- Follow structured error conventions (`{ code, message, hint }`) without leaking raw stack traces. See [GOVERNANCE.md](GOVERNANCE.md) for the full review checklist.

## Security Vulnerabilities

Do **not** open public issues or pull requests for suspected security vulnerabilities. Follow the private disclosure instructions in [SECURITY.md](SECURITY.md).

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
