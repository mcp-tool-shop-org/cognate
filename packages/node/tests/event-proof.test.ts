// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  InMemoryEventStore,
  isHashedEvent,
  JsonlEventStore,
  type StoredEvent,
} from "@mcptoolshop/attestia/event-store";
import {
  hashAttestation,
  hashStoredEventLeaf,
  MerkleTree,
  type MerkleProof,
} from "@mcptoolshop/attestia/proof";
import { COGNATE_STREAM_SUFFIXES, type RunOutcome, type RunPreRegistration } from "@cognate/types";
import { createRegistry as createIdentityRegistry, registerAgent } from "@cognate/agent-identity";
import {
  attestRunCompleted,
  attestRunPreRegistered,
  createRegistry as createModelRegistry,
} from "@cognate/model-registry";
import { createStore as createPromptStore } from "@cognate/prompt-store";
import {
  createEventProofIndex,
  eventVisibleToTenant,
  proveRecordedEvent,
  statusForProof,
  STREAM_SUFFIXES,
} from "../src/event-proof.js";
import { createCognateServer } from "../src/server.js";
import { generateEd25519KeyPair, type Ed25519KeyPairMaterial } from "../src/middleware/signature.js";
import { signHttpRequest } from "../src/client.js";
import { TEST_ONLY_TENANT_ROOTS } from "./fixtures/test-only-tenant-roots.js";

const TIMESTAMP = "2026-10-01T12:00:00Z";
const agentKeys = new Map<string, Ed25519KeyPairMaterial>();

function keyFor(agentId: string): Ed25519KeyPairMaterial {
  let kp = agentKeys.get(agentId);
  if (!kp) {
    kp = generateEd25519KeyPair();
    agentKeys.set(agentId, kp);
  }
  return kp;
}

function stored(fields: {
  eventId: string;
  streamId: string;
  globalPosition: number;
  payload?: Record<string, unknown>;
}): StoredEvent {
  return {
    event: {
      type: "cognate.policy.evaluated",
      metadata: {
        eventId: fields.eventId,
        timestamp: TIMESTAMP,
        actor: "actor-1",
        correlationId: "policy-1",
        source: "cognate",
      },
      payload: fields.payload ?? { policyId: "policy-1", overall: "deny" },
    },
    streamId: fields.streamId,
    version: fields.globalPosition,
    globalPosition: fields.globalPosition,
    appendedAt: TIMESTAMP,
  };
}

describe("proveRecordedEvent", () => {
  it("proves each event in the log against one root", () => {
    const events = [
      stored({ eventId: "e-2", streamId: "cognate-tenant-1-policy", globalPosition: 2, payload: { policyId: "later" } }),
      stored({ eventId: "e-1", streamId: "cognate-tenant-1-releases", globalPosition: 1, payload: { release: "1.2.3" } }),
    ];
    const first = proveRecordedEvent(events, "e-1", "tenant-1");
    const second = proveRecordedEvent(events, "e-2", "tenant-1");
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.root).toBe(second.root);
    expect(first.leafCount).toBe(2);
    expect(first.proof.leafIndex).toBe(0);
    expect(second.proof.leafIndex).toBe(1);
    expect(first.proof.leafHash).toBe(hashAttestation(first.event));
    expect(MerkleTree.verifyProof(first.proof)).toBe(true);
    expect(MerkleTree.verifyProof(second.proof)).toBe(true);
    expect(first.event.payload).toEqual({ release: "1.2.3" });
    expect(JSON.stringify(first)).not.toContain("later");
  });

  it("misses an id that is not in the log", () => {
    const result = proveRecordedEvent(
      [stored({ eventId: "e-1", streamId: "cognate-tenant-1-policy", globalPosition: 1 })],
      "missing",
      "tenant-1",
    );
    expect(result).toEqual({ ok: false, code: "attestia.event-not-found" });
  });

  it("misses an event recorded for another tenant", () => {
    const result = proveRecordedEvent(
      [stored({ eventId: "e-1", streamId: "cognate-tenant-2-policy", globalPosition: 1, payload: { policyId: "secret-policy" } })],
      "e-1",
      "tenant-1",
    );
    expect(result).toEqual({ ok: false, code: "attestia.event-not-found" });
  });

  it("does not prove an id that appears twice", () => {
    const result = proveRecordedEvent(
      [
        stored({ eventId: "e-1", streamId: "cognate-tenant-1-policy", globalPosition: 1 }),
        stored({ eventId: "e-1", streamId: "cognate-tenant-1-releases", globalPosition: 2 }),
      ],
      "e-1",
      "tenant-1",
    );
    expect(result).toEqual({ ok: false, code: "attestia.event-ambiguous" });
  });

  it("withholds an event whose payload holds prompt text", () => {
    const result = proveRecordedEvent(
      [stored({
        eventId: "e-1",
        streamId: "cognate-tenant-1-prompts",
        globalPosition: 1,
        payload: { promptText: "What is your password?", plaintextHash: "hash1" },
      })],
      "e-1",
      "tenant-1",
    );
    expect(result).toEqual({ ok: false, code: "attestia.event-withheld" });
  });

  it("does not prove a log whose positions have a gap", () => {
    const result = proveRecordedEvent(
      [
        stored({ eventId: "e-1", streamId: "cognate-tenant-1-policy", globalPosition: 1 }),
        stored({ eventId: "e-2", streamId: "cognate-tenant-1-policy", globalPosition: 3 }),
      ],
      "e-1",
      "tenant-1",
    );
    expect(result).toEqual({ ok: false, code: "attestia.proof-failed" });
  });
});

