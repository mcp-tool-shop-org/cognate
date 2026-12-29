// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ActorId, Agent, CapabilityGrant, Model, ModelVersion } from "@cognate/types";
import {
  createRegistry as createIdentityRegistry,
  registerAgent,
  type IdentityState,
} from "@cognate/agent-identity";
import { createRegistry as createModelRegistry } from "@cognate/model-registry";
import { createStore as createPromptStore } from "@cognate/prompt-store";
import { createCognateServer, type ServerContext } from "../src/server.js";
import {
  createReplayStore,
  validateTenantRootsList,
  verifySignedRequest,
} from "../src/middleware/signature.js";
import { TEST_ONLY_TENANT_ROOTS, TEST_ONLY_TENANT_ROOTS_PATH } from "./fixtures/test-only-tenant-roots.js";

const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

interface TestKeyPair {
  readonly seedHex: string;
  readonly publicKey: string;
  readonly kid: string;
}

function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

function makeKeyPairFromSeedHex(seedHex: string): TestKeyPair {
  const seed = Buffer.from(seedHex, "hex");
  const privKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  const pubDer = createPublicKey(privKey).export({ format: "der", type: "spki" }) as Buffer;
  const rawPub = pubDer.subarray(ED25519_SPKI_PREFIX.length);
  const publicKey = rawPub.toString("base64url");
  const kid = sha256Hex(rawPub);
  return { seedHex, publicKey, kid };
}

function makeDeterministicKeyPair(label: string): TestKeyPair {
  return makeKeyPairFromSeedHex(sha256Hex(`cognate-test-key:${label}`));
}

function buildCanonicalRequest(params: {
  method: string;
  path: string;
  bodyBytes: Uint8Array;
  timestamp: string;
  nonce: string;
  agentId: string;
  kid: string;
}): string {
  const bodySha256 = sha256Hex(params.bodyBytes);
  return [
    "cognate-request-v1",
    params.method,
    params.path,
    bodySha256,
    params.timestamp,
    params.nonce,
    params.agentId,
    params.kid,
  ].join("\n");
}

function signCanonicalString(canonical: string, seedHex: string): string {
  const seed = Buffer.from(seedHex, "hex");
  const privKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  return sign(null, Buffer.from(canonical, "utf8"), privKey).toString("base64url");
}

function jcsStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => jcsStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${jcsStringify(obj[k])}`).join(",")}}`;
}

function makeSignedRequestInit(params: {
  method: "GET" | "POST";
  path: string;
  agentId: string;
  keyPair: TestKeyPair;
  body?: unknown;
  rawBodyOverride?: string;
  timestamp?: string;
  nonce?: string;
  headerOverrides?: Record<string, string>;
}): { path: string; init: RequestInit; rawBody: string; nonce: string; timestamp: string } {
  const timestamp = params.timestamp ?? new Date().toISOString();
  const nonce = params.nonce ?? randomBytes(16).toString("base64url");
  const rawBody =
    params.rawBodyOverride !== undefined
      ? params.rawBodyOverride
      : params.method === "POST"
        ? jcsStringify(params.body ?? {})
        : "";
  const bodyBytes = Buffer.from(rawBody, "utf8");
  const canonical = buildCanonicalRequest({
    method: params.method,
    path: params.path,
    bodyBytes,
    timestamp,
    nonce,
    agentId: params.agentId,
    kid: params.keyPair.kid,
  });
  const signature = signCanonicalString(canonical, params.keyPair.seedHex);
  const headers: Record<string, string> = {
    "X-Agent-Id": params.agentId,
    "X-Timestamp": timestamp,
    "X-Nonce": nonce,
    "X-Key-Id": params.keyPair.kid,
    "X-Signature": signature,
    ...(params.method === "POST" ? { "Content-Type": "application/json" } : {}),
    ...(params.headerOverrides ?? {}),
  };
  return {
    path: params.path,
    rawBody,
    nonce,
    timestamp,
    init: {
      method: params.method,
      headers,
      ...(params.method === "POST" ? { body: rawBody } : {}),
    },
  };
}

function createFakeEventStore() {
  const events: Array<Record<string, unknown>> = [];
  return {
    events,
    store: {
      append(streamId: string, eventList: ReadonlyArray<Record<string, unknown>>) {
        for (const ev of eventList) {
          events.push({ streamId, ...ev });
        }
        return { streamId, fromVersion: 1, toVersion: eventList.length, count: eventList.length };
      },
      readAll() {
        return [...events];
      },
    },
  };
}

const TENANT = "tenant-a";
const ROOT_ACTOR_ID = `sha256:${sha256Hex(`cognate-tenant-root:${TENANT}`)}`;
const ROOT_KEY = makeKeyPairFromSeedHex(sha256Hex(`cognate-test-root-seed:${TENANT}`));

function makeGovCap(kind: "deploy-model" | "sign" | "inference" | "access-data" | "delegate", idSuffix = kind) {
  return {
    id: `cap-${idSuffix}`,
    kind,
    scope: { kind: "unlimited" as const },
    constraints: [],
    grantedBy: ROOT_ACTOR_ID,
    grantedAt: "2026-10-24T12:00:00Z",
    expiresAt: null,
  };
}

function seedAgentRecord(
  id: string,
  keyPair: TestKeyPair,
  opts?: {
    tenantId?: string;
    owner?: string;
    principal?: "human" | "agent";
    capabilities?: Agent["capabilities"];
    status?: Agent["status"];
    revokedKids?: readonly string[];
  },
): Agent {
  return {
    id,
    tenantId: opts?.tenantId ?? TENANT,
    name: `sha256:${sha256Hex(`agent-name:${id}`)}`,
    owner: opts?.owner ?? `sha256:${sha256Hex(`owner:${id}`)}`,
    walletAddress: null,
    publicKey: keyPair.publicKey,
    capabilities: opts?.capabilities ?? [],
    createdAt: "2026-10-24T12:00:00Z",
    status: opts?.status ?? "active",
    ...(opts?.principal ? { principal: opts.principal } : {}),
    ...(opts?.revokedKids ? { revokedKids: opts.revokedKids } : {}),
  } as Agent;
}

function addAgentToState(state: IdentityState, agent: Agent): IdentityState {
  const res = registerAgent(state, agent);
  if (res.ok) return res.state;
  const agents = new Map(state.agents);
  agents.set(agent.id, agent);
  return { ...state, agents };
}

function makeModelRecord(id: string, owner: string, tenantId = TENANT): Model {
  return {
    id,
    tenantId,
    name: `sha256:${sha256Hex(`model:${id}`)}`,
    description: `Model ${id}`,
    architecture: "transformer",
    createdAt: "2026-10-24T12:00:00Z",
    owner,
    currentVersion: null,
    status: "active",
  };
}

function makeVersionRecord(
  id: string,
  modelId: string,
  opts?: { tenantId?: string; repo?: string },
): ModelVersion {
  return {
    id,
    modelId,
    tenantId: opts?.tenantId ?? TENANT,
    versionNumber: 1,
    weightsHash: "a".repeat(64),
    configHash: "b".repeat(64),
    manifestHash: "c".repeat(64),
    datasetRefs: [],
    createdAt: "2026-10-24T12:00:00Z",
    status: "registered",
    ...(opts?.repo !== undefined ? { repo: opts.repo } : {}),
  };
}

interface StartedServer {
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
  readonly events: Array<Record<string, unknown>>;
}

async function startServer(
  identity: IdentityState,
  extra?: Record<string, unknown>,
): Promise<StartedServer> {
  const { events, store } = createFakeEventStore();
  const { server } = createCognateServer({
    state: {
      registry: createModelRegistry(),
      identity,
      prompts: createPromptStore(),
    },
    port: 0,
    host: "127.0.0.1",
    eventStore: store as ServerContext["eventStore"],
    tenantRoots: TEST_ONLY_TENANT_ROOTS,
    allowTestOnlyRoots: true,
    ...(extra ?? {}),
  } as ServerContext);

  return new Promise<StartedServer>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr !== null ? addr.port : 0;
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        events,
        close: () =>
          new Promise<void>((resClose) => {
            server.close(() => resClose());
          }),
      });
    });
  });
}

