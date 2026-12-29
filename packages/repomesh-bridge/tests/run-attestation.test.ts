// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildRunPreRegisteredEvent,
  buildRunOutcomeEvent,
  buildRootAnchoredEvent,
  hashRepomeshEvent,
  signRepomeshEvent,
  verifyRepomeshEventSignature,
} from "../src/run-attestation.js";

const DIGEST_A = "a".repeat(64);
const DIGEST_B = "b".repeat(64);
const DIGEST_C = "c".repeat(64);

const BASE = {
  repo: "mcp-tool-shop-org/cognate",
  version: "1.1.2",
  commit: "dd9a27c",
  timestamp: "2026-12-29T00:00:00.000Z",
};

describe("offline RepoMesh run-attestation builders", () => {
  it("builds and signs a run.preregistered event matching RepoMesh event.schema.json", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const built = buildRunPreRegisteredEvent({
      ...BASE,
      runId: "window-19a",
      digestSha256: DIGEST_A,
      notes: "Pre-registered offline benchmark run",
    });

    expect(built.event.type).toBe("AttestationPublished");
    expect(built.event.attestations).toEqual([
      {
        type: "run.preregistered",
        uri: "urn:cognate:run:prereg:window-19a",
        sha256: DIGEST_A,
      },
    ]);
    expect(built.event.artifacts).toHaveLength(1);
    expect(built.canonicalHash).toMatch(/^[0-9a-f]{64}$/);

    const signed = signRepomeshEvent(built.event, {
      keyId: "ci-cognate-2026",
      privateKey,
    });
    expect(signed.signature.alg).toBe("ed25519");
    expect(signed.signature.canonicalHash).toBe(built.canonicalHash);
    expect(verifyRepomeshEventSignature(signed, publicKey)).toBe(true);
    expect(hashRepomeshEvent(signed)).toBe(built.canonicalHash);

    // Tampering invalidates verification
    expect(verifyRepomeshEventSignature({ ...signed, version: "9.9.9" }, publicKey)).toBe(false);
    expect(
      verifyRepomeshEventSignature(
        { ...signed, signature: { ...signed.signature, alg: "rsa" as "ed25519" } },
        publicKey,
      ),
    ).toBe(false);
  });

  it("builds run.outcome events with and without linked pre-registration digest", () => {
    const linked = buildRunOutcomeEvent({
      ...BASE,
      runId: "window-19a",
      outcomeSha256: DIGEST_B,
      preRegSha256: DIGEST_A,
    });
    expect(linked.event.attestations[0]).toEqual({
      type: "run.outcome",
      uri: `urn:cognate:run:outcome:window-19a:prereg:${DIGEST_A}`,
      sha256: DIGEST_B,
    });

    const standalone = buildRunOutcomeEvent({
      ...BASE,
      runId: "window-19b",
      outcomeSha256: DIGEST_B,
      artifacts: [
        {
          name: "outcome.json",
          sha256: DIGEST_B,
          uri: "urn:cognate:artifact:window-19b",
        },
      ],
    });
    expect(standalone.event.attestations[0]?.uri).toBe("urn:cognate:run:outcome:window-19b");
    expect(standalone.event.artifacts[0]?.name).toBe("outcome.json");
  });

  it("builds a cognate.root.anchored event matching RepoMesh URN grammar", () => {
    const anchored = buildRootAnchoredEvent({
      ...BASE,
      anchorId: "tenant-1:partition-2026-12",
      rootSha256: DIGEST_C,
    });
    expect(anchored.event.attestations[0]).toEqual({
      type: "cognate.root.anchored",
      uri: "urn:cognate:root:anchored:tenant-1:partition-2026-12",
      sha256: DIGEST_C,
    });
    expect(anchored.canonicalHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects invalid inputs fail-closed", () => {
    const { privateKey } = generateKeyPairSync("ed25519");
    expect(() =>
      buildRunPreRegisteredEvent({ ...BASE, repo: "not-a-repo", runId: "r1", digestSha256: DIGEST_A }),
    ).toThrow(/repo/i);
    expect(() =>
      buildRunPreRegisteredEvent({ ...BASE, version: "v1.0", runId: "r1", digestSha256: DIGEST_A }),
    ).toThrow(/version/i);
    expect(() =>
      buildRunPreRegisteredEvent({ ...BASE, commit: "short", runId: "r1", digestSha256: DIGEST_A }),
    ).toThrow(/commit/i);
    expect(() =>
      buildRunPreRegisteredEvent({ ...BASE, timestamp: "not-a-date", runId: "r1", digestSha256: DIGEST_A }),
    ).toThrow(/timestamp/i);
    expect(() =>
      buildRunPreRegisteredEvent({ ...BASE, notes: "x".repeat(2001), runId: "r1", digestSha256: DIGEST_A }),
    ).toThrow(/notes/i);
    expect(() =>
      buildRunPreRegisteredEvent({ ...BASE, runId: "bad id!", digestSha256: DIGEST_A }),
    ).toThrow(/runId/i);
    expect(() =>
      buildRunPreRegisteredEvent({ ...BASE, runId: "r1", digestSha256: "not-sha" }),
    ).toThrow(/digestSha256/i);
    expect(() =>
      buildRunOutcomeEvent({ ...BASE, runId: "r1", outcomeSha256: DIGEST_B, preRegSha256: "bad" }),
    ).toThrow(/preRegSha256/i);
    expect(() =>
      buildRunOutcomeEvent({
        ...BASE,
        runId: "r1",
        outcomeSha256: DIGEST_B,
        artifacts: [{ name: "a", sha256: "bad", uri: "urn:x" }],
      }),
    ).toThrow(/artifact\.sha256/i);
    expect(() =>
      buildRootAnchoredEvent({ ...BASE, anchorId: "bad id", rootSha256: DIGEST_C }),
    ).toThrow(/anchorId/i);

    const built = buildRunPreRegisteredEvent({ ...BASE, runId: "r1", digestSha256: DIGEST_A });
    expect(() => signRepomeshEvent(built.event, { keyId: "", privateKey })).toThrow(/keyId/i);
  });
});
