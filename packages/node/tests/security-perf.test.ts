// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
/**
 * Targeted security, concurrency, snapshot persistence, and branch-coverage tests
 * covering C08, C12, C19, and C24 in `@cognate/node`.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as snapshotIO from "../src/snapshot.js";
import { applyAttestedVersion } from "../src/snapshot-commits.js";
import type {
  Agent,
  Capability,
  CapabilityGrant,
  CapabilityKind,
  Evaluation,
  Model,
  ModelVersion,
  Output,
  Prompt,
} from "@cognate/types";
import {
  approveGrant,
  createRegistry as createIdentityRegistry,
  registerAgent,
  requestGrant,
  type IdentityRegistryState,
} from "@cognate/agent-identity";
import {
  createRegistry as createModelRegistry,
  recordEvaluation,
  registerModel,
  registerVersion,
  transitionVersion,
} from "@cognate/model-registry";
import { createStore as createPromptStore, logPrompt } from "@cognate/prompt-store";
import { InMemoryEventStore } from "@mcptoolshop/attestia/event-store";
import {
  MAX_BODY_BYTES,
  createCognateServer,
  createReplayStore,
  createSignedClient,
  generateEd25519KeyPair,
  isJcsCanonicalJsonBytes,
  isValidRequestPath,
  loadSnapshots,
  normalizeRequestPathname,
  sha256HexBytes,
  signHttpRequest,
  verifyCanonicalRequestSignature,
  verifySignedRequestAsync,
  type Ed25519KeyPairMaterial,
  type ServerContext,
  type ServerState,
} from "../src/server.js";
import { authenticate, extractCredentials } from "../src/middleware/auth.js";
import { TEST_ONLY_TENANT_ROOTS } from "./fixtures/test-only-tenant-roots.js";

const TS = "2026-10-24T12:00:00Z";
const TENANT = "tenant-a";
const TENANT_B = "tenant-b";
const REPO_HASH = `sha256:${createHash("sha256").update("acme/weights").digest("hex")}`;
const ROOT_A_ACTOR_ID = `sha256:${sha256HexBytes(`cognate-tenant-root:${TENANT}`)}`;
const ROOT_A_KEY = generateEd25519KeyPair(sha256HexBytes(`cognate-test-root-seed:${TENANT}`));

function cap(
  kind: CapabilityKind,
  opts?: {
    id?: string;
    scope?: Capability["scope"];
    constraints?: Capability["constraints"];
    expiresAt?: string | null;
  },
): Capability {
  return {
    id: (opts?.id ?? `cap-${kind}`) as never,
    kind,
    scope: opts?.scope ?? { kind: "unlimited" },
    constraints: opts?.constraints ?? [],
    grantedAt: TS as never,
    grantedBy: ROOT_A_ACTOR_ID as never,
    expiresAt: (opts?.expiresAt ?? null) as never,
  };
}

function makeAgent(
  id: string,
  kp: Ed25519KeyPairMaterial,
  opts?: {
    tenantId?: string;
    owner?: string;
    principal?: "human" | "agent";
    capabilities?: readonly Capability[];
    status?: Agent["status"];
    revokedKids?: readonly string[];
  },
): Agent {
  return {
    id: id as never,
    tenantId: (opts?.tenantId ?? TENANT) as never,
    name: `sha256:${sha256HexBytes(`name:${id}`)}`,
    owner: (opts?.owner ?? id) as never,
    principal: opts?.principal ?? "agent",
    walletAddress: null,
    publicKey: kp.publicKey,
    kid: kp.kid,
    capabilities: opts?.capabilities ?? [],
    createdAt: TS as never,
    status: opts?.status ?? "active",
    ...(opts?.revokedKids ? { revokedKids: opts.revokedKids } : {}),
  };
}

function addAgent(identity: IdentityRegistryState, agent: Agent): IdentityRegistryState {
  const res = registerAgent(identity, agent);
  if (!res.ok) throw new Error(res.error.message);
  return res.state;
}

function makeModel(id: string, owner: string, tenantId = TENANT): Model {
  return {
    id: id as never,
    tenantId: tenantId as never,
    name: `sha256:${sha256HexBytes(`model:${id}`)}`,
    description: "Test model",
    architecture: "transformer",
    createdAt: TS as never,
    owner: owner as never,
    currentVersion: null,
    status: "active",
  };
}

function makeVersion(id: string, modelId: string, tenantId = TENANT): ModelVersion {
  return {
    id: id as never,
    modelId: modelId as never,
    tenantId: tenantId as never,
    versionNumber: 1,
    weightsHash: "a".repeat(64) as never,
    configHash: "b".repeat(64) as never,
    manifestHash: "c".repeat(64) as never,
    datasetRefs: [],
    createdAt: TS as never,
    status: "registered",
    repo: REPO_HASH,
    release: "1.0.0",
  };
}

function makeEvaluation(id: string, versionId: string, evaluator: string, tenantId = TENANT): Evaluation {
  return {
    id: id as never,
    tenantId: tenantId as never,
    modelVersionId: versionId as never,
    evaluator: evaluator as never,
    evaluatedAt: TS as never,
    metrics: [{ name: "acc", value: 0.99, threshold: 0.9, operator: "gte", passed: true }],
    overall: "pass",
    notes: "ok",
  };
}

function makePrompt(id: string, versionId: string, agentId: string | null, tenantId = TENANT): Prompt {
  return {
    id: id as never,
    tenantId: tenantId as never,
    sessionId: "sess-1",
    modelVersionId: versionId as never,
    policyVersion: 1,
    agentId: agentId as never,
    plaintextHash: "h1" as never,
    ciphertext: "enc-prompt",
    metadata: { tokensIn: 10, systemPromptHash: null, temperature: 0, topP: null, tags: [] },
    submittedAt: TS as never,
  };
}

function makeOutput(id: string, promptId: string, versionId: string, tenantId = TENANT): Output {
  return {
    id: id as never,
    tenantId: tenantId as never,
    promptId: promptId as never,
    modelVersionId: versionId as never,
    plaintextHash: "h2" as never,
    ciphertext: "enc-output",
    metadata: { tokensOut: 12, latencyMs: 20, finishReason: "stop", confidence: null },
    generatedAt: TS as never,
  };
}

function makePolicyBody(actorId: string, tenantId = TENANT, versionId = "v-auth") {
  return {
    policy: {
      id: "pol-1",
      tenantId,
      name: "Allow policy",
      version: 1,
      rules: [],
      createdAt: TS,
      approvedBy: actorId,
      status: "active",
    },
    context: {
      tenantId,
      actorId,
      modelVersionId: versionId,
      agentId: null,
      timestamp: TS,
      promptText: "hello",
      outputText: null,
      metadata: { tokensIn: 1, tokensOut: null, latencyMs: null, confidence: null, finishReason: null, tags: [] },
      agentCapabilities: [],
      counters: { callsInWindow: 1, windowSeconds: 60, spendInWindow: 0, spendCurrency: "USD" },
    },
  };
}

interface RunningServer {
  readonly baseUrl: string;
  readonly state: ServerState;
  readonly flushSnapshots: () => Promise<void>;
  readonly close: () => Promise<void>;
}

async function startNode(
  state: ServerState,
  extra?: Partial<ServerContext>,
): Promise<RunningServer> {
  const eventStore = extra?.eventStore ?? new InMemoryEventStore();
  const { server, state: liveState, flushSnapshots } = createCognateServer({
    state,
    port: 0,
    host: "127.0.0.1",
    eventStore,
    tenantRoots: TEST_ONLY_TENANT_ROOTS,
    allowTestOnlyRoots: true,
    verifyRelease: async () => ({ status: "PASS" }),
    ...extra,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Expected TCP address");
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    state: liveState,
    flushSnapshots,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function signedFetch(
  baseUrl: string,
  method: "GET" | "POST",
  path: string,
  agentId: string,
  kp: Ed25519KeyPairMaterial,
  body?: unknown,
  nowMs?: number,
) {
  const req = signHttpRequest({
    method,
    path,
    agentId,
    seedHex: kp.seedHex,
    kid: kp.kid,
    ...(body !== undefined ? { body } : {}),
    ...(nowMs !== undefined ? { nowMs } : {}),
  });
  const res = await fetch(`${baseUrl}${path}`, req.init);
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // non-json response
  }
  return { status: res.status, json, text };
}

describe("C24 — Governance routes enforce capability, scope, and constraint authorization", () => {
  let srv: RunningServer | null = null;
  afterEach(async () => {
    if (srv) {
      await srv.close();
      srv = null;
    }
  });

  it("rejects an active agent with zero capabilities across every protected governance route (403 auth.missing-capability)", async () => {
    const emptyKey = generateEd25519KeyPair();
    const adminKey = generateEd25519KeyPair();
    const signOnlyKey = generateEd25519KeyPair();

    let identity = createIdentityRegistry();
    identity = addAgent(identity, makeAgent("zero-cap-agent", emptyKey, { capabilities: [] }));
    identity = addAgent(
      identity,
      makeAgent("admin-agent", adminKey, {
        principal: "human",
        capabilities: [
          cap("delegate"),
          cap("deploy-model"),
          cap("sign"),
          cap("inference"),
          cap("access-data"),
        ],
      }),
    );
    identity = addAgent(
      identity,
      makeAgent("sign-only-agent", signOnlyKey, { capabilities: [cap("sign")] }),
    );

    // Seed an approved grant for admin-agent to test unauthorized VC export
    const grantReq = requestGrant(identity, {
      id: "grant-c24" as never,
      tenantId: TENANT as never,
      agentId: "admin-agent" as never,
      capability: cap("inference", { id: "cap-g-c24" }),
      requestedBy: "admin-agent" as never,
      requestedAt: TS as never,
      status: "pending",
      approvedBy: null,
      approvedAt: null,
    });
    if (!grantReq.ok) throw new Error(grantReq.error.message);
    const grantApp = approveGrant(grantReq.state, "grant-c24" as never, ROOT_A_ACTOR_ID as never, TS as never);
    if (!grantApp.ok) throw new Error(grantApp.error.message);
    identity = grantApp.state;

    // Seed model, registered/evaluated/approved/deployed versions, prompt, and an event
    let registry = registerModel(createModelRegistry(), makeModel("m-auth", "admin-agent"));
    registry = registerVersion(registry, makeVersion("v-reg", "m-auth"));
    registry = registerVersion(registry, makeVersion("v-eval", "m-auth"));
    registry = transitionVersion(registry, "v-eval", "registered", "evaluated", "admin-agent", "eval");
    registry = registerVersion(registry, makeVersion("v-app", "m-auth"));
    registry = transitionVersion(registry, "v-app", "registered", "evaluated", "admin-agent", "eval");
    registry = transitionVersion(registry, "v-app", "evaluated", "approved", "admin-agent", "approve");
    registry = registerVersion(registry, makeVersion("v-dep", "m-auth"));
    registry = transitionVersion(registry, "v-dep", "registered", "evaluated", "admin-agent", "eval");
    registry = transitionVersion(registry, "v-dep", "evaluated", "approved", "admin-agent", "approve");
    registry = transitionVersion(registry, "v-dep", "approved", "deployed", "admin-agent", "deploy");

    const promptSeed = logPrompt(createPromptStore(), makePrompt("p-seed", "v-reg", "admin-agent"));
    if (!promptSeed.ok) throw new Error(promptSeed.error.message);

    const eventStore = new InMemoryEventStore();
    eventStore.append(`cognate-${TENANT}-policy`, [
      {
        type: "cognate.policy.evaluated",
        metadata: {
          eventId: "ev-c24",
          timestamp: TS,
          actor: "admin-agent",
          correlationId: "pol-1",
          source: "cognate",
        },
        payload: { policyId: "pol-1", overall: "allow" },
      },
    ]);

    srv = await startNode(
      { registry, identity, prompts: promptSeed.state },
      { eventStore },
    );

    const zeroCases: Array<{
      name: string;
      method: "GET" | "POST";
      path: string;
      body?: unknown;
    }> = [
      { name: "GET /events/:eventId", method: "GET", path: "/events/ev-c24" },
      { name: "POST /policy/evaluate", method: "POST", path: "/policy/evaluate", body: makePolicyBody("zero-cap-agent") },
      { name: "POST /registry/models", method: "POST", path: "/registry/models", body: { model: makeModel("m-zero", "zero-cap-agent") } },
      { name: "POST /registry/versions/:id (register)", method: "POST", path: "/registry/versions/v-zero", body: { version: makeVersion("v-zero", "m-auth") } },
      { name: "POST /registry/versions/:id (fallback)", method: "POST", path: "/registry/versions/v-reg", body: {} },
      { name: "POST /registry/versions/:id/evaluations", method: "POST", path: "/registry/versions/v-reg/evaluations", body: { evaluation: makeEvaluation("ev-z", "v-reg", "zero-cap-agent") } },
      { name: "POST /registry/versions/:id (evaluate)", method: "POST", path: "/registry/versions/v-reg", body: { from: "registered", to: "evaluated", actorId: "zero-cap-agent", reason: "r" } },
      { name: "POST /registry/versions/:id (approve)", method: "POST", path: "/registry/versions/v-eval", body: { from: "evaluated", to: "approved", actorId: "zero-cap-agent", reason: "r" } },
      { name: "POST /registry/versions/:id (deploy)", method: "POST", path: "/registry/versions/v-app", body: { from: "approved", to: "deployed", actorId: "zero-cap-agent", reason: "r" } },
      { name: "POST /registry/versions/:id (retire)", method: "POST", path: "/registry/versions/v-dep", body: { from: "deployed", to: "retired", actorId: "zero-cap-agent", reason: "r" } },
      { name: "POST /prompts", method: "POST", path: "/prompts", body: { prompt: makePrompt("p-zero", "v-reg", "zero-cap-agent") } },
      { name: "POST /prompts/:id/outputs", method: "POST", path: "/prompts/p-seed/outputs", body: { output: makeOutput("o-zero", "p-seed", "v-reg") } },
      {
        name: "POST /identity/grants (for another agent)",
        method: "POST",
        path: "/identity/grants",
        body: {
          grant: {
            id: "g-zero-other",
            tenantId: TENANT,
            agentId: "admin-agent",
            capability: { ...cap("inference", { id: "cap-z" }), grantedBy: "zero-cap-agent" as never },
            requestedBy: "zero-cap-agent",
            requestedAt: TS,
            status: "pending",
            approvedBy: null,
            approvedAt: null,
          } satisfies CapabilityGrant,
        },
      },
      { name: "POST /identity/grants/:id/vc (another agent's grant)", method: "POST", path: "/identity/grants/grant-c24/vc", body: { issuerId: "urn:test" } },
    ];

    for (const tc of zeroCases) {
      const res = await signedFetch(srv.baseUrl, tc.method, tc.path, "zero-cap-agent", emptyKey, tc.body);
      expect(res.status, tc.name).toBe(403);
      expect(res.json.code, tc.name).toBe("auth.missing-capability");
    }

    // Sign-only agent can record evaluations and approve, but CANNOT deploy or retire (requires deploy-model)
    const signDeploy = await signedFetch(srv.baseUrl, "POST", "/registry/versions/v-app", "sign-only-agent", signOnlyKey, {
      from: "approved",
      to: "deployed",
      actorId: "sign-only-agent",
      reason: "no deploy-model cap",
    });
    expect(signDeploy.status).toBe(403);
    expect(signDeploy.json.code).toBe("auth.missing-capability");

    const signApprove = await signedFetch(srv.baseUrl, "POST", "/registry/versions/v-eval", "sign-only-agent", signOnlyKey, {
      from: "evaluated",
      to: "approved",
      actorId: "sign-only-agent",
      reason: "signed approval",
    });
    expect(signApprove.status).toBe(200);

    // Legitimate tenant root succeeds on governance routes (events read, deploy, prompts, VC export)
    const rootEvent = await signedFetch(srv.baseUrl, "GET", "/events/ev-c24", ROOT_A_ACTOR_ID, ROOT_A_KEY);
    expect(rootEvent.status).toBe(200);

    const rootDeploy = await signedFetch(srv.baseUrl, "POST", "/registry/versions/v-app", ROOT_A_ACTOR_ID, ROOT_A_KEY, {
      from: "approved",
      to: "deployed",
      actorId: ROOT_A_ACTOR_ID,
      reason: "root deploy",
    });
    expect(rootDeploy.status).toBe(200);

    // Grant subject (admin-agent) can export its own grant VC even without extra params
    const ownVc = await signedFetch(srv.baseUrl, "POST", "/identity/grants/grant-c24/vc", "admin-agent", adminKey, {
      issuerId: "urn:test",
    });
    expect(ownVc.status).toBe(200);
  });

  it("enforces model-scoped capabilities and time-window constraints across routes", async () => {
    const scopedKey = generateEd25519KeyPair();
    const windowedKey = generateEd25519KeyPair();
    const nowMs = Date.parse("2026-10-24T12:00:00.000Z");

    let identity = createIdentityRegistry();
    identity = addAgent(
      identity,
      makeAgent("scoped-agent", scopedKey, {
        capabilities: [
          cap("deploy-model", { id: "cap-sc-dep", scope: { kind: "model", modelId: "m-allowed" as never } }),
          cap("inference", { id: "cap-sc-inf", scope: { kind: "model", modelId: "m-allowed" as never } }),
        ],
      }),
    );
    identity = addAgent(
      identity,
      makeAgent("windowed-agent", windowedKey, {
        capabilities: [
          cap("deploy-model", {
            id: "cap-win-dep",
            constraints: [
              {
                kind: "time-window",
                start: "2026-10-24T13:00:00.000Z" as never,
                end: "2026-10-24T14:00:00.000Z" as never,
              },
            ],
          }),
        ],
      }),
    );

    let registry = registerModel(createModelRegistry(), makeModel("m-allowed", "scoped-agent"));
    registry = registerModel(registry, makeModel("m-forbidden", "scoped-agent"));
    registry = registerVersion(registry, makeVersion("v-allowed", "m-allowed"));
    registry = registerVersion(registry, makeVersion("v-forbidden", "m-forbidden"));
    const pSeed = logPrompt(createPromptStore(), makePrompt("p-forb", "v-forbidden", "scoped-agent"));
    if (!pSeed.ok) throw new Error(pSeed.error.message);

    srv = await startNode(
      { registry, identity, prompts: pSeed.state },
      { nowFn: () => nowMs },
    );

    // Model-scoped agent rejected on m-forbidden across model, version, eval, transition, policy, prompt, output
    expect(
      (await signedFetch(srv.baseUrl, "POST", "/registry/models", "scoped-agent", scopedKey, {
        model: makeModel("m-other", "scoped-agent"),
      }, nowMs)).status,
    ).toBe(403);
    expect(
      (await signedFetch(srv.baseUrl, "POST", "/registry/versions/v-other", "scoped-agent", scopedKey, {
        version: makeVersion("v-other", "m-forbidden"),
      }, nowMs)).status,
    ).toBe(403);
    expect(
      (await signedFetch(srv.baseUrl, "POST", "/registry/versions/v-forbidden/evaluations", "scoped-agent", scopedKey, {
        evaluation: makeEvaluation("e-forb", "v-forbidden", "scoped-agent"),
      }, nowMs)).status,
    ).toBe(403);
    expect(
      (await signedFetch(srv.baseUrl, "POST", "/registry/versions/v-forbidden", "scoped-agent", scopedKey, {
        from: "registered",
        to: "evaluated",
        actorId: "scoped-agent",
        reason: "r",
      }, nowMs)).status,
    ).toBe(403);
    expect(
      (await signedFetch(srv.baseUrl, "POST", "/policy/evaluate", "scoped-agent", scopedKey, makePolicyBody("scoped-agent", TENANT, "v-forbidden"), nowMs)).status,
    ).toBe(403);
    expect(
      (await signedFetch(srv.baseUrl, "POST", "/prompts", "scoped-agent", scopedKey, {
        prompt: makePrompt("p-new-forb", "v-forbidden", "scoped-agent"),
      }, nowMs)).status,
    ).toBe(403);
    expect(
      (await signedFetch(srv.baseUrl, "POST", "/prompts/p-forb/outputs", "scoped-agent", scopedKey, {
        output: makeOutput("o-forb", "p-forb", "v-forbidden"),
      }, nowMs)).status,
    ).toBe(403);

    // Model-scoped agent SUCCEEDS on m-allowed
    expect(
      (await signedFetch(srv.baseUrl, "POST", "/registry/versions/v-allowed/evaluations", "scoped-agent", scopedKey, {
        evaluation: makeEvaluation("e-ok", "v-allowed", "scoped-agent"),
      }, nowMs)).status,
    ).toBe(201);
    expect(
      (await signedFetch(srv.baseUrl, "POST", "/prompts", "scoped-agent", scopedKey, {
        prompt: makePrompt("p-ok", "v-allowed", "scoped-agent"),
      }, nowMs)).status,
    ).toBe(201);

    // Time-window constrained agent is rejected outside its window (nowMs is 12:00, window is 13:00-14:00)
    const outOfWindowReq = signHttpRequest({
      method: "POST",
      path: "/registry/models",
      agentId: "windowed-agent",
      seedHex: windowedKey.seedHex,
      nowMs,
      body: { model: makeModel("m-win", "windowed-agent") },
    });
    const outOfWindowRes = await fetch(`${srv.baseUrl}/registry/models`, outOfWindowReq.init);
    expect(outOfWindowRes.status).toBe(403);
  });
});

describe("C19 — Per-tenant and per-record mutation serialization prevents lost updates and conflicting transitions", () => {
  let srv: RunningServer | null = null;
  afterEach(async () => {
    if (srv) {
      await srv.close();
      srv = null;
    }
  });

  it("serializes concurrent transitions on the same version so only one succeeds and no conflicting event is appended", async () => {
    const key = generateEd25519KeyPair();
    let identity = createIdentityRegistry();
    identity = addAgent(
      identity,
      makeAgent("race-deployer", key, { capabilities: [cap("deploy-model"), cap("sign")] }),
    );
    let registry = registerModel(createModelRegistry(), makeModel("m-race", "race-deployer"));
    registry = registerVersion(registry, makeVersion("v-race", "m-race"));
    registry = transitionVersion(registry, "v-race", "registered", "evaluated", "race-deployer", "eval");

    const appended: Array<{ streamId: string; to: unknown }> = [];
    // Async append widens the window where unsynchronized handlers would read stale state
    const slowEventStore = {
      async append(streamId: string, events: ReadonlyArray<{ payload: Record<string, unknown> }>) {
        await new Promise((resolve) => setImmediate(resolve));
        appended.push({ streamId, to: events[0]?.payload.to });
        return { streamId, fromVersion: 1, toVersion: events.length, count: events.length };
      },
    };

    srv = await startNode(
      { registry, identity, prompts: createPromptStore() },
      { eventStore: slowEventStore as unknown as ServerContext["eventStore"] },
    );

    // Concurrently attempt conflicting transitions from "evaluated" -> "approved" and "evaluated" -> "rejected"
    const [r1, r2, r3] = await Promise.all([
      signedFetch(srv.baseUrl, "POST", "/registry/versions/v-race", "race-deployer", key, {
        from: "evaluated",
        to: "approved",
        actorId: "race-deployer",
        reason: "approve race",
      }),
      signedFetch(srv.baseUrl, "POST", "/registry/versions/v-race", "race-deployer", key, {
        from: "evaluated",
        to: "rejected",
        actorId: "race-deployer",
        reason: "reject race",
      }),
      signedFetch(srv.baseUrl, "POST", "/registry/versions/v-race", "race-deployer", key, {
        from: "evaluated",
        to: "approved",
        actorId: "race-deployer",
        reason: "approve race 2",
      }),
    ]);

    const statuses = [r1.status, r2.status, r3.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 400, 400]);
    expect(appended).toHaveLength(1);
    expect(srv.state.registry.transitions["v-race"]).toHaveLength(2);
  });

  it("preserves every record under concurrent same-tenant and cross-tenant prompt writes (zero lost updates)", async () => {
    const keyA = generateEd25519KeyPair();
    const keyB = generateEd25519KeyPair();
    let identity = createIdentityRegistry();
    identity = addAgent(
      identity,
      makeAgent("writer-a", keyA, { tenantId: TENANT, capabilities: [cap("inference")] }),
    );
    identity = addAgent(
      identity,
      makeAgent("writer-b", keyB, { tenantId: TENANT_B, capabilities: [cap("inference")] }),
    );

    const slowEventStore = {
      async append(streamId: string, events: readonly unknown[]) {
        await new Promise((resolve) => setImmediate(resolve));
        return { streamId, fromVersion: 1, toVersion: events.length, count: events.length };
      },
    };

    srv = await startNode(
      { registry: createModelRegistry(), identity, prompts: createPromptStore() },
      { eventStore: slowEventStore as unknown as ServerContext["eventStore"] },
    );

    // 10 parallel writes from tenant-a and 10 parallel writes from tenant-b concurrently
    const requests = [
      ...Array.from({ length: 10 }, (_, i) =>
        signedFetch(srv!.baseUrl, "POST", "/prompts", "writer-a", keyA, {
          prompt: makePrompt(`pa-${i}`, "v1", "writer-a", TENANT),
        }),
      ),
      ...Array.from({ length: 10 }, (_, i) =>
        signedFetch(srv!.baseUrl, "POST", "/prompts", "writer-b", keyB, {
          prompt: makePrompt(`pb-${i}`, "v1", "writer-b", TENANT_B),
        }),
      ),
    ];

    const responses = await Promise.all(requests);
    expect(responses.every((r) => r.status === 201)).toBe(true);
    expect(srv.state.prompts.prompts.size).toBe(20);
    for (let i = 0; i < 10; i++) {
      expect(srv.state.prompts.prompts.has(`pa-${i}` as never)).toBe(true);
      expect(srv.state.prompts.prompts.has(`pb-${i}` as never)).toBe(true);
    }
  });
});

describe("C12 — Dirty-slice async coalesced snapshots and zero writes on read-only VC export", () => {
  let srv: RunningServer | null = null;
  let dir = "";

  afterEach(async () => {
    if (srv) {
      await srv.close();
      srv = null;
    }
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
      dir = "";
    }
  });

  it("preserves unrelated registry records and the exact attested history when appends overlap", () => {
    const empty = registerModel(createModelRegistry(), makeModel("ma", "writer-a"));
    const registered = registerVersion(empty, makeVersion("va", "ma"));
    const other = registerModel(empty, makeModel("mb", "writer-b", TENANT_B));
    const latest = registerVersion(other, makeVersion("vb", "mb", TENANT_B));
    const joined = applyAttestedVersion(latest, empty, registered, "va");
    const transitioned = transitionVersion(registered, "va", "registered", "evaluated", "writer-a", "eval");
    const result = applyAttestedVersion(joined, registered, transitioned, "va");
    expect(result.versions.va).toBe(transitioned.versions.va);
    expect(result.transitions.va).toBe(transitioned.transitions.va);
    expect(result.versions.vb).toBe(latest.versions.vb);
    const evaluated = recordEvaluation(transitioned, makeEvaluation("eva", "va", "writer-a"));
    const combined = applyAttestedVersion(result, transitioned, evaluated, "va");
    expect(combined.evaluations?.va).toBe(evaluated.evaluations?.va);
    expect(combined.models.mb).toBe(other.models.mb);
    expect(() => applyAttestedVersion(combined, registered, transitioned, "va")).toThrow("changed");
  });

  it("allows an independent append to finish while reserving the same prompt ID until commit", async () => {
    const keys = [generateEd25519KeyPair(), generateEd25519KeyPair(), generateEd25519KeyPair()];
    const tenants = [TENANT, TENANT_B, "tenant-c"];
    let identity = createIdentityRegistry();
    for (const [i, key] of keys.entries()) {
      identity = addAgent(identity, makeAgent("writer-" + i, key, {
        tenantId: tenants[i], capabilities: [cap("inference")],
      }));
    }
    let gate = Promise.withResolvers<void>();
    let holdFirst = true;
    const append = vi.fn(async (streamId: string, events: readonly unknown[]) => {
      if (holdFirst) {
        holdFirst = false;
        await gate.promise;
      }
      return { streamId, fromVersion: 1, toVersion: events.length, count: events.length };
    });
    srv = await startNode(
      { registry: createModelRegistry(), identity, prompts: createPromptStore() },
      { eventStore: { append } as unknown as ServerContext["eventStore"] },
    );
    const post = (i: number, id: string) =>
      signedFetch(srv!.baseUrl, "POST", "/prompts", "writer-" + i, keys[i], {
        prompt: makePrompt(id, "v1", "writer-" + i, tenants[i]),
      });
    try {
      const first = post(0, "shared");
      await vi.waitFor(() => expect(append).toHaveBeenCalledTimes(1));
      const duplicate = post(1, "shared");
      const independent = post(2, "other");
      await vi.waitFor(() => expect(srv!.state.prompts.prompts.size).toBe(1));
      expect((await independent).status).toBe(201);
      expect([...srv.state.prompts.prompts.keys()]).toEqual(["other"]);
      gate.resolve();
      expect((await first).status).toBe(201);
      expect((await duplicate).status).toBe(400);
      expect(append).toHaveBeenCalledTimes(2);
      expect(srv.state.prompts.prompts.get("shared" as never)?.tenantId).toBe(TENANT);
      expect(srv.state.prompts.sessionPrompts.get("sess-1")).toEqual(["other", "shared"]);

      // Complete the outputs in the opposite order from their starting states.
      gate = Promise.withResolvers<void>();
      holdFirst = true;
      const output = (i: number, promptId: string) =>
        signedFetch(srv!.baseUrl, "POST", "/prompts/" + promptId + "/outputs", "writer-" + i, keys[i], {
          output: makeOutput("out-" + i, promptId, "v1", tenants[i]),
        });
      const slow = output(0, "shared");
      await vi.waitFor(() => expect(append).toHaveBeenCalledTimes(3));
      const fast = output(2, "other");
      await vi.waitFor(() => expect(srv!.state.prompts.outputs.size).toBe(1));
      expect((await fast).status).toBe(201);
      gate.resolve();
      expect((await slow).status).toBe(201);
      expect(append).toHaveBeenCalledTimes(4);
      expect([...srv.state.prompts.outputs.keys()].sort()).toEqual(["out-0", "out-2"]);
    } finally {
      gate.resolve();
    }
  });

  it.each(["none", "first", "follow-up"])(
    "coalesces independent tenants and publishes only renamed snapshots (failed pass: %s)",
    async (failure) => {
      dir = mkdtempSync(join(tmpdir(), "cognate-commit-"));
      const snapshots = {
        registry: join(dir, "registry.json"),
        agents: join(dir, "agents.json"),
        prompts: join(dir, "prompts.json"),
      };
      const tenants = [TENANT, TENANT_B, "tenant-c"];
      const keys = tenants.map(() => generateEd25519KeyPair());
      let identity = createIdentityRegistry();
      for (const [i, key] of keys.entries()) {
        identity = addAgent(identity, makeAgent("writer-" + i, key, {
          tenantId: tenants[i], capabilities: [cap("inference")],
        }));
      }
      const events = new InMemoryEventStore();
      srv = await startNode(
        { registry: createModelRegistry(), identity, prompts: createPromptStore() },
        { snapshots, eventStore: events },
      );
      const first = Promise.withResolvers<void>();
      const second = Promise.withResolvers<void>();
      const write = snapshotIO.saveSnapshotsAsync;
      const writes = vi.spyOn(snapshotIO, "saveSnapshotsAsync")
        .mockImplementationOnce(async (...args) => {
          await first.promise;
          if (failure === "first") throw new Error("first write failed");
          await write(...args);
        })
        .mockImplementationOnce(async (...args) => {
          await second.promise;
          if (failure === "follow-up") throw new Error("follow-up write failed");
          await write(...args);
        });
      const responses: string[] = [];
      const post = async (i: number, id: string) => {
        const response = await signedFetch(srv!.baseUrl, "POST", "/prompts", "writer-" + i, keys[i], {
          prompt: makePrompt(id, "v1", "writer-" + i, tenants[i]),
        });
        responses.push(id);
        return response.status;
      };
      try {
        const a = post(0, "pa");
        await vi.waitFor(() => expect(writes).toHaveBeenCalledTimes(1));
        const b = post(1, "pb");
        const c = post(2, "pc");
        await vi.waitFor(() => expect(events.readAll()).toHaveLength(3));
        await new Promise<void>((resolve) => setImmediate(resolve));
        let flushed = false;
        const flushing = srv.flushSnapshots().then(() => { flushed = true; });
        expect(srv.state.prompts.prompts.size).toBe(0);
        expect(responses).toEqual([]);
        first.resolve();
        expect(await a).toBe(failure === "first" ? 500 : 201);
        await vi.waitFor(() => expect(writes).toHaveBeenCalledTimes(2));
        expect(responses).toEqual(["pa"]);
        expect(flushed).toBe(false);
        const saved = failure === "first" ? [] : ["pa"];
        expect([...srv.state.prompts.prompts.keys()]).toEqual(saved);
        expect([...loadSnapshots(snapshots).prompts.prompts.keys()]).toEqual(saved);
        second.resolve();
        const status = failure === "follow-up" ? 500 : 201;
        expect(await Promise.all([b, c])).toEqual([status, status]);
        await flushing;
        expect(writes).toHaveBeenCalledTimes(2);
        expect(events.readAll()).toHaveLength(3);
        if (failure !== "follow-up") saved.push("pb", "pc");
        // A later successful write must not resurrect either failed candidate.
        expect(await post(0, "pd")).toBe(201);
        saved.push("pd");
        for (const store of [srv.state.prompts, loadSnapshots(snapshots).prompts]) {
          expect([...store.prompts.keys()].sort()).toEqual(saved);
          expect([...(store.sessionPrompts.get("sess-1") ?? [])].sort()).toEqual(saved);
          expect([...(store.modelVersionPrompts.get("v1" as never) ?? [])].sort()).toEqual(saved);
        }
        expect(existsSync(snapshots.registry)).toBe(false);
        expect(existsSync(snapshots.agents)).toBe(false);
      } finally {
        first.resolve();
        second.resolve();
        writes.mockRestore();
      }
    },
  );

  it("keeps both identity maps private on failed approval while another tenant persists a prompt", async () => {
    dir = mkdtempSync(join(tmpdir(), "cognate-approval-"));
    const snapshots = {
      registry: join(dir, "registry.json"),
      agents: join(dir, "agents.json"),
      prompts: join(dir, "prompts.json"),
    };
    const approver = generateEd25519KeyPair();
    const reader = generateEd25519KeyPair();
    const writer = generateEd25519KeyPair();
    let identity = createIdentityRegistry();
    identity = addAgent(identity, makeAgent("approver", approver, { capabilities: [cap("delegate")] }));
    identity = addAgent(identity, makeAgent("reader", reader));
    identity = addAgent(identity, makeAgent("writer", writer, { tenantId: TENANT_B, capabilities: [cap("inference")] }));
    const request = requestGrant(identity, {
      id: "request" as never, tenantId: TENANT as never, agentId: "reader" as never,
      capability: cap("inference"), requestedBy: "reader" as never, requestedAt: TS as never,
      status: "pending", approvedBy: null, approvedAt: null,
    });
    if (!request.ok) throw new Error(request.error.message);
    const initial = { registry: createModelRegistry(), identity: request.state, prompts: createPromptStore() };
    snapshotIO.saveSnapshots(snapshots, initial, ["agents"]);
    srv = await startNode(initial, { snapshots });
    const gate = Promise.withResolvers<void>();
    const writes = vi.spyOn(snapshotIO, "saveSnapshotsAsync").mockImplementationOnce(async () => {
      await gate.promise;
      throw new Error("identity write failed");
    });
    try {
      const approval = signedFetch(srv.baseUrl, "POST", "/identity/grants/request/approve", "approver", approver, {
        approverId: "approver", timestamp: TS,
      });
      await vi.waitFor(() => expect(writes).toHaveBeenCalledTimes(1));
      const credential = await signedFetch(srv.baseUrl, "POST", "/identity/grants/request/vc", "reader", reader, {});
      expect(credential.json.code).toBe("vc.grant-not-approved");
      const prompt = await signedFetch(srv.baseUrl, "POST", "/prompts", "writer", writer, {
        prompt: makePrompt("independent", "v1", "writer", TENANT_B),
      });
      expect(prompt.status).toBe(201);
      expect(srv.state.identity).toBe(initial.identity);
      gate.resolve();
      expect((await approval).status).toBe(500);
      await srv.flushSnapshots();
      for (const view of [srv.state, loadSnapshots(snapshots)]) {
        expect(view.identity.grants.get("request" as never)?.status).toBe("pending");
        expect(view.identity.agents.get("reader" as never)?.capabilities).toEqual([]);
        expect(view.prompts.prompts.get("independent" as never)?.tenantId).toBe(TENANT_B);
      }
    } finally {
      gate.resolve();
      writes.mockRestore();
    }
  });

  it("performs zero snapshot writes on POST /identity/grants/:id/vc and only persists dirty slices on mutations", async () => {
    dir = mkdtempSync(join(tmpdir(), "cognate-c12-"));
    const snapshots = {
      registry: join(dir, "registry.json"),
      agents: join(dir, "agents.json"),
      prompts: join(dir, "prompts.json"),
    };
    const key = generateEd25519KeyPair();
    let identity = createIdentityRegistry();
    identity = addAgent(
      identity,
      makeAgent("c12-agent", key, {
        principal: "human",
        capabilities: [cap("delegate"), cap("inference"), cap("deploy-model")],
      }),
    );
    const grantReq = requestGrant(identity, {
      id: "grant-c12" as never,
      tenantId: TENANT as never,
      agentId: "c12-agent" as never,
      capability: cap("inference", { id: "cap-g-c12" }),
      requestedBy: "c12-agent" as never,
      requestedAt: TS as never,
      status: "pending",
      approvedBy: null,
      approvedAt: null,
    });
    if (!grantReq.ok) throw new Error(grantReq.error.message);
    const grantApp = approveGrant(grantReq.state, "grant-c12" as never, ROOT_A_ACTOR_ID as never, TS as never);
    if (!grantApp.ok) throw new Error(grantApp.error.message);
    identity = grantApp.state;

    srv = await startNode(
      { registry: createModelRegistry(), identity, prompts: createPromptStore() },
      { snapshots },
    );

    // Read-only grant VC export MUST write zero snapshot files
    const vcRes = await signedFetch(srv.baseUrl, "POST", "/identity/grants/grant-c12/vc", "c12-agent", key, {
      issuerId: "urn:cognate:c12",
    });
    expect(vcRes.status).toBe(200);
    await srv.flushSnapshots();
    expect(existsSync(snapshots.registry)).toBe(false);
    expect(existsSync(snapshots.agents)).toBe(false);
    expect(existsSync(snapshots.prompts)).toBe(false);

    // Prompt write dirties ONLY prompts.json (registry.json and agents.json remain absent)
    const pRes = await signedFetch(srv.baseUrl, "POST", "/prompts", "c12-agent", key, {
      prompt: makePrompt("p-c12-1", "v1", "c12-agent"),
    });
    expect(pRes.status).toBe(201);
    expect(existsSync(snapshots.prompts)).toBe(true);
    expect(existsSync(snapshots.registry)).toBe(false);
    expect(existsSync(snapshots.agents)).toBe(false);

    const promptMtimeBeforeVc = statSync(snapshots.prompts).mtimeMs;
    const vcAgain = await signedFetch(srv.baseUrl, "POST", "/identity/grants/grant-c12/vc", "c12-agent", key, {
      issuerId: "urn:cognate:c12",
    });
    expect(vcAgain.status).toBe(200);
    expect(statSync(snapshots.prompts).mtimeMs).toBe(promptMtimeBeforeVc);
    expect(existsSync(snapshots.agents)).toBe(false);

    // Burst concurrent prompt + model writes flush cleanly without corrupting snapshot JSON
    const burst = [
      ...Array.from({ length: 8 }, (_, i) =>
        signedFetch(srv!.baseUrl, "POST", "/prompts", "c12-agent", key, {
          prompt: makePrompt(`p-burst-${i}`, "v1", "c12-agent"),
        }),
      ),
      signedFetch(srv.baseUrl, "POST", "/registry/models", "c12-agent", key, {
        model: makeModel("m-c12", "c12-agent"),
      }),
    ];
    const results = await Promise.all(burst);
    expect(results.slice(0, 8).every((r) => r.status === 201)).toBe(true);
    expect(results[8]?.status).toBe(200);
    await srv.flushSnapshots();

    const reloaded = loadSnapshots(snapshots);
    expect(reloaded.prompts.prompts.size).toBe(9);
    expect(reloaded.registry.models["m-c12"]?.id).toBe("m-c12");
    expect(existsSync(snapshots.agents)).toBe(false);
  });
});

describe("C08 — Negative security rejection coverage across server, signature, client, and auth", () => {
  let srv: RunningServer | null = null;
  afterEach(async () => {
    if (srv) {
      await srv.close();
      srv = null;
    }
  });

  it("rejects oversized payloads (> 1 MiB) with 413, malformed event routes with 404, non-POST methods with 401/404, and GET /events rate limits with 429", async () => {
    const key = generateEd25519KeyPair();
    let identity = createIdentityRegistry();
    identity = addAgent(
      identity,
      makeAgent("c08-http-agent", key, {
        principal: "human",
        capabilities: [cap("access-data"), cap("deploy-model"), cap("inference")],
      }),
    );

    const eventStore = new InMemoryEventStore();
    eventStore.append(`cognate-${TENANT}-policy`, [
      {
        type: "cognate.policy.evaluated",
        metadata: {
          eventId: "ev-c08",
          timestamp: TS,
          actor: "c08-http-agent",
          correlationId: "pol-1",
          source: "cognate",
        },
        payload: { policyId: "pol-1", overall: "allow" },
      },
    ]);

    // Freeze only the application's clock. HTTP and crypto still run normally.
    let nowMs = Date.parse(TS);
    const nowFn = () => nowMs;
    srv = await startNode(
      { registry: createModelRegistry(), identity, prompts: createPromptStore() },
      { eventStore, nowFn },
    );

    // 413 auth.body-too-large
    const hugeBody = "x".repeat(MAX_BODY_BYTES + 64);
    const res413 = await fetch(`${srv.baseUrl}/registry/models`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: hugeBody,
    });
    expect(res413.status).toBe(413);
    expect(((await res413.json()) as { code?: string }).code).toBe("auth.body-too-large");

    // Malformed /events/ paths -> 404
    for (const badPath of ["/events/%E0%A4%A", "/events/", "/events/a/b"]) {
      const res = await fetch(`${srv.baseUrl}${badPath}`);
      expect(res.status, badPath).toBe(404);
    }

    // Non-GET/POST method unauthenticated -> 401; authenticated GET to unknown path -> 404
    const unauthDel = await fetch(`${srv.baseUrl}/registry/models`, { method: "DELETE" });
    expect(unauthDel.status).toBe(401);

    const authGetUnknown = await signedFetch(srv.baseUrl, "GET", "/unknown-auth-path", "c08-http-agent", key, undefined, nowMs);
    expect(authGetUnknown.status).toBe(404);

    // Authenticated POST to unknown path -> 404
    const authPostUnknown = await signedFetch(srv.baseUrl, "POST", "/unknown-post-path", "c08-http-agent", key, {}, nowMs);
    expect(authPostUnknown.status).toBe(404);

    // Plaintext policy.approvedBy rejected with 400 PLAINTEXT_ACCOUNT_IDENTIFIER
    const badPolRes = await signedFetch(srv.baseUrl, "POST", "/policy/evaluate", "c08-http-agent", key, {
      ...makePolicyBody("c08-http-agent"),
      policy: {
        ...makePolicyBody("c08-http-agent").policy,
        approvedBy: "alice@example.com",
      },
    }, nowMs);
    expect(badPolRes.status).toBe(400);
    expect(badPolRes.json.code).toBe("PLAINTEXT_ACCOUNT_IDENTIFIER");

    // createSignedClient trailing slashes & immediate 200 (no retry)
    const client = createSignedClient({
      baseUrl: `${srv.baseUrl}///`,
      agentId: "c08-http-agent",
      seedHex: key.seedHex,
      nowFn,
    });
    const clientRes = await client.request("/events/ev-c08", { method: "GET" });
    expect(clientRes.status).toBe(200);

    // The signed client consumed the first token. Verify the exact capacity,
    // then advance one refill interval without depending on runner speed.
    const fetchEvent = () => signedFetch(
      srv!.baseUrl, "GET", "/events/ev-c08", "c08-http-agent", key, undefined, nowMs,
    );
    for (let i = 1; i < 100; i++) {
      expect((await fetchEvent()).status).toBe(200);
    }
    const limited = await fetchEvent();
    expect(limited.status).toBe(429);
    expect(limited.json.error).toBe("rate-limit.exceeded");
    nowMs += 100;
    expect((await fetchEvent()).status).toBe(200);
    expect((await fetchEvent()).status).toBe(429);
  });

  it("rejects unauthorized identity registration, pre-populated capabilities, hidden key/revoke targets, and invalid startup roots", async () => {
    const plainKey = generateEd25519KeyPair();
    const delKey = generateEd25519KeyPair();
    const targetKey = generateEd25519KeyPair();

    // Empty tenantRoots in enforce mode throws auth.missing-tenant-roots
    expect(() =>
      createCognateServer({
        state: {
          registry: createModelRegistry(),
          identity: createIdentityRegistry(),
          prompts: createPromptStore(),
        },
        port: 0,
        host: "127.0.0.1",
        eventStore: new InMemoryEventStore(),
        signedRequests: "enforce",
        tenantRoots: [],
      }),
    ).toThrow(/At least one tenant root public key is required/);

    // Log mode without tenantRoots starts cleanly with empty roots list
    const logNoRoots = createCognateServer({
      state: {
        registry: createModelRegistry(),
        identity: createIdentityRegistry(),
        prompts: createPromptStore(),
      },
      port: 0,
      host: "127.0.0.1",
      eventStore: new InMemoryEventStore(),
      signedRequests: "log",
      signedRequestsLogUntil: new Date(Date.now() + 60_000).toISOString(),
    });
    logNoRoots.server.close();

    // Root bootstrap with non-delegate capability -> 403 auth.capabilities-not-allowed
    srv = await startNode({
      registry: createModelRegistry(),
      identity: createIdentityRegistry(),
      prompts: createPromptStore(),
    });
    const badBoot = await signedFetch(srv.baseUrl, "POST", "/identity/agents", ROOT_A_ACTOR_ID, ROOT_A_KEY, {
      agent: makeAgent("boot-bad", targetKey, {
        owner: ROOT_A_ACTOR_ID,
        principal: "human",
        capabilities: [cap("deploy-model")],
      }),
    });
    expect(badBoot.status).toBe(403);
    expect(badBoot.json.code).toBe("auth.capabilities-not-allowed");
    await srv.close();
    srv = null;

    // Non-delegate agent registering agent -> 403; delegate registering with pre-populated caps -> 403; hidden target on /key & /revoke -> 404
    let identity = createIdentityRegistry();
    identity = addAgent(identity, makeAgent("plain-c08", plainKey));
    identity = addAgent(identity, makeAgent("del-c08", delKey, { principal: "human", capabilities: [cap("delegate")] }));
    srv = await startNode({
      registry: createModelRegistry(),
      identity,
      prompts: createPromptStore(),
    });

    const nonDelReg = await signedFetch(srv.baseUrl, "POST", "/identity/agents", "plain-c08", plainKey, {
      agent: makeAgent("sub-1", targetKey, { owner: "plain-c08" }),
    });
    expect(nonDelReg.status).toBe(403);
    expect(nonDelReg.json.code).toBe("auth.missing-capability");

    const prePopReg = await signedFetch(srv.baseUrl, "POST", "/identity/agents", "del-c08", delKey, {
      agent: makeAgent("sub-2", targetKey, { owner: "del-c08", capabilities: [cap("inference")] }),
    });
    expect(prePopReg.status).toBe(403);
    expect(prePopReg.json.code).toBe("auth.capabilities-not-allowed");

    const hiddenKey = await signedFetch(srv.baseUrl, "POST", "/identity/agents/missing-ag/key", "del-c08", delKey, {
      publicKey: targetKey.publicKey,
    });
    expect(hiddenKey.status).toBe(404);

    const hiddenRevoke = await signedFetch(srv.baseUrl, "POST", "/identity/agents/missing-ag/revoke", "del-c08", delKey, {});
    expect(hiddenRevoke.status).toBe(404);
  });

  it("exercises every rejection branch in verifySignedRequestAsync, signature helpers, and auth middleware", async () => {
    const activeKey = generateEd25519KeyPair();
    const otherKey = generateEd25519KeyPair();
    const revokedKey = generateEd25519KeyPair();
    const nowMs = Date.parse("2026-10-24T12:00:00.000Z");
    const nowIso = new Date(nowMs).toISOString();

    let identity = createIdentityRegistry();
    identity = addAgent(
      identity,
      makeAgent("async-active", activeKey, { revokedKids: [revokedKey.kid] }),
    );
    identity = addAgent(identity, makeAgent("async-revoked", otherKey, { status: "revoked" }));
    // Agent with null publicKey and agent with omitted kid (derives kid via tryDeriveKid)
    const agentsWithEdgeCases = new Map(identity.agents);
    agentsWithEdgeCases.set("async-null-pk" as never, {
      ...makeAgent("async-null-pk", otherKey),
      publicKey: null,
      kid: null,
    });
    agentsWithEdgeCases.set("async-no-kid" as never, {
      ...makeAgent("async-no-kid", activeKey),
      kid: undefined,
    });
    identity = { ...identity, agents: agentsWithEdgeCases };

    const replayStore = createReplayStore();
    const baseSigned = signHttpRequest({
      method: "POST",
      path: "/registry/models",
      agentId: "async-active",
      seedHex: activeKey.seedHex,
      nowMs,
      body: { x: 1 },
    });
    const toLowerHeaders = (h: Record<string, string>) =>
      Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
    const rawBody = Buffer.from(baseSigned.rawBody, "utf8");

    const checkAsync = (overrides: Partial<Parameters<typeof verifySignedRequestAsync>[0]>) =>
      verifySignedRequestAsync({
        method: "POST",
        rawUrl: "/registry/models",
        headers: toLowerHeaders(baseSigned.headers),
        rawBody,
        identity,
        tenantRoots: TEST_ONLY_TENANT_ROOTS,
        replayStore,
        mode: "enforce",
        logUntilMs: null,
        nowMs,
        ...overrides,
      });

    expect((await checkAsync({ method: "DELETE" })).ok).toBe(false);
    expect((await checkAsync({ rawUrl: "/bad?query=1" })).ok).toBe(false);
    expect((await checkAsync({ method: "GET", rawBody })).ok).toBe(false);
    expect((await checkAsync({ headers: { ...toLowerHeaders(baseSigned.headers), "x-agent-id": "" } })).ok).toBe(false);
    expect((await checkAsync({ headers: { ...toLowerHeaders(baseSigned.headers), "x-timestamp": "not-a-date" } })).ok).toBe(false);
    expect((await checkAsync({ headers: { ...toLowerHeaders(baseSigned.headers), "x-nonce": "short" } })).ok).toBe(false);
    expect(
      await checkAsync({
        headers: {
          ...toLowerHeaders(baseSigned.headers),
          "x-agent-id": ROOT_A_ACTOR_ID,
          "x-key-id": otherKey.kid,
        },
      }),
    ).toEqual({ ok: false, reason: "root-kid-mismatch" });
    expect(
      await checkAsync({
        headers: { ...toLowerHeaders(baseSigned.headers), "x-agent-id": "unknown-async" },
      }),
    ).toEqual({ ok: false, reason: "unknown-principal" });
    expect(
      await checkAsync({
        headers: { ...toLowerHeaders(baseSigned.headers), "x-agent-id": "async-revoked" },
      }),
    ).toEqual({ ok: false, reason: "inactive-agent" });
    expect(
      await checkAsync({
        headers: { ...toLowerHeaders(baseSigned.headers), "x-agent-id": "async-null-pk" },
      }),
    ).toEqual({ ok: false, reason: "missing-or-invalid-agent-public-key" });
    expect(
      await checkAsync({
        headers: { ...toLowerHeaders(baseSigned.headers), "x-key-id": revokedKey.kid },
      }),
    ).toEqual({ ok: false, reason: "revoked-kid" });
    expect(
      await checkAsync({
        headers: { ...toLowerHeaders(baseSigned.headers), "x-key-id": otherKey.kid },
      }),
    ).toEqual({ ok: false, reason: "kid-mismatch" });
    expect(
      await checkAsync({
        headers: {
          ...toLowerHeaders(baseSigned.headers),
          "x-timestamp": new Date(nowMs - 400_000).toISOString(),
        },
      }),
    ).toEqual({ ok: false, reason: "stale-timestamp" });

    // Agent with omitted kid verifies successfully via tryDeriveKid fallback
    const noKidSigned = signHttpRequest({
      method: "POST",
      path: "/registry/models",
      agentId: "async-no-kid",
      seedHex: activeKey.seedHex,
      nowMs,
      body: { x: 2 },
    });
    const noKidRes = await checkAsync({
      headers: toLowerHeaders(noKidSigned.headers),
      rawBody: Buffer.from(noKidSigned.rawBody, "utf8"),
    });
    expect(noKidRes.ok).toBe(true);

    // Additional signature & auth helper negative branches
    expect(() => generateEd25519KeyPair("not-hex")).toThrow();
    expect(normalizeRequestPathname("/ok#frag").ok).toBe(true);
    expect(isValidRequestPath("/bad\npath")).toBe(false);
    expect(verifyCanonicalRequestSignature("msg", "bad", activeKey.publicKey)).toBe(false);
    expect(isJcsCanonicalJsonBytes(Buffer.from("{}"), { a: BigInt(1) })).toBe(false);
    expect(extractCredentials({ headers: { "x-agent-id": "a", "x-timestamp": "bad" } } as never)).toBeNull();
    expect(
      authenticate(
        { headers: { "x-agent-id": "async-revoked", "x-timestamp": nowIso } } as never,
        { identityState: identity },
      ),
    ).toMatchObject({ ok: false, code: "auth.agent-inactive" });
    expect(
      authenticate(
        { headers: { "x-agent-id": "async-active", "x-timestamp": nowIso } } as never,
        { identityState: identity, requiredCapability: "deploy-model" },
      ),
    ).toMatchObject({ ok: false, code: "auth.missing-capability" });
  });
});
