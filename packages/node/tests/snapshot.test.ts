// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createRegistry,
  getEvaluations,
  preRegisterRun,
  recordEvaluation,
  recordRunOutcome,
  registerModel,
  registerVersion,
  transitionVersion,
} from "@cognate/model-registry";
import { createStore, logOutput, logPrompt } from "@cognate/prompt-store";
import {
  createSnapshotWriter,
  loadSnapshots,
  saveSnapshots,
  saveSnapshotsAsync,
} from "../src/snapshot.js";
import { resolveRuntimePaths } from "../src/runtime.js";
import type {
  Agent,
  CapabilityGrant,
  Evaluation,
  Model,
  ModelVersion,
  Output,
  Prompt,
  RunOutcome,
  RunPreRegistration,
} from "@cognate/types";

const REPO_HASH = `sha256:${createHash("sha256").update("acme/weights").digest("hex")}`;

const model = {
  id: "m1",
  tenantId: "tenant-1",
  name: "Test Model",
  description: "A test model",
  architecture: "transformer",
  createdAt: "2026-09-28T12:00:00Z",
  owner: "human-1",
  currentVersion: null,
  status: "active",
} as Model;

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
  repo: REPO_HASH,
  release: "1.2.3",
} as ModelVersion;

const agent = {
  id: "agent-1",
  tenantId: "tenant-1",
  name: "Test Agent",
  owner: "human-1",
  walletAddress: null,
  publicKey: null,
  capabilities: [],
  createdAt: "2026-09-28T12:00:00Z",
  status: "active",
} as Agent;

const grant = {
  id: "grant-1",
  tenantId: "tenant-1",
  agentId: "agent-1",
  capability: {
    id: "cap-1",
    kind: "inference",
    scope: { kind: "unlimited" },
    constraints: [],
    grantedAt: "2026-09-28T12:00:00Z",
    grantedBy: "human-1",
    expiresAt: null,
  },
  requestedBy: "human-1",
  requestedAt: "2026-09-28T12:00:00Z",
  status: "pending",
  approvedBy: null,
  approvedAt: null,
} as CapabilityGrant;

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
} as Prompt;

const output = {
  id: "o1",
  tenantId: "tenant-1",
  promptId: "p1",
  modelVersionId: "v1",
  plaintextHash: "hash2",
  ciphertext: "encrypted-output",
  metadata: { tokensOut: 20, latencyMs: 150, finishReason: "stop", confidence: null },
  generatedAt: "2026-09-28T12:01:00Z",
} as Output;

