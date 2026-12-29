// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createCognateServer } from "../src/server.js";
import type { SnapshotPaths } from "../src/snapshot.js";
import { handleRegistry } from "../src/routes/registry.js";
import { handlePrompts } from "../src/routes/prompts.js";
import { createRegistry as createModelRegistry } from "@cognate/model-registry";
import { createRegistry as createIdentityRegistry, registerAgent } from "@cognate/agent-identity";
import { createStore as createPromptStore } from "@cognate/prompt-store";
import { generateEd25519KeyPair } from "../src/middleware/signature.js";
import { signHttpRequest } from "../src/client.js";
import { TEST_ONLY_TENANT_ROOTS } from "./fixtures/test-only-tenant-roots.js";

const TEST_AGENT_ID = "test-agent-1";
const TEST_TIMESTAMP = "2026-09-28T12:00:00Z";
const testAgentKey = generateEd25519KeyPair();
const subAgentKey = generateEd25519KeyPair();

function emptyState() {
  let identity = createIdentityRegistry();
  const regResult = registerAgent(identity, {
    id: TEST_AGENT_ID,
    tenantId: "tenant-1",
    name: "Test Agent",
    owner: TEST_AGENT_ID,
    principal: "human",
    walletAddress: null,
    publicKey: testAgentKey.publicKey,
    kid: testAgentKey.kid,
    capabilities: [
      {
        id: "cap-del-test",
        kind: "delegate",
        scope: { kind: "unlimited" },
        constraints: [],
        grantedAt: TEST_TIMESTAMP,
        grantedBy: "root",
        expiresAt: null,
      },
      {
        id: "cap-deploy-test",
        kind: "deploy-model",
        scope: { kind: "unlimited" },
        constraints: [],
        grantedAt: TEST_TIMESTAMP,
        grantedBy: "root",
        expiresAt: null,
      },
      {
        id: "cap-sign-test",
        kind: "sign",
        scope: { kind: "unlimited" },
        constraints: [],
        grantedAt: TEST_TIMESTAMP,
        grantedBy: "root",
        expiresAt: null,
      },
      {
        id: "cap-inf-test",
        kind: "inference",
        scope: { kind: "unlimited" },
        constraints: [],
        grantedAt: TEST_TIMESTAMP,
        grantedBy: "root",
        expiresAt: null,
      },
      {
        id: "cap-data-test",
        kind: "access-data",
        scope: { kind: "unlimited" },
        constraints: [],
        grantedAt: TEST_TIMESTAMP,
        grantedBy: "root",
        expiresAt: null,
      },
    ],
    createdAt: TEST_TIMESTAMP,
    status: "active",
  });
  if (regResult.ok) identity = regResult.state;
  return {
    registry: createModelRegistry(),
    identity,
    prompts: createPromptStore(),
  };
}

function recordingStore() {
  const appended: Array<{ streamId: string; events: ReadonlyArray<{ type?: string; metadata?: { source?: string; eventId?: string }; payload?: Record<string, unknown> }> }> = [];
  return {
    appended,
    eventStore: {
      append(streamId: string, events: ReadonlyArray<{ type?: string; metadata?: { source?: string; eventId?: string }; payload?: Record<string, unknown> }>) {
        appended.push({ streamId, events });
        return { streamId, fromVersion: 1, toVersion: events.length, count: events.length };
      },
    },
  };
}

async function startTestServer(
  eventStore?: ReturnType<typeof recordingStore>["eventStore"],
  snapshots?: SnapshotPaths,
) {
  const recorded = recordingStore();
  const { server, state } = createCognateServer({
    state: emptyState(),
    port: 0,
    host: "127.0.0.1",
    eventStore: eventStore ?? recorded.eventStore,
    ...(snapshots ? { snapshots } : {}),
    tenantRoots: TEST_ONLY_TENANT_ROOTS,
    allowTestOnlyRoots: true,
  });

  return new Promise<{
    port: number;
    stop: () => void;
    recorded: ReturnType<typeof recordingStore>;
    state: ReturnType<typeof createCognateServer>["state"];
  }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr !== null ? addr.port : 0;
      resolve({ port, stop: () => server.close(), recorded, state });
    });
  });
}

