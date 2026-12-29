// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { createRegistry as createModelRegistry } from "@cognate/model-registry";
import { createRegistry as createIdentityRegistry, registerAgent } from "@cognate/agent-identity";
import { createStore as createPromptStore } from "@cognate/prompt-store";
import {
  createCognateServer,
  generateEd25519KeyPair,
  signHttpRequest,
  type AsyncReplayStore,
} from "../src/server.js";
import { TEST_ONLY_TENANT_ROOTS } from "./fixtures/test-only-tenant-roots.js";

const AGENT_ID = "multi-replica-agent";
const TS = "2026-12-10T12:00:00Z";

function makeState(keyPair: ReturnType<typeof generateEd25519KeyPair>) {
  let identity = createIdentityRegistry();
  const reg = registerAgent(identity, {
    id: AGENT_ID,
    tenantId: "tenant-1",
    name: "Replica Test Agent",
    owner: AGENT_ID,
    principal: "human",
    walletAddress: null,
    publicKey: keyPair.publicKey,
    kid: keyPair.kid,
    capabilities: [
      {
        id: "cap-inf-replica",
        kind: "inference",
        scope: { kind: "unlimited" },
        constraints: [],
        grantedAt: TS,
        grantedBy: AGENT_ID,
        expiresAt: null,
      },
    ],
    createdAt: TS,
    status: "active",
  });
  if (reg.ok) identity = reg.state;
  return {
    registry: createModelRegistry(),
    identity,
    prompts: createPromptStore(),
  };
}

function makeNoopEventStore() {
  return {
    append() {
      return { streamId: "s", fromVersion: 1, toVersion: 1, count: 1 };
    },
  };
}