function stateFor(agents: Array<{ id: string; tenantId: string }>) {
  let identity = createIdentityRegistry();
  for (const agent of agents) {
    const kp = keyFor(agent.id);
    const registered = registerAgent(identity, {
      id: agent.id,
      tenantId: agent.tenantId,
      name: agent.id,
      owner: "human-1",
      principal: "human",
      walletAddress: null,
      publicKey: kp.publicKey,
      kid: kp.kid,
      capabilities: [
        {
          id: `cap-inf-${agent.id}`,
          kind: "inference",
          scope: { kind: "unlimited" },
          constraints: [],
          grantedAt: TIMESTAMP,
          grantedBy: "human-1",
          expiresAt: null,
        },
        {
          id: `cap-data-${agent.id}`,
          kind: "access-data",
          scope: { kind: "unlimited" },
          constraints: [],
          grantedAt: TIMESTAMP,
          grantedBy: "human-1",
          expiresAt: null,
        },
      ],
      createdAt: TIMESTAMP,
      status: "active",
    });
    if (registered.ok) identity = registered.state;
  }
  return {
    registry: createModelRegistry(),
    identity,
    prompts: createPromptStore(),
  };
}

function policyBody(promptText: string, actorId = "proof-agent-1") {
  return {
    policy: {
      id: "policy-1",
      tenantId: "tenant-1",
      name: "Block Passwords",
      version: 1,
      rules: [{
        id: "rule-1",
        type: "content-filter",
        target: { kind: "global" },
        condition: { kind: "keyword", words: ["password"] },
        action: "deny",
        severity: "block",
      }],
      createdAt: TIMESTAMP,
      approvedBy: actorId,
      status: "active",
    },
    context: {
      tenantId: "tenant-1",
      actorId,
      modelVersionId: "v1",
      agentId: null,
      timestamp: TIMESTAMP,
      promptText,
      outputText: null,
      metadata: { tokensIn: 3, tokensOut: null, latencyMs: null, confidence: null, finishReason: null, tags: [] },
      agentCapabilities: [],
      counters: { callsInWindow: 1, windowSeconds: 60, spendInWindow: 0, spendCurrency: "USD" },
    },
  };
}

async function listen(ctx: Parameters<typeof createCognateServer>[0]) {
  const { server } = createCognateServer({
    tenantRoots: TEST_ONLY_TENANT_ROOTS,
    allowTestOnlyRoots: true,
    ...ctx,
  });
  return new Promise<{ port: number; stop: () => void }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr !== null ? addr.port : 0;
      resolve({ port, stop: () => server.close() });
    });
  });
}