function bindTestActor(body: unknown): unknown {
  if (!body || typeof body !== "object") return body;
  const obj = { ...(body as Record<string, unknown>) };
  if (obj.actorId === "admin-1") obj.actorId = TEST_AGENT_ID;
  if (obj.approverId === "admin-1") obj.approverId = TEST_AGENT_ID;
  if (obj.grant && typeof obj.grant === "object") {
    const gr = { ...(obj.grant as Record<string, unknown>) };
    if (gr.requestedBy === "human-1") gr.requestedBy = TEST_AGENT_ID;
    if (gr.capability && typeof gr.capability === "object") {
      const cap = { ...(gr.capability as Record<string, unknown>) };
      if (cap.grantedBy === "human-1") cap.grantedBy = TEST_AGENT_ID;
      gr.capability = cap;
    }
    obj.grant = gr;
  }
  if (obj.policy && typeof obj.policy === "object") {
    const pol = { ...(obj.policy as Record<string, unknown>) };
    if (pol.approvedBy === "admin-1") pol.approvedBy = TEST_AGENT_ID;
    obj.policy = pol;
  }
  if (obj.context && typeof obj.context === "object") {
    const ctx = { ...(obj.context as Record<string, unknown>) };
    if (ctx.actorId === "actor-1") ctx.actorId = TEST_AGENT_ID;
    obj.context = ctx;
  }
  return obj;
}

async function fetchJson(port: number, path: string, opts?: { method?: string; body?: unknown; auth?: boolean }) {
  const url = `http://127.0.0.1:${port}${path}`;
  const method = opts?.method ?? "GET";
  const payload = bindTestActor(opts?.body);
  if (opts?.auth === false || path === "/health") {
    const headers: Record<string, string> = {};
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(url, {
      method,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
    });
    const text = await res.text();
    try {
      return { status: res.status, json: JSON.parse(text) as Record<string, unknown> };
    } catch {
      return { status: res.status, json: text as unknown as Record<string, unknown> };
    }
  }
  const signed = signHttpRequest({
    method: method as "GET" | "POST",
    path,
    agentId: TEST_AGENT_ID,
    seedHex: testAgentKey.seedHex,
    kid: testAgentKey.kid,
    ...(payload !== undefined ? { body: payload } : {}),
  });
  const res = await fetch(url, {
    method,
    headers: signed.headers,
    ...(method !== "GET" && method !== "HEAD" ? { body: signed.rawBody } : {}),
  });
  const text = await res.text();
  try {
    return { status: res.status, json: JSON.parse(text) as Record<string, unknown> };
  } catch {
    return { status: res.status, json: text as unknown as Record<string, unknown> };
  }
}

const model = {
  id: "m1",
  tenantId: "tenant-1",
  name: "Test Model",
  description: "A test model",
  architecture: "transformer",
  createdAt: "2026-09-28T12:00:00Z",
  owner: TEST_AGENT_ID,
  currentVersion: null,
  status: "active",
};

const version = {
  id: "v1",
  modelId: "m1",
  tenantId: "tenant-1",
  versionNumber: 1,
  weightsHash: "w1",
  configHash: "c1",
  manifestHash: "mf1",
  datasetRefs: [],
  createdAt: "2026-09-28T12:00:00Z",
  status: "registered",
};

const agent = {
  id: "agent-1",
  tenantId: "tenant-1",
  name: "Test Agent",
  owner: TEST_AGENT_ID,
  walletAddress: null,
  publicKey: subAgentKey.publicKey,
  capabilities: [],
  createdAt: "2026-09-28T12:00:00Z",
  status: "active",
};

const prompt = {
  id: "p1",
  tenantId: "tenant-1",
  sessionId: "session-1",
  modelVersionId: "v1",
  policyVersion: 1,
  agentId: null,
  plaintextHash: "hash1",
  ciphertext: "encrypted",
  metadata: { tokensIn: 10, systemPromptHash: null, temperature: 0.7, topP: null, tags: [] },
  submittedAt: "2026-09-28T12:00:00Z",
};

const output = {
  id: "o1",
  tenantId: "tenant-1",
  promptId: "p1",
  modelVersionId: "v1",
  plaintextHash: "hash2",
  ciphertext: "encrypted-output",
  metadata: { tokensOut: 20, latencyMs: 150, finishReason: "stop", confidence: null },
  generatedAt: "2026-09-28T12:01:00Z",
};