describe("PR (a) — Cognate signed requests, replay protection, actor binding, and escalation guards", () => {
  let srv: StartedServer | null = null;

  afterEach(async () => {
    if (srv) {
      await srv.close();
      srv = null;
    }
  });

  it("1. dn §2.4 test vectors (request signature) pass byte for byte and server rejects corrupted vector signature", async () => {
    const vectorSeedHex = "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20";
    const expectedPubKeyB64Url = "ebVWLo_mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ";
    const expectedKid = "65b60673d6ed884bf01c2c222d82ada0740f29ac3355d6a925c81f17f47a27b8";
    const rawBody = '{"from":"evaluated","reason":"all gates passed","to":"approved"}';
    const expectedBodySha256 = "1c4966617940c1a9df0331ea6f9b426b759b4f77c7564bba8f4062ff938d1900";
    const expectedCanonical = [
      "cognate-request-v1",
      "POST",
      "/registry/versions/ver-001",
      expectedBodySha256,
      "2026-10-24T18:00:00Z",
      "AAECAwQFBgcICQoLDA0ODw",
      "agent-deployer-1",
      expectedKid,
    ].join("\n");
    const expectedSignature =
      "GZ1r8yW9bil-8Ta5qjcAxkA0pNSsHezFdyDIxElvYl6yoC2YL6G0CxM-DGIvaQ8q8ujydw2gPBZvzKdMV_38DA";

    const kp = makeKeyPairFromSeedHex(vectorSeedHex);
    expect(kp.publicKey).toBe(expectedPubKeyB64Url);
    expect(kp.kid).toBe(expectedKid);
    expect(sha256Hex(Buffer.from(rawBody, "utf8"))).toBe(expectedBodySha256);

    const builtCanonical = buildCanonicalRequest({
      method: "POST",
      path: "/registry/versions/ver-001",
      bodyBytes: Buffer.from(rawBody, "utf8"),
      timestamp: "2026-10-24T18:00:00Z",
      nonce: "AAECAwQFBgcICQoLDA0ODw",
      agentId: "agent-deployer-1",
      kid: expectedKid,
    });
    expect(builtCanonical).toBe(expectedCanonical);
    expect(signCanonicalString(builtCanonical, vectorSeedHex)).toBe(expectedSignature);

    // Server must reject a request with a corrupted signature (401 auth.unauthenticated)
    let identity = createIdentityRegistry();
    identity = addAgentToState(identity, seedAgentRecord("agent-deployer-1", kp));
    srv = await startServer(identity);

    const badSig =
      "AZ1r8yW9bil-8Ta5qjcAxkA0pNSsHezFdyDIxElvYl6yoC2YL6G0CxM-DGIvaQ8q8ujydw2gPBZvzKdMV_38DA";
    const badReq = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "agent-deployer-1",
      keyPair: kp,
      body: { model: makeModelRecord("m-vec", "agent-deployer-1") },
      headerOverrides: { "X-Signature": badSig },
    });
    const res = await fetch(`${srv.baseUrl}${badReq.path}`, badReq.init);
    expect(res.status).toBe(401);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("auth.unauthenticated");
  });

  it("2. dj §3 forgery: a transition with a body actorId other than the signer gets 403 and nothing is appended", async () => {
    const submitterKey = makeDeterministicKeyPair("submitter");
    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("agent-submitter", submitterKey, {
        capabilities: [makeGovCap("deploy-model", "sub-dep"), makeGovCap("sign", "sub-sign")],
      }),
    );
    srv = await startServer(identity);

    // Register model and version as agent-submitter
    const modelReq = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "agent-submitter",
      keyPair: submitterKey,
      body: { model: makeModelRecord("model-1", "agent-submitter") },
    });
    expect((await fetch(`${srv.baseUrl}${modelReq.path}`, modelReq.init)).status).toBe(200);

    const verReq = makeSignedRequestInit({
      method: "POST",
      path: "/registry/versions/ver-1",
      agentId: "agent-submitter",
      keyPair: submitterKey,
      body: { version: makeVersionRecord("ver-1", "model-1") },
    });
    expect((await fetch(`${srv.baseUrl}${verReq.path}`, verReq.init)).status).toBe(200);

    const eventsBeforeTransition = srv.events.length;

    // Attempt dj §3 forgery: signed by agent-submitter, but body actorId claims "approver-alice"
    const forgedTransition = makeSignedRequestInit({
      method: "POST",
      path: "/registry/versions/ver-1",
      agentId: "agent-submitter",
      keyPair: submitterKey,
      body: {
        from: "registered",
        to: "evaluated",
        actorId: "approver-alice",
        reason: "forged actor id",
      },
    });
    const res = await fetch(`${srv.baseUrl}${forgedTransition.path}`, forgedTransition.init);
    expect(res.status).toBe(403);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("auth.actor-mismatch");
    expect(srv.events.length).toBe(eventsBeforeTransition);
  });

  it("3. each signed field altered alone (method, path, body, timestamp, nonce, agent id, kid), replay, stale timestamp, unknown key, and revoked key gets byte-identical 401", async () => {
    const agent1Key = makeDeterministicKeyPair("agent-1");
    const agent2Key = makeDeterministicKeyPair("agent-2");
    const revokedKey = makeDeterministicKeyPair("agent-revoked");
    const rotatedOldKey = makeDeterministicKeyPair("agent-rotated-old");
    const rotatedNewKey = makeDeterministicKeyPair("agent-rotated-new");

    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("agent-1", agent1Key, {
        capabilities: [makeGovCap("deploy-model", "a1-dep")],
      }),
    );
    identity = addAgentToState(identity, seedAgentRecord("agent-2", agent2Key));
    identity = addAgentToState(
      identity,
      seedAgentRecord("agent-revoked", revokedKey, { status: "revoked" }),
    );
    identity = addAgentToState(
      identity,
      seedAgentRecord("agent-rotated", rotatedNewKey, { revokedKids: [rotatedOldKey.kid] }),
    );

    srv = await startServer(identity);

    const validModelPayload = { model: makeModelRecord("model-auth", "agent-1") };

    // (a) Altered method: signed GET /registry/models, sent as POST /registry/models
    const methodTampered = makeSignedRequestInit({
      method: "GET",
      path: "/registry/models",
      agentId: "agent-1",
      keyPair: agent1Key,
    });
    const resMethod = await fetch(`${srv.baseUrl}/registry/models`, {
      method: "POST",
      headers: { ...methodTampered.init.headers, "Content-Type": "application/json" },
      body: jcsStringify({ model: makeModelRecord("model-auth-a", "agent-1") }),
    });

    // (b) Altered path: signed /registry/models, sent to /policy/evaluate
    const pathTampered = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "agent-1",
      keyPair: agent1Key,
      body: { model: makeModelRecord("model-auth-b", "agent-1") },
    });
    const resPath = await fetch(`${srv.baseUrl}/policy/evaluate`, pathTampered.init);

    // (c) Altered body: signed validModelPayload, sent modified JSON
    const bodyTampered = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "agent-1",
      keyPair: agent1Key,
      body: { model: makeModelRecord("model-auth-c", "agent-1") },
    });
    const resBody = await fetch(`${srv.baseUrl}/registry/models`, {
      ...bodyTampered.init,
      body: jcsStringify({ model: { ...makeModelRecord("model-auth-c", "agent-1"), description: "Tampered" } }),
    });

    // (d) Altered timestamp
    const otherTs = new Date(Date.now() - 5000).toISOString();
    const tsTampered = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "agent-1",
      keyPair: agent1Key,
      body: { model: makeModelRecord("model-auth-d", "agent-1") },
      headerOverrides: { "X-Timestamp": otherTs },
    });
    const resTimestamp = await fetch(`${srv.baseUrl}/registry/models`, tsTampered.init);

    // (e) Altered nonce
    const nonceTampered = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "agent-1",
      keyPair: agent1Key,
      body: { model: makeModelRecord("model-auth-e", "agent-1") },
      headerOverrides: { "X-Nonce": randomBytes(16).toString("base64url") },
    });
    const resNonce = await fetch(`${srv.baseUrl}/registry/models`, nonceTampered.init);

    // (f) Altered agent id
    const agentIdTampered = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "agent-1",
      keyPair: agent1Key,
      body: { model: makeModelRecord("model-auth-f", "agent-2") },
      headerOverrides: { "X-Agent-Id": "agent-2" },
    });
    const resAgentId = await fetch(`${srv.baseUrl}/registry/models`, agentIdTampered.init);

    // (g) Altered kid
    const kidTampered = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "agent-1",
      keyPair: agent1Key,
      body: { model: makeModelRecord("model-auth-g", "agent-1") },
      headerOverrides: { "X-Key-Id": agent2Key.kid },
    });
    const resKid = await fetch(`${srv.baseUrl}/registry/models`, kidTampered.init);

    // (h) Replay: first request succeeds (200), second identical request is rejected (401)
    const validReq = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "agent-1",
      keyPair: agent1Key,
      body: validModelPayload,
    });
    const firstRes = await fetch(`${srv.baseUrl}/registry/models`, validReq.init);
    expect(firstRes.status).toBe(200);
    const resReplay = await fetch(`${srv.baseUrl}/registry/models`, validReq.init);

    // (i) Stale timestamp (outside ±300 s)
    const staleTs = new Date(Date.now() - 360_000).toISOString();
    const staleReq = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "agent-1",
      keyPair: agent1Key,
      body: { model: makeModelRecord("model-stale", "agent-1") },
      timestamp: staleTs,
    });
    const resStale = await fetch(`${srv.baseUrl}/registry/models`, staleReq.init);

    // (j) Unknown key
    const unknownKey = makeDeterministicKeyPair("unknown-key");
    const unknownKeyReq = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "agent-1",
      keyPair: unknownKey,
      body: { model: makeModelRecord("model-unk", "agent-1") },
    });
    const resUnknownKey = await fetch(`${srv.baseUrl}/registry/models`, unknownKeyReq.init);

    // (k) Revoked / rotated-out key
    const revokedAgentReq = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "agent-revoked",
      keyPair: revokedKey,
      body: { model: makeModelRecord("model-rev", "agent-revoked") },
    });
    const resRevokedAgent = await fetch(`${srv.baseUrl}/registry/models`, revokedAgentReq.init);

    const rotatedOutKeyReq = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "agent-rotated",
      keyPair: rotatedOldKey,
      body: { model: makeModelRecord("model-rot", "agent-rotated") },
    });
    const resRotatedKey = await fetch(`${srv.baseUrl}/registry/models`, rotatedOutKeyReq.init);

    const all401Responses = [
      resMethod,
      resPath,
      resBody,
      resTimestamp,
      resNonce,
      resAgentId,
      resKid,
      resReplay,
      resStale,
      resUnknownKey,
      resRevokedAgent,
      resRotatedKey,
    ];

    const rawBodies: string[] = [];
    for (const r of all401Responses) {
      expect(r.status).toBe(401);
      rawBodies.push(await r.text());
    }

    const parsed = JSON.parse(rawBodies[0]!) as { code?: string };
    expect(parsed.code).toBe("auth.unauthenticated");
    for (const text of rawBodies) {
      expect(text).toBe(rawBodies[0]);
    }
  });

  it("4. a non-canonical body gets 400 auth.body-not-canonical", async () => {
    const agentKey = makeDeterministicKeyPair("agent-1");
    let identity = createIdentityRegistry();
    identity = addAgentToState(identity, seedAgentRecord("agent-1", agentKey));
    srv = await startServer(identity);

    // Non-JCS-canonical JSON (pretty-printed with whitespace and unsorted keys)
    const nonCanonicalRaw = JSON.stringify(
      { model: makeModelRecord("m-non-canon", "agent-1") },
      null,
      2,
    );

    const req = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "agent-1",
      keyPair: agentKey,
      rawBodyOverride: nonCanonicalRaw,
    });
    const res = await fetch(`${srv.baseUrl}${req.path}`, req.init);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("auth.body-not-canonical");
  });

  it("5a. root key bootstrap works for the first delegate only", async () => {
    const humanDelegateKey = makeDeterministicKeyPair("human-delegate");
    const secondBootKey = makeDeterministicKeyPair("second-boot");

    srv = await startServer(createIdentityRegistry());

    // First delegate agent bootstrapped by tenant root key succeeds (200)
    const bootReq1 = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents",
      agentId: ROOT_ACTOR_ID,
      keyPair: ROOT_KEY,
      body: {
        agent: seedAgentRecord("human-delegate-1", humanDelegateKey, {
          owner: ROOT_ACTOR_ID,
          principal: "human",
          capabilities: [
            {
              kind: "delegate",
              scope: "*",
              grantedBy: ROOT_ACTOR_ID,
              grantedAt: "2026-10-24T12:00:00Z",
              expiresAt: null,
            },
          ],
        }),
      },
    });
    const bootRes1 = await fetch(`${srv.baseUrl}${bootReq1.path}`, bootReq1.init);
    expect(bootRes1.status).toBe(201);

    // Second root bootstrap delegate in the same tenant is refused (403)
    const bootReq2 = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents",
      agentId: ROOT_ACTOR_ID,
      keyPair: ROOT_KEY,
      body: {
        agent: seedAgentRecord("human-delegate-2", secondBootKey, {
          owner: ROOT_ACTOR_ID,
          principal: "human",
          capabilities: [
            {
              kind: "delegate",
              scope: "*",
              grantedBy: ROOT_ACTOR_ID,
              grantedAt: "2026-10-24T12:00:00Z",
              expiresAt: null,
            },
          ],
        }),
      },
    });
    const bootRes2 = await fetch(`${srv.baseUrl}${bootReq2.path}`, bootReq2.init);
    expect(bootRes2.status).toBe(403);
  });

  it("5b. ruling 5 guard: grant approval requires delegate capability and refuses self-approval", async () => {
    const humanDelegateKey = makeDeterministicKeyPair("human-del-5b");
    const agentDelegateKey = makeDeterministicKeyPair("agent-del-5b");
    const plainAgentKey = makeDeterministicKeyPair("plain-5b");

    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("human-del-5b", humanDelegateKey, {
        principal: "human",
        capabilities: [
          {
            kind: "delegate",
            scope: "*",
            grantedBy: ROOT_ACTOR_ID,
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
        ],
      }),
    );
    identity = addAgentToState(
      identity,
      seedAgentRecord("agent-del-5b", agentDelegateKey, {
        principal: "agent",
        capabilities: [
          {
            kind: "delegate",
            scope: "*",
            grantedBy: "human-del-5b",
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
        ],
      }),
    );
    identity = addAgentToState(identity, seedAgentRecord("plain-5b", plainAgentKey));
    srv = await startServer(identity);

    const grantReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants",
      agentId: "human-del-5b",
      keyPair: humanDelegateKey,
      body: {
        grant: {
          id: "grant-5b",
          agentId: "agent-del-5b",
          tenantId: TENANT,
          capability: {
            kind: "approve",
            scope: "*",
            grantedBy: "human-del-5b",
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
          requestedBy: "human-del-5b",
          approvedBy: null,
          status: "pending",
          requestedAt: "2026-10-24T12:00:00Z",
          approvedAt: null,
        } satisfies CapabilityGrant,
      },
    });
    expect((await fetch(`${srv.baseUrl}${grantReq.path}`, grantReq.init)).status).toBe(200);

    // Without delegate capability -> 403
    const noCapApproveReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants/grant-5b/approve",
      agentId: "plain-5b",
      keyPair: plainAgentKey,
      body: { approverId: "plain-5b", timestamp: "2026-10-24T12:05:00Z" },
    });
    expect((await fetch(`${srv.baseUrl}${noCapApproveReq.path}`, noCapApproveReq.init)).status).toBe(403);

    // Self-approval (even when holding delegate) -> 403
    const selfApproveReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants/grant-5b/approve",
      agentId: "agent-del-5b",
      keyPair: agentDelegateKey,
      body: { approverId: "agent-del-5b", timestamp: "2026-10-24T12:05:00Z" },
    });
    expect((await fetch(`${srv.baseUrl}${selfApproveReq.path}`, selfApproveReq.init)).status).toBe(403);
  });

  it("5c. ruling 5 guard: an agent principal cannot register a human principal", async () => {
    const agentDelegateKey = makeDeterministicKeyPair("agent-del-5c");
    const humanTargetKey = makeDeterministicKeyPair("human-target-5c");

    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("agent-del-5c", agentDelegateKey, {
        principal: "agent",
        capabilities: [
          {
            kind: "delegate",
            scope: "*",
            grantedBy: ROOT_ACTOR_ID,
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
        ],
      }),
    );
    srv = await startServer(identity);

    const agentRegHumanReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents",
      agentId: "agent-del-5c",
      keyPair: agentDelegateKey,
      body: {
        agent: seedAgentRecord("human-by-agent", humanTargetKey, {
          owner: "agent-del-5c",
          principal: "human",
        }),
      },
    });
    const res = await fetch(`${srv.baseUrl}${agentRegHumanReq.path}`, agentRegHumanReq.init);
    expect(res.status).toBe(403);
  });

  it("5d. ruling 5 guard: an agent principal cannot grant the delegate capability", async () => {
    const agentDelegateKey = makeDeterministicKeyPair("agent-del-5d");
    const plainAgentKey = makeDeterministicKeyPair("plain-5d");

    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("agent-del-5d", agentDelegateKey, {
        principal: "agent",
        capabilities: [
          {
            kind: "delegate",
            scope: "*",
            grantedBy: ROOT_ACTOR_ID,
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
        ],
      }),
    );
    identity = addAgentToState(identity, seedAgentRecord("plain-5d", plainAgentKey));
    srv = await startServer(identity);

    const agentGrantDelReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants",
      agentId: "agent-del-5d",
      keyPair: agentDelegateKey,
      body: {
        grant: {
          id: "grant-del-by-agent",
          agentId: "plain-5d",
          tenantId: TENANT,
          capability: {
            kind: "delegate",
            scope: "*",
            grantedBy: "agent-del-5d",
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
          requestedBy: "agent-del-5d",
          approvedBy: null,
          status: "pending",
          requestedAt: "2026-10-24T12:00:00Z",
          approvedAt: null,
        } satisfies CapabilityGrant,
      },
    });
    const res = await fetch(`${srv.baseUrl}${agentGrantDelReq.path}`, agentGrantDelReq.init);
    expect(res.status).toBe(403);
  });

  it("5e. ruling 5 guard: an owner cannot rotate a human principal's key, and rotated-out keys are refused", async () => {
    const ownerKey = makeDeterministicKeyPair("human-owner-5e");
    const humanTargetKey = makeDeterministicKeyPair("human-target-5e");
    const rotatedKey = makeDeterministicKeyPair("rotated-key-5e");

    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("human-owner-5e", ownerKey, {
        principal: "human",
        capabilities: [
          {
            kind: "delegate",
            scope: "*",
            grantedBy: ROOT_ACTOR_ID,
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
        ],
      }),
    );
    identity = addAgentToState(
      identity,
      seedAgentRecord("human-target-5e", humanTargetKey, {
        owner: "human-owner-5e",
        principal: "human",
      }),
    );
    srv = await startServer(identity);

    // Owner cannot rotate human-target-5e's key -> 403
    const ownerRotateHumanReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents/human-target-5e/key",
      agentId: "human-owner-5e",
      keyPair: ownerKey,
      body: { publicKey: rotatedKey.publicKey },
    });
    const ownerRotateHumanRes = await fetch(
      `${srv.baseUrl}${ownerRotateHumanReq.path}`,
      ownerRotateHumanReq.init,
    );
    expect(ownerRotateHumanRes.status).toBe(403);

    // Human target's own current key CAN rotate its key -> 200
    const selfRotateHumanReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents/human-target-5e/key",
      agentId: "human-target-5e",
      keyPair: humanTargetKey,
      body: { publicKey: rotatedKey.publicKey },
    });
    expect((await fetch(`${srv.baseUrl}${selfRotateHumanReq.path}`, selfRotateHumanReq.init)).status).toBe(200);

    // Old key is now rotated out -> 401
    const oldKeyReq = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "human-target-5e",
      keyPair: humanTargetKey,
      body: { model: makeModelRecord("m-old-key", "human-target-5e") },
    });
    expect((await fetch(`${srv.baseUrl}${oldKeyReq.path}`, oldKeyReq.init)).status).toBe(401);
  });

  it("6. log mode: startup is refused without a sunset or >14 days out; unsigned requests are refused after sunset; /identity/* stays signed in log mode", async () => {
    const agentKey = makeDeterministicKeyPair("agent-log");
    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("agent-log", agentKey, {
        capabilities: [makeGovCap("deploy-model", "log-dep")],
      }),
    );
    const { store } = createFakeEventStore();

    // (a) Startup refused without signedRequestsLogUntil
    expect(() =>
      createCognateServer({
        state: {
          registry: createModelRegistry(),
          identity,
          prompts: createPromptStore(),
        },
        port: 0,
        host: "127.0.0.1",
        eventStore: store as ServerContext["eventStore"],
        signedRequests: "log",
      } as ServerContext),
    ).toThrow();

    // (b) Startup refused when signedRequestsLogUntil > 14 days away
    const fifteenDaysOut = new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString();
    expect(() =>
      createCognateServer({
        state: {
          registry: createModelRegistry(),
          identity,
          prompts: createPromptStore(),
        },
        port: 0,
        host: "127.0.0.1",
        eventStore: store as ServerContext["eventStore"],
        signedRequests: "log",
        signedRequestsLogUntil: fifteenDaysOut,
      } as ServerContext),
    ).toThrow();

    // (c) Deterministic clock control (no wall-clock sleep): /identity/* still requires signature
    // before sunset, unsigned non-identity route succeeds before sunset, and fails with 401 after sunset.
    let fakeNowMs = Date.parse("2026-10-24T12:00:00.000Z");
    const deterministicSunset = new Date(fakeNowMs + 60_000).toISOString();
    srv = await startServer(identity, {
      signedRequests: "log",
      signedRequestsLogUntil: deterministicSunset,
      nowFn: () => fakeNowMs,
    });

    // /identity/* refuses unsigned request even before sunset
    const unsignedIdentityRes = await fetch(`${srv.baseUrl}/identity/agents`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Agent-Id": "agent-log",
        "X-Timestamp": new Date(fakeNowMs).toISOString(),
      },
      body: JSON.stringify({ agent: seedAgentRecord("unsigned-agent", makeDeterministicKeyPair("u")) }),
    });
    expect(unsignedIdentityRes.status).toBe(401);

    // Non-identity route succeeds unsigned before sunset
    const unsignedBeforeSunsetRes = await fetch(`${srv.baseUrl}/registry/models`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Agent-Id": "agent-log",
        "X-Timestamp": new Date(fakeNowMs).toISOString(),
      },
      body: JSON.stringify({ model: makeModelRecord("m-before-sunset", "agent-log") }),
    });
    expect(unsignedBeforeSunsetRes.status).toBe(200);

    // Advance deterministic server clock past sunset (zero wall-clock wait)
    fakeNowMs += 61_000;

    const unsignedAfterSunsetRes = await fetch(`${srv.baseUrl}/registry/models`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Agent-Id": "agent-log",
        "X-Timestamp": new Date(fakeNowMs).toISOString(),
      },
      body: JSON.stringify({ model: makeModelRecord("m-after-sunset", "agent-log") }),
    });
    expect(unsignedAfterSunsetRes.status).toBe(401);
  });

  it("7. hashed-identifier checks refuse plaintext values while allowing the owner property key", async () => {
    const delegateKey = makeDeterministicKeyPair("del-hash");
    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("del-hash", delegateKey, {
        principal: "human",
        capabilities: [
          {
            kind: "delegate",
            scope: "*",
            grantedBy: ROOT_ACTOR_ID,
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
          makeGovCap("deploy-model", "hash-dep"),
        ],
      }),
    );
    srv = await startServer(identity);

    // Valid Model with `owner` property key and non-account identifier value succeeds
    const validModelReq = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "del-hash",
      keyPair: delegateKey,
      body: { model: makeModelRecord("model-hash-ok", "del-hash") },
    });
    expect((await fetch(`${srv.baseUrl}${validModelReq.path}`, validModelReq.init)).status).toBe(200);

    // Plaintext version.repo ("acme/weights") is refused with 400 PLAINTEXT_ACCOUNT_IDENTIFIER
    const badRepoVerReq = makeSignedRequestInit({
      method: "POST",
      path: "/registry/versions/ver-bad-repo",
      agentId: "del-hash",
      keyPair: delegateKey,
      body: { version: makeVersionRecord("ver-bad-repo", "model-hash-ok", { repo: "acme/weights" }) },
    });
    const badRepoRes = await fetch(`${srv.baseUrl}${badRepoVerReq.path}`, badRepoVerReq.init);
    expect(badRepoRes.status).toBe(400);
    const badRepoBody = (await badRepoRes.json()) as { code?: string };
    expect(badRepoBody.code).toBe("PLAINTEXT_ACCOUNT_IDENTIFIER");

    // Plaintext agent.name ("acme/secret-agent") is refused with 400 PLAINTEXT_ACCOUNT_IDENTIFIER
    const badAgentNameReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents",
      agentId: "del-hash",
      keyPair: delegateKey,
      body: {
        agent: {
          ...seedAgentRecord("agent-bad-name", makeDeterministicKeyPair("bad-name"), {
            owner: "del-hash",
          }),
          name: "acme/secret-agent",
        },
      },
    });
    const badAgentRes = await fetch(`${srv.baseUrl}${badAgentNameReq.path}`, badAgentNameReq.init);
    expect(badAgentRes.status).toBe(400);
    const badAgentBody = (await badAgentRes.json()) as { code?: string };
    expect(badAgentBody.code).toBe("PLAINTEXT_ACCOUNT_IDENTIFIER");
  });

  it("8. GET /health returns serverTime and the client signing helper corrects clock offset and retries once on 401", async () => {
    const agentKey = makeDeterministicKeyPair("agent-health");
    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("agent-health", agentKey, {
        capabilities: [makeGovCap("deploy-model", "health-dep")],
      }),
    );
    srv = await startServer(identity);

    const healthRes = await fetch(`${srv.baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as { status: string; serverTime?: string };
    expect(typeof healthBody.serverTime).toBe("string");
    expect(Number.isNaN(Date.parse(healthBody.serverTime!))).toBe(false);

    // Client helper starts with a skewed local clock (-10 minutes, outside ±300 s window).
    // First attempt gets 401 auth.unauthenticated, helper reads /health serverTime, corrects offset, and retries once to succeed!
    const { createSignedClient } = await import("../src/client.js");
    const skewedClient = createSignedClient({
      baseUrl: srv.baseUrl,
      agentId: "agent-health",
      seedHex: agentKey.seedHex,
      nowFn: () => Date.now() - 600_000,
    });
    const res = await skewedClient.request("/registry/models", {
      method: "POST",
      body: { model: makeModelRecord("m-clock-skew", "agent-health") },
    });
    expect(res.status).toBe(200);
    expect(Math.abs(skewedClient.getClockOffsetMs() - 600_000)).toBeLessThan(5_000);
  });

  it("9. actor binding across evaluations, grants, agents, prompts, outputs, models, and policy/evaluate", async () => {
    const signerKey = makeDeterministicKeyPair("signer-9");
    const targetKey = makeDeterministicKeyPair("target-9");
    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("signer-9", signerKey, {
        principal: "human",
        capabilities: [
          {
            kind: "delegate",
            scope: "*",
            grantedBy: ROOT_ACTOR_ID,
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
          makeGovCap("deploy-model", "s9-dep"),
          makeGovCap("sign", "s9-sign"),
          makeGovCap("inference", "s9-inf"),
        ],
      }),
    );
    identity = addAgentToState(identity, seedAgentRecord("target-9", targetKey, { owner: "signer-9" }));
    srv = await startServer(identity);

    // Model owner mismatch -> 403
    const badModelOwner = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { model: makeModelRecord("m-9", "forged-owner") },
    });
    expect((await fetch(`${srv.baseUrl}${badModelOwner.path}`, badModelOwner.init)).status).toBe(403);

    // Seed model and version
    const okModel = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { model: makeModelRecord("m-9", "signer-9") },
    });
    expect((await fetch(`${srv.baseUrl}${okModel.path}`, okModel.init)).status).toBe(200);
    const okVer = makeSignedRequestInit({
      method: "POST",
      path: "/registry/versions/v-9",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { version: makeVersionRecord("v-9", "m-9") },
    });
    expect((await fetch(`${srv.baseUrl}${okVer.path}`, okVer.init)).status).toBe(200);

    // Evaluation evaluator mismatch -> 403
    const badEval = makeSignedRequestInit({
      method: "POST",
      path: "/registry/versions/v-9/evaluations",
      agentId: "signer-9",
      keyPair: signerKey,
      body: {
        evaluation: {
          id: "eval-9",
          tenantId: TENANT,
          modelVersionId: "v-9",
          evaluator: "forged-evaluator",
          evaluatedAt: "2026-10-24T12:00:00Z",
          metrics: [{ name: "acc", value: 1, threshold: 0.9, operator: "gte", passed: true }],
          overall: "pass",
          notes: "ok",
        },
      },
    });
    expect((await fetch(`${srv.baseUrl}${badEval.path}`, badEval.init)).status).toBe(403);

    // Agent owner mismatch -> 403, invalid publicKey -> 400
    const badAgentOwner = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { agent: seedAgentRecord("ag-bad-owner", makeDeterministicKeyPair("ag-bo"), { owner: "forged" }) },
    });
    expect((await fetch(`${srv.baseUrl}${badAgentOwner.path}`, badAgentOwner.init)).status).toBe(403);

    const badAgentPub = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { agent: { ...seedAgentRecord("ag-bad-pub", makeDeterministicKeyPair("ag-bp"), { owner: "signer-9" }), publicKey: null } },
    });
    expect((await fetch(`${srv.baseUrl}${badAgentPub.path}`, badAgentPub.init)).status).toBe(400);

    // Grant requestedBy mismatch -> 403, capability.grantedBy mismatch -> 403, pre-approved status -> 400
    const baseGrant = {
      id: "g-9",
      agentId: "target-9",
      tenantId: TENANT,
      capability: {
        kind: "inference",
        scope: { kind: "unlimited" },
        constraints: [],
        grantedBy: "signer-9",
        grantedAt: "2026-10-24T12:00:00Z",
        expiresAt: null,
      },
      requestedBy: "signer-9",
      approvedBy: null,
      status: "pending",
      requestedAt: "2026-10-24T12:00:00Z",
      approvedAt: null,
    };
    const badGrantReqBy = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { grant: { ...baseGrant, requestedBy: "forged" } },
    });
    expect((await fetch(`${srv.baseUrl}${badGrantReqBy.path}`, badGrantReqBy.init)).status).toBe(403);

    const badGrantGrantedBy = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { grant: { ...baseGrant, capability: { ...baseGrant.capability, grantedBy: "forged" } } },
    });
    expect((await fetch(`${srv.baseUrl}${badGrantGrantedBy.path}`, badGrantGrantedBy.init)).status).toBe(403);

    const badGrantStatus = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { grant: { ...baseGrant, status: "approved", approvedBy: "signer-9" } },
    });
    expect((await fetch(`${srv.baseUrl}${badGrantStatus.path}`, badGrantStatus.init)).status).toBe(400);

    // Valid grant + approverId mismatch on approve -> 403
    const okGrant = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { grant: baseGrant },
    });
    expect((await fetch(`${srv.baseUrl}${okGrant.path}`, okGrant.init)).status).toBe(200);

    const badApproveActor = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants/g-9/approve",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { approverId: "forged", timestamp: "2026-10-24T12:05:00Z" },
    });
    expect((await fetch(`${srv.baseUrl}${badApproveActor.path}`, badApproveActor.init)).status).toBe(403);

    // Prompt agentId mismatch -> 403; valid prompt & output record actorId in event metadata
    const basePrompt = {
      id: "p-9",
      tenantId: TENANT,
      sessionId: "s-9",
      modelVersionId: "v-9",
      policyVersion: 1,
      agentId: null,
      plaintextHash: "h1",
      ciphertext: "c1",
      metadata: { tokensIn: 5, systemPromptHash: null, temperature: 0, topP: null, tags: [] },
      submittedAt: "2026-10-24T12:00:00Z",
    };
    const badPromptActor = makeSignedRequestInit({
      method: "POST",
      path: "/prompts",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { prompt: { ...basePrompt, agentId: "forged-agent" } },
    });
    expect((await fetch(`${srv.baseUrl}${badPromptActor.path}`, badPromptActor.init)).status).toBe(403);

    const okPrompt = makeSignedRequestInit({
      method: "POST",
      path: "/prompts",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { prompt: basePrompt },
    });
    expect((await fetch(`${srv.baseUrl}${okPrompt.path}`, okPrompt.init)).status).toBe(201);

    const okOutput = makeSignedRequestInit({
      method: "POST",
      path: "/prompts/p-9/outputs",
      agentId: "signer-9",
      keyPair: signerKey,
      body: {
        output: {
          id: "o-9",
          tenantId: TENANT,
          promptId: "p-9",
          modelVersionId: "v-9",
          plaintextHash: "h2",
          ciphertext: "c2",
          metadata: { tokensOut: 10, latencyMs: 50, finishReason: "stop", confidence: null },
          generatedAt: "2026-10-24T12:01:00Z",
        },
      },
    });
    expect((await fetch(`${srv.baseUrl}${okOutput.path}`, okOutput.init)).status).toBe(201);

    // Policy evaluate: actorId mismatch -> 403, agentId mismatch -> 403, forged capabilities -> 403, valid agentId -> 200
    const basePolicy = {
      id: "pol-9",
      tenantId: TENANT,
      name: "Policy 9",
      version: 1,
      rules: [],
      createdAt: "2026-10-24T12:00:00Z",
      approvedBy: "signer-9",
      status: "active",
    };
    const baseCtx = {
      tenantId: TENANT,
      actorId: "signer-9",
      modelVersionId: "v-9",
      agentId: null,
      timestamp: "2026-10-24T12:00:00Z",
      promptText: "hello",
      outputText: null,
      metadata: { tokensIn: 1, tokensOut: null, latencyMs: null, confidence: null, finishReason: null, tags: [] },
      agentCapabilities: [],
      counters: { callsInWindow: 1, windowSeconds: 60, spendInWindow: 0, spendCurrency: "USD" },
    };

    const badPolActor = makeSignedRequestInit({
      method: "POST",
      path: "/policy/evaluate",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { policy: basePolicy, context: { ...baseCtx, actorId: "forged" } },
    });
    expect((await fetch(`${srv.baseUrl}${badPolActor.path}`, badPolActor.init)).status).toBe(403);

    const badPolAgent = makeSignedRequestInit({
      method: "POST",
      path: "/policy/evaluate",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { policy: basePolicy, context: { ...baseCtx, agentId: "target-9" } },
    });
    expect((await fetch(`${srv.baseUrl}${badPolAgent.path}`, badPolAgent.init)).status).toBe(403);

    const badPolCapsWhenNullAgent = makeSignedRequestInit({
      method: "POST",
      path: "/policy/evaluate",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { policy: basePolicy, context: { ...baseCtx, agentCapabilities: [{ kind: "spend" }] } },
    });
    expect((await fetch(`${srv.baseUrl}${badPolCapsWhenNullAgent.path}`, badPolCapsWhenNullAgent.init)).status).toBe(403);

    const badPolCapsWhenMatchedAgent = makeSignedRequestInit({
      method: "POST",
      path: "/policy/evaluate",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { policy: basePolicy, context: { ...baseCtx, agentId: "signer-9", agentCapabilities: [{ kind: "spend" }] } },
    });
    expect((await fetch(`${srv.baseUrl}${badPolCapsWhenMatchedAgent.path}`, badPolCapsWhenMatchedAgent.init)).status).toBe(403);

    const okPolWithAgent = makeSignedRequestInit({
      method: "POST",
      path: "/policy/evaluate",
      agentId: "signer-9",
      keyPair: signerKey,
      body: { policy: basePolicy, context: { ...baseCtx, agentId: "signer-9" } },
    });
    expect((await fetch(`${srv.baseUrl}${okPolWithAgent.path}`, okPolWithAgent.init)).status).toBe(200);
  });

  it("10. key rotation, revocation, log-mode unsigned event marking, and config helpers", async () => {
    const ownerKey = makeDeterministicKeyPair("owner-10");
    const agentKey = makeDeterministicKeyPair("agent-10");
    const newAgentKey = makeDeterministicKeyPair("agent-10-new");
    const bystanderKey = makeDeterministicKeyPair("bystander-10");

    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("owner-10", ownerKey, {
        principal: "human",
        capabilities: [
          {
            kind: "delegate",
            scope: "*",
            grantedBy: ROOT_ACTOR_ID,
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
          makeGovCap("deploy-model", "o10-dep"),
          makeGovCap("sign", "o10-sign"),
        ],
      }),
    );
    identity = addAgentToState(
      identity,
      seedAgentRecord("agent-10", agentKey, { owner: "owner-10", principal: "agent" }),
    );
    identity = addAgentToState(
      identity,
      seedAgentRecord("bystander-10", bystanderKey, { owner: "bystander-10", principal: "agent" }),
    );

    const authLogs: unknown[] = [];
    const sunset = new Date(Date.now() + 3600_000).toISOString();
    srv = await startServer(identity, {
      signedRequests: "log",
      signedRequestsLogUntil: sunset,
      onAuthLog: (entry: unknown) => authLogs.push(entry),
    } as Partial<ServerContext>);

    // Unsigned request in log mode succeeds on non-identity route, logs sanitized warning, and marks event unsigned: true
    const unsignedModelRes = await fetch(`${srv.baseUrl}/registry/models`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Agent-Id": "owner-10",
        "X-Timestamp": new Date().toISOString(),
      },
      body: JSON.stringify({ model: makeModelRecord("m-log-10", "owner-10") }),
    });
    expect(unsignedModelRes.status).toBe(200);
    expect(authLogs.at(-1)).toEqual({
      level: "warn",
      method: "POST",
      pathname: "/registry/models",
      agentId: "owner-10",
      code: "auth.unsigned-request-logged",
    });

    const unsignedVerRes = await fetch(`${srv.baseUrl}/registry/versions/v-log-10`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Agent-Id": "owner-10",
        "X-Timestamp": new Date().toISOString(),
      },
      body: JSON.stringify({ version: makeVersionRecord("v-log-10", "m-log-10") }),
    });
    expect(unsignedVerRes.status).toBe(200);

    const unsignedTransRes = await fetch(`${srv.baseUrl}/registry/versions/v-log-10`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Agent-Id": "owner-10",
        "X-Timestamp": new Date().toISOString(),
      },
      body: JSON.stringify({
        from: "registered",
        to: "evaluated",
        actorId: "owner-10",
        reason: "unsigned log mode test",
      }),
    });
    expect(unsignedTransRes.status).toBe(200);
    expect((srv.events.at(-1)?.payload as Record<string, unknown>)?.unsigned).toBe(true);

    // Bystander cannot rotate or revoke agent-10 or owner-10 -> 403
    const bystanderRot = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents/agent-10/key",
      agentId: "bystander-10",
      keyPair: bystanderKey,
      body: { publicKey: newAgentKey.publicKey },
    });
    expect((await fetch(`${srv.baseUrl}${bystanderRot.path}`, bystanderRot.init)).status).toBe(403);

    const bystanderRevAgent = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents/agent-10/revoke",
      agentId: "bystander-10",
      keyPair: bystanderKey,
      body: {},
    });
    expect((await fetch(`${srv.baseUrl}${bystanderRevAgent.path}`, bystanderRevAgent.init)).status).toBe(403);

    const bystanderRevHuman = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents/owner-10/revoke",
      agentId: "bystander-10",
      keyPair: bystanderKey,
      body: {},
    });
    expect((await fetch(`${srv.baseUrl}${bystanderRevHuman.path}`, bystanderRevHuman.init)).status).toBe(403);

    // Owner rotates agent-10's key (missing publicKey -> 400, valid -> 200)
    const missingKeyRot = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents/agent-10/key",
      agentId: "owner-10",
      keyPair: ownerKey,
      body: {},
    });
    expect((await fetch(`${srv.baseUrl}${missingKeyRot.path}`, missingKeyRot.init)).status).toBe(400);

    const ownerRot = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents/agent-10/key",
      agentId: "owner-10",
      keyPair: ownerKey,
      body: { publicKey: newAgentKey.publicKey },
    });
    expect((await fetch(`${srv.baseUrl}${ownerRot.path}`, ownerRot.init)).status).toBe(200);

    // Owner revokes agent-10 -> 200
    const ownerRev = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents/agent-10/revoke",
      agentId: "owner-10",
      keyPair: ownerKey,
      body: {},
    });
    expect((await fetch(`${srv.baseUrl}${ownerRev.path}`, ownerRev.init)).status).toBe(200);

    // Config helpers unit checks
    const sigMod = await import("../src/middleware/signature.js");
    expect(sigMod.deriveKid(ownerKey.publicKey)).toBe(ownerKey.kid);
    expect(() => sigMod.deriveKid("invalid")).toThrow();
    expect(sigMod.signedRequestsConfigFromEnv({})).toEqual({ signedRequests: "enforce" });
    expect(
      sigMod.signedRequestsConfigFromEnv({
        COGNATE_SIGNED_REQUESTS: "log",
        COGNATE_SIGNED_REQUESTS_LOG_UNTIL: sunset,
      }),
    ).toEqual({ signedRequests: "log", signedRequestsLogUntil: sunset });
    expect(
      sigMod.loadTenantRootsConfig(TEST_ONLY_TENANT_ROOTS_PATH, { allowTestOnlyRoots: true }).length,
    ).toBeGreaterThanOrEqual(7);
  });

  it("11. additional branch coverage: approval-required constraint, root bootstrap cap limit, delegate revoke, and validation helpers", async () => {
    const humanDelKey = makeDeterministicKeyPair("hdel-11");
    const agentDelKey = makeDeterministicKeyPair("adel-11");
    const constrainedKey = makeDeterministicKeyPair("constrained-11");
    const targetHumanKey = makeDeterministicKeyPair("thuman-11");
    const targetAgentKey = makeDeterministicKeyPair("tagent-11");

    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("hdel-11", humanDelKey, {
        principal: "human",
        capabilities: [
          {
            kind: "delegate",
            scope: "*",
            grantedBy: ROOT_ACTOR_ID,
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
          makeGovCap("deploy-model", "hdel11-dep"),
        ],
      }),
    );
    identity = addAgentToState(
      identity,
      seedAgentRecord("adel-11", agentDelKey, {
        principal: "agent",
        capabilities: [
          {
            kind: "delegate",
            scope: "*",
            grantedBy: "hdel-11",
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
        ],
      }),
    );
    identity = addAgentToState(
      identity,
      seedAgentRecord("constrained-11", constrainedKey, {
        principal: "agent",
        capabilities: [
          {
            kind: "sign",
            scope: "*",
            constraints: [{ kind: "approval-required", approvers: ["hdel-11"] }],
            grantedBy: "hdel-11",
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
        ],
      }),
    );
    identity = addAgentToState(
      identity,
      seedAgentRecord("thuman-11", targetHumanKey, { owner: "hdel-11", principal: "human" }),
    );
    identity = addAgentToState(
      identity,
      seedAgentRecord("tagent-11", targetAgentKey, { owner: "hdel-11", principal: "agent" }),
    );
    srv = await startServer(identity);

    // Seed model + version
    const mReq = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "hdel-11",
      keyPair: humanDelKey,
      body: { model: makeModelRecord("m-11", "hdel-11") },
    });
    expect((await fetch(`${srv.baseUrl}${mReq.path}`, mReq.init)).status).toBe(200);
    const vReq = makeSignedRequestInit({
      method: "POST",
      path: "/registry/versions/v-11",
      agentId: "hdel-11",
      keyPair: humanDelKey,
      body: { version: makeVersionRecord("v-11", "m-11") },
    });
    expect((await fetch(`${srv.baseUrl}${vReq.path}`, vReq.init)).status).toBe(200);

    // Constrained agent whose actorId is not in approval-required approvers -> 403 on transition
    const constrainedTrans = makeSignedRequestInit({
      method: "POST",
      path: "/registry/versions/v-11",
      agentId: "constrained-11",
      keyPair: constrainedKey,
      body: {
        from: "registered",
        to: "evaluated",
        actorId: "constrained-11",
        reason: "needs sign-off",
      },
    });
    expect((await fetch(`${srv.baseUrl}${constrainedTrans.path}`, constrainedTrans.init)).status).toBe(403);

    // Human delegate revokes another human principal -> 200; agent delegate revokes an agent principal -> 200
    const hRevokeHuman = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents/thuman-11/revoke",
      agentId: "hdel-11",
      keyPair: humanDelKey,
      body: {},
    });
    expect((await fetch(`${srv.baseUrl}${hRevokeHuman.path}`, hRevokeHuman.init)).status).toBe(200);

    const aRevokeAgent = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents/tagent-11/revoke",
      agentId: "adel-11",
      keyPair: agentDelKey,
      body: {},
    });
    expect((await fetch(`${srv.baseUrl}${aRevokeAgent.path}`, aRevokeAgent.init)).status).toBe(200);

    // Human delegate requests a delegate grant, and agent delegate attempts to approve it -> 403
    const delGrantReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants",
      agentId: "hdel-11",
      keyPair: humanDelKey,
      body: {
        grant: {
          id: "g-del-11",
          agentId: "constrained-11",
          tenantId: TENANT,
          capability: {
            kind: "delegate",
            scope: "*",
            grantedBy: "hdel-11",
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
          requestedBy: "hdel-11",
          approvedBy: null,
          status: "pending",
          requestedAt: "2026-10-24T12:00:00Z",
          approvedAt: null,
        },
      },
    });
    expect((await fetch(`${srv.baseUrl}${delGrantReq.path}`, delGrantReq.init)).status).toBe(200);

    const agentApproveDel = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants/g-del-11/approve",
      agentId: "adel-11",
      keyPair: agentDelKey,
      body: { approverId: "adel-11", timestamp: "2026-10-24T12:05:00Z" },
    });
    expect((await fetch(`${srv.baseUrl}${agentApproveDel.path}`, agentApproveDel.init)).status).toBe(403);

    // Validation helper branches in signature.ts and handleIdentity
    const sigMod = await import("../src/middleware/signature.js");
    const { handleIdentity } = await import("../src/routes/identity.js");
    expect(() => sigMod.validateSignedRequestsConfig("invalid" as "enforce")).toThrow();
    expect(() =>
      sigMod.validateTenantRootsList([{ tenantId: "" as never, kid: humanDelKey.kid, publicKey: humanDelKey.publicKey, actorId: "a" as never }]),
    ).toThrow();
    expect(() =>
      sigMod.validateTenantRootsList([
        { tenantId: "t1" as never, kid: humanDelKey.kid, publicKey: humanDelKey.publicKey, actorId: "a" as never },
        { tenantId: "t1" as never, kid: humanDelKey.kid, publicKey: humanDelKey.publicKey, actorId: "b" as never },
      ]),
    ).toThrow();
    expect(() =>
      sigMod.validateTenantRootsList([{ tenantId: "t1" as never, kid: humanDelKey.kid, publicKey: "bad", actorId: "a" as never }]),
    ).toThrow();
    expect(() =>
      sigMod.validateTenantRootsList([{ tenantId: "t1" as never, kid: "0".repeat(64), publicKey: humanDelKey.publicKey, actorId: "a" as never }]),
    ).toThrow();
    expect(() =>
      sigMod.validateTenantRootsList([{ tenantId: "t1" as never, kid: humanDelKey.kid, publicKey: humanDelKey.publicKey, actorId: "bad actor!" as never }]),
    ).toThrow();

    const dummyState = {
      registry: createModelRegistry(),
      identity,
      prompts: createPromptStore(),
    };
    expect(handleIdentity(dummyState, "/identity/grants", "POST", {}).ok).toBe(false);
    expect(handleIdentity(dummyState, "/identity/agents//revoke", "POST", {}).ok).toBe(false);
    expect(handleIdentity(dummyState, "/identity/grants//vc", "POST", {}).ok).toBe(false);
  });

  it("12. F1: tenant root keys require operator config in enforce mode, test-only fixtures require allowTestOnlyRoots, and no committed root uses test seeds", async () => {
    const { existsSync, readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const { TEST_ONLY_TENANT_ROOTS, TEST_ONLY_TENANT_ROOTS_PATH } = await import(
      "./fixtures/test-only-tenant-roots.js"
    );

    const testDir = fileURLToPath(new URL(".", import.meta.url));
    const committedConfigPath = resolve(testDir, "../config/tenant-roots.json");
    const dockerfilePath = resolve(testDir, "../../../Dockerfile");

    // (a) No committed root in packages/node/config/tenant-roots.json equals sha256("cognate-test-root-seed:" + tenantId)
    if (existsSync(committedConfigPath)) {
      const committed = JSON.parse(readFileSync(committedConfigPath, "utf8")) as {
        roots?: Array<{ tenantId: string; publicKey: string }>;
      };
      const roots = committed.roots ?? [];
      for (const entry of roots) {
        const derivedTestPub = makeKeyPairFromSeedHex(
          sha256Hex(`cognate-test-root-seed:${entry.tenantId}`),
        ).publicKey;
        expect(entry.publicKey).not.toBe(derivedTestPub);
      }
      expect(roots).toEqual([]);
    }

    // (b) Dockerfile copies no tenant-roots config into the production image
    const dockerfileText = readFileSync(dockerfilePath, "utf8");
    expect(dockerfileText).not.toContain("packages/node/config");

    // (c) In enforce mode, server refuses to start without operator-supplied roots, with structured error (code, message, hint)
    const { store } = createFakeEventStore();
    let missingErr: unknown = null;
    try {
      createCognateServer({
        state: {
          registry: createModelRegistry(),
          identity: createIdentityRegistry(),
          prompts: createPromptStore(),
        },
        port: 0,
        host: "127.0.0.1",
        eventStore: store as ServerContext["eventStore"],
        signedRequests: "enforce",
      });
    } catch (err) {
      missingErr = err;
    }
    expect(missingErr).toMatchObject({
      code: "auth.missing-tenant-roots",
      message: expect.any(String),
      hint: expect.any(String),
    });

    // (d) Test-only root keys are rejected at startup unless allowTestOnlyRoots is explicitly set
    let testKeyErr: unknown = null;
    try {
      createCognateServer({
        state: {
          registry: createModelRegistry(),
          identity: createIdentityRegistry(),
          prompts: createPromptStore(),
        },
        port: 0,
        host: "127.0.0.1",
        eventStore: store as ServerContext["eventStore"],
        signedRequests: "enforce",
        tenantRoots: TEST_ONLY_TENANT_ROOTS,
      });
    } catch (err) {
      testKeyErr = err;
    }
    expect(testKeyErr).toMatchObject({
      code: "auth.test-only-root-key-forbidden",
      message: expect.any(String),
      hint: expect.any(String),
    });

    let testPathErr: unknown = null;
    try {
      createCognateServer({
        state: {
          registry: createModelRegistry(),
          identity: createIdentityRegistry(),
          prompts: createPromptStore(),
        },
        port: 0,
        host: "127.0.0.1",
        eventStore: store as ServerContext["eventStore"],
        signedRequests: "enforce",
        tenantRootsPath: TEST_ONLY_TENANT_ROOTS_PATH,
      });
    } catch (err) {
      testPathErr = err;
    }
    expect(testPathErr).toMatchObject({
      code: "auth.test-only-root-key-forbidden",
      message: expect.any(String),
      hint: expect.any(String),
    });

    // Explicit test flag allows the test-only fixture roots
    expect(() =>
      createCognateServer({
        state: {
          registry: createModelRegistry(),
          identity: createIdentityRegistry(),
          prompts: createPromptStore(),
        },
        port: 0,
        host: "127.0.0.1",
        eventStore: store as ServerContext["eventStore"],
        signedRequests: "enforce",
        tenantRootsPath: TEST_ONLY_TENANT_ROOTS_PATH,
        allowTestOnlyRoots: true,
      } as ServerContext),
    ).not.toThrow();
  });

  it("13. F2: path normalisation refuses percent-encoded dot/slash/backslash, double encoding, and dot segments with 400 in both log and enforce mode", async () => {
    const { request: httpRequest } = await import("node:http");

    function sendRawPath(
      baseUrl: string,
      method: "GET" | "POST",
      rawPath: string,
      headers: Record<string, string>,
      rawBody: string,
    ): Promise<{ status: number; text: string }> {
      const parsedUrl = new URL(baseUrl);
      return new Promise((resolve, reject) => {
        const req = httpRequest(
          {
            hostname: parsedUrl.hostname,
            port: Number(parsedUrl.port),
            method,
            path: rawPath,
            headers: {
              ...headers,
              ...(method === "POST"
                ? {
                    "Content-Type": "application/json",
                    "Content-Length": String(Buffer.byteLength(rawBody, "utf8")),
                  }
                : {}),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () =>
              resolve({
                status: res.statusCode ?? 0,
                text: Buffer.concat(chunks).toString("utf8"),
              }),
            );
          },
        );
        req.on("error", reject);
        if (method === "POST" && rawBody.length > 0) {
          req.write(rawBody);
        }
        req.end();
      });
    }

    const delKey = makeDeterministicKeyPair("f2-del");
    const newAgentKey = makeDeterministicKeyPair("f2-new");
    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("f2-del", delKey, {
        principal: "human",
        capabilities: [
          {
            kind: "delegate",
            scope: "*",
            grantedBy: ROOT_ACTOR_ID,
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
        ],
      }),
    );

    const forbiddenPaths = [
      "/registry/%2e%2e/identity/agents",
      "/registry/%2E%2e/identity/agents",
      "/identity%2fagents",
      "/identity%5cagents",
      "/registry/%252e%252e/identity/agents",
      "/registry/../identity/agents",
    ];

    const payload = {
      agent: seedAgentRecord("f2-created", newAgentKey, {
        owner: "f2-del",
        principal: "human",
      }),
    };

    // (a) In log mode
    const sunset = new Date(Date.now() + 3600_000).toISOString();
    srv = await startServer(identity, {
      signedRequests: "log",
      signedRequestsLogUntil: sunset,
    });
    for (const rawPath of forbiddenPaths) {
      const res = await sendRawPath(
        srv.baseUrl,
        "POST",
        rawPath,
        {
          "X-Agent-Id": "f2-del",
          "X-Timestamp": new Date().toISOString(),
        },
        jcsStringify(payload),
      );
      expect(res.status, `log mode path ${rawPath}`).toBe(400);
    }
    await srv.close();
    srv = null;

    // (b) In enforce mode
    srv = await startServer(identity, {
      signedRequests: "enforce",
    });
    for (const rawPath of forbiddenPaths) {
      const signed = makeSignedRequestInit({
        method: "POST",
        path: rawPath,
        agentId: "f2-del",
        keyPair: delKey,
        body: payload,
      });
      const res = await sendRawPath(
        srv.baseUrl,
        "POST",
        rawPath,
        signed.init.headers as Record<string, string>,
        signed.rawBody,
      );
      expect(res.status, `enforce mode path ${rawPath}`).toBe(400);
    }
  });

  it("14. F3: capability expiry, approvedAt, and evaluatedAt use server time rather than request body timestamps", async () => {
    const expiredDelKey = makeDeterministicKeyPair("f3-expired-del");
    const activeDelKey = makeDeterministicKeyPair("f3-active-del");
    const targetKey = makeDeterministicKeyPair("f3-target");

    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("f3-expired-del", expiredDelKey, {
        principal: "human",
        capabilities: [
          {
            kind: "delegate",
            scope: "*",
            grantedBy: ROOT_ACTOR_ID,
            grantedAt: "2025-01-01T00:00:00Z",
            expiresAt: "2026-01-01T00:00:00Z",
          },
          makeGovCap("inference", "f3-inf"),
        ],
      }),
    );
    identity = addAgentToState(
      identity,
      seedAgentRecord("f3-active-del", activeDelKey, {
        principal: "human",
        capabilities: [
          {
            kind: "delegate",
            scope: "*",
            grantedBy: ROOT_ACTOR_ID,
            grantedAt: "2025-01-01T00:00:00Z",
            expiresAt: null,
          },
        ],
      }),
    );
    identity = addAgentToState(
      identity,
      seedAgentRecord("f3-target", targetKey, {
        owner: "f3-active-del",
        principal: "agent",
      }),
    );

    srv = await startServer(identity);

    // Submit a pending grant for f3-target
    const grantReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants",
      agentId: "f3-active-del",
      keyPair: activeDelKey,
      body: {
        grant: {
          id: "g-f3",
          agentId: "f3-target",
          tenantId: TENANT,
          capability: {
            kind: "inference",
            scope: "*",
            grantedBy: "f3-active-del",
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
          requestedBy: "f3-active-del",
          approvedBy: null,
          status: "pending",
          requestedAt: "2026-10-24T12:00:00Z",
          approvedAt: null,
        } satisfies CapabilityGrant,
      },
    });
    expect((await fetch(`${srv.baseUrl}${grantReq.path}`, grantReq.init)).status).toBe(200);

    // (a) Expired delegate with a backdated body timestamp (2025-06-01) is refused (403 auth.missing-capability)
    const backdatedApproveReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants/g-f3/approve",
      agentId: "f3-expired-del",
      keyPair: expiredDelKey,
      body: {
        approverId: "f3-expired-del",
        timestamp: "2025-06-01T00:00:00Z",
      },
    });
    const backdatedApproveRes = await fetch(
      `${srv.baseUrl}${backdatedApproveReq.path}`,
      backdatedApproveReq.init,
    );
    expect(backdatedApproveRes.status).toBe(403);
    expect(((await backdatedApproveRes.json()) as { code?: string }).code).toBe(
      "auth.missing-capability",
    );

    // (b) Active delegate approving with a backdated body timestamp records server time in approvedAt
    const beforeApproveMs = Date.now();
    const activeApproveReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants/g-f3/approve",
      agentId: "f3-active-del",
      keyPair: activeDelKey,
      body: {
        approverId: "f3-active-del",
        timestamp: "2020-01-01T00:00:00Z",
      },
    });
    expect((await fetch(`${srv.baseUrl}${activeApproveReq.path}`, activeApproveReq.init)).status).toBe(200);

    const vcReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants/g-f3/vc",
      agentId: "f3-active-del",
      keyPair: activeDelKey,
      body: { issuerId: "urn:cognate:test" },
    });
    const vcRes = await fetch(`${srv.baseUrl}${vcReq.path}`, vcReq.init);
    expect(vcRes.status).toBe(200);
    const vcBody = (await vcRes.json()) as {
      credential?: {
        credentialSubject?: { cognateCapabilityGrant?: { approvedAt?: string } };
      };
    };
    const recordedApprovedAt =
      vcBody.credential?.credentialSubject?.cognateCapabilityGrant?.approvedAt ?? "";
    expect(recordedApprovedAt).not.toBe("2020-01-01T00:00:00Z");
    expect(Date.parse(recordedApprovedAt)).toBeGreaterThanOrEqual(beforeApproveMs - 1000);

    // (c) Policy evaluate checks capabilities at server time and records server time for evaluatedAt
    const polBody = {
      policy: {
        id: "pol-f3",
        tenantId: TENANT,
        name: "Policy F3",
        version: 1,
        rules: [],
        createdAt: "2026-10-24T12:00:00Z",
        approvedBy: "f3-active-del",
        status: "active",
      },
      context: {
        tenantId: TENANT,
        actorId: "f3-expired-del",
        modelVersionId: "v-1",
        agentId: "f3-expired-del",
        timestamp: "2025-01-01T00:00:00Z",
        promptText: "test",
        outputText: null,
        metadata: {
          tokensIn: 1,
          tokensOut: null,
          latencyMs: null,
          confidence: null,
          finishReason: null,
          tags: [],
        },
        agentCapabilities: [{ kind: "delegate" }],
        counters: { callsInWindow: 1, windowSeconds: 60, spendInWindow: 0, spendCurrency: "USD" },
      },
    };
    const polClaimedExpiredCap = makeSignedRequestInit({
      method: "POST",
      path: "/policy/evaluate",
      agentId: "f3-expired-del",
      keyPair: expiredDelKey,
      body: polBody,
    });
    const polClaimedRes = await fetch(
      `${srv.baseUrl}${polClaimedExpiredCap.path}`,
      polClaimedExpiredCap.init,
    );
    expect(polClaimedRes.status).toBe(403);

    const beforePolMs = Date.now();
    const polValidReq = makeSignedRequestInit({
      method: "POST",
      path: "/policy/evaluate",
      agentId: "f3-expired-del",
      keyPair: expiredDelKey,
      body: {
        ...polBody,
        context: {
          ...polBody.context,
          timestamp: "2025-01-01T00:00:00Z",
          agentCapabilities: [],
        },
      },
    });
    const polValidRes = await fetch(`${srv.baseUrl}${polValidReq.path}`, polValidReq.init);
    expect(polValidRes.status).toBe(200);
    const polValidJson = (await polValidRes.json()) as { evaluatedAt?: string };
    expect(polValidJson.evaluatedAt).not.toBe("2025-01-01T00:00:00Z");
    expect(Date.parse(polValidJson.evaluatedAt ?? "")).toBeGreaterThanOrEqual(beforePolMs - 1000);
  });

  it("15. F4: tenant root key can mint a delegate only at bootstrap while the tenant has no active delegate", async () => {
    const humanDelKey = makeDeterministicKeyPair("f4-human-del");
    const plainKey = makeDeterministicKeyPair("f4-plain");

    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("f4-human-del", humanDelKey, {
        principal: "human",
        capabilities: [
          {
            id: "cap-f4-active-del",
            kind: "delegate",
            scope: "*",
            grantedBy: ROOT_ACTOR_ID,
            grantedAt: "2026-01-01T00:00:00Z",
            expiresAt: null,
          },
        ],
      }),
    );
    identity = addAgentToState(identity, seedAgentRecord("f4-plain", plainKey));
    srv = await startServer(identity);

    // (a) Root-signed request for a second delegate grant is refused with 403 auth.bootstrap-already-completed
    const rootGrantReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants",
      agentId: ROOT_ACTOR_ID,
      keyPair: ROOT_KEY,
      body: {
        grant: {
          id: "grant-f4-root-del",
          agentId: "f4-plain",
          tenantId: TENANT,
          capability: {
            kind: "delegate",
            scope: "*",
            grantedBy: ROOT_ACTOR_ID,
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
          requestedBy: ROOT_ACTOR_ID,
          approvedBy: null,
          status: "pending",
          requestedAt: "2026-10-24T12:00:00Z",
          approvedAt: null,
        } satisfies CapabilityGrant,
      },
    });
    const rootGrantRes = await fetch(`${srv.baseUrl}${rootGrantReq.path}`, rootGrantReq.init);
    expect(rootGrantRes.status).toBe(403);
    const rootGrantBody = (await rootGrantRes.json()) as { code?: string };
    expect(rootGrantBody.code).toBe("auth.bootstrap-already-completed");

    // (b) Human delegate requests a delegate grant, then root attempts to approve it -> 403 auth.bootstrap-already-completed
    const humanGrantReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants",
      agentId: "f4-human-del",
      keyPair: humanDelKey,
      body: {
        grant: {
          id: "grant-f4-human-del",
          agentId: "f4-plain",
          tenantId: TENANT,
          capability: {
            kind: "delegate",
            scope: "*",
            grantedBy: "f4-human-del",
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
          requestedBy: "f4-human-del",
          approvedBy: null,
          status: "pending",
          requestedAt: "2026-10-24T12:00:00Z",
          approvedAt: null,
        } satisfies CapabilityGrant,
      },
    });
    expect((await fetch(`${srv.baseUrl}${humanGrantReq.path}`, humanGrantReq.init)).status).toBe(200);

    const rootApproveReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/grants/grant-f4-human-del/approve",
      agentId: ROOT_ACTOR_ID,
      keyPair: ROOT_KEY,
      body: { approverId: ROOT_ACTOR_ID, timestamp: "2026-10-24T12:05:00Z" },
    });
    const rootApproveRes = await fetch(`${srv.baseUrl}${rootApproveReq.path}`, rootApproveReq.init);
    expect(rootApproveRes.status).toBe(403);
    const rootApproveBody = (await rootApproveRes.json()) as { code?: string };
    expect(rootApproveBody.code).toBe("auth.bootstrap-already-completed");
  });

  it("16. F5: agent registration refuses configured root actorIds, root resolution checks (actorId, kid) first, and duplicate root actorIds are refused", async () => {
    const humanDelKey = makeDeterministicKeyPair("f5-human-del");
    const colliderKey = makeDeterministicKeyPair("f5-collider");

    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("f5-human-del", humanDelKey, {
        principal: "human",
        capabilities: [
          {
            id: "cap-f5-del",
            kind: "delegate",
            scope: "*",
            grantedBy: ROOT_ACTOR_ID,
            grantedAt: "2026-01-01T00:00:00Z",
            expiresAt: null,
          },
        ],
      }),
    );
    srv = await startServer(identity);

    // (a) Registering an agent whose id equals a configured root actorId is refused with 403
    const regRootIdReq = makeSignedRequestInit({
      method: "POST",
      path: "/identity/agents",
      agentId: "f5-human-del",
      keyPair: humanDelKey,
      body: {
        agent: seedAgentRecord(ROOT_ACTOR_ID, colliderKey, {
          owner: "f5-human-del",
          principal: "agent",
          capabilities: [],
        }),
      },
    });
    const regRootIdRes = await fetch(`${srv.baseUrl}${regRootIdReq.path}`, regRootIdReq.init);
    expect(regRootIdRes.status).toBe(403);
    const regRootIdBody = (await regRootIdRes.json()) as { code?: string };
    expect(regRootIdBody.code).toBe("auth.reserved-root-actor-id");

    // (b) Even if a pre-existing snapshot had a colliding agent id, verifySignedRequest resolves root's (actorId, kid) as isTenantRoot: true
    let snapshotIdentity = createIdentityRegistry();
    snapshotIdentity = addAgentToState(
      snapshotIdentity,
      seedAgentRecord(ROOT_ACTOR_ID, colliderKey, {
        principal: "agent",
        capabilities: [],
      }),
    );
    const tsIso = new Date().toISOString();
    const nonce = randomBytes(16).toString("base64url");
    const rawBody = jcsStringify({});
    const canonical = buildCanonicalRequest({
      method: "POST",
      path: "/identity/agents",
      bodyBytes: Buffer.from(rawBody, "utf8"),
      timestamp: tsIso,
      nonce,
      agentId: ROOT_ACTOR_ID,
      kid: ROOT_KEY.kid,
    });
    const sig = signCanonicalString(canonical, ROOT_KEY.seedHex);
    const verified = verifySignedRequest({
      method: "POST",
      rawUrl: "/identity/agents",
      headers: {
        "x-agent-id": ROOT_ACTOR_ID,
        "x-timestamp": tsIso,
        "x-nonce": nonce,
        "x-key-id": ROOT_KEY.kid,
        "x-signature": sig,
      },
      rawBody: Buffer.from(rawBody, "utf8"),
      identity: snapshotIdentity,
      tenantRoots: TEST_ONLY_TENANT_ROOTS,
      replayStore: createReplayStore(),
      mode: "enforce",
      logUntilMs: null,
    });
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.principal.isTenantRoot).toBe(true);
      expect(verified.principal.tenantId).toBe(TENANT);
    }

    // (c) Duplicate actorId in tenantRoots config is refused
    const k1 = makeDeterministicKeyPair("f5-dup-1");
    const k2 = makeDeterministicKeyPair("f5-dup-2");
    const sharedActorId = `sha256:${sha256Hex("f5-shared-root-actor")}` as ActorId;
    expect(() =>
      validateTenantRootsList([
        { tenantId: "t-1", actorId: sharedActorId, publicKey: k1.publicKey, kid: k1.kid },
        { tenantId: "t-2", actorId: sharedActorId, publicKey: k2.publicKey, kid: k2.kid },
      ]),
    ).toThrow(/duplicate actorId/i);
  });

  it("17. F6: replay store refuses replays at exact +300.000 s and at +599.000 s for a request dated +299 s", () => {
    const agentKey = makeDeterministicKeyPair("f6-agent");
    let identity = createIdentityRegistry();
    identity = addAgentToState(identity, seedAgentRecord("f6-agent", agentKey));
    const replayStore = createReplayStore();

    const t0Ms = Date.parse("2026-10-24T12:00:00.000Z");
    const rawBody = Buffer.from(jcsStringify({ model: makeModelRecord("m-f6", "f6-agent") }), "utf8");

    // (a) Request dated at t0, verified at t0, replayed at exact t0 + 300_000 ms (+300.000 s)
    const tsA = new Date(t0Ms).toISOString();
    const nonceA = randomBytes(16).toString("base64url");
    const canonicalA = buildCanonicalRequest({
      method: "POST",
      path: "/registry/models",
      bodyBytes: rawBody,
      timestamp: tsA,
      nonce: nonceA,
      agentId: "f6-agent",
      kid: agentKey.kid,
    });
    const sigA = signCanonicalString(canonicalA, agentKey.seedHex);
    const headersA = {
      "x-agent-id": "f6-agent",
      "x-timestamp": tsA,
      "x-nonce": nonceA,
      "x-key-id": agentKey.kid,
      "x-signature": sigA,
    };

    const firstA = verifySignedRequest({
      method: "POST",
      rawUrl: "/registry/models",
      headers: headersA,
      rawBody,
      identity,
      tenantRoots: TEST_ONLY_TENANT_ROOTS,
      replayStore,
      mode: "enforce",
      logUntilMs: null,
      nowMs: t0Ms,
    });
    expect(firstA.ok).toBe(true);

    const replayAt300s = verifySignedRequest({
      method: "POST",
      rawUrl: "/registry/models",
      headers: headersA,
      rawBody,
      identity,
      tenantRoots: TEST_ONLY_TENANT_ROOTS,
      replayStore,
      mode: "enforce",
      logUntilMs: null,
      nowMs: t0Ms + 300_000,
    });
    expect(replayAt300s.ok).toBe(false);
    if (!replayAt300s.ok) {
      expect(replayAt300s.reason).toBe("replay-detected");
    }

    // (b) Request dated at t0 + 299 s, verified at t0, replayed at exact t0 + 599_000 ms (+599.000 s)
    const tsB = new Date(t0Ms + 299_000).toISOString();
    const nonceB = randomBytes(16).toString("base64url");
    const canonicalB = buildCanonicalRequest({
      method: "POST",
      path: "/registry/models",
      bodyBytes: rawBody,
      timestamp: tsB,
      nonce: nonceB,
      agentId: "f6-agent",
      kid: agentKey.kid,
    });
    const sigB = signCanonicalString(canonicalB, agentKey.seedHex);
    const headersB = {
      "x-agent-id": "f6-agent",
      "x-timestamp": tsB,
      "x-nonce": nonceB,
      "x-key-id": agentKey.kid,
      "x-signature": sigB,
    };

    const firstB = verifySignedRequest({
      method: "POST",
      rawUrl: "/registry/models",
      headers: headersB,
      rawBody,
      identity,
      tenantRoots: TEST_ONLY_TENANT_ROOTS,
      replayStore,
      mode: "enforce",
      logUntilMs: null,
      nowMs: t0Ms,
    });
    expect(firstB.ok).toBe(true);

    const replayAt599s = verifySignedRequest({
      method: "POST",
      rawUrl: "/registry/models",
      headers: headersB,
      rawBody,
      identity,
      tenantRoots: TEST_ONLY_TENANT_ROOTS,
      replayStore,
      mode: "enforce",
      logUntilMs: null,
      nowMs: t0Ms + 599_000,
    });
    expect(replayAt599s.ok).toBe(false);
    if (!replayAt599s.ok) {
      expect(replayAt599s.reason).toBe("replay-detected");
    }
  });

  it("18. F7: early authentication refusals after grammar validation execute dummy signature verification", () => {
    const activeKey = makeDeterministicKeyPair("f7-active");
    const inactiveKey = makeDeterministicKeyPair("f7-inactive");
    const oldKey = makeDeterministicKeyPair("f7-old");
    const otherKey = makeDeterministicKeyPair("f7-other");

    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("f7-active", activeKey, { revokedKids: [oldKey.kid] }),
    );
    identity = addAgentToState(
      identity,
      seedAgentRecord("f7-inactive", inactiveKey, { status: "revoked" }),
    );
    const replayStore = createReplayStore();
    const nowMs = Date.parse("2026-10-24T12:00:00.000Z");
    const nowIso = new Date(nowMs).toISOString();
    const rawBody = Buffer.from(jcsStringify({ model: makeModelRecord("m-f7", "f7-active") }), "utf8");

    const usedNonce = randomBytes(16).toString("base64url");
    replayStore.recordVerified("f7-active", usedNonce, nowMs, nowMs);

    function makeHeaders(overrides: {
      agentId: string;
      timestamp?: string;
      nonce?: string;
      kid?: string;
      keyPair?: TestKeyPair;
    }) {
      const ts = overrides.timestamp ?? nowIso;
      const nonce = overrides.nonce ?? randomBytes(16).toString("base64url");
      const kp = overrides.keyPair ?? activeKey;
      const kid = overrides.kid ?? kp.kid;
      const canonical = buildCanonicalRequest({
        method: "POST",
        path: "/registry/models",
        bodyBytes: rawBody,
        timestamp: ts,
        nonce,
        agentId: overrides.agentId,
        kid,
      });
      const sig = signCanonicalString(canonical, kp.seedHex);
      return {
        "x-agent-id": overrides.agentId,
        "x-timestamp": ts,
        "x-nonce": nonce,
        "x-key-id": kid,
        "x-signature": sig,
      };
    }

    const cases: Array<{ name: string; expectedReason: string; headers: Record<string, string> }> = [
      {
        name: "unknown-principal",
        expectedReason: "unknown-principal",
        headers: makeHeaders({ agentId: "f7-unknown-agent" }),
      },
      {
        name: "inactive-agent",
        expectedReason: "inactive-agent",
        headers: makeHeaders({ agentId: "f7-inactive", keyPair: inactiveKey }),
      },
      {
        name: "revoked-kid",
        expectedReason: "revoked-kid",
        headers: makeHeaders({ agentId: "f7-active", keyPair: oldKey }),
      },
      {
        name: "kid-mismatch",
        expectedReason: "kid-mismatch",
        headers: makeHeaders({ agentId: "f7-active", kid: otherKey.kid, keyPair: otherKey }),
      },
      {
        name: "root-kid-mismatch",
        expectedReason: "root-kid-mismatch",
        headers: makeHeaders({ agentId: ROOT_ACTOR_ID, kid: otherKey.kid, keyPair: otherKey }),
      },
      {
        name: "stale-timestamp",
        expectedReason: "stale-timestamp",
        headers: makeHeaders({
          agentId: "f7-active",
          timestamp: new Date(nowMs - 360_000).toISOString(),
        }),
      },
      {
        name: "replay-detected",
        expectedReason: "replay-detected",
        headers: makeHeaders({ agentId: "f7-active", nonce: usedNonce }),
      },
    ];

    const origBufferFrom = Buffer.from;
    for (const tc of cases) {
      let canonicalVerifyBufferCount = 0;
      Buffer.from = ((value: unknown, encodingOrOffset?: unknown, length?: unknown) => {
        if (
          typeof value === "string" &&
          value.startsWith("cognate-request-v1\n") &&
          encodingOrOffset === "utf8"
        ) {
          canonicalVerifyBufferCount += 1;
        }
        return (origBufferFrom as (...args: unknown[]) => Buffer)(
          value,
          encodingOrOffset,
          length,
        );
      }) as typeof Buffer.from;

      try {
        const res = verifySignedRequest({
          method: "POST",
          rawUrl: "/registry/models",
          headers: tc.headers,
          rawBody,
          identity,
          tenantRoots: TEST_ONLY_TENANT_ROOTS,
          replayStore,
          mode: "enforce",
          logUntilMs: null,
          nowMs,
        });
        expect(res.ok, tc.name).toBe(false);
        if (!res.ok) {
          expect(res.reason, tc.name).toBe(tc.expectedReason);
        }
        expect(
          canonicalVerifyBufferCount,
          `${tc.name} must run exactly one verifyCanonicalRequestSignature`,
        ).toBe(1);
      } finally {
        Buffer.from = origBufferFrom;
      }
    }
  });

  it("19. F8: version registration enforces status registered with 400 and attests registration with the signer as actor", async () => {
    const agentKey = makeDeterministicKeyPair("f8-agent");
    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("f8-agent", agentKey, {
        capabilities: [makeGovCap("deploy-model", "f8-dep")],
      }),
    );
    srv = await startServer(identity);

    const modelReq = makeSignedRequestInit({
      method: "POST",
      path: "/registry/models",
      agentId: "f8-agent",
      keyPair: agentKey,
      body: { model: makeModelRecord("m-f8", "f8-agent") },
    });
    expect((await fetch(`${srv.baseUrl}${modelReq.path}`, modelReq.init)).status).toBe(200);

    const eventsBefore = srv.events.length;

    // (a) Registering a version with status: "approved" is refused with 400 and nothing is appended
    for (const badStatus of ["evaluated", "approved", "deployed", "rejected", "retired"] as const) {
      const badVerReq = makeSignedRequestInit({
        method: "POST",
        path: `/registry/versions/v-f8-${badStatus}`,
        agentId: "f8-agent",
        keyPair: agentKey,
        body: {
          version: {
            ...makeVersionRecord(`v-f8-${badStatus}`, "m-f8"),
            status: badStatus,
          },
        },
      });
      const badVerRes = await fetch(`${srv.baseUrl}${badVerReq.path}`, badVerReq.init);
      expect(badVerRes.status).toBe(400);
      const badVerBody = (await badVerRes.json()) as { code?: string };
      expect(badVerBody.code).toBe("INVALID_INITIAL_VERSION_STATUS");
    }
    expect(srv.events.length).toBe(eventsBefore);

    // (b) Registering a version with status: "registered" succeeds and appends an attested event with the signer as actor
    const validVerReq = makeSignedRequestInit({
      method: "POST",
      path: "/registry/versions/v-f8-ok",
      agentId: "f8-agent",
      keyPair: agentKey,
      body: {
        version: makeVersionRecord("v-f8-ok", "m-f8"),
      },
    });
    const validVerRes = await fetch(`${srv.baseUrl}${validVerReq.path}`, validVerReq.init);
    expect(validVerRes.status).toBe(200);
    const validVerBody = (await validVerRes.json()) as { id?: string; eventId?: string };
    expect(validVerBody.id).toBe("v-f8-ok");
    expect(typeof validVerBody.eventId).toBe("string");

    const lastEvent = srv.events.at(-1) as {
      streamId?: string;
      type?: string;
      metadata?: { actor?: string; eventId?: string };
      payload?: { modelVersionId?: string; actorId?: string; status?: string };
    };
    expect(lastEvent.streamId).toBe(`cognate-${TENANT}-transitions`);
    expect(lastEvent.type).toBe("cognate.model.version.registered");
    expect(lastEvent.metadata?.actor).toBe("f8-agent");
    expect(lastEvent.metadata?.eventId).toBe(validVerBody.eventId);
    expect(lastEvent.payload).toMatchObject({
      modelVersionId: "v-f8-ok",
      actorId: "f8-agent",
      status: "registered",
    });
  });

  it("20. F9: @cognate/node vitest functions coverage threshold is ratcheted to at least 94", async () => {
    const vitestConfigPath = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "vitest.config.ts",
    );
    const vitestConfigText = readFileSync(vitestConfigPath, "utf8");
    const fnMatch = /functions:\s*(\d+)/.exec(vitestConfigText);
    expect(fnMatch).not.toBeNull();
    const fnFloor = Number(fnMatch?.[1] ?? 0);
    expect(fnFloor).toBeGreaterThanOrEqual(94);

    // Exercise route and middleware helpers directly to keep statement/line/branch/function coverage above ratcheted floors
    const { handleRegistry } = await import("../src/routes/registry.js");
    const { handlePrompts } = await import("../src/routes/prompts.js");
    const { authenticate } = await import("../src/middleware/auth.js");
    const { normalizeRequestPathname, loadTenantRootsConfig } = await import(
      "../src/middleware/signature.js"
    );

    const k = makeDeterministicKeyPair("f9-helper");
    let idState = createIdentityRegistry();
    idState = addAgentToState(
      idState,
      seedAgentRecord("f9-inactive", k, { status: "revoked" }),
    );
    idState = addAgentToState(
      idState,
      seedAgentRecord("f9-active", k, {
        capabilities: [
          {
            id: "cap-f9-inf",
            kind: "inference",
            scope: "*",
            grantedBy: ROOT_ACTOR_ID,
            grantedAt: "2026-01-01T00:00:00Z",
            expiresAt: null,
          },
        ],
      }),
    );

    const inactiveAuth = authenticate(
      { headers: { "x-agent-id": "f9-inactive", "x-timestamp": "2026-10-24T12:00:00Z" } } as never,
      { identityState: idState },
    );
    expect(inactiveAuth.ok).toBe(false);

    const missingCapAuth = authenticate(
      { headers: { "x-agent-id": "f9-active", "x-timestamp": "2026-10-24T12:00:00Z" } } as never,
      { identityState: idState, requiredCapability: "delegate" },
    );
    expect(missingCapAuth.ok).toBe(false);

    const validCapAuth = authenticate(
      { headers: { "x-agent-id": "f9-active", "x-timestamp": "2026-10-24T12:00:00Z" } } as never,
      { identityState: idState, requiredCapability: "inference" },
    );
    expect(validCapAuth.ok).toBe(true);

    let srvState = {
      registry: createModelRegistry(),
      identity: idState,
      prompts: createPromptStore(),
    };
    const mRes = handleRegistry(srvState, "/registry/models", "POST", {
      model: makeModelRecord("m-f9", "f9-active"),
    });
    expect(mRes.ok).toBe(true);
    srvState = { ...srvState, registry: mRes.state! };

    const vRes = handleRegistry(srvState, "/registry/versions/v-f9", "POST", {
      version: makeVersionRecord("v-f9", "m-f9"),
    });
    expect(vRes.ok).toBe(true);
    srvState = { ...srvState, registry: vRes.state! };

    const vDupRes = handleRegistry(srvState, "/registry/versions/v-f9", "POST", {
      version: makeVersionRecord("v-f9", "m-f9"),
    });
    expect(vDupRes.ok).toBe(false);

    const tRes = handleRegistry(srvState, "/registry/versions/v-f9", "POST", {
      from: "registered",
      to: "evaluated",
      actorId: "f9-active",
      reason: "eval ok",
    });
    expect(tRes.ok).toBe(true);

    const tBadRes = handleRegistry(srvState, "/registry/versions/v-f9", "POST", {
      from: "registered",
      to: "deployed",
      actorId: "f9-active",
      reason: "bad transition",
    });
    expect(tBadRes.ok).toBe(false);

    const pRes = handlePrompts(srvState, "/prompts", "POST", {
      prompt: {
        id: "p-f9",
        tenantId: TENANT,
        sessionId: "s-1",
        modelVersionId: "v-f9",
        policyVersion: 1,
        agentId: "f9-active",
        plaintextHash: "a".repeat(64),
        ciphertext: "enc",
        metadata: { tokensIn: 5, systemPromptHash: null, temperature: 0.5, topP: null, tags: [] },
        submittedAt: "2026-10-24T12:00:00Z",
      },
    });
    expect(pRes.ok).toBe(true);
    srvState = { ...srvState, prompts: pRes.state! };

    const pDupRes = handlePrompts(srvState, "/prompts", "POST", {
      prompt: {
        id: "p-f9",
        tenantId: TENANT,
        sessionId: "s-1",
        modelVersionId: "v-f9",
        policyVersion: 1,
        agentId: "f9-active",
        plaintextHash: "a".repeat(64),
        ciphertext: "enc",
        metadata: { tokensIn: 5, systemPromptHash: null, temperature: 0.5, topP: null, tags: [] },
        submittedAt: "2026-10-24T12:00:00Z",
      },
    });
    expect(pDupRes.ok).toBe(false);

    const oRes = handlePrompts(srvState, "/prompts/p-f9/outputs", "POST", {
      output: {
        id: "o-f9",
        tenantId: TENANT,
        promptId: "p-f9",
        modelVersionId: "v-f9",
        plaintextHash: "b".repeat(64),
        ciphertext: "enc-out",
        metadata: { tokensOut: 10, latencyMs: 50, finishReason: "stop", confidence: null },
        generatedAt: "2026-10-24T12:01:00Z",
      },
    });
    expect(oRes.ok).toBe(true);

    const oBadRes = handlePrompts(srvState, "/prompts/p-missing/outputs", "POST", {
      output: {
        id: "o-f9-bad",
        tenantId: TENANT,
        promptId: "p-missing",
        modelVersionId: "v-f9",
        plaintextHash: "b".repeat(64),
        ciphertext: "enc-out",
        metadata: { tokensOut: 10, latencyMs: 50, finishReason: "stop", confidence: null },
        generatedAt: "2026-10-24T12:01:00Z",
      },
    });
    expect(oBadRes.ok).toBe(false);

    expect(normalizeRequestPathname("").ok).toBe(false);
    expect(normalizeRequestPathname("no-leading-slash").ok).toBe(false);
    expect(normalizeRequestPathname("/registry/models?x=1#frag").ok).toBe(true);
    expect(() => loadTenantRootsConfig("/nonexistent/path/tenant-roots.json")).toThrow();

    const {
      deriveKid,
      isValidRequestPath,
      signedRequestsConfigFromEnv,
      verifyCanonicalRequestSignature,
    } = await import("../src/middleware/signature.js");
    const { handleIdentity } = await import("../src/routes/identity.js");

    expect(() => deriveKid("invalid-key")).toThrow();
    expect(isValidRequestPath("")).toBe(false);
    expect(isValidRequestPath("/path?query=1")).toBe(false);
    expect(isValidRequestPath("/path//double")).toBe(false);
    expect(isValidRequestPath("/path/with space")).toBe(false);
    expect(isValidRequestPath("/path/%00null")).toBe(false);
    expect(verifyCanonicalRequestSignature("bad", "bad", "bad")).toBe(false);
    expect(signedRequestsConfigFromEnv({}).signedRequests).toBe("enforce");

    // Agent with null publicKey in identity state
    let nullKeyIdentity = createIdentityRegistry();
    nullKeyIdentity = registerAgent(nullKeyIdentity, {
      id: "f9-null-key",
      tenantId: TENANT,
      name: `sha256:${sha256Hex("f9-null-key")}`,
      owner: `sha256:${sha256Hex("f9-owner")}`,
      walletAddress: null,
      publicKey: null,
      capabilities: [],
      createdAt: "2026-10-24T12:00:00Z",
      status: "active",
    }).state;

    const nowIso = new Date().toISOString();
    const validNonce = randomBytes(16).toString("base64url");
    const dummySig = signCanonicalString("cognate-request-v1", k.seedHex);
    expect(
      verifySignedRequest({
        method: "DELETE",
        rawUrl: "/registry/models",
        headers: {},
        rawBody: Buffer.alloc(0),
        identity: nullKeyIdentity,
        tenantRoots: TEST_ONLY_TENANT_ROOTS,
        replayStore: createReplayStore(),
        mode: "enforce",
        logUntilMs: null,
      }).reason,
    ).toBe("invalid-method");

    expect(
      verifySignedRequest({
        method: "GET",
        rawUrl: "/events/e1",
        headers: {},
        rawBody: Buffer.from("body", "utf8"),
        identity: nullKeyIdentity,
        tenantRoots: TEST_ONLY_TENANT_ROOTS,
        replayStore: createReplayStore(),
        mode: "enforce",
        logUntilMs: null,
      }).reason,
    ).toBe("get-with-body");

    expect(
      verifySignedRequest({
        method: "POST",
        rawUrl: "/registry/models",
        headers: {
          "x-agent-id": "f9-null-key",
          "x-timestamp": nowIso,
          "x-nonce": "short",
          "x-key-id": k.kid,
          "x-signature": dummySig,
        },
        rawBody: Buffer.from("{}", "utf8"),
        identity: nullKeyIdentity,
        tenantRoots: TEST_ONLY_TENANT_ROOTS,
        replayStore: createReplayStore(),
        mode: "enforce",
        logUntilMs: null,
      }).reason,
    ).toBe("malformed-signature-headers");

    expect(
      verifySignedRequest({
        method: "POST",
        rawUrl: "/registry/models",
        headers: {
          "x-agent-id": "f9-null-key",
          "x-timestamp": nowIso,
          "x-nonce": validNonce,
          "x-key-id": k.kid,
          "x-signature": dummySig,
        },
        rawBody: Buffer.from("{}", "utf8"),
        identity: nullKeyIdentity,
        tenantRoots: TEST_ONLY_TENANT_ROOTS,
        replayStore: createReplayStore(),
        mode: "enforce",
        logUntilMs: null,
      }).reason,
    ).toBe("missing-or-invalid-agent-public-key");

    expect(
      handleIdentity(srvState, "/identity/grants/g-missing/approve", "POST", {
        approverId: "f9-active",
        timestamp: "2026-10-24T12:00:00Z",
      }).ok,
    ).toBe(false);
    expect(
      handleIdentity(srvState, "/identity/agents/missing-agent/key", "POST", {
        publicKey: k.publicKey,
      }).ok,
    ).toBe(false);
    expect(
      handleIdentity(srvState, "/identity/agents/missing-agent/revoke", "POST", {}).ok,
    ).toBe(false);
    expect(
      handleIdentity(srvState, "/identity/grants", "POST", {
        grant: {
          id: "g-missing-agent",
          tenantId: TENANT,
          agentId: "missing-agent",
          capability: {
            id: "c1",
            kind: "inference",
            scope: "*",
            grantedBy: "f9-active",
            grantedAt: "2026-10-24T12:00:00Z",
            expiresAt: null,
          },
          requestedBy: "f9-active",
          requestedAt: "2026-10-24T12:00:00Z",
          status: "pending",
          approvedBy: null,
          approvedAt: null,
        },
      }).ok,
    ).toBe(false);

    // Unsigned log-mode branches in verifySignedRequest (708, 725, 729, 732)
    const futureLogUntilMs = Date.now() + 60_000;
    expect(
      verifySignedRequest({
        method: "POST",
        rawUrl: "/registry/models",
        headers: { "x-agent-id": "f9-active" },
        rawBody: Buffer.from("{}", "utf8"),
        identity: idState,
        tenantRoots: TEST_ONLY_TENANT_ROOTS,
        replayStore: createReplayStore(),
        mode: "log",
        logUntilMs: futureLogUntilMs,
      }).reason,
    ).toBe("missing-or-invalid-timestamp");

    expect(
      verifySignedRequest({
        method: "POST",
        rawUrl: "/registry/models",
        headers: {
          "x-agent-id": "f9-active",
          "x-timestamp": "2020-01-01T00:00:00Z",
        },
        rawBody: Buffer.from("{}", "utf8"),
        identity: idState,
        tenantRoots: TEST_ONLY_TENANT_ROOTS,
        replayStore: createReplayStore(),
        mode: "log",
        logUntilMs: futureLogUntilMs,
      }).reason,
    ).toBe("stale-timestamp");

    expect(
      verifySignedRequest({
        method: "POST",
        rawUrl: "/registry/models",
        headers: {
          "x-agent-id": "f9-unknown",
          "x-timestamp": nowIso,
        },
        rawBody: Buffer.from("{}", "utf8"),
        identity: idState,
        tenantRoots: TEST_ONLY_TENANT_ROOTS,
        replayStore: createReplayStore(),
        mode: "log",
        logUntilMs: futureLogUntilMs,
      }).reason,
    ).toBe("unknown-agent");

    expect(
      verifySignedRequest({
        method: "POST",
        rawUrl: "/registry/models",
        headers: {
          "x-agent-id": "f9-inactive",
          "x-timestamp": nowIso,
        },
        rawBody: Buffer.from("{}", "utf8"),
        identity: idState,
        tenantRoots: TEST_ONLY_TENANT_ROOTS,
        replayStore: createReplayStore(),
        mode: "log",
        logUntilMs: futureLogUntilMs,
      }).reason,
    ).toBe("inactive-agent");

    const { openRuntime } = await import("../src/runtime.js");
    const { validateSignedRequestsConfig } = await import("../src/middleware/signature.js");
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const tmpDir = mkdtempSync(resolve(tmpdir(), "cognate-f9-"));
    try {
      const rt = openRuntime({}, tmpDir);
      expect(rt.eventsFile).toContain("events.jsonl");

      const badJsonPath = resolve(tmpDir, "bad.json");
      writeFileSync(badJsonPath, "{not-json", "utf8");
      expect(() => loadTenantRootsConfig(badJsonPath)).toThrow(/Failed to parse/);

      const badVerPath = resolve(tmpDir, "bad-ver.json");
      writeFileSync(badVerPath, JSON.stringify({ version: 2, roots: [] }), "utf8");
      expect(() => loadTenantRootsConfig(badVerPath)).toThrow(/Invalid tenant roots config/);

      const emptyRootsPath = resolve(tmpDir, "empty.json");
      writeFileSync(emptyRootsPath, JSON.stringify({ version: 1, roots: [] }), "utf8");
      expect(() => loadTenantRootsConfig(emptyRootsPath, { requireNonEmpty: true })).toThrow(
        /contains no root keys/,
      );
      expect(loadTenantRootsConfig(emptyRootsPath, { requireNonEmpty: false })).toEqual([]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }

    expect(() =>
      validateTenantRootsList([
        { tenantId: "", actorId: ROOT_ACTOR_ID, publicKey: k.publicKey, kid: k.kid },
      ]),
    ).toThrow(/tenantId must be a non-empty string/);
    expect(() =>
      validateTenantRootsList([
        { tenantId: "t-1", actorId: ROOT_ACTOR_ID, publicKey: k.publicKey, kid: k.kid },
        { tenantId: "t-1", actorId: ROOT_ACTOR_ID, publicKey: k.publicKey, kid: k.kid },
      ]),
    ).toThrow(/duplicate tenantId/);
    expect(() =>
      validateTenantRootsList([
        { tenantId: "t-1", actorId: ROOT_ACTOR_ID, publicKey: "bad-key", kid: k.kid },
      ]),
    ).toThrow(/malformed Ed25519 publicKey/);
    expect(() =>
      validateTenantRootsList([
        { tenantId: "t-1", actorId: ROOT_ACTOR_ID, publicKey: k.publicKey, kid: "0".repeat(64) },
      ]),
    ).toThrow(/does not match/);
    expect(() =>
      validateTenantRootsList([
        { tenantId: "t-1", actorId: "bad actor id" as ActorId, publicKey: k.publicKey, kid: k.kid },
      ]),
    ).toThrow(/invalid actorId/);
    expect(() => validateSignedRequestsConfig("log", "2020-01-01T00:00:00Z")).toThrow(
      /must be in the future/,
    );
    expect(
      verifySignedRequest({
        method: "POST",
        rawUrl: "",
        headers: {},
        rawBody: Buffer.alloc(0),
        identity: idState,
        tenantRoots: TEST_ONLY_TENANT_ROOTS,
        replayStore: createReplayStore(),
        mode: "enforce",
        logUntilMs: null,
      }).reason,
    ).toBe("invalid-path");
    expect(authenticate({ headers: {} } as never, { identityState: idState }).ok).toBe(false);
    expect(
      authenticate(
        { headers: { "x-agent-id": "f9-unknown", "x-timestamp": "2026-10-24T12:00:00Z" } } as never,
        { identityState: idState },
      ).ok,
    ).toBe(false);
    expect(
      handleIdentity(srvState, "/identity/agents", "POST", {
        agent: {
          ...seedAgentRecord("f9-norm", k),
          capabilities: undefined as unknown as readonly [],
        },
      }).ok,
    ).toBe(true);
    expect(
      handleIdentity(srvState, "/identity/grants/g-missing/vc", "POST", {
        issuerId: "urn:cognate:issuer:test",
        issuerName: "Test Issuer",
        credentialId: "urn:uuid:1",
        verificationMethod: "urn:cognate:issuer:test#key-1",
      }).ok,
    ).toBe(false);
  });

  it("21. N1: allowTestOnlyRoots is a context option only, refuses derived test roots on the production entrypoint when COGNATE_ALLOW_TEST_ONLY_ROOTS is set, and logs a startup warning when accepted", async () => {
    const { spawn } = await import("node:child_process");
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join, resolve } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const { loadTenantRootsConfig } = await import("../src/middleware/signature.js");
    const { TEST_ONLY_TENANT_ROOTS, TEST_ONLY_TENANT_ROOTS_PATH } = await import(
      "./fixtures/test-only-tenant-roots.js"
    );

    const tmpDir = mkdtempSync(join(tmpdir(), "cognate-n1-"));
    const derivedEntry = TEST_ONLY_TENANT_ROOTS.find((r) => r.tenantId === "tenant-b")!;
    const derivedConfigPath = join(tmpDir, "operator-roots.json");
    writeFileSync(
      derivedConfigPath,
      JSON.stringify({
        version: 1,
        roots: [
          {
            tenantId: derivedEntry.tenantId,
            kid: derivedEntry.kid,
            publicKey: derivedEntry.publicKey,
            actorId: derivedEntry.actorId,
          },
        ],
      }),
      "utf8",
    );

    const prevEnvFlag = process.env.COGNATE_ALLOW_TEST_ONLY_ROOTS;
    process.env.COGNATE_ALLOW_TEST_ONLY_ROOTS = "true";
    try {
      // (a) Production entrypoint (dist/index.js) with COGNATE_ALLOW_TEST_ONLY_ROOTS=true and a derived test root refuses at startup
      const testDir = fileURLToPath(new URL(".", import.meta.url));
      const entrypointPath = resolve(testDir, "../dist/index.js");
      const dataDir = join(tmpDir, "data");
      const prodResult = await new Promise<{
        exitCode: number | null;
        listening: boolean;
        output: string;
      }>((resolvePromise) => {
        const child = spawn(process.execPath, [entrypointPath], {
          cwd: resolve(testDir, "../../.."),
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            NODE_ENV: "production",
            HOST: "127.0.0.1",
            PORT: "0",
            COGNATE_DATA_DIR: dataDir,
            COGNATE_TENANT_ROOTS_PATH: derivedConfigPath,
            COGNATE_ALLOW_TEST_ONLY_ROOTS: "true",
          },
        });
        let output = "";
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const finish = (res: { exitCode: number | null; listening: boolean; output: string }) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          try {
            child.kill();
          } catch {
            // ignore
          }
          resolvePromise(res);
        };
        child.stdout.on("data", (chunk: Buffer) => {
          output += chunk.toString("utf8");
          if (output.includes("Cognate API listening")) {
            finish({ exitCode: null, listening: true, output });
          }
        });
        child.stderr.on("data", (chunk: Buffer) => {
          output += chunk.toString("utf8");
        });
        child.on("exit", (code) => {
          finish({ exitCode: code, listening: false, output });
        });
        timer = setTimeout(() => {
          finish({ exitCode: null, listening: false, output });
        }, 6000);
        timer.unref();
      });

      expect(prodResult.listening).toBe(false);
      expect(prodResult.exitCode).not.toBe(0);
      expect(prodResult.output).toContain("auth.test-only-root-key-forbidden");

      // (b) With COGNATE_ALLOW_TEST_ONLY_ROOTS=true and no option, loadTenantRootsConfig and createCognateServer refuse
      expect(() =>
        loadTenantRootsConfig(derivedConfigPath, {
          env: { COGNATE_ALLOW_TEST_ONLY_ROOTS: "true" },
        }),
      ).toThrowError(
        expect.objectContaining({
          code: "auth.test-only-root-key-forbidden",
        }),
      );

      const { store } = createFakeEventStore();
      expect(() =>
        createCognateServer({
          state: {
            registry: createModelRegistry(),
            identity: createIdentityRegistry(),
            prompts: createPromptStore(),
          },
          port: 0,
          host: "127.0.0.1",
          eventStore: store as ServerContext["eventStore"],
          signedRequests: "enforce",
          tenantRootsPath: derivedConfigPath,
        }),
      ).toThrowError(
        expect.objectContaining({
          code: "auth.test-only-root-key-forbidden",
        }),
      );

      // (c) Explicit allowTestOnlyRoots: false can never be overridden by COGNATE_ALLOW_TEST_ONLY_ROOTS=true
      expect(() =>
        loadTenantRootsConfig(TEST_ONLY_TENANT_ROOTS_PATH, {
          allowTestOnlyRoots: false,
          env: { COGNATE_ALLOW_TEST_ONLY_ROOTS: "true" },
        }),
      ).toThrowError(
        expect.objectContaining({
          code: "auth.test-only-root-key-forbidden",
        }),
      );

      expect(() =>
        createCognateServer({
          state: {
            registry: createModelRegistry(),
            identity: createIdentityRegistry(),
            prompts: createPromptStore(),
          },
          port: 0,
          host: "127.0.0.1",
          eventStore: store as ServerContext["eventStore"],
          signedRequests: "enforce",
          tenantRootsPath: TEST_ONLY_TENANT_ROOTS_PATH,
          allowTestOnlyRoots: false,
        }),
      ).toThrowError(
        expect.objectContaining({
          code: "auth.test-only-root-key-forbidden",
        }),
      );

      // (d) Whenever test-only roots are accepted via allowTestOnlyRoots: true, a loud startup warning is logged
      const warnMessages: string[] = [];
      const origWarn = console.warn;
      console.warn = (...args: unknown[]) => {
        warnMessages.push(args.map((a) => String(a)).join(" "));
      };
      try {
        loadTenantRootsConfig(TEST_ONLY_TENANT_ROOTS_PATH, { allowTestOnlyRoots: true });
      } finally {
        console.warn = origWarn;
      }
      expect(warnMessages.some((msg) => /test-only/i.test(msg) && /warning/i.test(msg))).toBe(true);
    } finally {
      if (prevEnvFlag === undefined) {
        delete process.env.COGNATE_ALLOW_TEST_ONLY_ROOTS;
      } else {
        process.env.COGNATE_ALLOW_TEST_ONLY_ROOTS = prevEnvFlag;
      }
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("22. N1b: a fixture root public key placed under another tenant id is refused at startup", async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { loadTenantRootsConfig, validateTenantRootsList } = await import(
      "../src/middleware/signature.js"
    );
    const { TEST_ONLY_TENANT_ROOTS } = await import("./fixtures/test-only-tenant-roots.js");

    const customActorId = `sha256:${sha256Hex("custom-prod-root-actor")}` as ActorId;
    const tmpDir = mkdtempSync(join(tmpdir(), "cognate-n1b-"));
    try {
      // Every fixture root key placed under a non-fixture tenant id with a custom actorId and no testOnly flag is refused
      for (const fixtureEntry of TEST_ONLY_TENANT_ROOTS) {
        const relabelledEntry = {
          tenantId: `prod-relabelled-${fixtureEntry.tenantId}`,
          kid: fixtureEntry.kid,
          publicKey: fixtureEntry.publicKey,
          actorId: customActorId,
        };

        expect(
          () => validateTenantRootsList([relabelledEntry]),
          `relabelled fixture key from ${fixtureEntry.tenantId} must be refused`,
        ).toThrowError(
          expect.objectContaining({
            code: "auth.test-only-root-key-forbidden",
          }),
        );

        const relabelPath = join(tmpDir, `relabel-${fixtureEntry.tenantId}.json`);
        writeFileSync(
          relabelPath,
          JSON.stringify({ version: 1, roots: [relabelledEntry] }),
          "utf8",
        );

        expect(
          () => loadTenantRootsConfig(relabelPath),
          `loadTenantRootsConfig on relabelled ${fixtureEntry.tenantId}`,
        ).toThrowError(
          expect.objectContaining({
            code: "auth.test-only-root-key-forbidden",
          }),
        );

        const { store } = createFakeEventStore();
        expect(
          () =>
            createCognateServer({
              state: {
                registry: createModelRegistry(),
                identity: createIdentityRegistry(),
                prompts: createPromptStore(),
              },
              port: 0,
              host: "127.0.0.1",
              eventStore: store as ServerContext["eventStore"],
              signedRequests: "enforce",
              tenantRootsPath: relabelPath,
            }),
          `createCognateServer on relabelled ${fixtureEntry.tenantId}`,
        ).toThrowError(
          expect.objectContaining({
            code: "auth.test-only-root-key-forbidden",
          }),
        );
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("23. N2: replay check is O(1) on every path with constant store work across store sizes and prunes only on recordVerified", () => {
    const activeKey = makeDeterministicKeyPair("n2-active");
    const inactiveKey = makeDeterministicKeyPair("n2-inactive");
    const oldKey = makeDeterministicKeyPair("n2-old");
    const otherKey = makeDeterministicKeyPair("n2-other");

    let identity = createIdentityRegistry();
    identity = addAgentToState(
      identity,
      seedAgentRecord("n2-active", activeKey, { revokedKids: [oldKey.kid] }),
    );
    identity = addAgentToState(
      identity,
      seedAgentRecord("n2-inactive", inactiveKey, { status: "revoked" }),
    );

    const nowMs = Date.parse("2026-10-24T12:00:00.000Z");
    const nowIso = new Date(nowMs).toISOString();
    const rawBody = Buffer.from(jcsStringify({ model: makeModelRecord("m-n2", "n2-active") }), "utf8");
    const replayedNonce = randomBytes(16).toString("base64url");

    function makeHeaders(overrides: {
      agentId: string;
      timestamp?: string;
      nonce?: string;
      kid?: string;
      keyPair?: TestKeyPair;
      signPath?: string;
    }) {
      const ts = overrides.timestamp ?? nowIso;
      const nonce = overrides.nonce ?? randomBytes(16).toString("base64url");
      const kp = overrides.keyPair ?? activeKey;
      const kid = overrides.kid ?? kp.kid;
      const canonical = buildCanonicalRequest({
        method: "POST",
        path: overrides.signPath ?? "/registry/models",
        bodyBytes: rawBody,
        timestamp: ts,
        nonce,
        agentId: overrides.agentId,
        kid,
      });
      const sig = signCanonicalString(canonical, kp.seedHex);
      return {
        "x-agent-id": overrides.agentId,
        "x-timestamp": ts,
        "x-nonce": nonce,
        "x-key-id": kid,
        "x-signature": sig,
      };
    }

    const refusalCases: Array<{
      name: string;
      expectedReason: string;
      headers: () => Record<string, string>;
    }> = [
      {
        name: "invalid-signature",
        expectedReason: "invalid-signature",
        headers: () => makeHeaders({ agentId: "n2-active", signPath: "/registry/other" }),
      },
      {
        name: "replay-detected",
        expectedReason: "replay-detected",
        headers: () => makeHeaders({ agentId: "n2-active", nonce: replayedNonce }),
      },
      {
        name: "unknown-principal",
        expectedReason: "unknown-principal",
        headers: () => makeHeaders({ agentId: "n2-unknown-agent" }),
      },
      {
        name: "inactive-agent",
        expectedReason: "inactive-agent",
        headers: () => makeHeaders({ agentId: "n2-inactive", keyPair: inactiveKey }),
      },
      {
        name: "revoked-kid",
        expectedReason: "revoked-kid",
        headers: () => makeHeaders({ agentId: "n2-active", keyPair: oldKey }),
      },
      {
        name: "kid-mismatch",
        expectedReason: "kid-mismatch",
        headers: () => makeHeaders({ agentId: "n2-active", kid: otherKey.kid, keyPair: otherKey }),
      },
      {
        name: "root-kid-mismatch",
        expectedReason: "root-kid-mismatch",
        headers: () => makeHeaders({ agentId: ROOT_ACTOR_ID, kid: otherKey.kid, keyPair: otherKey }),
      },
      {
        name: "stale-timestamp",
        expectedReason: "stale-timestamp",
        headers: () =>
          makeHeaders({
            agentId: "n2-active",
            timestamp: new Date(nowMs - 360_000).toISOString(),
          }),
      },
    ];

    function countRefusalStoreWork(storeSize: number) {
      const replayStore = createReplayStore();
      replayStore.recordVerified("n2-active", replayedNonce, nowMs, nowMs);
      for (let i = 0; i < storeSize; i++) {
        replayStore.recordVerified(
          `n2-fill-${i}`,
          `nonce-${i}-xxxxxxxxxxxxxxxx`,
          nowMs - 10_000,
          nowMs - 10_000,
        );
      }
      expect(replayStore.size()).toBe(storeSize + 1);

      const results: Record<
        string,
        { hasSeenCalls: number; mapGetCalls: number; mapEntriesIterated: number }
      > = {};

      const origHasSeen = replayStore.hasSeen.bind(replayStore);
      const origMapGet = Map.prototype.get;
      const origMapIterator = Map.prototype[Symbol.iterator];

      for (const tc of refusalCases) {
        const headers = tc.headers();
        let hasSeenCalls = 0;
        let mapGetCalls = 0;
        let mapEntriesIterated = 0;

        replayStore.hasSeen = (agentId: string, nonce: string, now?: number) => {
          hasSeenCalls += 1;
          return origHasSeen(agentId, nonce, now);
        };
        Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
          if (typeof key === "string" && key.includes(":")) {
            mapGetCalls += 1;
          }
          return origMapGet.call(this, key);
        };
        Map.prototype[Symbol.iterator] = function (this: Map<unknown, unknown>) {
          const iter = origMapIterator.call(this);
          return {
            next() {
              const step = iter.next();
              if (!step.done) {
                mapEntriesIterated += 1;
              }
              return step;
            },
            [Symbol.iterator]() {
              return this;
            },
          };
        } as typeof origMapIterator;

        try {
          const res = verifySignedRequest({
            method: "POST",
            rawUrl: "/registry/models",
            headers,
            rawBody,
            identity,
            tenantRoots: TEST_ONLY_TENANT_ROOTS,
            replayStore,
            mode: "enforce",
            logUntilMs: null,
            nowMs,
          });
          expect(res.ok, tc.name).toBe(false);
          if (!res.ok) {
            expect(res.reason, tc.name).toBe(tc.expectedReason);
          }
        } finally {
          replayStore.hasSeen = origHasSeen;
          Map.prototype.get = origMapGet;
          Map.prototype[Symbol.iterator] = origMapIterator;
        }

        results[tc.name] = { hasSeenCalls, mapGetCalls, mapEntriesIterated };
      }
      return { replayStore, results };
    }

    const small = countRefusalStoreWork(100);
    const large = countRefusalStoreWork(5000);

    for (const tc of refusalCases) {
      // Every refusal path executes exactly 1 O(1) lookup and 0 map iterations regardless of store size
      expect(large.results[tc.name], `${tc.name} large store work`).toEqual({
        hasSeenCalls: 1,
        mapGetCalls: 1,
        mapEntriesIterated: 0,
      });
      expect(large.results[tc.name], `${tc.name} constant work 100 vs 5000`).toEqual(
        small.results[tc.name],
      );
    }

    // Pruning runs in recordVerified (after verification succeeds) and removes expired nonces
    const afterExpiryMs = nowMs + 600_000;
    large.replayStore.recordVerified(
      "n2-active",
      randomBytes(16).toString("base64url"),
      afterExpiryMs,
      afterExpiryMs,
    );
    expect(large.replayStore.size()).toBe(1);
  });

  it("24. N3: @cognate/node vitest functions coverage threshold is ratcheted to at least 96", () => {
    const vitestConfigPath = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "vitest.config.ts",
    );
    const vitestConfigText = readFileSync(vitestConfigPath, "utf8");
    const fnMatch = /functions:\s*(\d+)/.exec(vitestConfigText);
    expect(fnMatch).not.toBeNull();
    const fnFloor = Number(fnMatch?.[1] ?? 0);
    expect(fnFloor).toBeGreaterThanOrEqual(96);
  });

  it("25. D: README, SECURITY.md, HANDBOOK.md and the handbook security page document the tenant root's standing powers and the test-seed refusal", () => {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
    for (const relPath of [
      "README.md",
      "SECURITY.md",
      "HANDBOOK.md",
      "site/src/content/docs/handbook/security.md",
    ] as const) {
      const text = readFileSync(resolve(repoRoot, relPath), "utf8");
      expect(text, `${relPath} must state the tenant root keeps its recovery powers after bootstrap`).toMatch(
        /keeps its recovery powers after bootstrap/i,
      );
      expect(text, `${relPath} must list the root's rotate, revoke and approve powers`).toMatch(
        /rotates a human or agent principal's key, revokes any principal, and approves non-delegate grants/i,
      );
      expect(text, `${relPath} must state what rotating a human delegate's key means`).toMatch(
        /after the root rotates a human delegate's key, the root holds that delegate's authority, including minting new delegates/i,
      );
      expect(text, `${relPath} must state that revoking every delegate reopens direct minting`).toMatch(
        /if the root revokes every active `delegate`, the tenant again has no active `delegate`, so the root can again mint one directly/i,
      );
      expect(text, `${relPath} must forbid test-seed roots in production`).toMatch(
        /A root derived from a test seed must never be configured in production\./,
      );
      expect(text, `${relPath} must state the limit of the startup refusal`).toMatch(
        /refuses the repository's own test root keys at startup \(`auth\.test-only-root-key-forbidden`\) unless a test harness sets `allowTestOnlyRoots: true`, but it cannot recognise a root derived from any other seed/i,
      );
      expect(text, `${relPath} must not claim the root has no power after bootstrap`).not.toMatch(
        /no power after bootstrap/i,
      );
    }
  });

  it(
    "26. ek: recordVerified pruning work per request is bounded and independent of unexpired store size (100 vs 100,000 entries)",
    () => {
      const activeKey = makeDeterministicKeyPair("ek-active");
      let identity = createIdentityRegistry();
      identity = addAgentToState(identity, seedAgentRecord("ek-active", activeKey));

      const baseNowMs = Date.parse("2026-10-24T12:00:00.000Z");
      const rawBody = Buffer.from(
        jcsStringify({ model: makeModelRecord("m-ek", "ek-active") }),
        "utf8",
      );

      function measureSuccessfulRequestWork(unexpiredCount: number) {
        const replayStore = createReplayStore();
        for (let i = 0; i < unexpiredCount; i++) {
          const offsetMs = (i % 5) * 50_000;
          replayStore.recordVerified(
            "ek-active",
            `seed-nonce-${i}-xxxxxxxxxxxxxxxx`,
            baseNowMs + offsetMs,
            baseNowMs,
          );
        }
        expect(replayStore.size()).toBe(unexpiredCount);

        const origGet = Map.prototype.get;
        const origSet = Map.prototype.set;
        const origDelete = Map.prototype.delete;
        const origIterator = Map.prototype[Symbol.iterator];

        let mapGetCalls = 0;
        let mapSetCalls = 0;
        let mapDeleteCalls = 0;
        let mapEntriesIterated = 0;

        Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
          if (typeof key === "string" && key.includes(":")) {
            mapGetCalls += 1;
          }
          return origGet.call(this, key);
        };
        Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
          if (typeof key === "string" && key.includes(":")) {
            mapSetCalls += 1;
          }
          return origSet.call(this, key, value);
        };
        Map.prototype.delete = function (this: Map<unknown, unknown>, key: unknown) {
          if (typeof key === "string" && key.includes(":")) {
            mapDeleteCalls += 1;
          }
          return origDelete.call(this, key);
        };
        Map.prototype[Symbol.iterator] = function (this: Map<unknown, unknown>) {
          const iter = origIterator.call(this);
          return {
            next() {
              const step = iter.next();
              if (!step.done) {
                mapEntriesIterated += 1;
              }
              return step;
            },
            [Symbol.iterator]() {
              return this;
            },
          };
        } as typeof origIterator;

        try {
          replayStore.recordVerified(
            "ek-active",
            "measured-direct-nonce-xxxxxxxxxxxx",
            baseNowMs,
            baseNowMs + 1_000,
          );
        } finally {
          Map.prototype.get = origGet;
          Map.prototype.set = origSet;
          Map.prototype.delete = origDelete;
          Map.prototype[Symbol.iterator] = origIterator;
        }

        const directRecordOps = {
          mapGetCalls,
          mapSetCalls,
          mapDeleteCalls,
          mapEntriesIterated,
        };

        // Also measure a full verified request via verifySignedRequest
        mapGetCalls = 0;
        mapSetCalls = 0;
        mapDeleteCalls = 0;
        mapEntriesIterated = 0;

        const reqTsMs = baseNowMs + 2_000;
        const reqTsIso = new Date(reqTsMs).toISOString();
        const reqNonce = "measured-signed-nonce-xxxxxxxxxxxx";
        const canonical = buildCanonicalRequest({
          method: "POST",
          path: "/registry/models",
          bodyBytes: rawBody,
          timestamp: reqTsIso,
          nonce: reqNonce,
          agentId: "ek-active",
          kid: activeKey.kid,
        });
        const sig = signCanonicalString(canonical, activeKey.seedHex);

        Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
          if (typeof key === "string" && key.includes(":")) {
            mapGetCalls += 1;
          }
          return origGet.call(this, key);
        };
        Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
          if (typeof key === "string" && key.includes(":")) {
            mapSetCalls += 1;
          }
          return origSet.call(this, key, value);
        };
        Map.prototype.delete = function (this: Map<unknown, unknown>, key: unknown) {
          if (typeof key === "string" && key.includes(":")) {
            mapDeleteCalls += 1;
          }
          return origDelete.call(this, key);
        };
        Map.prototype[Symbol.iterator] = function (this: Map<unknown, unknown>) {
          const iter = origIterator.call(this);
          return {
            next() {
              const step = iter.next();
              if (!step.done) {
                mapEntriesIterated += 1;
              }
              return step;
            },
            [Symbol.iterator]() {
              return this;
            },
          };
        } as typeof origIterator;

        try {
          const verified = verifySignedRequest({
            method: "POST",
            rawUrl: "/registry/models",
            headers: {
              "x-agent-id": "ek-active",
              "x-timestamp": reqTsIso,
              "x-nonce": reqNonce,
              "x-key-id": activeKey.kid,
              "x-signature": sig,
            },
            rawBody,
            identity,
            tenantRoots: TEST_ONLY_TENANT_ROOTS,
            replayStore,
            mode: "enforce",
            logUntilMs: null,
            nowMs: reqTsMs,
          });
          expect(verified.ok).toBe(true);
        } finally {
          Map.prototype.get = origGet;
          Map.prototype.set = origSet;
          Map.prototype.delete = origDelete;
          Map.prototype[Symbol.iterator] = origIterator;
        }

        const verifiedRequestOps = {
          mapGetCalls,
          mapSetCalls,
          mapDeleteCalls,
          mapEntriesIterated,
        };

        return { replayStore, directRecordOps, verifiedRequestOps };
      }

      const small = measureSuccessfulRequestWork(100);
      const large = measureSuccessfulRequestWork(100_000);

      expect(large.directRecordOps).toEqual({
        mapGetCalls: 0,
        mapSetCalls: 1,
        mapDeleteCalls: 0,
        mapEntriesIterated: 0,
      });
      expect(large.directRecordOps).toEqual(small.directRecordOps);

      expect(large.verifiedRequestOps).toEqual({
        mapGetCalls: 1,
        mapSetCalls: 1,
        mapDeleteCalls: 0,
        mapEntriesIterated: 0,
      });
      expect(large.verifiedRequestOps).toEqual(small.verifiedRequestOps);

      // Out-of-order expiry and partial pruning: only expired entries are dropped, oldest first
      const mixedStore = createReplayStore();
      // Inserted first with future timestamp (+299 s -> expires at +599.000 s)
      mixedStore.recordVerified("ek-active", "nonce-future-299s-xxxxxxxx", baseNowMs + 299_000, baseNowMs);
      // Inserted second with current timestamp (+0 s -> expires at +300.000 s)
      mixedStore.recordVerified("ek-active", "nonce-now-300s-xxxxxxxxxxx", baseNowMs, baseNowMs);
      // Inserted third with +100 s timestamp (-> expires at +400.000 s)
      mixedStore.recordVerified("ek-active", "nonce-mid-400s-xxxxxxxxxxx", baseNowMs + 100_000, baseNowMs);
      // Re-record an entry with a later expiry to verify stale heap entries do not evict fresh ones
      mixedStore.recordVerified("ek-active", "nonce-rerecorded-xxxxxxxxx", baseNowMs, baseNowMs);
      mixedStore.recordVerified(
        "ek-active",
        "nonce-rerecorded-xxxxxxxxx",
        baseNowMs + 200_000,
        baseNowMs,
      );
      expect(mixedStore.size()).toBe(4);

      // At exact +300.000 s, none of the 4 entries has expired (inclusive boundary)
      mixedStore.recordVerified(
        "ek-active",
        "nonce-at-300s-exact-xxxxxx",
        baseNowMs + 300_000,
        baseNowMs + 300_000,
      );
      expect(mixedStore.size()).toBe(5);
      expect(mixedStore.hasSeen("ek-active", "nonce-now-300s-xxxxxxxxxxx", baseNowMs + 300_000)).toBe(
        true,
      );

      // At +300.001 s, only nonce-now-300s-xxxxxxxxxxx has expired; the re-recorded key and future keys remain
      mixedStore.recordVerified(
        "ek-active",
        "nonce-at-300s-plus-1ms-xxx",
        baseNowMs + 300_001,
        baseNowMs + 300_001,
      );
      expect(mixedStore.hasSeen("ek-active", "nonce-now-300s-xxxxxxxxxxx", baseNowMs + 300_001)).toBe(
        false,
      );
      expect(mixedStore.hasSeen("ek-active", "nonce-rerecorded-xxxxxxxxx", baseNowMs + 300_001)).toBe(
        true,
      );
      expect(mixedStore.hasSeen("ek-active", "nonce-mid-400s-xxxxxxxxxxx", baseNowMs + 300_001)).toBe(
        true,
      );
      expect(
        mixedStore.hasSeen("ek-active", "nonce-future-299s-xxxxxxxx", baseNowMs + 599_000),
      ).toBe(true);
    },
    120_000,
  );
});