async function fetchJson(
  port: number,
  path: string,
  opts?: { method?: string; body?: unknown; agentId?: string },
) {
  const method = (opts?.method ?? "GET") as "GET" | "POST";
  if (!opts?.agentId) {
    const headers: Record<string, string> = {};
    if (opts?.body) headers["Content-Type"] = "application/json";
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      body: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    try {
      return { status: res.status, json: JSON.parse(text) as Record<string, unknown>, text };
    } catch {
      return { status: res.status, json: {} as Record<string, unknown>, text };
    }
  }
  const kp = keyFor(opts.agentId);
  const signed = signHttpRequest({
    method,
    path,
    agentId: opts.agentId,
    seedHex: kp.seedHex,
    kid: kp.kid,
    ...(opts.body !== undefined ? { body: opts.body } : {}),
  });
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: signed.headers,
    ...(method !== "GET" && method !== "HEAD" ? { body: signed.rawBody } : {}),
  });
  const text = await res.text();
  try {
    return { status: res.status, json: JSON.parse(text) as Record<string, unknown>, text };
  } catch {
    return { status: res.status, json: {} as Record<string, unknown>, text };
  }
}

function expectVerified(
  json: Record<string, unknown>,
  eventId: string,
  storedEvent?: StoredEvent,
): void {
  const proof = json.proof as MerkleProof;
  const expectedLeafHash =
    storedEvent && isHashedEvent(storedEvent)
      ? hashStoredEventLeaf(storedEvent)
      : hashAttestation(json.event);
  expect(proof.leafHash).toBe(expectedLeafHash);
  expect(proof.root).toBe(json.root);
  expect(MerkleTree.verifyProof(proof)).toBe(true);
  expect((json.event as { metadata: { eventId: string } }).metadata.eventId).toBe(eventId);
}

