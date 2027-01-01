// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyRelease } from "@cognate/repomesh-bridge";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createCognateServer, type ServerState } from "../src/server.js";
import { parseReleaseFailOn, releaseAccepted, releaseConfigFromEnv, resolveDeployRelease } from "../src/release-gate.js";
import { generateEd25519KeyPair, type Ed25519KeyPairMaterial } from "../src/middleware/signature.js";
import { signHttpRequest } from "../src/client.js";
import {
  createRegistry as createModelRegistry,
  registerModel,
  registerVersion,
  transitionVersion,
} from "@cognate/model-registry";
import { createRegistry as createIdentityRegistry, registerAgent } from "@cognate/agent-identity";
import { createStore as createPromptStore } from "@cognate/prompt-store";
import { TEST_ONLY_TENANT_ROOTS } from "./fixtures/test-only-tenant-roots.js";

const TEST_TIMESTAMP = "2026-09-28T12:00:00Z";
const REPO_HASH = `sha256:${createHash("sha256").update("acme/weights").digest("hex")}`;
const OTHER_REPO_HASH = `sha256:${createHash("sha256").update("other/repo").digest("hex")}`;
const agentKeys = new Map<string, Ed25519KeyPairMaterial>();

function keyFor(agentId: string): Ed25519KeyPairMaterial {
  let kp = agentKeys.get(agentId);
  if (!kp) {
    kp = generateEd25519KeyPair();
    agentKeys.set(agentId, kp);
  }
  return kp;
}

const model = {
  id: "m1",
  tenantId: "tenant-1",
  name: "Test Model",
  description: "A test model",
  architecture: "transformer",
  createdAt: TEST_TIMESTAMP,
  owner: "human-1",
  currentVersion: null,
  status: "active" as const,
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
  createdAt: TEST_TIMESTAMP,
  status: "registered" as const,
};

type Appended = {
  streamId: string;
  events: ReadonlyArray<{
    type?: string;
    metadata?: { source?: string; eventId?: string };
    payload?: Record<string, unknown>;
  }>;
};

function recordingStore() {
  const appended: Appended[] = [];
  return {
    appended,
    eventStore: {
      append(streamId: string, events: Appended["events"]) {
        appended.push({ streamId, events });
        return { streamId, fromVersion: 1, toVersion: events.length, count: events.length };
      },
    },
  };
}

