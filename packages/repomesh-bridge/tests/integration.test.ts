// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
/**
 * Unmocked integration tests exercising @cognate/repomesh-bridge against the
 * real @mcptoolshop/repomesh@2.6.0 verification engine on a temporary local
 * ledger fixture covering real PASS, UNVERIFIED, and FAIL verdicts.
 */

import { createHash, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyAll, verifyRelease, checkTrust } from "../src/verify.js";

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalize(v)).join(",")}]`;
  const entries = Object.keys(value as Record<string, unknown>)
    .sort()
    .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalize((value as Record<string, unknown>)[k])}`);
  return `{${entries.join(",")}}`;
}

function signEnvelope(
  unsigned: Record<string, unknown>,
  keyId: string,
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
) {
  const canonicalHash = createHash("sha256").update(canonicalize(unsigned), "utf8").digest("hex");
  const sigValue = cryptoSign(null, Buffer.from(canonicalHash, "hex"), privateKey).toString("base64");
  return {
    ...unsigned,
    signature: {
      alg: "ed25519",
      keyId,
      value: sigValue,
      canonicalHash,
    },
  };
}

function makeSignedReleaseEvent(
  repo: string,
  version: string,
  keyId: string,
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
) {
  return signEnvelope(
    {
      type: "ReleasePublished",
      repo,
      version,
      commit: "dd9a27c",
      timestamp: "2026-12-29T00:00:00.000Z",
      artifacts: [
        {
          name: "pkg.tgz",
          sha256: "a".repeat(64),
          uri: `https://example.org/${repo}/${version}/pkg.tgz`,
        },
      ],
      attestations: [],
    },
    keyId,
    privateKey,
  );
}

function writeNodeManifest(
  root: string,
  repo: string,
  kind: string,
  keyId: string,
  publicKeyPem: string,
) {
  const [org, name] = repo.split("/");
  const nodeDir = join(root, "ledger", "nodes", org!, name!);
  mkdirSync(nodeDir, { recursive: true });
  writeFileSync(
    join(nodeDir, "node.json"),
    JSON.stringify({
      id: repo,
      kind,
      description: `Test node ${repo}`,
      provides: ["build.provenance.v1"],
      consumes: [],
      interfaces: [{ name: "api", version: "v1", schemaPath: "./schema.json", stability: "stable" }],
      invariants: { deterministicBuild: true, signedReleases: true, semver: true, changelog: true },
      maintainers: [{ name: "ci", keyId, publicKey: publicKeyPem }],
    }),
    "utf8",
  );
  return nodeDir;
}