describe("snapshots", () => {
  let dir = "";

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  function paths() {
    dir = mkdtempSync(join(tmpdir(), "cognate-snap-"));
    return {
      registry: join(dir, "registry.json"),
      agents: join(dir, "agents.json"),
      prompts: join(dir, "prompts.json"),
    };
  }

  it("reloads the registry, the grants, and the prompts", () => {
    const files = paths();
    let registry = createRegistry();
    registry = registerModel(registry, model);
    registry = registerVersion(registry, version);
    const logged = logPrompt(createStore(), prompt);
    if (!logged.ok) throw new Error(logged.error.message);
    const withOutput = logOutput(logged.state, output);
    if (!withOutput.ok) throw new Error(withOutput.error.message);
    saveSnapshots(files, {
      registry,
      identity: { agents: new Map([[agent.id, agent]]), grants: new Map([[grant.id, grant]]) },
      prompts: withOutput.state,
    });
    const loaded = loadSnapshots(files);
    expect(loaded.registry.models["m1"]?.name).toBe("Test Model");
    expect(loaded.registry.versions["v1"]?.status).toBe("registered");
    expect(loaded.registry.versions["v1"]?.repo).toBe(REPO_HASH);
    expect(loaded.registry.versions["v1"]?.release).toBe("1.2.3");
    expect(loaded.identity.agents.get("agent-1")?.name).toBe("Test Agent");
    expect(loaded.identity.grants.get("grant-1")?.status).toBe("pending");
    expect(loaded.prompts.prompts.get("p1")?.plaintextHash).toBe("hash1");
    expect(loaded.prompts.outputs.get("o1")?.plaintextHash).toBe("hash2");
  });

  it("reloads recorded evaluations, so a citation still resolves after a restart", () => {
    const files = paths();
    let registry = registerVersion(registerModel(createRegistry(), model), version);
    registry = recordEvaluation(registry, {
      id: "e-19a",
      tenantId: "tenant-1",
      modelVersionId: "v1",
      evaluator: "rnd",
      evaluatedAt: "2026-10-24T01:00:00Z",
      metrics: [{ name: "false_refusals_sound", value: 4, threshold: 4.5, operator: "lte", passed: true }],
      overall: "pass",
      notes: "seeds 0-2",
    } as Evaluation);
    saveSnapshots(files, { registry, identity: { agents: new Map(), grants: new Map() }, prompts: createStore() });
    const loaded = loadSnapshots(files);
    expect(getEvaluations(loaded.registry, "v1").map((e) => e.id)).toEqual(["e-19a"]);
    const cited = transitionVersion(loaded.registry, "v1", "registered", "evaluated", "rnd", "e", { evaluationIds: ["e-19a"] });
    expect(cited.transitions["v1"]?.at(-1)?.evaluationIds).toEqual(["e-19a"]);
    expect(() => recordEvaluation(loaded.registry, { ...getEvaluations(loaded.registry, "v1")[0]! })).toThrow(/already recorded/);
  });

  it("reloads an older registry snapshot that has no evaluations map", () => {
    const files = paths();
    writeFileSync(files.registry, JSON.stringify({ models: {}, versions: {}, transitions: {} }), "utf8");
    expect(loadSnapshots(files).registry.evaluations).toBeUndefined();
  });

  it("starts empty when the files are missing", () => {
    const loaded = loadSnapshots(paths());
    expect(Object.keys(loaded.registry.models)).toEqual([]);
    expect(loaded.identity.agents.size).toBe(0);
    expect(loaded.prompts.prompts.size).toBe(0);
  });

  it("fails closed when a snapshot is not JSON", () => {
    const files = paths();
    writeFileSync(files.registry, "{", "utf8");
    expect(() => loadSnapshots(files)).toThrow();
  });

  it("reloads runPreRegistrations and runOutcomes and tolerates sparse snapshot JSON objects", () => {
    const files = paths();
    let registry = registerVersion(registerModel(createRegistry(), model), version);
    const preReg: RunPreRegistration = {
      id: "run-1" as never,
      tenantId: "tenant-1" as never,
      planSha256: "a".repeat(64) as never,
      decisionSha256: "b".repeat(64) as never,
      caps: { maxUnits: 10, maxWallSeconds: 60 },
      plannedCard: "CPU",
      approvedBy: `sha256:${"c".repeat(64)}` as never,
      registeredAt: "2026-09-28T12:00:00Z" as never,
    };
    const outcome: RunOutcome = {
      id: "out-1" as never,
      tenantId: "tenant-1" as never,
      preRegistrationId: preReg.id,
      status: "completed",
      startedAt: "2026-09-28T12:00:00Z" as never,
      endedAt: "2026-09-28T12:01:00Z" as never,
      recordedAt: "2026-09-28T12:01:00Z" as never,
      outcomeSha256: "d".repeat(64) as never,
      cost: { unitsSpent: 1, rate: 1, basis: "measured" },
    };
    registry = preRegisterRun(registry, preReg);
    registry = recordRunOutcome(registry, outcome);
    saveSnapshots(files, {
      registry,
      identity: { agents: new Map(), grants: new Map() },
      prompts: createStore(),
    });
    const loaded = loadSnapshots(files);
    expect(loaded.registry.runPreRegistrations?.["run-1"]?.plannedCard).toBe("CPU");
    expect(loaded.registry.runOutcomes?.["out-1"]?.status).toBe("completed");

    // Sparse JSON objects fall back to empty collections
    writeFileSync(files.registry, "{}", "utf8");
    writeFileSync(files.agents, "{}", "utf8");
    writeFileSync(files.prompts, "{}", "utf8");
    const sparse = loadSnapshots(files);
    expect(sparse.registry.models).toEqual({});
    expect(sparse.identity.agents.size).toBe(0);
    expect(sparse.prompts.prompts.size).toBe(0);
  });

  it("rejects corrupt prompt and output snapshots on reload (C08)", () => {
    const files = paths();
    // Duplicate prompt id rejected by logPrompt
    writeFileSync(files.prompts, JSON.stringify({ prompts: [prompt, prompt], outputs: [] }), "utf8");
    expect(() => loadSnapshots(files)).toThrow(/Prompt snapshot rejected/);

    // Output referencing a missing prompt rejected by logOutput
    writeFileSync(files.prompts, JSON.stringify({ prompts: [], outputs: [output] }), "utf8");
    expect(() => loadSnapshots(files)).toThrow(/Output snapshot rejected/);
  });

  it("persists only dirty slices asynchronously and coalesces concurrent writes without corruption (C12)", async () => {
    const files = paths();
    const writer = createSnapshotWriter(files);
    const baseState = {
      registry: registerModel(createRegistry(), model),
      identity: { agents: new Map([[agent.id, agent]]), grants: new Map([[grant.id, grant]]) },
      prompts: createStore(),
    };

    // Empty dirty list writes nothing
    await writer.persist(baseState, []);
    await saveSnapshotsAsync(files, baseState, []);
    expect(existsSync(files.registry)).toBe(false);
    expect(existsSync(files.agents)).toBe(false);
    expect(existsSync(files.prompts)).toBe(false);

    // Dirtying only "prompts" writes prompts.json and does NOT touch registry.json or agents.json
    const logged1 = logPrompt(baseState.prompts, prompt);
    if (!logged1.ok) throw new Error(logged1.error.message);
    await writer.persist({ ...baseState, prompts: logged1.state }, ["prompts"]);
    expect(existsSync(files.prompts)).toBe(true);
    expect(existsSync(files.registry)).toBe(false);
    expect(existsSync(files.agents)).toBe(false);

    // Concurrent writes across multiple slices coalesce cleanly and survive reload
    let promptState = logged1.state;
    const writes: Array<Promise<void>> = [];
    for (let i = 2; i <= 10; i++) {
      const nextP = logPrompt(promptState, { ...prompt, id: `p-${i}` as never });
      if (!nextP.ok) throw new Error(nextP.error.message);
      promptState = nextP.state;
      writes.push(writer.persist({ ...baseState, prompts: promptState }, ["prompts"]));
    }
    writes.push(writer.persist({ ...baseState, prompts: promptState }, ["registry"]));
    writes.push(writer.persist({ ...baseState, prompts: promptState }, ["agents"]));
    await Promise.all(writes);
    await writer.flush();

    const reloaded = loadSnapshots(files);
    expect(reloaded.prompts.prompts.size).toBe(10);
    expect(reloaded.registry.models["m1"]?.name).toBe("Test Model");
    expect(reloaded.identity.agents.get("agent-1")?.name).toBe("Test Agent");

    // Independent slice error settlement: failure on registry does not break prompts write
    const badDir = join(dir, "bad-reg");
    mkdirSync(badDir, { recursive: true });
    const badFiles = { ...files, registry: badDir };
    const badWriter = createSnapshotWriter(badFiles);
    const [regRes, promptRes] = await Promise.allSettled([
      badWriter.persist({ ...baseState, prompts: promptState }, ["registry"]),
      badWriter.persist({ ...baseState, prompts: promptState }, ["prompts"]),
    ]);
    expect(regRes.status).toBe("rejected");
    expect(promptRes.status).toBe("fulfilled");
    await badWriter.flush();
  });
});