function emptyState(agentId: string): ServerState {
  const kp = keyFor(agentId);
  let identity = createIdentityRegistry();
  const regResult = registerAgent(identity, {
    id: agentId,
    tenantId: "tenant-1",
    name: "Test Agent",
    owner: "human-1",
    principal: "human",
    walletAddress: null,
    publicKey: kp.publicKey,
    kid: kp.kid,
    capabilities: [
      {
        id: `cap-deploy-${agentId}`,
        kind: "deploy-model",
        scope: { kind: "unlimited" },
        constraints: [],
        grantedAt: TEST_TIMESTAMP,
        grantedBy: "human-1",
        expiresAt: null,
      },
      {
        id: `cap-sign-${agentId}`,
        kind: "sign",
        scope: { kind: "unlimited" },
        constraints: [],
        grantedAt: TEST_TIMESTAMP,
        grantedBy: "human-1",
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

function seed(state: ServerState, to: "registered" | "approved", bound = true) {
  let registry = registerModel(state.registry, model);
  registry = registerVersion(registry, bound ? { ...version, repo: REPO_HASH, release: "1.2.3" } : version);
  if (to === "approved") {
    registry = transitionVersion(registry, "v1", "registered", "evaluated", "admin-1", "eval");
    registry = transitionVersion(registry, "v1", "evaluated", "approved", "admin-1", "approve");
  }
  state.registry = registry;
}

async function start(opts: {
  agentId: string;
  eventStore?: ReturnType<typeof recordingStore>["eventStore"];
  verifyRelease?: (repo: string, version: string) => Promise<{ status: string }>;
  releaseFailOn?: "fail" | "unverified";
}) {
  const recorded = recordingStore();
  const { server, state } = createCognateServer({
    state: emptyState(opts.agentId),
    port: 0,
    host: "127.0.0.1",
    eventStore: opts.eventStore ?? recorded.eventStore,
    tenantRoots: TEST_ONLY_TENANT_ROOTS,
    allowTestOnlyRoots: true,
    ...(opts.verifyRelease ? { verifyRelease: opts.verifyRelease } : {}),
    ...(opts.releaseFailOn ? { releaseFailOn: opts.releaseFailOn } : {}),
  });
  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(typeof addr === "object" && addr !== null ? addr.port : 0);
    });
  });
  return { port, stop: () => server.close(), recorded, state };
}

async function post(port: number, agentId: string, body: Record<string, unknown>) {
  const kp = keyFor(agentId);
  const payload = body.actorId === "admin-1" ? { ...body, actorId: agentId } : body;
  const signed = signHttpRequest({
    method: "POST",
    path: "/registry/versions/v1",
    agentId,
    seedHex: kp.seedHex,
    kid: kp.kid,
    body: payload,
  });
  const res = await fetch(`http://127.0.0.1:${port}/registry/versions/v1`, {
    method: "POST",
    headers: signed.headers,
    body: signed.rawBody,
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

function deployBody(extra: Record<string, unknown> = {}) {
  return { from: "approved", to: "deployed", actorId: "admin-1", reason: "Ship", repo: REPO_HASH, release: "1.2.3", ...extra };
}

describe("release gate decisions", () => {
  it("accepts PASS, and UNVERIFIED only when failOn is fail", () => {
    expect(releaseAccepted("PASS", "unverified")).toBe(true);
    expect(releaseAccepted("PASS", "fail")).toBe(true);
    expect(releaseAccepted("UNVERIFIED", "fail")).toBe(true);
    expect(releaseAccepted("UNVERIFIED", "unverified")).toBe(false);
    expect(releaseAccepted("FAIL", "fail")).toBe(false);
    expect(releaseAccepted("FAIL", "unverified")).toBe(false);
    expect(releaseAccepted("ERROR", "fail")).toBe(false);
    expect(releaseAccepted("", "fail")).toBe(false);
  });

  it("treats only the exact string fail as relaxed", () => {
    expect(parseReleaseFailOn("fail")).toBe("fail");
    expect(parseReleaseFailOn("FAIL")).toBe("unverified");
    expect(parseReleaseFailOn("fail ")).toBe("unverified");
    expect(parseReleaseFailOn(undefined)).toBe("unverified");
    expect(parseReleaseFailOn("")).toBe("unverified");
  });

  it("omits a blank ledger and local path, and anchors only on the exact string true", () => {
    expect(releaseConfigFromEnv({})).toEqual({ failOn: "unverified", repomesh: { anchored: false } });
    const set = releaseConfigFromEnv({
      REPOMESH_FAIL_ON: "fail",
      REPOMESH_LEDGER_URL: "  https://ledger.example/ ",
      REPOMESH_LOCAL_PATH: "  ",
      REPOMESH_ANCHORED: "true",
    });
    expect(set.failOn).toBe("fail");
    expect(set.repomesh).toEqual({ anchored: true, ledgerUrl: "https://ledger.example/" });
    expect(releaseConfigFromEnv({ REPOMESH_ANCHORED: "1", REPOMESH_LEDGER_URL: "  " }).repomesh).toEqual({
      anchored: false,
    });
  });

  it("checks the pair stored on the version", () => {
    expect(resolveDeployRelease({ repo: ` ${REPO_HASH} `, release: "1.2.3" }, {})).toEqual({
      ok: true,
      repo: REPO_HASH,
      release: "1.2.3",
    });
    expect(resolveDeployRelease({ repo: REPO_HASH, release: "1.2.3" }, { repo: "  ", release: "" })).toEqual({
      ok: true,
      repo: REPO_HASH,
      release: "1.2.3",
    });
    expect(resolveDeployRelease({}, { repo: REPO_HASH, release: "1.2.3" })).toEqual({
      ok: false,
      code: "repomesh.missing-release",
    });
    expect(resolveDeployRelease({ repo: REPO_HASH, release: "1.2.3" }, { repo: OTHER_REPO_HASH })).toEqual({
      ok: false,
      code: "repomesh.release-mismatch",
    });
  });
});

describe("HTTP deploy gate", () => {
  it("refuses a deploy of a version that recorded no release, even when the request names one", async () => {
    const agentId = "deploy-missing";
    const calls: string[] = [];
    const { port, stop, recorded, state } = await start({
      agentId,
      verifyRelease: async (repo) => {
        calls.push(repo);
        return { status: "PASS" };
      },
    });
    try {
      seed(state, "approved", false);
      const { status, json } = await post(port, agentId, deployBody());
      expect(status).toBe(400);
      expect(json.code).toBe("repomesh.missing-release");
      expect(calls).toEqual([]);
      expect(recorded.appended).toEqual([]);
      expect(state.registry.versions.v1?.status).toBe("approved");
    } finally {
      stop();
    }
  });

  it("refuses a request that names a different release and does not call RepoMesh", async () => {
    const agentId = "deploy-mismatch";
    const calls: string[] = [];
    const { port, stop, recorded, state } = await start({
      agentId,
      verifyRelease: async (repo) => {
        calls.push(repo);
        return { status: "PASS" };
      },
    });
    try {
      seed(state, "approved");
      const { status, json } = await post(port, agentId, deployBody({ repo: OTHER_REPO_HASH, release: "9.9.9" }));
      expect(status).toBe(400);
      expect(json.code).toBe("repomesh.release-mismatch");
      expect(calls).toEqual([]);
      expect(recorded.appended).toEqual([]);
      expect(state.registry.versions.v1?.status).toBe("approved");
    } finally {
      stop();
    }
  });

  it("checks the stored pair when the deploy request omits repo and release", async () => {
    const agentId = "deploy-stored";
    const calls: Array<{ repo: string; release: string }> = [];
    const { port, stop, state } = await start({
      agentId,
      verifyRelease: async (repo, release) => {
        calls.push({ repo, release });
        return { status: "PASS" };
      },
    });
    try {
      seed(state, "approved");
      const { status, json } = await post(port, agentId, {
        from: "approved",
        to: "deployed",
        actorId: "admin-1",
        reason: "Ship",
      });
      expect(status).toBe(200);
      expect(calls).toEqual([{ repo: REPO_HASH, release: "1.2.3" }]);
      expect(json.releaseStatus).toBe("PASS");
      expect(state.registry.versions.v1?.status).toBe("deployed");
    } finally {
      stop();
    }
  });

  it("records a FAIL and leaves the version approved", async () => {
    const agentId = "deploy-fail";
    const { port, stop, recorded, state } = await start({
      agentId,
      verifyRelease: async () => ({ status: "FAIL" }),
    });
    try {
      seed(state, "approved");
      const { status, json } = await post(port, agentId, deployBody());
      expect(status).toBe(409);
      expect(json.code).toBe("repomesh.release-denied");
      expect(json.status).toBe("FAIL");
      expect(json.repo).toBe(REPO_HASH);
      expect(json.release).toBe("1.2.3");
      expect(state.registry.versions.v1?.status).toBe("approved");
      expect(recorded.appended).toHaveLength(1);
      const event = recorded.appended[0]?.events[0];
      expect(recorded.appended[0]?.streamId).toBe("cognate-tenant-1-releases");
      expect(event?.type).toBe("cognate.release.checked");
      expect(event?.metadata?.source).toBe("cognate");
      expect(event?.metadata?.eventId).toBe(json.eventId);
      expect(event?.payload).toEqual({
        modelVersionId: "v1",
        repo: REPO_HASH,
        release: "1.2.3",
        status: "FAIL",
        accepted: false,
      });
      expect(recorded.appended.some((entry) => entry.events.some((item) => item.type === "cognate.model.transitioned"))).toBe(false);
    } finally {
      stop();
    }
  });

  it("refuses UNVERIFIED when failOn is omitted", async () => {
    const agentId = "deploy-unverified";
    const { port, stop, state } = await start({
      agentId,
      verifyRelease: async () => ({ status: "UNVERIFIED" }),
    });
    try {
      seed(state, "approved");
      const { status, json } = await post(port, agentId, deployBody());
      expect(status).toBe(409);
      expect(json.status).toBe("UNVERIFIED");
      expect(state.registry.versions.v1?.status).toBe("approved");
    } finally {
      stop();
    }
  });

  it("blocks a missing local release even when failOn is fail", async () => {
    const agentId = "deploy-missing";
    const localPath = mkdtempSync(join(tmpdir(), "cognate-missing-"));
    const { port, stop, state } = await start({
      agentId,
      releaseFailOn: "fail",
      verifyRelease: (repo, version) => verifyRelease(repo, version, { localPath, failOn: "fail" }),
    });
    try {
      seed(state, "approved");
      const { status, json } = await post(port, agentId, deployBody());
      expect(status).toBe(409);
      expect(json.status).toBe("ERROR");
      expect(state.registry.versions.v1?.status).toBe("approved");
    } finally {
      stop();
      rmSync(localPath, { recursive: true, force: true });
    }
  });

  it("deploys UNVERIFIED when failOn is fail", async () => {
    const agentId = "deploy-relaxed";
    const { port, stop, state } = await start({
      agentId,
      releaseFailOn: "fail",
      verifyRelease: async () => ({ status: "UNVERIFIED" }),
    });
    try {
      seed(state, "approved");
      const { status, json } = await post(port, agentId, deployBody());
      expect(status).toBe(200);
      expect(json.releaseStatus).toBe("UNVERIFIED");
      expect(state.registry.versions.v1?.status).toBe("deployed");
    } finally {
      stop();
    }
  });

  it("deploys a PASS and returns the transition id separately from the check id", async () => {
    const agentId = "deploy-pass";
    const { port, stop, recorded, state } = await start({
      agentId,
      verifyRelease: async () => ({ status: "PASS" }),
    });
    try {
      seed(state, "approved");
      const { status, json } = await post(port, agentId, deployBody());
      expect(status).toBe(200);
      expect(json.to).toBe("deployed");
      expect(json.releaseStatus).toBe("PASS");
      expect(state.registry.versions.v1?.status).toBe("deployed");
      expect(recorded.appended.map((entry) => entry.events[0]?.type)).toEqual([
        "cognate.release.checked",
        "cognate.model.transitioned",
      ]);
      const check = recorded.appended[0]?.events[0];
      const transition = recorded.appended[1]?.events[0];
      expect(check?.payload).toMatchObject({ accepted: true, status: "PASS" });
      expect(check?.payload).not.toHaveProperty("weightsHash");
      expect(json.releaseEventId).toBe(check?.metadata?.eventId);
      expect(json.eventId).toBe(transition?.metadata?.eventId);
      expect(json.eventId).not.toBe(json.releaseEventId);
      expect(transition?.payload).toMatchObject({ from: "approved", to: "deployed" });
    } finally {
      stop();
    }
  });

  it("returns 503 when the checker is absent and does not append", async () => {
    const agentId = "deploy-unwired";
    const { port, stop, recorded, state } = await start({ agentId });
    try {
      seed(state, "approved");
      const { status, json } = await post(port, agentId, deployBody());
      expect(status).toBe(503);
      expect(json.code).toBe("repomesh.not-configured");
      expect(recorded.appended).toEqual([]);
      expect(state.registry.versions.v1?.status).toBe("approved");
    } finally {
      stop();
    }
  });

  it("returns 503 when the checker throws and does not append", async () => {
    const agentId = "deploy-throws";
    const { port, stop, recorded, state } = await start({
      agentId,
      verifyRelease: async () => {
        throw new Error("ledger down");
      },
    });
    try {
      seed(state, "approved");
      const { status, json } = await post(port, agentId, deployBody());
      expect(status).toBe(503);
      expect(json.code).toBe("repomesh.check-failed");
      expect(json.message).toBe("RepoMesh release check failed.");
      expect(String(json.message)).not.toContain("ledger down");
      expect(recorded.appended).toEqual([]);
      expect(state.registry.versions.v1?.status).toBe("approved");
    } finally {
      stop();
    }
  });

  it("does not deploy when the refusal itself fails to append", async () => {
    const agentId = "deploy-append-down";
    const store = {
      append() {
        throw new Error("disk full");
      },
    };
    const { port, stop, state } = await start({
      agentId,
      eventStore: store,
      verifyRelease: async () => ({ status: "FAIL" }),
    });
    try {
      seed(state, "approved");
      const { status, json } = await post(port, agentId, deployBody());
      expect(status).toBe(503);
      expect(json.code).toBe("attestia.append-failed");
      expect(json.message).toBe("Attestia append failed.");
      expect(String(json.message)).not.toContain("disk full");
      expect(state.registry.versions.v1?.status).toBe("approved");
    } finally {
      stop();
    }
  });

  it("keeps the version approved when the transition append fails after a passing check", async () => {
    const agentId = "deploy-transition-down";
    const appended: Appended[] = [];
    const store = {
      append(streamId: string, events: Appended["events"]) {
        if (events[0]?.type === "cognate.model.transitioned") throw new Error("disk full");
        appended.push({ streamId, events });
        return { streamId, fromVersion: 1, toVersion: 1, count: 1 };
      },
    };
    const { port, stop, state } = await start({
      agentId,
      eventStore: store,
      verifyRelease: async () => ({ status: "PASS" }),
    });
    try {
      seed(state, "approved");
      const { status, json } = await post(port, agentId, deployBody());
      expect(status).toBe(503);
      expect(json.code).toBe("attestia.append-failed");
      expect(json.message).toBe("Attestia append failed.");
      expect(String(json.message)).not.toContain("disk full");
      expect(state.registry.versions.v1?.status).toBe("approved");
      expect(appended).toHaveLength(1);
      expect(appended[0]?.events[0]?.payload).toMatchObject({ accepted: true, status: "PASS" });
    } finally {
      stop();
    }
  });

  it("lets another request commit during verification and discards the stale result", async () => {
    const agentId = "deploy-concurrent";
    let started!: () => void;
    let resume!: () => void;
    const checking = new Promise<void>((resolve) => { started = resolve; });
    const blocked = new Promise<void>((resolve) => { resume = resolve; });
    let calls = 0;
    const { port, stop, state, recorded } = await start({
      agentId,
      verifyRelease: async () => {
        if (++calls === 1) {
          started();
          await blocked;
        }
        return { status: "PASS" };
      },
    });
    try {
      seed(state, "approved");
      const first = post(port, agentId, deployBody());
      await checking;
      const second = await post(port, agentId, deployBody({ reason: "Second deployment" }));
      expect(second.status).toBe(200);
      resume();
      const stale = await first;
      expect(stale.status).toBe(409);
      expect(stale.json.code).toBe("repomesh.stale-check");
      expect(recorded.appended).toHaveLength(2);
      expect(state.registry.versions.v1?.status).toBe("deployed");
    } finally {
      resume();
      stop();
    }
  });

  it("does not call RepoMesh for a transition that is not a deploy", async () => {
    const agentId = "deploy-skip";
    const calls: string[] = [];
    const { port, stop, recorded, state } = await start({
      agentId,
      verifyRelease: async () => {
        calls.push("called");
        throw new Error("should not run");
      },
    });
    try {
      seed(state, "registered");
      const { status, json } = await post(port, agentId, {
        from: "registered",
        to: "evaluated",
        actorId: "admin-1",
        reason: "Initial evaluation",
        repo: REPO_HASH,
        release: "1.2.3",
      });
      expect(status).toBe(200);
      expect(json.to).toBe("evaluated");
      expect(json).not.toHaveProperty("releaseEventId");
      expect(json).not.toHaveProperty("releaseStatus");
      expect(calls).toEqual([]);
      expect(recorded.appended.map((entry) => entry.events[0]?.type)).toEqual(["cognate.model.transitioned"]);
    } finally {
      stop();
    }
  });

  it("does not call RepoMesh when the version does not exist", async () => {
    const agentId = "deploy-missing-version";
    const calls: string[] = [];
    const { port, stop, recorded } = await start({
      agentId,
      verifyRelease: async () => {
        calls.push("called");
        return { status: "PASS" };
      },
    });
    try {
      const { status, json } = await post(port, agentId, {
        from: "registered",
        to: "deployed",
        actorId: "admin-1",
        reason: "Skip",
        repo: REPO_HASH,
        release: "1.2.3",
      });
      expect(status).toBe(404);
      expect(json.code).toBe("VERSION_NOT_FOUND");
      expect(calls).toEqual([]);
      expect(recorded.appended).toEqual([]);
    } finally {
      stop();
    }
  });

  it("does not call RepoMesh when the stored status is not approved", async () => {
    const agentId = "deploy-wrong-status";
    const calls: string[] = [];
    const { port, stop, recorded, state } = await start({
      agentId,
      verifyRelease: async () => {
        calls.push("called");
        return { status: "PASS" };
      },
    });
    try {
      seed(state, "registered");
      const { status, json } = await post(port, agentId, deployBody());
      expect(status).toBe(400);
      expect(json.code).toBe("INVALID_TRANSITION_SOURCE");
      expect(calls).toEqual([]);
      expect(recorded.appended).toEqual([]);
      expect(state.registry.versions.v1?.status).toBe("registered");
    } finally {
      stop();
    }
  });
});
