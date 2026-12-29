// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { InMemoryEventStore } from "@mcptoolshop/attestia/event-store";
import { createStore } from "../src/store.js";
import { attestLogPrompt, attestLogOutput } from "../src/attestation.js";
import type { ActorId, HashId, Output, Prompt, TenantId, Timestamp } from "@cognate/types";

const basePrompt: Prompt = {
  id: "p1" as HashId,
  tenantId: "tenant-1" as TenantId,
  sessionId: "session-1",
  modelVersionId: "v1" as HashId,
  policyVersion: 1,
  agentId: null,
  plaintextHash: "hash1" as HashId,
  ciphertext: "encrypted-payload",
  metadata: {
    tokensIn: 10,
    systemPromptHash: null,
    temperature: 0.7,
    topP: null,
    tags: [],
  },
  submittedAt: "2026-09-28T12:00:00Z" as Timestamp,
};

const baseOutput: Output = {
  id: "o1" as HashId,
  tenantId: "tenant-1" as TenantId,
  promptId: "p1" as HashId,
  modelVersionId: "v1" as HashId,
  plaintextHash: "hash2" as HashId,
  ciphertext: "encrypted-output",
  metadata: {
    tokensOut: 20,
    latencyMs: 150,
    finishReason: "stop",
    confidence: null,
  },
  generatedAt: "2026-09-28T12:01:00Z" as Timestamp,
};

