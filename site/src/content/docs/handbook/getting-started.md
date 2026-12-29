---
title: Getting started
description: Install the Cognate workspace, verify the build, and run the health container.
sidebar:
  order: 1
---

The published package is `@mcptoolshop/cognate`: `npm install @mcptoolshop/cognate`, then import from its subpaths, such as `@mcptoolshop/cognate/policy`. The README's Quick Start has a policy example that runs as it is. This repository is the pnpm workspace behind it. Node 22 or newer, and pnpm 10.28.2.

## Verify the libraries

```bash
pnpm install
pnpm verify
```

`pnpm verify` builds every package, runs the tests, and typechecks. `pnpm test:coverage` writes the coverage report.

There is no global binary. Import the package you need from the workspace, or depend on it from your own package once you publish a consumer.

## Run the image

**The server needs a tenant roots file before it starts.** In the default `enforce` mode it refuses to start without one, and no root key ships in the image. Make one with `node scripts/make-tenant-root.mjs my-tenant` from the repository root after `pnpm -r build`, or write your own JSON of the form `{ "version": 1, "roots": [{ "tenantId", "actorId", "publicKey", "kid" }] }`. The full form is `node scripts/make-tenant-root.mjs <tenantId> [outDir] [--force]`. The script refuses to replace an existing `tenant-roots.json` or `tenant-root.secret.json`: it writes nothing and exits 1 with the code `exists`. Pass `--force` only to replace both on purpose, because the old private seed cannot be recovered. The shipped `docker-compose.yml` sets `COGNATE_TENANT_ROOTS_PATH` to `/run/cognate/tenant-roots.json` and shows the mount as a commented volume line. Uncomment that line with your file's host path, or add a `docker-compose.override.yml` beside it:

```yaml
services:
  cognate-node:
    volumes:
      - ./tenant-roots.json:/run/cognate/tenant-roots.json:ro
```

Without the file, the server prints one JSON error line in the API's error shape (`auth.missing-tenant-roots`, with a hint) and exits 1. Set `COGNATE_DEBUG=1` to add the stack.

```bash
docker compose up -d
curl http://localhost:4000/health
docker compose down
```

The health body is:

```json
{ "status": "ok", "service": "cognate", "mode": "api", "serverTime": "2026-10-24T12:00:00.000Z" }
```

`mode` is `api` because the image runs `@cognate/node`. `serverTime` is what signed clients sync their clock to. Every write and every `GET /events/:eventId` must be signed; the [README's migration guide](https://github.com/mcp-tool-shop-org/cognate#authentication--migration-guide) shows how. The `cognate-data` volume is mounted at `/app/data`. The process writes the event log at `/app/data/events.jsonl` and three snapshots under `/app/data/cognate/`: `registry.json`, `agents.json`, and `prompts.json`. A restart reads those snapshots back. Attestia uses the same event-log variable on its own volume. RepoMesh's image does not mount this log.

The same Dockerfile builds the published image (running as unprivileged `USER node`, uid 1000, so mounted `tenant-roots.json` public-key manifests must be readable by uid 1000). The image is built by the release workflow from a `v*` tag, after the npm package publishes, and pushed to `ghcr.io/mcp-tool-shop-org/cognate` as `X.Y.Z`, `X.Y` and `sha-*` with SLSA build provenance (`actions/attest-build-provenance`). `latest` moves only on a `v*` tag.