describe("Pluggable AsyncReplayStore across multiple @cognate/node replicas", () => {
  it("prevents cross-replica replay of a verified Ed25519 signed request", async () => {
    const keyPair = generateEd25519KeyPair();
    const sharedSeen = new Map<string, number>();

    const sharedReplayStore: AsyncReplayStore = {
      async hasSeen(agentId, nonce, nowMs = Date.now()) {
        const exp = sharedSeen.get(`${agentId}:${nonce}`);
        return exp !== undefined && exp >= nowMs;
      },
      async recordVerified(agentId, nonce, timestampMs, nowMs = Date.now()) {
        sharedSeen.set(`${agentId}:${nonce}`, Math.max(nowMs, timestampMs) + 300_000);
      },
      async size() {
        return sharedSeen.size;
      },
    };

    const replicaA = createCognateServer({
      state: makeState(keyPair),
      port: 0,
      host: "127.0.0.1",
      eventStore: makeNoopEventStore(),
      tenantRoots: TEST_ONLY_TENANT_ROOTS,
      allowTestOnlyRoots: true,
      replayStore: sharedReplayStore,
    });
    const replicaB = createCognateServer({
      state: makeState(keyPair),
      port: 0,
      host: "127.0.0.1",
      eventStore: makeNoopEventStore(),
      tenantRoots: TEST_ONLY_TENANT_ROOTS,
      allowTestOnlyRoots: true,
      replayStore: sharedReplayStore,
    });

    await new Promise<void>((resolve) => replicaA.server.listen(0, "127.0.0.1", resolve));
    await new Promise<void>((resolve) => replicaB.server.listen(0, "127.0.0.1", resolve));

    try {
      const addrA = replicaA.server.address();
      const addrB = replicaB.server.address();
      if (!addrA || typeof addrA === "string" || !addrB || typeof addrB === "string") {
        throw new Error("Expected TCP server addresses");
      }

      const signed = signHttpRequest({
        method: "POST",
        path: "/policy/evaluate",
        agentId: AGENT_ID,
        seedHex: keyPair.seedHex,
        body: {
          policy: {
            id: "pol-1",
            name: "Allow all",
            version: "1.0.0",
            tenantId: "tenant-1",
            rules: [],
            defaultAction: "allow",
            createdAt: TS,
          },
          context: {
            tenantId: "tenant-1",
            actorId: AGENT_ID,
            agentId: AGENT_ID,
            action: "read",
            resource: "doc-1",
            timestamp: TS,
          },
        },
      });

      const resA = await fetch(`http://127.0.0.1:${addrA.port}/policy/evaluate`, signed.init);
      expect(resA.status).toBe(200);
      expect(await sharedReplayStore.size?.()).toBe(1);

      // Replaying the exact signed request against Replica B MUST fail with 401
      const resB = await fetch(`http://127.0.0.1:${addrB.port}/policy/evaluate`, signed.init);
      expect(resB.status).toBe(401);
      const bodyB = (await resB.json()) as { code?: string };
      expect(bodyB.code).toBe("auth.unauthenticated");
    } finally {
      await new Promise<void>((resolve) => replicaA.server.close(() => resolve()));
      await new Promise<void>((resolve) => replicaB.server.close(() => resolve()));
    }
  });

  it("blocks concurrent identical Ed25519 signed requests via synchronous single-flight claim (C04/C20)", async () => {
    const keyPair = generateEd25519KeyPair();
    const seen = new Map<string, number>();
    let hasSeenCalls = 0;

    // Deliberately async replay store to widen the old TOCTOU race window across microtasks/timers
    const slowAsyncReplayStore: AsyncReplayStore = {
      async hasSeen(agentId, nonce, nowMs = Date.now()) {
        hasSeenCalls += 1;
        await new Promise((resolve) => setImmediate(resolve));
        const exp = seen.get(`${agentId}:${nonce}`);
        return exp !== undefined && exp >= nowMs;
      },
      async recordVerified(agentId, nonce, timestampMs, nowMs = Date.now()) {
        await new Promise((resolve) => setImmediate(resolve));
        seen.set(`${agentId}:${nonce}`, Math.max(nowMs, timestampMs) + 300_000);
      },
      async size() {
        return seen.size;
      },
    };

    const appended: unknown[] = [];
    const { server } = createCognateServer({
      state: makeState(keyPair),
      port: 0,
      host: "127.0.0.1",
      eventStore: {
        append(streamId, events) {
          appended.push({ streamId, events });
          return { streamId, fromVersion: 1, toVersion: events.length, count: events.length };
        },
      },
      tenantRoots: TEST_ONLY_TENANT_ROOTS,
      allowTestOnlyRoots: true,
      replayStore: slowAsyncReplayStore,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("Expected TCP server address");

      const signed = signHttpRequest({
        method: "POST",
        path: "/prompts",
        agentId: AGENT_ID,
        seedHex: keyPair.seedHex,
        body: {
          prompt: {
            id: "prompt-race-1",
            tenantId: "tenant-1",
            sessionId: "sess-race",
            modelVersionId: "v1",
            policyVersion: 1,
            agentId: AGENT_ID,
            plaintextHash: "hash-race",
            ciphertext: "enc-race",
            metadata: { tokensIn: 5, systemPromptHash: null, temperature: 0, topP: null, tags: [] },
            submittedAt: TS,
          },
        },
      });

      // Fire 8 concurrent identical signed requests with the same nonce
      const responses = await Promise.all(
        Array.from({ length: 8 }, () =>
          fetch(`http://127.0.0.1:${addr.port}/prompts`, signed.init),
        ),
      );
      const statuses = responses.map((r) => r.status).sort((a, b) => a - b);
      expect(statuses).toEqual([201, 401, 401, 401, 401, 401, 401, 401]);
      expect(appended).toHaveLength(1);
      expect(hasSeenCalls).toBeGreaterThanOrEqual(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("releases in-flight claim when signature verification fails and honors atomic claimVerified", async () => {
    const keyPair = generateEd25519KeyPair();
    const { verifySignedRequestAsync } = await import("../src/middleware/signature.js");
    const state = makeState(keyPair);
    const claimed = new Set<string>();
    const atomicStore: AsyncReplayStore = {
      async hasSeen(agentId, nonce) {
        await Promise.resolve();
        return claimed.has(`${agentId}:${nonce}`);
      },
      async recordVerified() {
        throw new Error("should use claimVerified when present");
      },
      async claimVerified(agentId, nonce) {
        await Promise.resolve();
        const key = `${agentId}:${nonce}`;
        if (claimed.has(key)) return false;
        claimed.add(key);
        return true;
      },
    };

    const validReq = signHttpRequest({
      method: "POST",
      path: "/policy/evaluate",
      agentId: AGENT_ID,
      seedHex: keyPair.seedHex,
      body: { test: 1 },
    });

    // Invalid signature must fail without poisoning the nonce or leaving an in-flight claim stuck
    const badHeaders = Object.fromEntries(
      Object.entries(validReq.headers).map(([k, v]) => [k.toLowerCase(), v]),
    );
    badHeaders["x-signature"] = "A" + badHeaders["x-signature"]!.slice(1);
    const badRes = await verifySignedRequestAsync({
      method: "POST",
      rawUrl: "/policy/evaluate",
      headers: badHeaders,
      rawBody: Buffer.from(validReq.rawBody, "utf8"),
      identity: state.identity,
      tenantRoots: TEST_ONLY_TENANT_ROOTS,
      replayStore: atomicStore,
      mode: "enforce",
      logUntilMs: null,
    });
    expect(badRes).toEqual({ ok: false, reason: "invalid-signature" });

    // Now the legitimate request with the same nonce succeeds via claimVerified, and parallel dup fails
    const goodHeaders = Object.fromEntries(
      Object.entries(validReq.headers).map(([k, v]) => [k.toLowerCase(), v]),
    );
    const results = await Promise.all([
      verifySignedRequestAsync({
        method: "POST",
        rawUrl: "/policy/evaluate",
        headers: goodHeaders,
        rawBody: Buffer.from(validReq.rawBody, "utf8"),
        identity: state.identity,
        tenantRoots: TEST_ONLY_TENANT_ROOTS,
        replayStore: atomicStore,
        mode: "enforce",
        logUntilMs: null,
      }),
      verifySignedRequestAsync({
        method: "POST",
        rawUrl: "/policy/evaluate",
        headers: goodHeaders,
        rawBody: Buffer.from(validReq.rawBody, "utf8"),
        identity: state.identity,
        tenantRoots: TEST_ONLY_TENANT_ROOTS,
        replayStore: atomicStore,
        mode: "enforce",
        logUntilMs: null,
      }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: "replay-detected" }]);

    // Simulate external replica claiming the same nonce between hasSeen and claimVerified
    const raceStore: AsyncReplayStore = {
      async hasSeen() {
        return false;
      },
      async recordVerified() {},
      async claimVerified() {
        return false;
      },
    };
    const conflictReq = signHttpRequest({
      method: "POST",
      path: "/policy/evaluate",
      agentId: AGENT_ID,
      seedHex: keyPair.seedHex,
      body: { test: 2 },
    });
    const conflictHeaders = Object.fromEntries(
      Object.entries(conflictReq.headers).map(([k, v]) => [k.toLowerCase(), v]),
    );
    const conflictRes = await verifySignedRequestAsync({
      method: "POST",
      rawUrl: "/policy/evaluate",
      headers: conflictHeaders,
      rawBody: Buffer.from(conflictReq.rawBody, "utf8"),
      identity: state.identity,
      tenantRoots: TEST_ONLY_TENANT_ROOTS,
      replayStore: raceStore,
      mode: "enforce",
      logUntilMs: null,
    });
    expect(conflictRes).toEqual({ ok: false, reason: "replay-detected" });
  });
});