describe("repomesh-bridge unmocked integration against @mcptoolshop/repomesh@2.6.0", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function createFixtureLedger() {
    const dir = mkdtempSync(join(tmpdir(), "cognate-repomesh-int-"));
    tempDirs.push(dir);

    // Bundled trusted independent attestor node (registry kind)
    const attestorKeys = generateKeyPairSync("ed25519");
    const attestorPem = attestorKeys.publicKey.export({ format: "pem", type: "spki" }).toString();
    writeNodeManifest(dir, "mcp-tool-shop-org/repomesh", "registry", "ci-repomesh-2026", attestorPem);

    // 1. PASS release: valid release signature + independent trusted witness attestation
    const passKeys = generateKeyPairSync("ed25519");
    const passPem = passKeys.publicKey.export({ format: "pem", type: "spki" }).toString();
    writeNodeManifest(dir, "test-org/pass-pkg", "compute", "ci-pass-2026", passPem);

    const passEvent = makeSignedReleaseEvent("test-org/pass-pkg", "1.0.0", "ci-pass-2026", passKeys.privateKey);
    const passAttestation = signEnvelope(
      {
        type: "AttestationPublished",
        repo: "test-org/pass-pkg",
        version: "1.0.0",
        commit: "dd9a27c",
        timestamp: "2026-12-29T00:01:00.000Z",
        artifacts: [
          {
            name: "signature-chain.json",
            sha256: "b".repeat(64),
            uri: "urn:repomesh:check:signature.chain:pass",
          },
        ],
        attestations: [
          {
            type: "license.audit",
            uri: "urn:repomesh:check:license.audit:pass",
            sha256: "b".repeat(64),
          },
        ],
        notes: "license.audit: pass",
      },
      "ci-repomesh-2026",
      attestorKeys.privateKey,
    );

    // 2. UNVERIFIED release: valid release signature, no independent witness yet
    const unverifiedKeys = generateKeyPairSync("ed25519");
    const unverifiedPem = unverifiedKeys.publicKey.export({ format: "pem", type: "spki" }).toString();
    writeNodeManifest(dir, "test-org/unverified-pkg", "compute", "ci-unverified-2026", unverifiedPem);
    const unverifiedEvent = makeSignedReleaseEvent(
      "test-org/unverified-pkg",
      "1.0.0",
      "ci-unverified-2026",
      unverifiedKeys.privateKey,
    );

    // 3. FAIL release: tampered signature fails verification under both failOn modes
    const failKeys = generateKeyPairSync("ed25519");
    const failPem = failKeys.publicKey.export({ format: "pem", type: "spki" }).toString();
    writeNodeManifest(dir, "test-org/fail-pkg", "compute", "ci-fail-2026", failPem);
    const failEvent = makeSignedReleaseEvent("test-org/fail-pkg", "1.0.0", "ci-fail-2026", failKeys.privateKey);
    failEvent.signature.value = Buffer.alloc(64, 0).toString("base64");

    const eventsDir = join(dir, "ledger", "events");
    mkdirSync(eventsDir, { recursive: true });
    writeFileSync(
      join(eventsDir, "events.jsonl"),
      [passEvent, passAttestation, unverifiedEvent, failEvent].map((e) => JSON.stringify(e)).join("\n") + "\n",
      "utf8",
    );

    const registryDir = join(dir, "registry");
    mkdirSync(registryDir, { recursive: true });
    writeFileSync(
      join(registryDir, "trust.json"),
      JSON.stringify([
        { repo: "test-org/pass-pkg", version: "1.0.0" },
        { repo: "test-org/unverified-pkg", version: "1.0.0" },
        { repo: "test-org/fail-pkg", version: "1.0.0" },
      ]),
      "utf8",
    );

    return dir;
  }

  it("verifyAll returns structured batch results without ever calling process.exit()", async () => {
    const ledgerDir = createFixtureLedger();
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("process.exit MUST NOT be called by library verifyAll");
    }) as never);

    const strictResults = await verifyAll({ localPath: ledgerDir, failOn: "unverified" });
    expect(exitSpy).not.toHaveBeenCalled();
    expect(strictResults).toHaveLength(3);

    const passRow = strictResults.find((r) => r.repo === "test-org/pass-pkg");
    const unverifiedRow = strictResults.find((r) => r.repo === "test-org/unverified-pkg");
    const failRow = strictResults.find((r) => r.repo === "test-org/fail-pkg");

    expect(passRow?.status).toBe("PASS");
    expect(passRow?.exitCode).toBe(0);
    expect(unverifiedRow?.status).toBe("UNVERIFIED");
    expect(unverifiedRow?.exitCode).toBe(3);
    expect(failRow?.status).toBe("FAIL");
    expect(failRow?.exitCode).toBe(1);

    // Same ledger with failOn: "fail" relaxes UNVERIFIED to exitCode 0 while keeping FAIL at 1
    const relaxedResults = await verifyAll({ localPath: ledgerDir, failOn: "fail" });
    expect(exitSpy).not.toHaveBeenCalled();
    expect(relaxedResults.find((r) => r.repo === "test-org/unverified-pkg")?.exitCode).toBe(0);
    expect(relaxedResults.find((r) => r.repo === "test-org/fail-pkg")?.exitCode).toBe(1);

    // An unreadable registry rejects without calling process.exit()
    const emptyDir = mkdtempSync(join(tmpdir(), "cognate-repomesh-empty-"));
    tempDirs.push(emptyDir);
    await expect(verifyAll({ localPath: emptyDir })).rejects.toThrow("RepoMesh batch");
    expect(exitSpy).not.toHaveBeenCalled();
    const missing = { repo: "test-org/missing", version: "1.0.0" };
    const config = { localPath: ledgerDir, failOn: "fail" } as const;
    const expected = { ...missing, status: "ERROR", exitCode: 2 };
    expect(await verifyRelease(missing.repo, missing.version, config)).toMatchObject(expected);
    expect(await verifyAll({ ...config, releases: [missing] })).toMatchObject([expected]);
  });

  it("verifyRelease and checkTrust execute unmocked and forward failOn strictly", async () => {
    const ledgerDir = createFixtureLedger();
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("process.exit MUST NOT be called by verifyRelease");
    }) as never);

    const passRes = await verifyRelease("test-org/pass-pkg", "1.0.0", { localPath: ledgerDir });
    expect(passRes.status).toBe("PASS");
    expect(passRes.exitCode).toBe(0);
    expect(passRes.trust.integrity).toBe(100);

    const unverifiedStrict = await verifyRelease("test-org/unverified-pkg", "1.0.0", {
      localPath: ledgerDir,
      failOn: "unverified",
    });
    expect(unverifiedStrict.status).toBe("UNVERIFIED");
    expect(unverifiedStrict.exitCode).toBe(3);

    const unverifiedRelaxed = await verifyRelease("test-org/unverified-pkg", "1.0.0", {
      localPath: ledgerDir,
      failOn: "fail",
    });
    expect(unverifiedRelaxed.status).toBe("UNVERIFIED");
    expect(unverifiedRelaxed.exitCode).toBe(0);

    const failRelaxed = await verifyRelease("test-org/fail-pkg", "1.0.0", {
      localPath: ledgerDir,
      failOn: "fail",
    });
    expect(failRelaxed.status).toBe("FAIL");
    expect(failRelaxed.exitCode).toBe(1);

    const trust = await checkTrust("test-org/pass-pkg", "1.0.0", { localPath: ledgerDir });
    expect(trust.integrity).toBe(100);
    expect(trust.profile).toBe("baseline");
    expect(exitSpy).not.toHaveBeenCalled();
  });
});
