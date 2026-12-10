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
    capabilities: [],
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
});
