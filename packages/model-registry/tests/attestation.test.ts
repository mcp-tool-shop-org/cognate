// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { InMemoryEventStore } from "@mcptoolshop/attestia/event-store";
import { createRegistry, registerModel, registerVersion } from "../src/registry.js";
import { attestRegisterVersion, attestTransitionVersion, buildTransitionProof } from "../src/attestation.js";
import { RegistryError } from "../src/types.js";
import type { Model, ModelVersion } from "@cognate/types";

const model: Model = {
  id: "m1",
  name: "Model m1",
  createdAt: "2026-01-01T00:00:00Z",
} as unknown as Model;

const version: ModelVersion = {
  id: "v1",
  modelId: "m1",
  version: "1.0.0",
  status: "registered",
  createdAt: "2026-01-01T00:00:00Z",
} as unknown as ModelVersion;

function registered() {
  let state = createRegistry();
  state = registerModel(state, model);
  state = registerVersion(state, version);
  return state;
}

describe("attestia transition log", () => {
  it("applies the transition and appends one event with source 'cognate'", async () => {
    const appended: unknown[] = [];
    const next = await attestTransitionVersion(
      registered(),
      {
        tenantId: "tenant-1",
        eventStore: {
          async append(streamId, event) {
            appended.push(streamId, event);
            return { streamId, fromVersion: 1, toVersion: 1, count: event.length };
          },
        },
      },
      "v1",
      "registered",
      "evaluated",
      "actor-1",
      "Evaluated",
    );
    expect(next.versions["v1"].status).toBe("evaluated");
    expect(appended[0]).toBe("cognate-tenant-1-transitions");
    const events = appended[1] as Array<{ type: string; metadata: { source: string; correlationId: string } }>;
    expect(events[0].type).toBe("cognate.model.transitioned");
    expect(events[0].metadata.source).toBe("cognate");
    expect(events[0].metadata.correlationId).toBe("v1");
    const proof = buildTransitionProof(next, "v1");
    expect(proof?.count).toBe(1);
    expect(proof?.root).toMatch(/^[0-9a-f]{64}$/);
  });

  it("uses a custom stream prefix", async () => {
    const ids: string[] = [];
    await attestTransitionVersion(
      registered(),
      {
        tenantId: "tenant-1",
        streamPrefix: "lab",
        eventStore: {
          async append(streamId) {
            ids.push(streamId);
            return { streamId, fromVersion: 1, toVersion: 1, count: 1 };
          },
        },
      },
      "v1",
      "registered",
      "evaluated",
      "actor-1",
      "Evaluated",
    );
    expect(ids).toEqual(["lab-tenant-1-transitions"]);
  });

  it("throws when the event store rejects the append", async () => {
    const input = registered();
    await expect(
      attestTransitionVersion(
        input,
        {
          tenantId: "tenant-1",
          eventStore: {
            async append() {
              throw new Error("store down");
            },
          },
        },
        "v1",
        "registered",
        "evaluated",
        "actor-1",
        "Evaluated",
      ),
    ).rejects.toBeInstanceOf(RegistryError);
    expect(input.versions["v1"].status).toBe("registered");
  });

  it("returns null when a version has no transitions", () => {
    expect(buildTransitionProof(registered(), "v1")).toBeNull();
    expect(buildTransitionProof(registered(), "missing")).toBeNull();
  });

  it("attests version registration and refuses non-registered initial status", async () => {
    const baseState = registerModel(createRegistry(), model);
    expect(() =>
      registerVersion(baseState, { ...version, id: "v-bad" as ModelVersion["id"], status: "approved" }),
    ).toThrow(RegistryError);

    const appended: unknown[] = [];
    const next = await attestRegisterVersion(
      baseState,
      {
        tenantId: "tenant-1",
        eventStore: {
          async append(streamId, event) {
            appended.push(streamId, event);
            return { streamId, fromVersion: 1, toVersion: 1, count: event.length };
          },
        },
      },
      { ...version, id: "v-attested" as ModelVersion["id"] },
      "actor-1",
    );
    expect(next.versions["v-attested"]?.status).toBe("registered");
    expect(appended[0]).toBe("cognate-tenant-1-transitions");
  });

  it("rejects stale expectedVersion with attestia.concurrency-conflict on real InMemoryEventStore", async () => {
    const store = new InMemoryEventStore();
    const baseState = registerModel(createRegistry(), model);

    // Step 1: register version on empty stream (auto expects "no_stream") -> version 1
    let state = await attestRegisterVersion(
      baseState,
      { tenantId: "tenant-1", eventStore: store },
      version,
      "actor-1",
    );
    expect(store.streamVersion("cognate-tenant-1-transitions")).toBe(1);

    // Step 2: transition registered -> evaluated (auto expects version 1) -> version 2
    state = await attestTransitionVersion(
      state,
      { tenantId: "tenant-1", eventStore: store },
      "v1",
      "registered",
      "evaluated",
      "actor-1",
      "Evaluated",
    );
    expect(store.streamVersion("cognate-tenant-1-transitions")).toBe(2);

    // Step 3: two callers both captured stream version 2 on the evaluated snapshot
    const observedVersion = store.streamVersion("cognate-tenant-1-transitions");
    const approved = await attestTransitionVersion(
      state,
      { tenantId: "tenant-1", eventStore: store, expectedVersion: observedVersion },
      "v1",
      "evaluated",
      "approved",
      "actor-1",
      "Approve",
    );
    expect(approved.versions["v1"].status).toBe("approved");
    expect(store.streamVersion("cognate-tenant-1-transitions")).toBe(3);

    // Conflicting transition using stale expectedVersion 2 MUST fail closed
    await expect(
      attestTransitionVersion(
        state,
        { tenantId: "tenant-1", eventStore: store, expectedVersion: observedVersion },
        "v1",
        "evaluated",
        "rejected",
        "actor-2",
        "Conflicting reject",
      ),
    ).rejects.toMatchObject({
      name: "RegistryError",
      code: "attestia.concurrency-conflict",
    });

    // Only the approved transition was written; conflicting reject never landed in the log
    const events = store.read("cognate-tenant-1-transitions");
    expect(events).toHaveLength(3);
    expect(events[2]?.event.payload).toMatchObject({ from: "evaluated", to: "approved" });
  });

  it("prevents concurrent async transitions on the same evaluated snapshot from interleaving", async () => {
    const backing = new InMemoryEventStore();
    let state = registerModel(createRegistry(), model);
    state = await attestRegisterVersion(state, { tenantId: "tenant-1", eventStore: backing }, version, "actor-1");
    state = await attestTransitionVersion(
      state,
      { tenantId: "tenant-1", eventStore: backing },
      "v1",
      "registered",
      "evaluated",
      "actor-1",
      "Eval",
    );

    // Async event store wrapper simulating I/O yield between streamVersion read and append commit
    let releaseAppends!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseAppends = resolve;
    });
    const asyncStore = {
      streamVersion: (streamId: string) => backing.streamVersion(streamId),
      append: async (streamId: string, events: Parameters<InMemoryEventStore["append"]>[1], options?: Parameters<InMemoryEventStore["append"]>[2]) => {
        await gate;
        return backing.append(streamId, events, options);
      },
    };

    const pApprove = attestTransitionVersion(
      state,
      { tenantId: "tenant-1", eventStore: asyncStore },
      "v1",
      "evaluated",
      "approved",
      "actor-1",
      "Concurrent approve",
    );
    const pReject = attestTransitionVersion(
      state,
      { tenantId: "tenant-1", eventStore: asyncStore },
      "v1",
      "evaluated",
      "rejected",
      "actor-2",
      "Concurrent reject",
    );

    releaseAppends();
    const results = await Promise.allSettled([pApprove, pReject]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      name: "RegistryError",
      code: "attestia.concurrency-conflict",
    });
    expect(backing.read("cognate-tenant-1-transitions")).toHaveLength(3);
  });
});
