// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  createRegistry,
  getVersionHistory,
  isSha256Hex,
  registerModel,
  registerVersion,
  RegistryError,
  transitionVersion,
  validateHashedIdentifiers,
} from "../src/index.js";
import type { HashId, Model, ModelVersion, ModelVersionStatus, TenantId, Timestamp } from "@cognate/types";

const SEED = 20261208;
const TENANT = "tenant-1" as TenantId;
const NOW = "2026-10-28T12:00:00.000Z" as Timestamp;

function sha256(input: string): HashId {
  return createHash("sha256").update(input, "utf8").digest("hex") as HashId;
}

const VALID_NEXT: Readonly<Record<ModelVersionStatus, readonly ModelVersionStatus[]>> = {
  registered: ["evaluated"],
  evaluated: ["approved", "rejected"],
  approved: ["deployed", "rejected"],
  deployed: ["retired"],
  rejected: [],
  retired: [],
};

const statusArb: fc.Arbitrary<ModelVersionStatus> = fc.constantFrom(
  "registered",
  "evaluated",
  "approved",
  "deployed",
  "rejected",
  "retired",
);

describe("model-registry property-based fuzz invariants", () => {
  it("accepts isSha256Hex iff value is exactly 64 lowercase hexadecimal characters", () => {
    const validHexArb = fc
      .uint8Array({ minLength: 32, maxLength: 32 })
      .map((bytes) => Buffer.from(bytes).toString("hex"));

    fc.assert(
      fc.property(validHexArb, (digest) => {
        expect(isSha256Hex(digest)).toBe(true);
        expect(isSha256Hex(digest.toUpperCase())).toBe(digest.toUpperCase() === digest);
        expect(isSha256Hex(digest.slice(0, 63))).toBe(false);
        expect(isSha256Hex(`${digest}0`)).toBe(false);
      }),
      { seed: SEED, numRuns: 100 },
    );

    fc.assert(
      fc.property(fc.string({ maxLength: 100 }), (arbitrary) => {
        expect(isSha256Hex(arbitrary)).toBe(/^[0-9a-f]{64}$/.test(arbitrary));
      }),
      { seed: SEED + 1, numRuns: 100 },
    );
  });

  it("rejects plaintext emails, handles, home paths, and balance keys in validateHashedIdentifiers", () => {
    const alphaNumArb = fc
      .array(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789".split("")), {
        minLength: 3,
        maxLength: 12,
      })
      .map((chars) => chars.join(""));

    fc.assert(
      fc.property(alphaNumArb, alphaNumArb, (user, domain) => {
        expect(() =>
          validateHashedIdentifiers({ notes: `contact ${user}@${domain}.org` }, "record"),
        ).toThrow(RegistryError);

        expect(() =>
          validateHashedIdentifiers({ notes: `/home/${user}/workspace` }, "record"),
        ).toThrow(RegistryError);

        expect(() =>
          validateHashedIdentifiers({ startBalance: 42 }, "record"),
        ).toThrow(RegistryError);
      }),
      { seed: SEED + 2, numRuns: 80 },
    );
  });

  it("enforces the model version state-machine DAG and append-only transition history under arbitrary transition sequences", () => {
    fc.assert(
      fc.property(fc.array(statusArb, { minLength: 1, maxLength: 12 }), (attemptedTargets) => {
        let state = createRegistry();
        const modelId = "model-1" as HashId;
        const versionId = "version-1" as HashId;
        const model: Model = {
          id: modelId,
          tenantId: TENANT,
          name: "governed-model",
          description: "Fuzz test model",
          architecture: "transformer",
          createdAt: NOW,
          owner: sha256("owner-1") as unknown as Model["owner"],
          currentVersion: null,
          status: "active",
        };
        const version: ModelVersion = {
          id: versionId,
          modelId,
          tenantId: TENANT,
          versionNumber: 1,
          weightsHash: sha256("weights"),
          configHash: sha256("config"),
          manifestHash: sha256("manifest"),
          datasetRefs: [],
          createdAt: NOW,
          status: "registered",
          repo: `sha256:${sha256("repo")}`,
          release: "v1.0.0",
        };

        state = registerModel(state, model);
        state = registerVersion(state, version);

        let currentStatus: ModelVersionStatus = "registered";
        let expectedTransitions = 0;

        for (const target of attemptedTargets) {
          const isValidEdge = VALID_NEXT[currentStatus].includes(target);
          if (isValidEdge) {
            state = transitionVersion(
              state,
              versionId,
              currentStatus,
              target,
              sha256("actor"),
              "fuzz-step",
            );
            currentStatus = target;
            expectedTransitions += 1;
            expect(state.versions[versionId]?.status).toBe(currentStatus);
            expect(getVersionHistory(state, modelId)).toHaveLength(1);
            expect(state.transitions[versionId] ?? []).toHaveLength(expectedTransitions);
          } else {
            const snapshotBefore = state;
            expect(() =>
              transitionVersion(
                state,
                versionId,
                currentStatus,
                target,
                sha256("actor"),
                "invalid-fuzz-step",
              ),
            ).toThrow(RegistryError);
            expect(state).toBe(snapshotBefore);
            expect(state.transitions[versionId] ?? []).toHaveLength(expectedTransitions);
          }
        }
      }),
      { seed: SEED + 3, numRuns: 100 },
    );
  });
});