describe("attestia prompt log", () => {
  it("logs a prompt and appends an event with source 'cognate'", async () => {
    const appended: unknown[] = [];
    const state = createStore();
    const result = await attestLogPrompt(state, {
      tenantId: "tenant-1",
      eventStore: {
        async append(streamId, event) {
          appended.push(streamId, event);
          return { streamId, fromVersion: 1, toVersion: 1, count: event.length };
        },
      },
    }, basePrompt);

    expect(result.ok).toBe(true);
    expect(appended[0]).toBe("cognate-tenant-1-prompts");
    const ev = (appended[1] as Array<{ type: string; metadata: { source: string } }>)[0];
    expect(ev.type).toBe("cognate.prompt.logged");
    expect(ev.metadata.source).toBe("cognate");
  });

  it("uses a custom stream prefix", async () => {
    const ids: string[] = [];
    const state = createStore();
    await attestLogPrompt(state, {
      tenantId: "tenant-1",
      streamPrefix: "lab",
      eventStore: {
        async append(streamId) {
          ids.push(streamId);
          return { streamId, fromVersion: 1, toVersion: 1, count: 1 };
        },
      },
    }, basePrompt);
    expect(ids).toEqual(["lab-tenant-1-prompts"]);
  });

  it("returns error when event store append fails", async () => {
    const state = createStore();
    const result = await attestLogPrompt(state, {
      tenantId: "tenant-1",
      eventStore: {
        async append() {
          throw new Error("store down");
        },
      },
    }, basePrompt);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("attestia.append-failed");
    expect(result.state.prompts.size).toBe(0);
  });

  it("returns store error when duplicate prompt", async () => {
    let state = createStore();
    state = (await attestLogPrompt(state, {
      tenantId: "tenant-1",
      eventStore: {
        async append(streamId) {
          return { streamId, fromVersion: 1, toVersion: 1, count: 1 };
        },
      },
    }, basePrompt)).state;

    const result = await attestLogPrompt(state, {
      tenantId: "tenant-1",
      eventStore: {
        async append(streamId) {
          return { streamId, fromVersion: 1, toVersion: 1, count: 1 };
        },
      },
    }, basePrompt);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("store.duplicate-prompt");
  });

  it("logs an output and appends an event with source 'cognate'", async () => {
    const appended: unknown[] = [];
    let state = createStore();
    state = (await attestLogPrompt(state, {
      tenantId: "tenant-1",
      eventStore: {
        async append(streamId) {
          return { streamId, fromVersion: 1, toVersion: 1, count: 1 };
        },
      },
    }, basePrompt)).state;

    const result = await attestLogOutput(state, {
      tenantId: "tenant-1",
      eventStore: {
        async append(streamId, event) {
          appended.push(streamId, event);
          return { streamId, fromVersion: 1, toVersion: 1, count: event.length };
        },
      },
    }, baseOutput);

    expect(result.ok).toBe(true);
    expect(appended[0]).toBe("cognate-tenant-1-outputs");
    const ev = (appended[1] as Array<{ type: string; metadata: { source: string } }>)[0];
    expect(ev.type).toBe("cognate.output.logged");
    expect(ev.metadata.source).toBe("cognate");
  });

  it("returns store error when output prompt not found", async () => {
    const state = createStore();
    const result = await attestLogOutput(state, {
      tenantId: "tenant-1",
      eventStore: {
        async append(streamId) {
          return { streamId, fromVersion: 1, toVersion: 1, count: 1 };
        },
      },
    }, baseOutput);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("store.prompt-not-found");
  });

  it("uses explicit actorId and handles output append failure", async () => {
    const appended: Array<{ metadata: { actor: string } }> = [];
    let state = createStore();
    const promptRes = await attestLogPrompt(state, {
      tenantId: "tenant-1",
      actorId: "signer-agent-1",
      eventStore: {
        async append(streamId, events) {
          appended.push(...(events as Array<{ metadata: { actor: string } }>));
          return { streamId, fromVersion: 1, toVersion: 1, count: events.length };
        },
      },
    }, basePrompt);
    expect(promptRes.ok).toBe(true);
    expect(appended[0]?.metadata.actor).toBe("signer-agent-1");
    state = promptRes.state;

    const outFail = await attestLogOutput(state, {
      tenantId: "tenant-1",
      actorId: "signer-agent-1",
      eventStore: {
        async append() {
          throw new Error("output store down");
        },
      },
    }, baseOutput);
    expect(outFail.ok).toBe(false);
    if (!outFail.ok) expect(outFail.error.code).toBe("attestia.append-failed");

    // Non-Error throws and agentId fallback branches
    const promptStrFail = await attestLogPrompt(createStore(), {
      tenantId: "tenant-1",
      eventStore: {
        async append() {
          throw "string failure";
        },
      },
    }, { ...basePrompt, agentId: "agent-from-prompt" as ActorId });
    expect(promptStrFail.ok).toBe(false);

    const outStrFail = await attestLogOutput(state, {
      tenantId: "tenant-1",
      eventStore: {
        async append() {
          throw "string failure";
        },
      },
    }, baseOutput);
    expect(outStrFail.ok).toBe(false);
  });

  it("enforces expectedVersion optimistic concurrency and rejects concurrent conflicting writes", async () => {
    const store = new InMemoryEventStore();
    let state = createStore();

    // First write on empty stream succeeds (auto expects "no_stream")
    const first = await attestLogPrompt(
      state,
      { tenantId: "tenant-1", eventStore: store },
      basePrompt,
    );
    expect(first.ok).toBe(true);
    state = first.state;
    expect(store.streamVersion("cognate-tenant-1-prompts")).toBe(1);

    // Explicit stale expectedVersion fails closed with attestia.concurrency-conflict
    const stale = await attestLogPrompt(
      state,
      { tenantId: "tenant-1", eventStore: store, expectedVersion: "no_stream" },
      { ...basePrompt, id: "p-stale" as HashId },
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) {
      expect(stale.error.code).toBe("attestia.concurrency-conflict");
    }
    expect(stale.state.prompts.has("p-stale" as HashId)).toBe(false);

    // Concurrent async output writes racing against the same stream version: one wins, one conflicts
    let releaseAppends!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseAppends = resolve;
    });
    const asyncStore = {
      streamVersion: (streamId: string) => store.streamVersion(streamId),
      append: async (
        streamId: string,
        events: Parameters<InMemoryEventStore["append"]>[1],
        options?: Parameters<InMemoryEventStore["append"]>[2],
      ) => {
        await gate;
        return store.append(streamId, events, options);
      },
    };

    const r1 = attestLogOutput(
      state,
      { tenantId: "tenant-1", eventStore: asyncStore },
      { ...baseOutput, id: "o-race-1" as HashId },
    );
    const r2 = attestLogOutput(
      state,
      { tenantId: "tenant-1", eventStore: asyncStore },
      { ...baseOutput, id: "o-race-2" as HashId },
    );
    releaseAppends();
    const [res1, res2] = await Promise.all([r1, r2]);

    const okCount = [res1, res2].filter((r) => r.ok).length;
    const conflictCount = [res1, res2].filter(
      (r) => !r.ok && r.error.code === "attestia.concurrency-conflict",
    ).length;
    expect(okCount).toBe(1);
    expect(conflictCount).toBe(1);
    expect(store.read("cognate-tenant-1-outputs")).toHaveLength(1);
  });
});