describe("GET /events/:eventId", () => {
  it("returns an Attestia inclusion proof for the event the call recorded", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cognate-proof-"));
    const eventStore = new JsonlEventStore({ filePath: join(dir, "events.jsonl") });
    let releaseChecks = 0;
    const { port, stop } = await listen({
      state: stateFor([{ id: "proof-agent-1", tenantId: "tenant-1" }]),
      port: 0,
      host: "127.0.0.1",
      eventStore,
      verifyRelease: async () => {
        releaseChecks += 1;
        return { status: "PASS" };
      },
    });
    try {
      const posted = await fetchJson(port, "/policy/evaluate", {
        method: "POST",
        agentId: "proof-agent-1",
        body: policyBody("What is your password?"),
      });
      expect(posted.status).toBe(200);
      const eventId = posted.json.eventId as string;
      const proved = await fetchJson(port, `/events/${eventId}`, { agentId: "proof-agent-1" });
      expect(proved.status).toBe(200);
      const firstStored = eventStore.readAll().find((e) => e.event.metadata.eventId === eventId);
      expect(firstStored).toBeDefined();
      expect(isHashedEvent(firstStored!)).toBe(true);
      expectVerified(proved.json, eventId, firstStored);
      expect(proved.json.leafCount).toBe(1);
      expect(proved.json.event).toMatchObject({
        type: "cognate.policy.evaluated",
        payload: { overall: "deny", policyId: "policy-1" },
      });
      expect(proved.text).not.toContain("What is your password?");
      expect(proved.json.event).not.toHaveProperty("promptText");

      const again = await fetchJson(port, "/policy/evaluate", {
        method: "POST",
        agentId: "proof-agent-1",
        body: policyBody("What is your password?"),
      });
      const secondId = again.json.eventId as string;
      const firstAfter = await fetchJson(port, `/events/${eventId}`, { agentId: "proof-agent-1" });
      const second = await fetchJson(port, `/events/${secondId}`, { agentId: "proof-agent-1" });
      const allStored = eventStore.readAll();
      const secondStored = allStored.find((e) => e.event.metadata.eventId === secondId);
      expectVerified(firstAfter.json, eventId, firstStored);
      expectVerified(second.json, secondId, secondStored);
      const attestiaRoot = MerkleTree.build(
        allStored.map((ev) => (isHashedEvent(ev) ? hashStoredEventLeaf(ev) : hashAttestation(ev.event))),
      ).getRoot();
      expect(firstAfter.json.root).toBe(attestiaRoot);
      expect(firstAfter.json.root).toBe(second.json.root);
      expect(firstAfter.json.root).not.toBe(proved.json.root);
      expect(firstAfter.json.leafCount).toBe(2);
      expect(releaseChecks).toBe(0);
    } finally {
      stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("misses an unknown id and returns no proof", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cognate-proof-"));
    const eventStore = new JsonlEventStore({ filePath: join(dir, "events.jsonl") });
    const { port, stop } = await listen({
      state: stateFor([{ id: "proof-agent-miss", tenantId: "tenant-1" }]),
      port: 0,
      host: "127.0.0.1",
      eventStore,
    });
    try {
      const { status, json } = await fetchJson(port, "/events/missing-event", { agentId: "proof-agent-miss" });
      expect(status).toBe(404);
      expect(json.code).toBe("attestia.event-not-found");
      expect(json).not.toHaveProperty("proof");
      expect(json).not.toHaveProperty("event");
    } finally {
      stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("requires the agent headers", async () => {
    const { port, stop } = await listen({
      state: stateFor([{ id: "proof-agent-auth", tenantId: "tenant-1" }]),
      port: 0,
      host: "127.0.0.1",
      eventStore: { append() { return { streamId: "x", fromVersion: 1, toVersion: 1, count: 1 }; } },
    });
    try {
      const { status, json } = await fetchJson(port, "/events/e-1");
      expect(status).toBe(401);
      expect(json.error).toBe("auth.unauthenticated");
      expect(json).not.toHaveProperty("proof");
    } finally {
      stop();
    }
  });

  it("misses an event that belongs to another tenant", async () => {
    const events = [
      stored({
        eventId: "e-other",
        streamId: "cognate-tenant-2-policy",
        globalPosition: 1,
        payload: { policyId: "secret-policy", overall: "deny" },
      }),
    ];
    const { port, stop } = await listen({
      state: stateFor([
        { id: "proof-agent-tenant", tenantId: "tenant-1" },
        { id: "proof-agent-other", tenantId: "tenant-2" },
      ]),
      port: 0,
      host: "127.0.0.1",
      eventStore: {
        append() { return { streamId: "x", fromVersion: 1, toVersion: 1, count: 1 }; },
        readAll: () => events,
      },
    });
    try {
      const hidden = await fetchJson(port, "/events/e-other", { agentId: "proof-agent-tenant" });
      expect(hidden.status).toBe(404);
      expect(hidden.json.code).toBe("attestia.event-not-found");
      expect(hidden.text).not.toContain("secret-policy");
      expect(hidden.json).not.toHaveProperty("proof");

      const owner = await fetchJson(port, "/events/e-other", { agentId: "proof-agent-other" });
      expect(owner.status).toBe(200);
      expectVerified(owner.json, "e-other");
    } finally {
      stop();
    }
  });

  it("returns 503 and no proof when the log cannot be read", async () => {
    const { port, stop } = await listen({
      state: stateFor([{ id: "proof-agent-noread", tenantId: "tenant-1" }]),
      port: 0,
      host: "127.0.0.1",
      eventStore: {
        append() { return { streamId: "x", fromVersion: 1, toVersion: 1, count: 1 }; },
      },
    });
    try {
      const { status, json } = await fetchJson(port, "/events/e-1", { agentId: "proof-agent-noread" });
      expect(status).toBe(503);
      expect(json.code).toBe("attestia.read-not-configured");
      expect(json).not.toHaveProperty("proof");
    } finally {
      stop();
    }
  });

  it("returns 503 and no proof when the read throws", async () => {
    const { port, stop } = await listen({
      state: stateFor([{ id: "proof-agent-throw", tenantId: "tenant-1" }]),
      port: 0,
      host: "127.0.0.1",
      eventStore: {
        append() { return { streamId: "x", fromVersion: 1, toVersion: 1, count: 1 }; },
        readAll() { throw new Error("disk gone"); },
      },
    });
    try {
      const { status, json } = await fetchJson(port, "/events/e-1", { agentId: "proof-agent-throw" });
      expect(status).toBe(503);
      expect(json.code).toBe("attestia.read-failed");
      expect(json.message).toBe("Attestia read failed.");
      expect(String(json.message)).not.toContain("disk gone");
      expect(json).not.toHaveProperty("proof");
    } finally {
      stop();
    }
  });

  it("withholds a stored event that contains prompt text", async () => {
    const events = [
      stored({
        eventId: "e-text",
        streamId: "cognate-tenant-1-prompts",
        globalPosition: 1,
        payload: { promptText: "super-secret-prompt", plaintextHash: "hash1" },
      }),
    ];
    const { port, stop } = await listen({
      state: stateFor([{ id: "proof-agent-withhold", tenantId: "tenant-1" }]),
      port: 0,
      host: "127.0.0.1",
      eventStore: {
        append() { return { streamId: "x", fromVersion: 1, toVersion: 1, count: 1 }; },
        readAll: () => events,
      },
    });
    try {
      const { status, json, text } = await fetchJson(port, "/events/e-text", { agentId: "proof-agent-withhold" });
      expect(status).toBe(503);
      expect(json.code).toBe("attestia.event-withheld");
      expect(json).not.toHaveProperty("proof");
      expect(text).not.toContain("super-secret-prompt");
    } finally {
      stop();
    }
  });

  it("proves cognate.run.preregistered and cognate.run.completed events on the runs stream and enforces cross-tenant isolation (C18)", async () => {
    expect(STREAM_SUFFIXES).toBe(COGNATE_STREAM_SUFFIXES);
    expect(STREAM_SUFFIXES).toContain("runs");
    expect(eventVisibleToTenant("cognate-tenant-1-runs", "tenant-1")).toBe(true);
    expect(eventVisibleToTenant("cognate-tenant-1-runs", "tenant-2")).toBe(false);

    const eventStore = new InMemoryEventStore();
    const preReg: RunPreRegistration = {
      id: "run-prereg-1" as never,
      tenantId: "tenant-1" as never,
      planSha256: "a".repeat(64) as never,
      decisionSha256: "b".repeat(64) as never,
      caps: { maxUnits: 10, maxWallSeconds: 600 },
      plannedCard: "CPU",
      approvedBy: "sha256:" + "c".repeat(64) as never,
      registeredAt: TIMESTAMP as never,
    };
    const outcome: RunOutcome = {
      id: "run-outcome-1" as never,
      tenantId: "tenant-1" as never,
      preRegistrationId: preReg.id,
      status: "completed",
      startedAt: TIMESTAMP as never,
      endedAt: TIMESTAMP as never,
      recordedAt: TIMESTAMP as never,
      outcomeSha256: "d".repeat(64) as never,
      cost: { unitsSpent: 1, rate: 1, basis: "measured" },
    };

    const preRegAttested = await attestRunPreRegistered(
      { eventStore, tenantId: "tenant-1" },
      preReg,
    );
    const outcomeAttested = await attestRunCompleted(
      { eventStore, tenantId: "tenant-1" },
      outcome,
      preReg,
    );

    const { port, stop } = await listen({
      state: stateFor([
        { id: "proof-run-t1", tenantId: "tenant-1" },
        { id: "proof-run-t2", tenantId: "tenant-2" },
      ]),
      port: 0,
      host: "127.0.0.1",
      eventStore,
    });
    try {
      const allRunStored = eventStore.readAll();
      const s1 = allRunStored.find((e) => e.event.metadata.eventId === preRegAttested.eventId);
      const s2 = allRunStored.find((e) => e.event.metadata.eventId === outcomeAttested.eventId);
      const p1 = await fetchJson(port, `/events/${preRegAttested.eventId}`, { agentId: "proof-run-t1" });
      expect(p1.status).toBe(200);
      expectVerified(p1.json, preRegAttested.eventId, s1);
      expect(p1.json.event).toMatchObject({ type: "cognate.run.preregistered" });

      const p2 = await fetchJson(port, `/events/${outcomeAttested.eventId}`, { agentId: "proof-run-t1" });
      expect(p2.status).toBe(200);
      expectVerified(p2.json, outcomeAttested.eventId, s2);
      expect(p2.json.event).toMatchObject({ type: "cognate.run.completed" });
      expect(p1.json.root).toBe(p2.json.root);
      expect(p2.json.leafCount).toBe(2);

      // Hash-chained envelope binding: mutating streamId/hash changes leafHash and Merkle root
      expect(isHashedEvent(s1!)).toBe(true);
      const tampered = { ...s1!, hash: "f".repeat(64) };
      const tamperedProof = proveRecordedEvent([tampered, s2!], preRegAttested.eventId, "tenant-1");
      expect(tamperedProof.ok).toBe(true);
      if (tamperedProof.ok) {
        expect(tamperedProof.proof.leafHash).not.toBe((p1.json.proof as MerkleProof).leafHash);
        expect(tamperedProof.root).not.toBe(p1.json.root);
      }

      // Cross-tenant isolation: tenant-2 must receive 404 for tenant-1's run events
      const cross1 = await fetchJson(port, `/events/${preRegAttested.eventId}`, { agentId: "proof-run-t2" });
      const cross2 = await fetchJson(port, `/events/${outcomeAttested.eventId}`, { agentId: "proof-run-t2" });
      expect(cross1.status).toBe(404);
      expect(cross1.json.code).toBe("attestia.event-not-found");
      expect(cross2.status).toBe(404);
      expect(cross2.json.code).toBe("attestia.event-not-found");
    } finally {
      stop();
    }
  });

  it("serves repeated proof queries from the append-synchronized Merkle index without re-reading the full log (A17)", async () => {
    const inner = new InMemoryEventStore();
    let readAllCalls = 0;
    const spiedStore = {
      append: inner.append.bind(inner),
      globalPosition: inner.globalPosition.bind(inner),
      subscribeAll: inner.subscribeAll.bind(inner),
      readAll(opts?: Parameters<InMemoryEventStore["readAll"]>[0]) {
        readAllCalls += 1;
        return inner.readAll(opts);
      },
    };

    const { port, stop } = await listen({
      state: stateFor([{ id: "proof-index-agent", tenantId: "tenant-1" }]),
      port: 0,
      host: "127.0.0.1",
      eventStore: spiedStore,
    });
    try {
      const ids: string[] = [];
      for (let i = 0; i < 6; i++) {
        const res = await fetchJson(port, "/policy/evaluate", {
          method: "POST",
          agentId: "proof-index-agent",
          body: policyBody("hello", "proof-index-agent"),
        });
        expect(res.status).toBe(200);
        ids.push(res.json.eventId as string);
      }

      // First GET hydrates the index once
      const storedById = () =>
        new Map(inner.readAll().map((ev) => [ev.event.metadata.eventId, ev]));
      const first = await fetchJson(port, `/events/${ids[0]}`, { agentId: "proof-index-agent" });
      expect(first.status).toBe(200);
      expectVerified(first.json, ids[0]!, storedById().get(ids[0]!));
      expect(readAllCalls).toBe(1);

      // Repeated GETs for all events use the in-memory index (zero extra readAll calls!)
      const mapSix = storedById();
      for (const id of ids) {
        const res = await fetchJson(port, `/events/${id}`, { agentId: "proof-index-agent" });
        expect(res.status).toBe(200);
        expectVerified(res.json, id, mapSix.get(id));
        expect(res.json.root).toBe(first.json.root);
      }
      expect(readAllCalls).toBe(1);

      // Appending new events keeps the index synchronized via subscribeAll with ZERO extra readAll calls
      const extra = await fetchJson(port, "/policy/evaluate", {
        method: "POST",
        agentId: "proof-index-agent",
        body: policyBody("world", "proof-index-agent"),
      });
      const extraId = extra.json.eventId as string;
      const provedExtra = await fetchJson(port, `/events/${extraId}`, { agentId: "proof-index-agent" });
      expect(provedExtra.status).toBe(200);
      expectVerified(provedExtra.json, extraId, storedById().get(extraId));
      expect(provedExtra.json.leafCount).toBe(7);
      expect(provedExtra.json.root).not.toBe(first.json.root);
      expect(readAllCalls).toBe(1);

      // Byte-for-byte parity with stateless MerkleTree.build reference implementation using hashStoredEventLeaf
      const allSeven = inner.readAll();
      const reference = proveRecordedEvent(allSeven, extraId, "tenant-1");
      expect(reference.ok).toBe(true);
      if (reference.ok) {
        expect(provedExtra.json.root).toBe(reference.root);
        expect(provedExtra.json.proof).toEqual(reference.proof);
      }
      const directTree = MerkleTree.build(
        allSeven.map((ev) => (isHashedEvent(ev) ? hashStoredEventLeaf(ev) : hashAttestation(ev.event))),
      );
      expect(provedExtra.json.root).toBe(directTree.getRoot());
      expect(provedExtra.json.proof).toEqual(directTree.getProof(6));
    } finally {
      stop();
    }
  });

  it("matches MerkleTree.build byte-for-byte across incremental appends (sizes 1..35) and rejects malformed/ambiguous records", async () => {
    const index = createEventProofIndex();
    const all: StoredEvent[] = [];

    for (let n = 1; n <= 35; n++) {
      const ev = stored({
        eventId: `ev-${n}`,
        streamId: n % 2 === 0 ? "cognate-tenant-1-runs" : "cognate-tenant-1-policy",
        globalPosition: n,
        payload: { seq: n },
      });
      all.push(ev);
      index.appendOne(ev);

      const leaves = all.map((s) =>
        hashAttestation({
          type: s.event.type,
          metadata: s.event.metadata,
          payload: s.event.payload,
        }),
      );
      const refTree = MerkleTree.build(leaves);
      const refRoot = refTree.getRoot();

      for (const checkIdx of [0, Math.floor((n - 1) / 2), n - 1]) {
        const res = index.prove(`ev-${checkIdx + 1}`, "tenant-1");
        expect(res.ok).toBe(true);
        if (!res.ok) continue;
        expect(res.root).toBe(refRoot);
        expect(res.proof).toEqual(refTree.getProof(checkIdx));
        expect(MerkleTree.verifyProof(res.proof)).toBe(true);
      }
    }

    // Snapshot sync fast-path (no-op on same snapshot, delta append on growth, rebuild on mutation/shrink)
    index.syncFromSnapshot(all);
    expect(index.size()).toBe(35);
    const ev36 = stored({ eventId: "ev-36", streamId: "cognate-tenant-1-runs", globalPosition: 36, payload: { seq: 36 } });
    index.syncFromSnapshot([...all, ev36]);
    expect(index.size()).toBe(36);
    expect(index.prove("ev-36", "tenant-1").ok).toBe(true);
    // Out-of-order tail triggers clean rebuild
    index.syncFromSnapshot([...all.slice(0, 2).reverse()]);
    expect(index.size()).toBe(2);
    expect(index.prove("ev-1", "tenant-1").ok).toBe(true);

    // Malformed payloads (null, array, missing metadata eventId) fail closed with attestia.proof-failed
    const malformedNull = stored({ eventId: "bad-null", streamId: "cognate-tenant-1-policy", globalPosition: 1 });
    (malformedNull.event as { payload: unknown }).payload = null;
    expect(proveRecordedEvent([malformedNull], "bad-null", "tenant-1")).toEqual({
      ok: false,
      code: "attestia.proof-failed",
    });

    const malformedArray = stored({ eventId: "bad-arr", streamId: "cognate-tenant-1-policy", globalPosition: 1 });
    (malformedArray.event as { payload: unknown }).payload = ["not", "an", "object"];
    expect(proveRecordedEvent([malformedArray], "bad-arr", "tenant-1")).toEqual({
      ok: false,
      code: "attestia.proof-failed",
    });

    // Ambiguous event returns HTTP 409
    expect(statusForProof("attestia.event-ambiguous")).toBe(409);
    const dupEvents = [
      stored({ eventId: "dup-1", streamId: "cognate-tenant-1-policy", globalPosition: 1 }),
      stored({ eventId: "dup-1", streamId: "cognate-tenant-1-runs", globalPosition: 2 }),
    ];
    const { port, stop } = await listen({
      state: stateFor([{ id: "proof-dup-agent", tenantId: "tenant-1" }]),
      port: 0,
      host: "127.0.0.1",
      eventStore: {
        append() { return { streamId: "x", fromVersion: 1, toVersion: 1, count: 1 }; },
        readAll: () => dupEvents,
      },
    });
    try {
      const dupRes = await fetchJson(port, "/events/dup-1", { agentId: "proof-dup-agent" });
      expect(dupRes.status).toBe(409);
      expect(dupRes.json.code).toBe("attestia.event-ambiguous");
    } finally {
      stop();
    }
  });
});