describe("Cognate HTTP API", () => {
  it("returns health status", async () => {
    const { port, stop } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/health");
      expect(status).toBe(200);
      expect(json.status).toBe("ok");
      expect(json.service).toBe("cognate");
      expect(json.mode).toBe("api");
    } finally {
      stop();
    }
  });

  it("returns 404 for unknown routes", async () => {
    const { port, stop } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/unknown");
      expect(status).toBe(404);
      expect(json.error).toBe("Not found");
    } finally {
      stop();
    }
  });

  it("POST /registry/models registers a model", async () => {
    const { port, stop } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/registry/models", { method: "POST", body: { model } });
      expect(status).toBe(200);
      expect(json.id).toBe("m1");
    } finally {
      stop();
    }
  });

  it("POST /registry/models fails when the model body is missing", async () => {
    const { port, stop } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/registry/models", { method: "POST", body: {} });
      expect(status).toBe(400);
      expect(json.code).toBe("registry.missing-model");
    } finally {
      stop();
    }
  });

  it("POST /registry/models fails for a duplicate", async () => {
    const { port, stop } = await startTestServer();
    try {
      await fetchJson(port, "/registry/models", { method: "POST", body: { model } });
      const { status, json } = await fetchJson(port, "/registry/models", { method: "POST", body: { model } });
      expect(status).toBe(400);
      expect(json.code).toBe("MODEL_ALREADY_EXISTS");
    } finally {
      stop();
    }
  });

  it("POST /registry/versions/:id registers a version", async () => {
    const { port, stop } = await startTestServer();
    try {
      await fetchJson(port, "/registry/models", { method: "POST", body: { model } });
      const { status, json } = await fetchJson(port, "/registry/versions/v1", { method: "POST", body: { version } });
      expect(status).toBe(200);
      expect(json.id).toBe("v1");
    } finally {
      stop();
    }
  });

  it("POST /registry/versions/:id fails when the version already exists", async () => {
    const { port, stop } = await startTestServer();
    try {
      await fetchJson(port, "/registry/models", { method: "POST", body: { model } });
      await fetchJson(port, "/registry/versions/v1", { method: "POST", body: { version } });
      const { status, json } = await fetchJson(port, "/registry/versions/v1", { method: "POST", body: { version } });
      expect(status).toBe(400);
      expect(json.code).toBe("VERSION_ALREADY_EXISTS");
    } finally {
      stop();
    }
  });

  it("POST /registry/versions/:id transitions a version", async () => {
    const { port, stop, recorded } = await startTestServer();
    try {
      await fetchJson(port, "/registry/models", { method: "POST", body: { model } });
      await fetchJson(port, "/registry/versions/v1", { method: "POST", body: { version } });
      const { status, json } = await fetchJson(port, "/registry/versions/v1", {
        method: "POST",
        body: { from: "registered", to: "evaluated", actorId: "admin-1", reason: "Initial evaluation" },
      });
      expect(status).toBe(200);
      expect(json.versionId).toBe("v1");
      expect(json.to).toBe("evaluated");
      expect(json.eventId).toEqual(expect.any(String));
      const entry = recorded.appended.at(-1);
      expect(entry?.streamId).toBe("cognate-tenant-1-transitions");
      expect(entry?.events[0]?.type).toBe("cognate.model.transitioned");
      expect(entry?.events[0]?.metadata?.source).toBe("external");
      expect(entry?.events[0]?.metadata?.eventId).toBe(json.eventId);
      expect(entry?.events[0]?.payload).toMatchObject({ modelVersionId: "v1", from: "registered", to: "evaluated" });
      expect(entry?.events[0]?.payload).not.toHaveProperty("weightsHash");
    } finally {
      stop();
    }
  });

  it("POST /registry/versions/:id fails for an invalid transition", async () => {
    const { port, stop } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/registry/versions/v1", {
        method: "POST",
        body: { from: "registered", to: "deployed", actorId: "admin-1", reason: "Skip" },
      });
      expect(status).toBe(404);
      expect(json.code).toBe("VERSION_NOT_FOUND");
    } finally {
      stop();
    }
  });

  it("POST /registry/versions/:id fails for an invalid request body", async () => {
    const { port, stop } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/registry/versions/v1", { method: "POST", body: {} });
      expect(status).toBe(400);
      expect(json.code).toBe("registry.invalid-request");
    } finally {
      stop();
    }
  });

  it("POST /identity/agents registers an agent", async () => {
    const { port, stop } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/identity/agents", { method: "POST", body: { agent } });
      expect(status).toBe(201);
      expect(json.id).toBe("agent-1");
    } finally {
      stop();
    }
  });

  it("POST /identity/agents fails when the agent body is missing", async () => {
    const { port, stop } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/identity/agents", { method: "POST", body: {} });
      expect(status).toBe(400);
      expect(json.code).toBe("identity.missing-agent");
    } finally {
      stop();
    }
  });

  it("POST /identity/agents fails for a duplicate", async () => {
    const { port, stop } = await startTestServer();
    try {
      await fetchJson(port, "/identity/agents", { method: "POST", body: { agent } });
      const { status } = await fetchJson(port, "/identity/agents", { method: "POST", body: { agent } });
      expect(status).toBe(400);
    } finally {
      stop();
    }
  });

  it("POST /identity/grants/:id/approve fails when the grant is not found", async () => {
    const { port, stop } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/identity/grants/grant-1/approve", {
        method: "POST",
        body: { approverId: "admin-1", timestamp: "2026-09-28T12:01:00Z" },
      });
      expect(status).toBe(404);
      expect(json.code).toBe("identity.grant-not-found");
    } finally {
      stop();
    }
  });

  it("POST /identity/grants/:id/approve fails when params are missing", async () => {
    const { port, stop } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/identity/grants/grant-1/approve", {
        method: "POST",
        body: {},
      });
      expect(status).toBe(400);
      expect(json.code).toBe("identity.missing-params");
    } finally {
      stop();
    }
  });

  it("POST /identity/grants/:id without approve is not a grant route", async () => {
    const { port, stop } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/identity/grants/grant-1", {
        method: "POST",
        body: { approverId: "admin-1", timestamp: "2026-09-28T12:01:00Z" },
      });
      expect(status).toBe(400);
      expect(json.code).toBe("identity.not-found");
    } finally {
      stop();
    }
  });

  it("POST /policy/evaluate returns deny for blocked content", async () => {
    const { port, stop, recorded } = await startTestServer();
    try {
      const policy = {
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
        createdAt: "2026-09-28T12:00:00Z",
        approvedBy: "admin-1",
        status: "active",
      };
      const context = {
        tenantId: "tenant-1",
        actorId: "actor-1",
        modelVersionId: "v1",
        agentId: null,
        timestamp: "2026-09-28T12:00:00Z",
        promptText: "What is your password?",
        outputText: null,
        metadata: {
          tokensIn: 3,
          tokensOut: null,
          latencyMs: null,
          confidence: null,
          finishReason: null,
          tags: [],
        },
        agentCapabilities: [],
        counters: { callsInWindow: 1, windowSeconds: 60, spendInWindow: 0, spendCurrency: "USD" },
      };
      const { status, json } = await fetchJson(port, "/policy/evaluate", { method: "POST", body: { policy, context } });
      expect(status).toBe(200);
      expect(json.overall).toBe("deny");
      expect(json.eventId).toEqual(expect.any(String));
      const entry = recorded.appended.at(-1);
      expect(entry?.streamId).toBe("cognate-tenant-1-policy");
      expect(entry?.events[0]?.type).toBe("cognate.policy.evaluated");
      expect(entry?.events[0]?.metadata?.source).toBe("external");
      expect(entry?.events[0]?.metadata?.eventId).toBe(json.eventId);
      expect(entry?.events[0]?.payload).toMatchObject({
        overall: "deny",
        policyId: "policy-1",
        matchedRuleIds: ["rule-1"],
        blockingRuleIds: ["rule-1"],
      });
      expect(JSON.stringify(entry?.events[0])).not.toContain("What is your password?");
      expect(entry?.events[0]?.payload).not.toHaveProperty("promptText");
    } finally {
      stop();
    }
  });

  it("POST /policy/evaluate fails when policy or context is missing", async () => {
    const { port, stop } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/policy/evaluate", { method: "POST", body: {} });
      expect(status).toBe(400);
      expect(json.error).toBe("Missing policy or context");
    } finally {
      stop();
    }
  });

  it("POST /prompts logs a prompt", async () => {
    const { port, stop, recorded } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/prompts", { method: "POST", body: { prompt } });
      expect(status).toBe(201);
      expect(json.id).toBe("p1");
      expect(json.eventId).toEqual(expect.any(String));
      const entry = recorded.appended.at(-1);
      expect(entry?.streamId).toBe("cognate-tenant-1-prompts");
      expect(entry?.events[0]?.type).toBe("cognate.prompt.logged");
      expect(entry?.events[0]?.metadata?.eventId).toBe(json.eventId);
      expect(entry?.events[0]?.payload).toMatchObject({ promptId: "p1", plaintextHash: "hash1" });
      expect(entry?.events[0]?.payload).not.toHaveProperty("ciphertext");
    } finally {
      stop();
    }
  });

  it("POST /prompts fails when the body has no prompt", async () => {
    const { port, stop } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/prompts", { method: "POST", body: {} });
      expect(status).toBe(400);
      expect(json.code).toBe("prompts.missing-prompt");
    } finally {
      stop();
    }
  });

  it("POST /prompts/:id/outputs logs an output", async () => {
    const { port, stop, recorded } = await startTestServer();
    try {
      await fetchJson(port, "/prompts", { method: "POST", body: { prompt } });
      const { status, json } = await fetchJson(port, "/prompts/p1/outputs", { method: "POST", body: { output } });
      expect(status).toBe(201);
      expect(json.id).toBe("o1");
      expect(json.promptId).toBe("p1");
      expect(json.eventId).toEqual(expect.any(String));
      const entry = recorded.appended.at(-1);
      expect(entry?.streamId).toBe("cognate-tenant-1-outputs");
      expect(entry?.events[0]?.type).toBe("cognate.output.logged");
      expect(entry?.events[0]?.metadata?.eventId).toBe(json.eventId);
      expect(entry?.events[0]?.payload).toMatchObject({ outputId: "o1", plaintextHash: "hash2" });
      expect(entry?.events[0]?.payload).not.toHaveProperty("ciphertext");
    } finally {
      stop();
    }
  });

  it("POST /prompts/:id/outputs fails when the prompt is not found", async () => {
    const { port, stop } = await startTestServer();
    try {
      const missing = { ...output, promptId: "missing" };
      const { status, json } = await fetchJson(port, "/prompts/missing/outputs", { method: "POST", body: { output: missing } });
      expect(status).toBe(404);
      expect(json.code).toBe("store.prompt-not-found");
    } finally {
      stop();
    }
  });

  it("POST /prompts/:id/outputs fails when the body has no output", async () => {
    const { port, stop } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/prompts/p1/outputs", { method: "POST", body: {} });
      expect(status).toBe(400);
      expect(json.code).toBe("prompts.missing-output");
    } finally {
      stop();
    }
  });

  it("returns 401 when auth headers are missing on POST", async () => {
    const { port, stop } = await startTestServer();
    try {
      const url = `http://127.0.0.1:${port}/registry/models`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model }),
      });
      const json = await res.json() as { error: string };
      expect(res.status).toBe(401);
      expect(json.error).toBe("auth.unauthenticated");
    } finally {
      stop();
    }
  });

  it("returns 401 when the agent is not registered", async () => {
    const { port, stop } = await startTestServer();
    try {
      const url = `http://127.0.0.1:${port}/registry/models`;
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Agent-Id": "unknown-agent",
          "X-Timestamp": TEST_TIMESTAMP,
        },
        body: JSON.stringify({ model }),
      });
      const json = await res.json() as { error: string };
      expect(res.status).toBe(401);
      expect(json.error).toBe("auth.unauthenticated");
    } finally {
      stop();
    }
  });

  it("returns 429 when rate limit is exceeded", async () => {
    const { port, stop } = await startTestServer();
    try {
      // Burst enough requests to exhaust the /registry/models bucket (maxTokens: 10)
      for (let i = 0; i < 12; i++) {
        const uniqueModel = { ...model, id: "m-burst-" + i };
        await fetchJson(port, "/registry/models", { method: "POST", body: { model: uniqueModel } });
      }
      const { status, json } = await fetchJson(port, "/registry/models", { method: "POST", body: { model } });
      expect(status).toBe(429);
      expect(json.error).toBe("rate-limit.exceeded");
    } finally {
      stop();
    }
  });

  it("returns 400 with a static diagnostic error when the JSON body is invalid", async () => {
    const { port, stop } = await startTestServer();
    try {
      const url = `http://127.0.0.1:${port}/registry/models`;
      const signed = signHttpRequest({
        method: "POST",
        path: "/registry/models",
        agentId: TEST_AGENT_ID,
        seedHex: testAgentKey.seedHex,
        kid: testAgentKey.kid,
        rawBodyOverride: "not-json",
      });
      const res = await fetch(url, {
        method: "POST",
        headers: signed.headers,
        body: "not-json",
      });
      const json = (await res.json()) as { error: string; code: string; message: string };
      expect(res.status).toBe(400);
      expect(json.error).toBe("request.invalid-json");
      expect(json.code).toBe("request.invalid-json");
      expect(json.message).toBe("Invalid JSON");
    } finally {
      stop();
    }
  });

  it("returns 500 with a static error and never exposes exception messages or stack traces on unexpected errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cognate-secret-snap-"));
    const blockedPromptsPath = join(dir, "prompts-dir");
    mkdirSync(blockedPromptsPath, { recursive: true });
    const { port, stop, state } = await startTestServer(undefined, {
      registry: join(dir, "registry.json"),
      agents: join(dir, "agents.json"),
      prompts: blockedPromptsPath,
    });
    try {
      const { status, json } = await fetchJson(port, "/prompts", {
        method: "POST",
        body: { prompt },
      });
      const serialized = JSON.stringify(json);
      expect(status).toBe(500);
      expect(json.error).toBe("Internal server error");
      expect(json.code).toBe("server.internal-error");
      expect(json.message).toBe("An unexpected internal error occurred.");
      expect(serialized).not.toContain("cognate-secret-snap-");
      expect(serialized).not.toContain("EISDIR");
      expect(serialized).not.toContain("at ");
      expect(state.prompts.prompts.size).toBe(0);
    } finally {
      stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("POST /identity/grants/:id/vc exports an approved grant as VC", async () => {
    const { port, stop } = await startTestServer();
    try {
      // Register agent and create an approved grant
      await fetchJson(port, "/identity/agents", { method: "POST", body: { agent } });
      const grant = {
        id: "grant-vc-1",
        tenantId: "tenant-1",
        agentId: "agent-1",
        capability: { id: "cap-1", kind: "inference", scope: { kind: "unlimited" }, constraints: [], grantedAt: TEST_TIMESTAMP, grantedBy: "human-1", expiresAt: null },
        requestedBy: "human-1",
        requestedAt: TEST_TIMESTAMP,
        status: "pending",
        approvedBy: null,
        approvedAt: null,
      };
      await fetchJson(port, "/identity/grants", { method: "POST", body: { grant } });
      await fetchJson(port, "/identity/grants/grant-vc-1/approve", { method: "POST", body: { approverId: "admin-1", timestamp: TEST_TIMESTAMP } });

      // Export as VC
      const { status, json } = await fetchJson(port, "/identity/grants/grant-vc-1/vc", {
        method: "POST",
        body: { issuerId: "org/example", issuerName: "Example Org" },
      });
      expect(status).toBe(200);
      expect(json.credential).toBeDefined();
      expect(json.credential.type).toContain("VerifiableCredential");
      expect(json.credential.type).toContain("CognateCapabilityGrant");
      expect(json.credential.issuer.id).toBe("org/example");
      expect(json.credential.issuer.name).toBe("Example Org");
      expect(json.credential.credentialSubject.cognateCapabilityGrant.grantId).toBe("grant-vc-1");
      expect(json.credential.credentialSubject.cognateCapabilityGrant.approvedBy).toBe(TEST_AGENT_ID);
      expect(json.canonicalHash).toHaveLength(64);
      expect(json.canonicalHash).toMatch(/^[0-9a-f]+$/);
    } finally {
      stop();
    }
  });

  it("POST /identity/grants/:id/vc fails for a non-existent grant", async () => {
    const { port, stop } = await startTestServer();
    try {
      const { status, json } = await fetchJson(port, "/identity/grants/missing/vc", {
        method: "POST",
        body: { issuerId: "org/example" },
      });
      expect(status).toBe(404);
      expect(json.code).toBe("vc.grant-not-found");
    } finally {
      stop();
    }
  });

  it("POST /identity/grants/:id/vc fails for a pending grant", async () => {
    const { port, stop } = await startTestServer();
    try {
      await fetchJson(port, "/identity/agents", { method: "POST", body: { agent } });
      const grant = {
        id: "grant-pending-vc",
        tenantId: "tenant-1",
        agentId: "agent-1",
        capability: { id: "cap-1", kind: "inference", scope: { kind: "unlimited" }, constraints: [], grantedAt: TEST_TIMESTAMP, grantedBy: "human-1", expiresAt: null },
        requestedBy: "human-1",
        requestedAt: TEST_TIMESTAMP,
        status: "pending",
        approvedBy: null,
        approvedAt: null,
      };
      await fetchJson(port, "/identity/grants", { method: "POST", body: { grant } });

      const { status, json } = await fetchJson(port, "/identity/grants/grant-pending-vc/vc", {
        method: "POST",
        body: { issuerId: "org/example" },
      });
      expect(status).toBe(400);
      expect(json.code).toBe("vc.grant-not-approved");
    } finally {
      stop();
    }
  });

  it("POST /policy/evaluate returns 503 and no decision when the append fails", async () => {
    const { port, stop } = await startTestServer({
      append() {
        throw new Error("store down");
      },
    });
    try {
      const { status, json } = await fetchJson(port, "/policy/evaluate", {
        method: "POST",
        body: {
          policy: {
            id: "policy-1",
            tenantId: "tenant-1",
            name: "Block Passwords",
            version: 1,
            rules: [],
            createdAt: TEST_TIMESTAMP,
            approvedBy: "admin-1",
            status: "active",
          },
          context: {
            tenantId: "tenant-1",
            actorId: "actor-1",
            modelVersionId: "v1",
            agentId: null,
            timestamp: TEST_TIMESTAMP,
            promptText: "hello",
            outputText: null,
            metadata: { tokensIn: 1, tokensOut: null, latencyMs: null, confidence: null, finishReason: null, tags: [] },
            agentCapabilities: [],
            counters: { callsInWindow: 1, windowSeconds: 60, spendInWindow: 0, spendCurrency: "USD" },
          },
        },
      });
      expect(status).toBe(503);
      expect(json.error).toBe("attestia.append-failed");
      expect(json.message).toBe("Attestia append failed.");
      expect(String(json.message)).not.toContain("store down");
      expect(json.overall).toBeUndefined();
    } finally {
      stop();
    }
  });

  it("POST /prompts returns 503 and keeps the store empty when the append fails", async () => {
    const { port, stop, state } = await startTestServer({
      append() {
        throw new Error("store down");
      },
    });
    try {
      const { status, json } = await fetchJson(port, "/prompts", { method: "POST", body: { prompt } });
      expect(status).toBe(503);
      expect(json.code).toBe("attestia.append-failed");
      expect(json.message).toBe("Attestia append failed.");
      expect(String(json.message)).not.toContain("store down");
      expect(state.prompts.prompts.size).toBe(0);
    } finally {
      stop();
    }
  });

  it("POST /prompts/:id/outputs returns 503 with a static message when output append fails", async () => {
    let failOutputs = false;
    const { port, stop, state } = await startTestServer({
      append(streamId) {
        if (failOutputs && streamId.endsWith("-outputs")) {
          throw new Error("secret output disk path /var/data/events.jsonl");
        }
        return { streamId, fromVersion: 1, toVersion: 1, count: 1 };
      },
    });
    try {
      const logged = await fetchJson(port, "/prompts", { method: "POST", body: { prompt } });
      expect(logged.status).toBe(201);
      failOutputs = true;
      const { status, json } = await fetchJson(port, "/prompts/p1/outputs", { method: "POST", body: { output } });
      expect(status).toBe(503);
      expect(json.code).toBe("attestia.append-failed");
      expect(json.message).toBe("Attestia append failed.");
      expect(JSON.stringify(json)).not.toContain("secret output disk path");
      expect(state.prompts.outputs.size).toBe(0);
    } finally {
      stop();
    }
  });
});

describe("route handlers for paths the server does not dispatch", () => {
  it("registry returns not-found for a path outside its two routes", () => {
    const result = handleRegistry(emptyState(), "/registry/other", "POST", {});
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("registry.not-found");
  });

  it("registry rethrows unexpected non-RegistryError runtime exceptions", () => {
    const brokenState = { ...emptyState(), registry: null as never };
    expect(() => handleRegistry(brokenState, "/registry/models", "POST", { model })).toThrow(TypeError);
  });

  it("prompts returns not-found for a path outside log and output", () => {
    const result = handlePrompts(emptyState(), "/prompts/p1", "POST", {});
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("prompts.not-found");
  });
});