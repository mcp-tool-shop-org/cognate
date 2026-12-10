// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { evaluatePolicy, hasCapability, isCapabilityActive } from "../src/evaluator.js";
import type { EvaluationContext } from "../src/index.js";
import type {
  Capability,
  CapabilityKind,
  Policy,
  PolicyAction,
  PolicyCondition,
  PolicyRule,
  PolicyTarget,
} from "@cognate/types";

const SEED = 20261208;
const FIXED_NOW = "2026-10-28T12:00:00.000Z";

const actionArb: fc.Arbitrary<PolicyAction> = fc.constantFrom(
  "allow",
  "require-human-review",
  "quarantine",
  "deny",
);

const severityArb: fc.Arbitrary<PolicyRule["severity"]> = fc.constantFrom(
  "log",
  "flag",
  "block",
);

const targetArb: fc.Arbitrary<PolicyTarget> = fc.oneof(
  fc.constant({ kind: "global" as const }),
  fc.constantFrom("tenant-1", "tenant-2").map((t) => ({
    kind: "tenant" as const,
    tenantId: t as Policy["tenantId"],
  })),
  fc.constantFrom("model-v1", "model-v2").map((m) => ({
    kind: "model" as const,
    modelId: m as Policy["id"],
  })),
  fc.constantFrom("agent-1", "agent-2").map((a) => ({
    kind: "agent" as const,
    agentId: a as EvaluationContext["actorId"],
  })),
);

const leafConditionArb: fc.Arbitrary<PolicyCondition> = fc.oneof(
  fc
    .array(fc.string({ minLength: 1, maxLength: 16 }), { minLength: 1, maxLength: 4 })
    .map((words) => ({ kind: "keyword" as const, words })),
  fc
    .record({
      metric: fc.constantFrom(
        "tokensIn",
        "tokensOut",
        "latencyMs",
        "confidence",
        "callsInWindow",
        "spendInWindow",
        "unknownMetric",
      ),
      operator: fc.constantFrom("lt", "lte", "gt", "gte", "eq" as const),
      value: fc.double({ min: -100, max: 10_000, noNaN: true, noDefaultInfinity: true }),
    })
    .map((c) => ({ kind: "threshold" as const, ...c })),
);

const conditionArb: fc.Arbitrary<PolicyCondition> = fc.oneof(
  leafConditionArb,
  fc.array(leafConditionArb, { minLength: 1, maxLength: 3 }).map((conditions) => ({
    kind: "composite-and" as const,
    conditions,
  })),
  fc.array(leafConditionArb, { minLength: 1, maxLength: 3 }).map((conditions) => ({
    kind: "composite-or" as const,
    conditions,
  })),
);

const ruleArb: fc.Arbitrary<PolicyRule> = fc
  .record({
    id: fc.uuid().map((id) => id as PolicyRule["id"]),
    type: fc.constantFrom(
      "content-filter",
      "capability-limit",
      "rate-limit",
      "guardrail",
      "composite",
    ),
    target: targetArb,
    condition: conditionArb,
    action: actionArb,
    severity: severityArb,
  });

