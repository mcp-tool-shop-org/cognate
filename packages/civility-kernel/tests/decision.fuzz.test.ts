// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { canonicalize } from "json-canonicalize";
import {
  canonicalizePolicy,
  computeDecisionDigests,
  ConstraintRegistry,
  createKernel,
  registerDefaultConstraints,
  type Plan,
  type PreferencePolicy,
} from "../src/index.js";

const SEED = 20261208;
const FIXED_ID = {
  decisionId: "dec-fuzz-0001",
  timestamp: "2026-10-28T12:00:00.000Z",
};

const planArb: fc.Arbitrary<Plan> = fc
  .record({
    id: fc.uuid(),
    summary: fc.string({ minLength: 1, maxLength: 40 }),
    reversibility: fc.constantFrom(0 as const, 1 as const),
    estimatedTimeSec: fc.integer({ min: 1, max: 3600 }),
    stake: fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
  })
  .map((p) => ({
    id: p.id,
    summary: p.summary,
    steps: [],
    meta: {
      reversibility: p.reversibility,
      estimatedTimeSec: p.estimatedTimeSec,
      stake: p.stake,
    },
  }));

describe("civility-kernel property-based fuzz invariants", () => {
  it("produces reproducible, JSON-round-trip-safe traces and valid SHA-256 digests", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.05, max: 1, noNaN: true, noDefaultInfinity: true }),
        fc.boolean(),
        fc.uniqueArray(planArb, { selector: (p) => p.id, minLength: 1, maxLength: 6 }),
        (efficiencyWeight, lowRiskWeight, uncertaintyThreshold, requireReversible, plans) => {
          const policy: PreferencePolicy = {
            version: "1.0",
            weights: {
              efficiency: efficiencyWeight,
              low_risk: lowRiskWeight,
            },
            constraints: requireReversible ? ["no_irreversible_changes"] : [],
            contextRules: [],
            uncertaintyThreshold,
            memory: {},
            calibration: { riskTolerance: 0.5, verbosity: 0.5, initiative: 0.5 },
          };

          const kernelA = createKernel({ policy });
          const kernelB = createKernel({ policy });

          const traceA = kernelA.decide("deploy:fuzz", plans, FIXED_ID);
          const traceB = kernelB.decide("deploy:fuzz", plans, FIXED_ID);

          expect(canonicalize(traceA)).toBe(canonicalize(traceB));
          expect(JSON.parse(JSON.stringify(traceA))).toEqual(traceA);

          const chosen =
            traceA.chosenPlanId !== undefined
              ? plans.find((p) => p.id === traceA.chosenPlanId)
              : undefined;
          const digests = computeDecisionDigests(traceA, chosen);
          expect(digests.decisionSha256).toMatch(/^[0-9a-f]{64}$/);
          expect(digests.policySha256).toMatch(/^[0-9a-f]{64}$/);
          if (chosen !== undefined) {
            expect(digests.planSha256).toMatch(/^[0-9a-f]{64}$/);
          } else {
            expect(digests.planSha256).toBeNull();
          }
        },
      ),
      { seed: SEED, numRuns: 80 },
    );
  });

  it("canonicalizePolicy is idempotent and invariant to weight key insertion order", () => {
    const registry = new ConstraintRegistry();
    registerDefaultConstraints(registry);

    fc.assert(
      fc.property(
        fc.dictionary(
          fc.constantFrom("efficiency", "low_risk", "reversibility", "brevity"),
          fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
        ),
        (weights) => {
          const entries = Object.entries(weights);
          const forwardPolicy: PreferencePolicy = {
            version: "1.0",
            weights: Object.fromEntries(entries),
            constraints: ["no_irreversible_changes"],
            contextRules: [],
            uncertaintyThreshold: 0.5,
            memory: {},
            calibration: { riskTolerance: 0.5, verbosity: 0.5, initiative: 0.5 },
          };
          const reversedPolicy: PreferencePolicy = {
            ...forwardPolicy,
            weights: Object.fromEntries([...entries].reverse()),
          };

          const canonForward = canonicalizePolicy(forwardPolicy, registry);
          const canonReversed = canonicalizePolicy(reversedPolicy, registry);
          const canonTwice = canonicalizePolicy(canonForward, registry);

          expect(JSON.stringify(canonForward)).toBe(JSON.stringify(canonReversed));
          expect(JSON.stringify(canonTwice)).toBe(JSON.stringify(canonForward));
        },
      ),
      { seed: SEED + 1, numRuns: 80 },
    );
  });
});
