// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const NODE_MANIFEST_PATH = resolve(REPO_ROOT, "node.json");
const VERIFY_TS_PATH = resolve(REPO_ROOT, "packages", "repomesh-bridge", "src", "verify.ts");

const ALLOWED_TOP_KEYS = new Set([
  "id",
  "kind",
  "description",
  "homepage",
  "provides",
  "consumes",
  "interfaces",
  "invariants",
  "maintainers",
  "tags",
]);
const ALLOWED_KINDS = new Set([
  "registry",
  "attestor",
  "policy",
  "oracle",
  "compute",
  "settlement",
  "governance",
  "identity",
]);
const CAPABILITY_RE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*\.v[0-9]+$/;
const INTERFACE_SCHEMA_RE = /^(\.\/)?[A-Za-z0-9_./-]+\.json$/;
const KEY_ID_RE = /^[a-z0-9][a-z0-9._-]{0,118}[a-z0-9]$/;

describe("root node.json RepoMesh manifest validation", () => {
  it("decodes strictly as UTF-8 with zero replacement characters and parses as valid JSON", () => {
    const rawBytes = readFileSync(NODE_MANIFEST_PATH);
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);

    expect(decoded).not.toContain("\uFFFD");
    // No raw unescaped control characters other than formatting whitespace (\n, \r, \t)
    const parsed = JSON.parse(decoded) as Record<string, unknown>;
    expect(typeof parsed).toBe("object");
    expect(parsed).not.toBeNull();
  });

  it("conforms to RepoMesh node.schema.json and preserves a valid Ed25519 maintainer key", () => {
    const raw = readFileSync(NODE_MANIFEST_PATH, "utf8");
    const manifest = JSON.parse(raw) as {
      id: string;
      kind: string;
      description?: string;
      homepage?: string;
      provides: string[];
      consumes: string[];
      interfaces: Array<{ name: string; version: string; schemaPath: string; stability?: string }>;
      invariants: {
        deterministicBuild: boolean;
        signedReleases: boolean;
        semver: boolean;
        changelog: boolean;
      };
      maintainers: Array<{ name: string; keyId: string; publicKey: string; contact?: string }>;
      tags?: string[];
    };

    for (const key of Object.keys(manifest)) {
      expect(ALLOWED_TOP_KEYS.has(key)).toBe(true);
    }

    expect(manifest.id).toMatch(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
    expect(manifest.id).toBe("mcp-tool-shop-org/cognate");
    expect(ALLOWED_KINDS.has(manifest.kind)).toBe(true);
    expect(manifest.kind).toBe("governance");

    expect(manifest.description).toBeDefined();
    expect(manifest.description!.length).toBeGreaterThan(0);
    expect(manifest.description!.length).toBeLessThanOrEqual(300);
    expect(manifest.description).toContain("--");

    expect(() => new URL(manifest.homepage!)).not.toThrow();

    expect(manifest.provides.length).toBeGreaterThan(0);
    expect(new Set(manifest.provides).size).toBe(manifest.provides.length);
    for (const cap of manifest.provides) expect(cap).toMatch(CAPABILITY_RE);

    expect(new Set(manifest.consumes).size).toBe(manifest.consumes.length);
    for (const cap of manifest.consumes) expect(cap).toMatch(CAPABILITY_RE);

    expect(manifest.interfaces.length).toBeGreaterThan(0);
    for (const iface of manifest.interfaces) {
      expect(iface.name).toMatch(/^[A-Za-z0-9_.-]+$/);
      expect(iface.version).toMatch(/^v[0-9]+$/);
      expect(iface.schemaPath).toMatch(INTERFACE_SCHEMA_RE);
      expect(iface.schemaPath).toBe("./schemas/cognate-api.v1.json");
    }

    // Governance nodes MUST declare signedReleases: false per RepoMesh ledger rules
    expect(manifest.invariants).toEqual({
      deterministicBuild: true,
      signedReleases: false,
      semver: true,
      changelog: true,
    });

    expect(manifest.maintainers.length).toBeGreaterThan(0);
    for (const m of manifest.maintainers) {
      expect(m.name.length).toBeGreaterThan(0);
      expect(m.keyId).toMatch(KEY_ID_RE);
      expect(m.publicKey).toContain("-----BEGIN PUBLIC KEY-----\n");
      expect(m.publicKey).toContain("\n-----END PUBLIC KEY-----");
      const keyObj = createPublicKey(m.publicKey);
      expect(keyObj.asymmetricKeyType).toBe("ed25519");
    }

    expect(manifest.tags).toBeDefined();
    expect(new Set(manifest.tags).size).toBe(manifest.tags!.length);
  });

  it("packages/repomesh-bridge/src/verify.ts contains valid UTF-8 with zero U+FFFD characters", () => {
    const rawBytes = readFileSync(VERIFY_TS_PATH);
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);
    expect(decoded).not.toContain("\uFFFD");
  });
});