describe("runtime paths", () => {
  it("uses the compose file paths when they are set", () => {
    const paths = resolveRuntimePaths({
      ATTESTIA_EVENTS_FILE: "/app/data/events.jsonl",
      COGNATE_DATA_DIR: "/app/data",
      COGNATE_MODEL_REGISTRY_PATH: "/app/data/cognate/registry.json",
      COGNATE_AGENT_REGISTRY_PATH: "/app/data/cognate/agents.json",
      COGNATE_PROMPT_STORE_PATH: "/app/data/cognate/prompts.json",
    }, "/work");
    expect(paths).toEqual({
      eventsFile: "/app/data/events.jsonl",
      registry: "/app/data/cognate/registry.json",
      agents: "/app/data/cognate/agents.json",
      prompts: "/app/data/cognate/prompts.json",
    });
  });

  it("defaults the log and the three snapshots under data/", () => {
    const paths = resolveRuntimePaths({}, join("work"));
    expect(paths.eventsFile).toBe(join("work", "data", "events.jsonl"));
    expect(paths.registry).toBe(join("work", "data", "cognate", "registry.json"));
    expect(paths.agents).toBe(join("work", "data", "cognate", "agents.json"));
    expect(paths.prompts).toBe(join("work", "data", "cognate", "prompts.json"));
  });
});