const contextArb: fc.Arbitrary<EvaluationContext> = fc.record({
  tenantId: fc.constantFrom("tenant-1", "tenant-2").map((t) => t as EvaluationContext["tenantId"]),
  actorId: fc.constantFrom("agent-1", "agent-2").map((a) => a as EvaluationContext["actorId"]),
  modelVersionId: fc
    .option(fc.constantFrom("model-v1", "model-v2"), { nil: null })
    .map((m) => m as EvaluationContext["modelVersionId"]),
  agentId: fc
    .option(fc.constantFrom("agent-1", "agent-2"), { nil: null })
    .map((a) => a as EvaluationContext["agentId"]),
  timestamp: fc.constant(FIXED_NOW),
  promptText: fc.option(fc.string({ maxLength: 120 }), { nil: null }),
  outputText: fc.option(fc.string({ maxLength: 120 }), { nil: null }),
  metadata: fc.record({
    tokensIn: fc.option(fc.integer({ min: 0, max: 8192 }), { nil: null }),
    tokensOut: fc.option(fc.integer({ min: 0, max: 8192 }), { nil: null }),
    latencyMs: fc.option(fc.integer({ min: 0, max: 5000 }), { nil: null }),
    confidence: fc.option(fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    finishReason: fc.option(fc.constantFrom("stop", "length"), { nil: null }),
    tags: fc.array(fc.string({ maxLength: 12 }), { maxLength: 3 }),
  }),
  agentCapabilities: fc.constant([]),
  counters: fc.record({
    callsInWindow: fc.integer({ min: 0, max: 500 }),
    windowSeconds: fc.constant(3600),
    spendInWindow: fc.double({ min: 0, max: 1000, noNaN: true, noDefaultInfinity: true }),
    spendCurrency: fc.constant("USD"),
  }),
});

const PRECEDENCE: Readonly<Record<PolicyAction, number>> = {
  allow: 0,
  "require-human-review": 1,
  quarantine: 2,
  deny: 3,
};

describe("policy evaluator property-based fuzz invariants", () => {
  it("is deterministic, pure, and obeys the action precedence lattice", () => {
    fc.assert(
      fc.property(
        fc.array(ruleArb, { maxLength: 8 }),
        contextArb,
        (rules, context) => {
          const policy: Policy = {
            id: "policy-fuzz" as Policy["id"],
            tenantId: "tenant-1" as Policy["tenantId"],
            name: "Fuzz Policy",
            version: 1,
            rules,
            createdAt: FIXED_NOW as Policy["createdAt"],
            approvedBy: null,
            status: "active",
          };
          const snapshotBefore = JSON.stringify({ policy, context });

          const first = evaluatePolicy(policy, context);
          const second = evaluatePolicy(policy, context);

          expect(second).toEqual(first);
          expect(JSON.stringify({ policy, context })).toBe(snapshotBefore);
          expect(first.ruleResults).toHaveLength(rules.length);
          expect(first.matchedRules).toEqual(first.ruleResults.filter((r) => r.matched));
          expect(first.blockingRules).toEqual(
            first.matchedRules.filter((r) => r.severity === "block"),
          );

          if (!first.ruleResults.some((r) => r.timedOut)) {
            if (first.matchedRules.length === 0) {
              expect(first.overall).toBe("allow");
            } else {
              const expectedRank = Math.max(
                ...first.matchedRules.map((r) => PRECEDENCE[r.action]),
              );
              expect(PRECEDENCE[first.overall]).toBe(expectedRank);
            }
          } else {
            expect(first.overall).toBe("deny");
          }
        },
      ),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("handles arbitrary untrusted regex patterns safely without throwing or hanging", () => {
    const adversarialPatternArb = fc.oneof(
      fc.string({ maxLength: 80 }),
      fc.constantFrom(
        "(a+)+$",
        "((ab)*)+",
        "(foo)\\1",
        "\\k<dup>",
        "[unclosed",
        "(unclosed",
        "a".repeat(1_050),
      ),
    );

    fc.assert(
      fc.property(
        adversarialPatternArb,
        fc.string({ maxLength: 200 }),
        (pattern, promptText) => {
          const policy: Policy = {
            id: "policy-regex-fuzz" as Policy["id"],
            tenantId: "tenant-1" as Policy["tenantId"],
            name: "Regex Fuzz",
            version: 1,
            createdAt: FIXED_NOW as Policy["createdAt"],
            approvedBy: null,
            status: "active",
            rules: [
              {
                id: "rule-regex" as PolicyRule["id"],
                type: "content-filter",
                target: { kind: "global" },
                condition: { kind: "regex", pattern },
                action: "deny",
                severity: "block",
              },
            ],
          };
          const ctx: EvaluationContext = {
            tenantId: "tenant-1" as EvaluationContext["tenantId"],
            actorId: "agent-1" as EvaluationContext["actorId"],
            modelVersionId: null,
            agentId: "agent-1" as EvaluationContext["agentId"],
            timestamp: FIXED_NOW,
            promptText,
            outputText: null,
            metadata: {
              tokensIn: null,
              tokensOut: null,
              latencyMs: null,
              confidence: null,
              finishReason: null,
              tags: [],
            },
            agentCapabilities: [],
            counters: {
              callsInWindow: 0,
              windowSeconds: 60,
              spendInWindow: 0,
              spendCurrency: "USD",
            },
          };

          const res = evaluatePolicy(policy, ctx);
          expect(["allow", "deny"]).toContain(res.overall);
          if (pattern.length > 1_000) {
            expect(res.ruleResults[0]?.matched).toBe(false);
          }
        },
      ),
      { seed: SEED + 1, numRuns: 80 },
    );
  });

  it("enforces capability presence and ISO-8601 expiry boundaries consistently", () => {
    const kindArb: fc.Arbitrary<CapabilityKind> = fc.constantFrom(
      "inference",
      "spend",
      "sign",
      "access-data",
      "delegate",
      "deploy-model",
      "verify-repomesh",
    );

    fc.assert(
      fc.property(
        fc.array(kindArb, { maxLength: 5 }),
        kindArb,
        fc.integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 }),
        fc.option(fc.integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 }), { nil: null }),
        (kinds, queryKind, nowMs, expMs) => {
          const atIso = new Date(nowMs).toISOString();
          const expIso = expMs === null ? null : new Date(expMs).toISOString();
          const caps: Capability[] = kinds.map((k, idx) => ({
            id: `cap-${idx}` as Capability["id"],
            kind: k,
            scope: { kind: "unlimited" },
            constraints: [],
            grantedBy: "root-actor" as Capability["grantedBy"],
            grantedAt: "2026-01-01T00:00:00.000Z" as Capability["grantedAt"],
            expiresAt: expIso as Capability["expiresAt"],
          }));

          expect(hasCapability(caps, queryKind)).toBe(kinds.includes(queryKind));
          if (caps[0]) {
            expect(isCapabilityActive(caps[0], atIso)).toBe(expMs === null || nowMs < expMs);
          }
        },
      ),
      { seed: SEED + 2, numRuns: 100 },
    );
  });
});
