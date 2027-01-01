// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
/**
 * Cognate HTTP API Server
 */

import { createServer, type IncomingMessage, type ServerResponse } from "http";
import type {
  ActorId,
  Agent,
  Capability,
  CapabilityGrant,
  CapabilityKind,
  HashId,
  Model,
  ModelVersionStatus,
  Output,
  Policy,
  Prompt,
  SignedRequestsMode,
  TenantRootKeyEntry,
  Timestamp,
} from "@cognate/types";
import type { EvaluationContext } from "@cognate/policy";
import type { DomainEvent, EventStore } from "@mcptoolshop/attestia/event-store";
import { getActiveCapabilities, getAgent, hasCapability } from "@cognate/agent-identity";
import {
  RegistryError,
  attestEvaluation,
  attestRegisterVersion,
  attestTransitionVersion,
  validateHashedIdentifiers,
  type RequireEvaluationCitations,
} from "@cognate/model-registry";
import { attestLogOutput, attestLogPrompt, logOutput, logPrompt } from "@cognate/prompt-store";
import { handleHealth } from "./routes/health.js";
import { handlePolicy } from "./routes/policy.js";
import { handleRegistry } from "./routes/registry.js";
import { EVALUATIONS_PATH, parseEvaluationRequest } from "./routes/evaluations.js";
import { handleIdentity } from "./routes/identity.js";
import { handlePrompts } from "./routes/prompts.js";
import { checkRateLimit, createRateLimitState, type RateLimitConfig } from "./middleware/rate-limit.js";
import {
  MAX_BODY_BYTES,
  TenantRootsConfigError,
  UNIFORM_UNAUTHENTICATED_BODY,
  createReplayStore,
  isJcsCanonicalJsonBytes,
  isValidPublicKeyBase64Url,
  loadTenantRootsConfig,
  normalizeRequestPathname,
  validateSignedRequestsConfig,
  validateTenantRootsList,
  verifySignedRequestAsync,
  type PluggableReplayStore,
  type VerifiedPrincipal,
} from "./middleware/signature.js";
import type { SnapshotPaths, SnapshotState } from "./snapshot.js";
import { applyAttestedVersion, createSnapshotCommits } from "./snapshot-commits.js";
import { recordDeployCheck, resolveDeployRelease, type ReleaseFailOn } from "./release-gate.js";
import { createEventProofIndex, proofErrorBody, statusForProof } from "./event-proof.js";
import {
  idMismatch,
  refuseForeignRecord,
  refuseHiddenAgent,
  refuseHiddenGrant,
  refuseHiddenModel,
  refuseHiddenPrompt,
  refuseHiddenVersion,
  type Refusal,
} from "./tenant.js";

export interface ServerState extends SnapshotState {}

export interface AuthLogEntry {
  readonly level: "warn";
  readonly method: string;
  readonly pathname: string;
  readonly agentId: string;
  readonly code: string;
  readonly reason?: string;
}

export interface ServerContext {
  readonly state: ServerState;
  readonly port: number;
  readonly host: string;
  /**
   * Attestia's append-only log. The governance acts append here.
   * `readAll` serves the inclusion proof. A store without it cannot prove.
   */
  readonly eventStore: Pick<EventStore, "append"> &
    Partial<Pick<EventStore, "readAll" | "globalPosition" | "subscribeAll">>;
  /** Registry, grants, and prompts. Absent in tests that do not restart. */
  readonly snapshots?: SnapshotPaths;
  /**
   * RepoMesh release check. The process entry wires this. Tests omit it.
   * The second argument is the release name on the deploy request.
   */
  readonly verifyRelease?: (repo: string, version: string) => Promise<{ status: string }>;
  /** `fail` allows UNVERIFIED. Omission allows only PASS. */
  readonly releaseFailOn?: ReleaseFailOn;
  /**
   * Which version transitions must cite recorded evaluations: `false` (default, none), `"decisions"` (approve and
   * reject) or `"all"`. The entry point reads it from COGNATE_REQUIRE_EVALUATION_CITATIONS.
   */
  readonly requireEvaluationCitations?: RequireEvaluationCitations;
  /**
   * Request signature enforcement mode: `"enforce"` (default) or `"log"`.
   * `"log"` requires `signedRequestsLogUntil` set to a future RFC 3339 UTC timestamp at most 14 days away.
   */
  readonly signedRequests?: SignedRequestsMode;
  /**
   * Mandatory RFC 3339 UTC sunset timestamp when `signedRequests === "log"`.
   */
  readonly signedRequestsLogUntil?: string;
  /**
   * Optional explicit per-tenant root public key entries supplied by the operator.
   */
  readonly tenantRoots?: readonly TenantRootKeyEntry[];
  /**
   * Optional path to an operator-supplied per-tenant root public key JSON configuration file
   * (or set `COGNATE_TENANT_ROOTS_PATH`). Required in `"enforce"` mode when `tenantRoots` is not passed.
   */
  readonly tenantRootsPath?: string;
  /**
   * Explicit test-only flag allowing test fixture root keys (`testOnly: true` or test-seed keys).
   */
  readonly allowTestOnlyRoots?: boolean;
  /**
   * Optional pluggable `(agentId, nonce)` replay store (supports sync or async
   * backends such as Redis/SQLite for multi-replica deployments). Defaults to
   * an in-memory 600 s store per server instance.
   */
  readonly replayStore?: PluggableReplayStore;
  /**
   * Optional server-side callback for sanitized authentication and `log`-mode warnings.
   */
  readonly onAuthLog?: (entry: AuthLogEntry) => void;
  /**
   * Optional clock provider returning epoch milliseconds (defaults to `Date.now`).
   * Enables deterministic testing of time windows, rate limits, and sunset expiry.
   */
  readonly nowFn?: () => number;
}

const rateLimitBuckets = new Map<string, ReturnType<typeof createRateLimitState>>();

const rateLimits: Record<string, RateLimitConfig> = {
  default: { maxTokens: 100, refillRate: 10 },
  "/policy/evaluate": { maxTokens: 100, refillRate: 10 },
  "/registry/models": { maxTokens: 10, refillRate: 1 },
  "/registry/versions": { maxTokens: 10, refillRate: 1 },
  "/identity/agents": { maxTokens: 10, refillRate: 1 },
  "/identity/grants": { maxTokens: 10, refillRate: 1 },
  "/prompts": { maxTokens: 1000, refillRate: 100 },
  "/events": { maxTokens: 100, refillRate: 10 },
};

function getRateLimitConfig(pathname: string): { prefix: string; config: RateLimitConfig } {
  for (const [prefix, config] of Object.entries(rateLimits)) {
    if (pathname === prefix || pathname.startsWith(prefix)) return { prefix, config };
  }
  return { prefix: "default", config: rateLimits.default };
}

function checkRateLimitForAgent(agentId: string, pathname: string, nowMs: number): { allowed: boolean; retryAfter?: number } {
  const { prefix, config } = getRateLimitConfig(pathname);
  const bucketKey = agentId + ":" + prefix;
  let state = rateLimitBuckets.get(bucketKey);
  if (!state) {
    state = createRateLimitState();
    state.tokens = config.maxTokens;
    rateLimitBuckets.set(bucketKey, state);
  }
  const result = checkRateLimit(state, config, nowMs);
  if (!result.allowed) {
    const retryAfter = Math.ceil((1 - result.state.tokens) / config.refillRate);
    return { allowed: false, retryAfter };
  }
  rateLimitBuckets.set(bucketKey, result.state);
  return { allowed: true };
}

/**
 * FIFO keyed async mutex. Ensures concurrent mutations sharing a key execute
 * sequentially without error-poisoning subsequent callers or leaking map entries.
 */
function createKeyedLock() {
  const tails = new Map<string, Promise<void>>();
  return async function withLock<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextTail = prev.then(() => gate);
    tails.set(key, nextTail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (tails.get(key) === nextTail) {
        tails.delete(key);
      }
    }
  };
}

type RawBodyReadResult =
  | { readonly ok: true; readonly body: Buffer }
  | { readonly ok: false };

function readRawBody(req: IncomingMessage): Promise<RawBodyReadResult> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      total += buf.length;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        resolve({ ok: false });
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (!settled) {
        settled = true;
        resolve({ ok: true, body: Buffer.concat(chunks) });
      }
    });
    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

function sendActorMismatch(res: ServerResponse, field: string): void {
  sendJson(res, 403, {
    error: "auth.actor-mismatch",
    code: "auth.actor-mismatch",
    message: `${field} must match the authenticated signer.`,
    hint: "Sign the request with the key belonging to the actor named in the request body.",
  });
}

function sendMissingCapability(
  res: ServerResponse,
  required: readonly CapabilityKind[],
  action: string,
): void {
  const label = required.join(" or ");
  sendJson(res, 403, {
    error: "auth.missing-capability",
    code: "auth.missing-capability",
    message: `${action} requires the ${label} capability.`,
    hint: `Grant an active ${label} capability to the caller via POST /identity/grants.`,
  });
}

function isCapabilityWithinTimeWindow(cap: Capability, nowMs: number): boolean {
  for (const constraint of cap.constraints ?? []) {
    if (constraint.kind === "time-window") {
      const startMs = Date.parse(constraint.start);
      const endMs = Date.parse(constraint.end);
      if (Number.isNaN(startMs) || Number.isNaN(endMs) || nowMs < startMs || nowMs > endMs) {
        return false;
      }
    }
  }
  return true;
}

function capabilityMatchesModelScope(cap: Capability, targetModelId: string): boolean {
  const scope = cap.scope as Capability["scope"] | "*" | undefined;
  if (scope === undefined || scope === "*" || scope.kind === "unlimited") {
    return true;
  }
  if (scope.kind === "model") {
    return scope.modelId === targetModelId;
  }
  return true;
}

function hasAuthorizedCapability(
  identity: ServerState["identity"],
  caller: VerifiedPrincipal,
  allowedKinds: readonly CapabilityKind[],
  nowMs: number,
  targetModelId?: string,
): boolean {
  if (caller.isTenantRoot) return true;
  const nowIso = new Date(nowMs).toISOString() as Timestamp;
  const activeCaps = getActiveCapabilities(identity, caller.agentId, nowIso);
  return activeCaps.some(
    (cap) =>
      allowedKinds.includes(cap.kind) &&
      isCapabilityWithinTimeWindow(cap, nowMs) &&
      (targetModelId === undefined || capabilityMatchesModelScope(cap, targetModelId)),
  );
}

function resolveModelIdForVersion(
  registry: ServerState["registry"],
  versionId: string | null | undefined,
  tenantId: string,
): string | undefined {
  if (!versionId) return undefined;
  const stored = registry.versions[versionId];
  if (stored && stored.tenantId === tenantId) {
    return stored.modelId;
  }
  return versionId;
}

function checkHashedValue(res: ServerResponse, value: unknown, fieldPath: string): boolean {
  if (typeof value !== "string") return false;
  try {
    validateHashedIdentifiers(value, fieldPath);
    return false;
  } catch {
    sendJson(res, 400, {
      error: "PLAINTEXT_ACCOUNT_IDENTIFIER",
      code: "PLAINTEXT_ACCOUNT_IDENTIFIER",
      message: `Field '${fieldPath}' contains a plaintext account identifier. Sensitive fields must be hashed (e.g., 'sha256:...') before recording in the governance registry.`,
      hint: "Hash PII, file paths, emails, and raw identifiers with SHA-256 before passing to the registry.",
    });
    return true;
  }
}

const NOT_FOUND_CODES = new Set([
  "VERSION_NOT_FOUND",
  "MODEL_NOT_FOUND",
  "store.prompt-not-found",
  "identity.agent-not-found",
  "identity.grant-not-found",
  "vc.grant-not-found",
]);

function statusFor(code: string | undefined): number {
  if (code === "attestia.append-failed") return 503;
  if (code !== undefined && code.startsWith("auth.")) return 403;
  return code !== undefined && NOT_FOUND_CODES.has(code) ? 404 : 400;
}

function sanitizeRouteError(error: { code: string; message: string; hint: string }): {
  code: string;
  message: string;
  hint: string;
} {
  if (error.code === "attestia.append-failed") {
    return {
      code: error.code,
      message: "Attestia append failed.",
      hint: error.hint,
    };
  }
  return { code: error.code, message: error.message, hint: error.hint };
}

/** Sends the first refusal, if any. True when the request was answered. */
function refused(res: ServerResponse, ...checks: Array<Refusal | null>): boolean {
  const first = checks.find((c): c is Refusal => c !== null);
  if (first === undefined) return false;
  sendJson(res, first.status, first.body);
  return true;
}

function watchAppends(
  store: Pick<EventStore, "append">,
  unsigned = false,
): {
  eventId: () => string;
  eventStore: Pick<EventStore, "append">;
} {
  let eventId = "";
  return {
    eventId: () => eventId,
    eventStore: {
      append(streamId, events, options) {
        const decorated = unsigned
          ? events.map((ev) => ({
              ...ev,
              payload: { ...(ev.payload as Record<string, unknown>), unsigned: true },
            }))
          : events;
        const first = decorated[0] as DomainEvent | undefined;
        eventId = first?.metadata.eventId ?? "";
        return store.append(streamId, decorated, options);
      },
    },
  };
}

export function createCognateServer(ctx: ServerContext) {
  const nowFn = ctx.nowFn ?? (() => Date.now());
  const { mode: signedRequestsMode, logUntilMs } = validateSignedRequestsConfig(
    ctx.signedRequests ?? "enforce",
    ctx.signedRequestsLogUntil,
    nowFn(),
  );
  const allowTestOnlyRoots = ctx.allowTestOnlyRoots === true;
  let tenantRoots: readonly TenantRootKeyEntry[];
  if (ctx.tenantRoots !== undefined) {
    tenantRoots = validateTenantRootsList(ctx.tenantRoots, { allowTestOnlyRoots });
    if (signedRequestsMode === "enforce" && tenantRoots.length === 0) {
      throw new TenantRootsConfigError({
        code: "auth.missing-tenant-roots",
        message: "At least one tenant root public key is required in enforce mode.",
        hint: "Supply non-empty tenantRoots, tenantRootsPath, or COGNATE_TENANT_ROOTS_PATH.",
      });
    }
  } else if (
    ctx.tenantRootsPath !== undefined ||
    (process.env.COGNATE_TENANT_ROOTS_PATH?.trim() ?? "") !== "" ||
    signedRequestsMode === "enforce"
  ) {
    tenantRoots = loadTenantRootsConfig(ctx.tenantRootsPath, {
      allowTestOnlyRoots,
      requireNonEmpty: signedRequestsMode === "enforce",
    });
  } else {
    tenantRoots = [];
  }
  const replayStore: PluggableReplayStore = ctx.replayStore ?? createReplayStore();
  // Order a tenant's mutations through publication. Reserve globally unique IDs
  // before an append, so competing creates cannot both emit an event. Different
  // tenants and unrelated IDs never hold a shared slice lock during I/O.
  const withTenantLock = createKeyedLock();
  const withRecordLock = createKeyedLock();
  const withTenantRecord = <T>(
    tenantId: string,
    record: string,
    fn: () => Promise<T>,
  ): Promise<T> => withTenantLock(tenantId, () => withRecordLock(record, fn));

  const proofIndex = createEventProofIndex();
  let proofSubscription: { unsubscribe(): void } | null = null;

  function ensureProofIndexSubscribed(): void {
    if (proofSubscription || !ctx.eventStore.subscribeAll) return;
    proofSubscription = ctx.eventStore.subscribeAll((stored) => {
      if (proofIndex.isHydrated()) {
        proofIndex.appendOne(stored);
      }
    });
  }

  function syncProofIndex(): void {
    if (!ctx.eventStore.readAll) return;
    if (ctx.eventStore.globalPosition) {
      const head = ctx.eventStore.globalPosition();
      if (!proofIndex.isHydrated()) {
        ensureProofIndexSubscribed();
        proofIndex.syncFromSnapshot(ctx.eventStore.readAll());
        return;
      }
      if (head === proofIndex.size()) {
        return;
      }
      if (head > proofIndex.size()) {
        const delta = ctx.eventStore.readAll({ fromPosition: proofIndex.size() + 1 });
        proofIndex.appendBatch(delta);
        return;
      }
      proofIndex.syncFromSnapshot(ctx.eventStore.readAll());
      return;
    }
    proofIndex.syncFromSnapshot(ctx.eventStore.readAll());
  }

  const mutableState: ServerState = {
    registry: ctx.state.registry,
    identity: ctx.state.identity,
    prompts: ctx.state.prompts,
  };

  const commits = createSnapshotCommits(mutableState, ctx.snapshots);
  const flushSnapshots = commits.flush;

  const server = createServer(async (req, res) => {
    const rawUrl = req.url ?? "/";
    const method = req.method ?? "GET";
    const normalizedPath = normalizeRequestPathname(rawUrl);
    if (!normalizedPath.ok) {
      sendJson(res, 400, normalizedPath.error);
      return;
    }
    const pathname = normalizedPath.pathname;

    try {
      const rawRead = await readRawBody(req);
      if (!rawRead.ok) {
        sendJson(res, 413, {
          error: "auth.body-too-large",
          code: "auth.body-too-large",
          message: "Request body exceeds 1 MiB limit.",
        });
        return;
      }
      const rawBody = rawRead.body;

      if (pathname === "/health" && method === "GET") {
        handleHealth(res);
        return;
      }

      if (method === "GET" && !pathname.startsWith("/events/") && req.headers["x-agent-id"] === undefined) {
        sendJson(res, 404, { error: "Not found", path: pathname, method });
        return;
      }

      if (pathname.startsWith("/events/") && method === "GET") {
        let eventId = pathname.slice("/events/".length);
        try {
          eventId = decodeURIComponent(eventId);
        } catch {
          sendJson(res, 404, { error: "Not found", path: pathname, method });
          return;
        }
        if (eventId.length === 0 || eventId.includes("/")) {
          sendJson(res, 404, { error: "Not found", path: pathname, method });
          return;
        }
        const nowMs = nowFn();
        const authResult = await verifySignedRequestAsync({
          method,
          rawUrl,
          headers: req.headers,
          rawBody,
          identity: mutableState.identity,
          tenantRoots,
          replayStore,
          mode: signedRequestsMode,
          logUntilMs,
          nowMs,
          onLogModeWarning: (entry) => ctx.onAuthLog?.({ level: "warn", ...entry }),
        });
        if (!authResult.ok) {
          ctx.onAuthLog?.({
            level: "warn",
            method,
            pathname,
            agentId: typeof req.headers["x-agent-id"] === "string" ? req.headers["x-agent-id"] : "",
            code: "auth.unauthenticated",
            reason: authResult.reason,
          });
          sendJson(res, 401, UNIFORM_UNAUTHENTICATED_BODY);
          return;
        }
        const rateResult = checkRateLimitForAgent(authResult.principal.agentId, pathname, nowMs);
        if (!rateResult.allowed) {
          res.writeHead(429, {
            "Content-Type": "application/json",
            "Retry-After": String(rateResult.retryAfter ?? 60),
          });
          res.end(
            JSON.stringify({
              error: "rate-limit.exceeded",
              message: "Rate limit exceeded",
              retryAfter: rateResult.retryAfter,
            }),
          );
          return;
        }
        if (!hasAuthorizedCapability(mutableState.identity, authResult.principal, ["access-data"], nowMs)) {
          sendMissingCapability(res, ["access-data"], "Reading tenant event proofs");
          return;
        }
        if (!ctx.eventStore.readAll) {
          sendJson(res, 503, {
            code: "attestia.read-not-configured",
            message: "The event log cannot be read.",
            hint: "The process wires an Attestia store that can read the log.",
          });
          return;
        }
        try {
          syncProofIndex();
        } catch {
          sendJson(res, 503, {
            code: "attestia.read-failed",
            message: "Attestia read failed.",
            hint: "The event was not returned.",
          });
          return;
        }
        const tenantId = authResult.principal.tenantId;
        const proved = proofIndex.prove(eventId, tenantId);
        if (!proved.ok) {
          sendJson(res, statusForProof(proved.code), proofErrorBody(proved.code));
          return;
        }
        sendJson(res, 200, {
          event: proved.event,
          proof: proved.proof,
          root: proved.root,
          leafCount: proved.leafCount,
        });
        return;
      }

      if (method !== "POST") {
        const nowMs = nowFn();
        const authResult = await verifySignedRequestAsync({
          method,
          rawUrl,
          headers: req.headers,
          rawBody,
          identity: mutableState.identity,
          tenantRoots,
          replayStore,
          mode: signedRequestsMode,
          logUntilMs,
          nowMs,
          onLogModeWarning: (entry) => ctx.onAuthLog?.({ level: "warn", ...entry }),
        });
        if (!authResult.ok) {
          ctx.onAuthLog?.({
            level: "warn",
            method,
            pathname,
            agentId: typeof req.headers["x-agent-id"] === "string" ? req.headers["x-agent-id"] : "",
            code: "auth.unauthenticated",
            reason: authResult.reason,
          });
          sendJson(res, 401, UNIFORM_UNAUTHENTICATED_BODY);
          return;
        }
        sendJson(res, 404, { error: "Not found", path: pathname, method });
        return;
      }

      const nowMs = nowFn();
      const authResult = await verifySignedRequestAsync({
        method,
        rawUrl,
        headers: req.headers,
        rawBody,
        identity: mutableState.identity,
        tenantRoots,
        replayStore,
        mode: signedRequestsMode,
        logUntilMs,
        nowMs,
        onLogModeWarning: (entry) => ctx.onAuthLog?.({ level: "warn", ...entry }),
      });
      if (!authResult.ok) {
        ctx.onAuthLog?.({
          level: "warn",
          method,
          pathname,
          agentId: typeof req.headers["x-agent-id"] === "string" ? req.headers["x-agent-id"] : "",
          code: "auth.unauthenticated",
          reason: authResult.reason,
        });
        sendJson(res, 401, UNIFORM_UNAUTHENTICATED_BODY);
        return;
      }

      const caller = authResult.principal;
      const actorId = caller.actorId;
      const tenantId = caller.tenantId;

      const rawText = rawBody.toString("utf8");
      let body: unknown = {};
      if (rawText.length > 0) {
        try {
          body = JSON.parse(rawText);
        } catch {
          sendJson(res, 400, {
            error: "request.invalid-json",
            code: "request.invalid-json",
            message: "Invalid JSON",
            hint: "Send a valid UTF-8 JSON request body.",
          });
          return;
        }
      }

      if (!caller.unsigned) {
        if (rawBody.length === 0 || !isJcsCanonicalJsonBytes(rawBody, body)) {
          sendJson(res, 400, {
            error: "auth.body-not-canonical",
            code: "auth.body-not-canonical",
            message: "Signed POST body must be RFC 8785 JCS-canonical UTF-8.",
            hint: "Canonicalize the JSON body with RFC 8785 (JCS) before hashing and signing.",
          });
          return;
        }
      }

      const rateResult = checkRateLimitForAgent(caller.agentId, pathname, nowMs);
      if (!rateResult.allowed) {
        res.writeHead(429, {
          "Content-Type": "application/json",
          "Retry-After": String(rateResult.retryAfter ?? 60),
        });
        res.end(
          JSON.stringify({
            error: "rate-limit.exceeded",
            message: "Rate limit exceeded",
            retryAfter: rateResult.retryAfter,
          }),
        );
        return;
      }

      if (pathname === "/policy/evaluate" && method === "POST") {
        if (!hasAuthorizedCapability(mutableState.identity, caller, ["inference"], nowMs)) {
          sendMissingCapability(res, ["inference"], "Evaluating a policy");
          return;
        }
        const reqBody = body as { policy?: Policy; context?: EvaluationContext };
        if (
          reqBody.policy &&
          reqBody.context &&
          refused(
            res,
            refuseForeignRecord("policy", "context", reqBody.context, tenantId),
            refuseForeignRecord("policy", "policy", reqBody.policy, tenantId),
          )
        ) {
          return;
        }
        if (reqBody.policy && reqBody.context) {
          const targetModelId = resolveModelIdForVersion(
            mutableState.registry,
            reqBody.context.modelVersionId,
            tenantId,
          );
          if (!hasAuthorizedCapability(mutableState.identity, caller, ["inference"], nowMs, targetModelId)) {
            sendMissingCapability(res, ["inference"], "Evaluating a policy for this model");
            return;
          }
          if (reqBody.context.actorId !== undefined && reqBody.context.actorId !== actorId) {
            sendActorMismatch(res, "context.actorId");
            return;
          }
          if (checkHashedValue(res, actorId, "context.actorId")) return;
          if (
            reqBody.policy.approvedBy !== null &&
            reqBody.policy.approvedBy !== undefined &&
            checkHashedValue(res, reqBody.policy.approvedBy, "policy.approvedBy")
          ) {
            return;
          }

          const serverNowIso = new Date(nowMs).toISOString() as Timestamp;
          let verifiedContext: EvaluationContext = {
            ...reqBody.context,
            actorId,
            timestamp: serverNowIso,
          };

          if (reqBody.context.agentId !== null && reqBody.context.agentId !== undefined) {
            if (reqBody.context.agentId !== caller.agentId) {
              sendActorMismatch(res, "context.agentId");
              return;
            }
            const ctxAgent = getAgent(mutableState.identity, reqBody.context.agentId);
            if (!ctxAgent || ctxAgent.tenantId !== tenantId) {
              sendActorMismatch(res, "context.agentId");
              return;
            }
            const activeCaps = getActiveCapabilities(
              mutableState.identity,
              ctxAgent.id,
              serverNowIso,
            );
            const activeKinds = new Set(activeCaps.map((c) => c.kind));
            if (
              Array.isArray(reqBody.context.agentCapabilities) &&
              reqBody.context.agentCapabilities.some((cap) => !activeKinds.has(cap.kind ?? (cap as unknown as CapabilityKind)))
            ) {
              sendActorMismatch(res, "context.agentCapabilities");
              return;
            }
            verifiedContext = {
              ...verifiedContext,
              agentId: ctxAgent.id,
              agentCapabilities: activeCaps,
            };
          } else if (Array.isArray(reqBody.context.agentCapabilities) && reqBody.context.agentCapabilities.length > 0) {
            sendActorMismatch(res, "context.agentCapabilities");
            return;
          }

          const watched = watchAppends(ctx.eventStore, caller.unsigned);
          await handlePolicy(res, { policy: reqBody.policy, context: verifiedContext }, watched.eventStore);
          return;
        }
        await handlePolicy(res, body, ctx.eventStore);
        return;
      }

      if (pathname === "/registry/models" && method === "POST") {
        if (!hasAuthorizedCapability(mutableState.identity, caller, ["deploy-model"], nowMs)) {
          sendMissingCapability(res, ["deploy-model"], "Registering a model");
          return;
        }
        const model = (body as { model?: Model }).model;
        if (refused(res, refuseForeignRecord("registry", "model", model, tenantId))) return;
        if (model) {
          if (!hasAuthorizedCapability(mutableState.identity, caller, ["deploy-model"], nowMs, model.id)) {
            sendMissingCapability(res, ["deploy-model"], "Registering this model");
            return;
          }
          if (model.owner !== undefined && model.owner !== actorId) {
            sendActorMismatch(res, "model.owner");
            return;
          }
          if (checkHashedValue(res, model.owner, "model.owner")) return;
          if (checkHashedValue(res, model.name, "model.name")) return;
        }
        await withTenantRecord(tenantId, "model:" + model?.id, async () => {
          const result = await commits.registry((registry) =>
            handleRegistry({ ...mutableState, registry }, pathname, method, body),
          );
          if (!result.ok || !result.state) {
            sendJson(res, 400, result.error);
            return;
          }
          sendJson(res, 200, result.value);
        });
        return;
      }

      const evaluationsPath = method === "POST" ? EVALUATIONS_PATH.exec(pathname) : null;
      if (evaluationsPath) {
        if (!hasAuthorizedCapability(mutableState.identity, caller, ["sign", "deploy-model"], nowMs)) {
          sendMissingCapability(res, ["sign", "deploy-model"], "Recording a model evaluation");
          return;
        }
        const versionId = evaluationsPath[1] ?? "";
        const parsed = parseEvaluationRequest(body, versionId, tenantId);
        if (!parsed.ok) {
          sendJson(res, 400, parsed.error);
          return;
        }
        if (parsed.evaluation.evaluator !== actorId) {
          sendActorMismatch(res, "evaluation.evaluator");
          return;
        }
        if (checkHashedValue(res, parsed.evaluation.evaluator, "evaluation.evaluator")) return;
        await withTenantRecord(tenantId, "evaluation:" + parsed.evaluation.id, async () => {
          if (refused(res, refuseHiddenVersion(mutableState, versionId, tenantId))) return;
          const storedVersion = mutableState.registry.versions[versionId];
          if (
            storedVersion &&
            !hasAuthorizedCapability(
              mutableState.identity,
              caller,
              ["sign", "deploy-model"],
              nowMs,
              storedVersion.modelId,
            )
          ) {
            sendMissingCapability(res, ["sign", "deploy-model"], "Recording an evaluation for this model");
            return;
          }
          const watched = watchAppends(ctx.eventStore, caller.unsigned);
          try {
            const before = mutableState.registry;
            const next = await attestEvaluation(
              before,
              { eventStore: watched.eventStore, tenantId },
              parsed.evaluation,
            );
            await commits.registry((current) => ({
              state: applyAttestedVersion(current, before, next, versionId),
            }));
            sendJson(res, 201, { evaluationId: parsed.evaluation.id, versionId, eventId: watched.eventId() });
          } catch (err) {
            if (err instanceof RegistryError) {
              sendJson(res, statusFor(err.code), sanitizeRouteError(err));
              return;
            }
            throw err;
          }
        });
        return;
      }

      if (pathname.startsWith("/registry/versions/") && method === "POST") {
        const parts = pathname.split("/");
        const versionId = parts[3] ?? "";
        const transition = body as {
          version?: unknown;
          from?: ModelVersionStatus;
          to?: ModelVersionStatus;
          actorId?: string;
          reason?: string;
          evaluationIds?: unknown;
          repo?: unknown;
          release?: unknown;
        };
        if (transition.from && transition.to && transition.actorId && transition.reason && !transition.version) {
          const requiredCaps: readonly CapabilityKind[] =
            transition.to === "deployed" || transition.to === "retired"
              ? ["deploy-model"]
              : ["sign", "deploy-model"];
          if (!hasAuthorizedCapability(mutableState.identity, caller, requiredCaps, nowMs)) {
            sendMissingCapability(res, requiredCaps, `Transitioning a model version to ${transition.to}`);
            return;
          }
          // Actor binding (Ruling 1): body actorId must match the verified signer before any check or append.
          if (transition.actorId !== actorId) {
            sendActorMismatch(res, "transition.actorId");
            return;
          }
          // Under PR (a), any sign-off-gated action must be signed by the authorizing principal itself.
          if (!caller.isTenantRoot) {
            const serverNowIso = new Date(nowMs).toISOString() as Timestamp;
            const activeCaps = getActiveCapabilities(mutableState.identity, caller.agentId, serverNowIso);
            for (const cap of activeCaps) {
              for (const constraint of cap.constraints ?? []) {
                if (
                  constraint.kind === "approval-required" &&
                  Array.isArray(constraint.approvers) &&
                  !constraint.approvers.includes(actorId)
                ) {
                  sendActorMismatch(res, "transition.actorId");
                  return;
                }
              }
            }
          }
          if (checkHashedValue(res, transition.actorId, "transition.actorId")) return;
          // A citation the server can't read is refused, never dropped: an uncited move would go through instead.
          if (
            transition.evaluationIds !== undefined &&
            (!Array.isArray(transition.evaluationIds) ||
              !transition.evaluationIds.every((id) => typeof id === "string"))
          ) {
            sendJson(res, 400, {
              code: "registry.invalid-evaluation-ids",
              message: "evaluationIds must be an array of evaluation id strings.",
              hint: "Pass the recorded evaluation ids as an array of strings, or omit evaluationIds.",
            });
            return;
          }

          // Prepare against a committed version. Never hold a tenant or slice lock
          // while waiting for the remote release lookup.
          const prepareDeploy = () => {
            if (refused(res, refuseHiddenVersion(mutableState, versionId, tenantId))) return;
            const stored = mutableState.registry.versions[versionId];
            if (!stored || stored.status !== "approved") return;
            if (!hasAuthorizedCapability(mutableState.identity, caller, requiredCaps, nowFn(), stored.modelId)) {
              sendMissingCapability(res, requiredCaps, "Deploying this model version");
              return;
            }
            const bound = resolveDeployRelease(stored, transition);
            if (!bound.ok) {
              sendJson(
                res,
                400,
                bound.code === "repomesh.missing-release"
                  ? {
                      code: bound.code,
                      message: "This version has no repo and release.",
                      hint: "Record repo and release on the version when it is registered.",
                    }
                  : {
                      code: bound.code,
                      message: "The request names a different repo or release than the version.",
                      hint: "Deploy checks the pair stored on the version.",
                    },
              );
              return;
            }
            const repo = bound.repo;
            const release = bound.release;
            if (!ctx.verifyRelease) {
              sendJson(res, 503, {
                code: "repomesh.not-configured",
                message: "RepoMesh verification is not configured.",
                hint: "The process wires verifyRelease before a version can deploy.",
              });
              return;
            }
            const agent = mutableState.identity.agents.get(caller.agentId);
            return { stored, agent, repo, release, verify: ctx.verifyRelease };
          };

          const deploying = transition.from === "approved" && transition.to === "deployed";
          const prepared = deploying ? await withTenantLock(tenantId, prepareDeploy) : undefined;
          if (res.writableEnded) return;
          let verdict: { status: string } | undefined;
          if (prepared) {
            try {
              verdict = await prepared.verify(prepared.repo, prepared.release);
            } catch {
              sendJson(res, 503, {
                code: "repomesh.check-failed",
                message: "RepoMesh release check failed.",
                hint: "The release was not checked. The version stays approved.",
              });
              return;
            }
          }

          await withTenantLock(tenantId, async () => {
            if (refused(res, refuseHiddenVersion(mutableState, versionId, tenantId))) return;
            const stored = mutableState.registry.versions[versionId];
            if (
              stored &&
              !hasAuthorizedCapability(mutableState.identity, caller, requiredCaps, nowFn(), stored.modelId)
            ) {
              sendMissingCapability(res, requiredCaps, `Transitioning this model version to ${transition.to}`);
              return;
            }
            // Registry writes replace immutable records. A verdict for an older
            // record or principal must never authorize a subsequent transition.
            const stale = prepared
              ? stored !== prepared.stored || mutableState.identity.agents.get(caller.agentId) !== prepared.agent
              : deploying && stored?.status === "approved";
            if (stale) {
              sendJson(res, 409, {
                code: "repomesh.stale-check",
                message: "The deployment changed during verification.",
                hint: "Read the current version and retry.",
              });
              return;
            }
            let releaseEventId: string | undefined;
            let releaseStatus: string | undefined;
            if (prepared) {
              const { repo, release } = prepared;
              const deployWatched = watchAppends(ctx.eventStore, caller.unsigned);
              const checked = await recordDeployCheck({
                eventStore: deployWatched.eventStore,
                status: verdict?.status,
                failOn: ctx.releaseFailOn ?? "unverified",
                tenantId,
                actorId: transition.actorId!,
                modelVersionId: versionId,
                repo,
                release,
              });
              if (checked.kind === "append-failed") {
                sendJson(res, 503, {
                  code: "attestia.append-failed",
                  message: checked.message,
                  hint: "The release check was not recorded. The version stays approved.",
                });
                return;
              }
              if (!checked.accepted) {
                sendJson(res, 409, {
                  code: "repomesh.release-denied",
                  message: "The release did not pass. The version stays approved.",
                  hint: "A PASS deploys. UNVERIFIED deploys only when REPOMESH_FAIL_ON is fail.",
                  status: checked.status,
                  repo: checked.repo,
                  release: checked.release,
                  eventId: checked.eventId,
                });
                return;
              }
              releaseEventId = checked.eventId;
              releaseStatus = checked.status;
            }

            await withRecordLock("version:" + versionId, async () => {
              const watched = watchAppends(ctx.eventStore, caller.unsigned);
              try {
                const before = mutableState.registry;
                const next = await attestTransitionVersion(
                  before,
                  { eventStore: watched.eventStore, tenantId },
                  versionId,
                  transition.from!,
                  transition.to!,
                  transition.actorId!,
                  transition.reason!,
                  {
                    requireEvaluationCitations: ctx.requireEvaluationCitations ?? false,
                    ...(Array.isArray(transition.evaluationIds)
                      ? { evaluationIds: transition.evaluationIds.map((id) => String(id)) }
                      : {}),
                  },
                );
                await commits.registry((current) => ({
                  state: applyAttestedVersion(current, before, next, versionId),
                }));
                sendJson(res, 200, {
                  versionId,
                  to: transition.to,
                  eventId: watched.eventId(),
                  ...(releaseEventId !== undefined ? { releaseEventId, releaseStatus } : {}),
                });
              } catch (err) {
                if (err instanceof RegistryError) {
                  sendJson(res, statusFor(err.code), sanitizeRouteError(err));
                  return;
                }
                throw err;
              }
            });
          });
          return;
        }
        const registering = (body as { version?: { id?: unknown; tenantId?: unknown; modelId?: unknown } }).version;
        if (registering && parts.length === 4) {
          if (!hasAuthorizedCapability(mutableState.identity, caller, ["deploy-model"], nowMs)) {
            sendMissingCapability(res, ["deploy-model"], "Registering a model version");
            return;
          }
          await withTenantRecord(tenantId, "version:" + versionId, async () => {
            if (
              refused(
                res,
                registering.id === versionId
                  ? null
                  : idMismatch("registry.version-id-mismatch", "The version's id is not the id in the path."),
                refuseForeignRecord("registry", "version", registering, tenantId),
                refuseHiddenModel(mutableState, String(registering.modelId), tenantId),
              )
            ) {
              return;
            }
            if (
              !hasAuthorizedCapability(
                mutableState.identity,
                caller,
                ["deploy-model"],
                nowMs,
                String(registering.modelId),
              )
            ) {
              sendMissingCapability(res, ["deploy-model"], "Registering a version for this model");
              return;
            }
            const watched = watchAppends(ctx.eventStore, caller.unsigned);
            try {
              const before = mutableState.registry;
              const next = await attestRegisterVersion(
                before,
                { eventStore: watched.eventStore, tenantId },
                registering as import("@cognate/types").ModelVersion,
                actorId,
              );
              await commits.registry((current) => ({
                state: applyAttestedVersion(current, before, next, versionId),
              }));
              sendJson(res, 200, { id: String(registering.id), eventId: watched.eventId() });
            } catch (err) {
              if (err instanceof RegistryError) {
                sendJson(res, statusFor(err.code), sanitizeRouteError(err));
                return;
              }
              throw err;
            }
          });
          return;
        }
        if (!hasAuthorizedCapability(mutableState.identity, caller, ["sign", "deploy-model"], nowMs)) {
          sendMissingCapability(res, ["sign", "deploy-model"], "Managing a model version");
          return;
        }
        await withTenantRecord(tenantId, "version:" + versionId, async () => {
          const result = await commits.registry((registry) =>
            handleRegistry({ ...mutableState, registry }, pathname, method, body),
          );
          if (!result.ok || !result.state) {
            sendJson(res, statusFor(result.error?.code), result.error);
            return;
          }
          sendJson(res, 200, result.value);
        });
        return;
      }

      if (pathname === "/identity/agents" && method === "POST") {
        const agent = (body as { agent?: Agent }).agent;
        if (refused(res, refuseForeignRecord("identity", "agent", agent, tenantId))) {
          return;
        }
        if (agent) {
          if (agent.owner !== undefined && agent.owner !== actorId) {
            sendActorMismatch(res, "agent.owner");
            return;
          }
          if (checkHashedValue(res, agent.id, "agent.id")) return;
          if (checkHashedValue(res, agent.owner, "agent.owner")) return;
          if (checkHashedValue(res, agent.name, "agent.name")) return;

          if (tenantRoots.some((r) => r.actorId === agent.id)) {
            sendJson(res, 403, {
              error: "auth.reserved-root-actor-id",
              code: "auth.reserved-root-actor-id",
              message: "Agent id cannot match a configured tenant root actorId.",
              hint: "Choose a distinct agent id that does not collide with any configured tenant root actorId.",
            });
            return;
          }

          if (!agent.publicKey || !isValidPublicKeyBase64Url(agent.publicKey)) {
            sendJson(res, 400, {
              error: "identity.invalid-public-key",
              code: "identity.invalid-public-key",
              message: "Agent must be registered with a valid 43-character base64url Ed25519 publicKey.",
              hint: "Generate an Ed25519 key pair and provide the base64url publicKey.",
            });
            return;
          }
        }

        await withTenantRecord(tenantId, "agent:" + agent?.id, async () => {
          if (agent) {
            const nowIso = new Date(nowMs).toISOString() as Timestamp;
            const tenantHasDelegate = Array.from(mutableState.identity.agents.values()).some(
              (existing) =>
                existing.tenantId === tenantId &&
                existing.status === "active" &&
                hasCapability(mutableState.identity, existing.id, "delegate", nowIso),
            );

            if (caller.isTenantRoot) {
              if (tenantHasDelegate) {
                sendJson(res, 403, {
                  error: "auth.bootstrap-already-completed",
                  code: "auth.bootstrap-already-completed",
                  message: "Tenant root key bootstrap is only permitted while the tenant has no active delegate.",
                  hint: "Use an active delegate principal in the tenant to register additional agents.",
                });
                return;
              }
              const caps = agent.capabilities ?? [];
              const validBootstrapCaps =
                caps.length <= 1 &&
                caps.every((c) => c.kind === "delegate" && (c.grantedBy === undefined || c.grantedBy === actorId));
              if (!validBootstrapCaps) {
                sendJson(res, 403, {
                  error: "auth.capabilities-not-allowed",
                  code: "auth.capabilities-not-allowed",
                  message: "Root bootstrap may only pre-populate the initial delegate capability.",
                  hint: "Grant additional capabilities via POST /identity/grants.",
                });
                return;
              }
            } else {
              if (!hasCapability(mutableState.identity, caller.agentId, "delegate", nowIso)) {
                sendJson(res, 403, {
                  error: "auth.missing-capability",
                  code: "auth.missing-capability",
                  message: "Registering an agent requires the delegate capability.",
                  hint: "Sign the request with an active delegate principal.",
                });
                return;
              }
              if (Array.isArray(agent.capabilities) && agent.capabilities.length > 0) {
                sendJson(res, 403, {
                  error: "auth.capabilities-not-allowed",
                  code: "auth.capabilities-not-allowed",
                  message: "Pre-populated agent capabilities are refused; capabilities come only through grants.",
                  hint: "Register the agent with capabilities: [] and use POST /identity/grants.",
                });
                return;
              }
              if (agent.principal === "human" && caller.principal !== "human") {
                sendJson(res, 403, {
                  error: "auth.escalation-forbidden",
                  code: "auth.escalation-forbidden",
                  message: "An agent principal cannot register a human principal.",
                  hint: "Human principals must be registered by an active human delegate or the tenant root key.",
                });
                return;
              }
            }
          }
          const result = await commits.identity((identity) =>
            handleIdentity({ ...mutableState, identity }, pathname, method, body),
          );
          if (!result.ok || !result.state) {
            sendJson(res, statusFor(result.error?.code), result.error);
            return;
          }
          sendJson(res, 201, result.value);
        });
        return;
      }

      if (pathname.startsWith("/identity/agents/") && (pathname.endsWith("/key") || pathname.endsWith("/revoke")) && method === "POST") {
        const targetAgentId = pathname.split("/")[3] ?? "";
        await withTenantRecord(tenantId, "agent:" + targetAgentId, async () => {
          if (refused(res, refuseHiddenAgent(mutableState, targetAgentId, tenantId))) {
            return;
          }
          const target = getAgent(mutableState.identity, targetAgentId as ActorId)!;
          const nowIso = new Date(nowMs).toISOString() as Timestamp;
          if (pathname.endsWith("/key")) {
            if (target.principal === "human") {
              if (actorId !== target.id && !caller.isTenantRoot) {
                sendJson(res, 403, {
                  error: "auth.escalation-forbidden",
                  code: "auth.escalation-forbidden",
                  message: "A human principal's key cannot be rotated by its owner; only the human's own current key or the tenant root can rotate it.",
                  hint: "Sign the key rotation request with the human principal's own current key or the tenant root key.",
                });
                return;
              }
            } else if (actorId !== target.id && actorId !== target.owner && !caller.isTenantRoot) {
              sendJson(res, 403, {
                error: "auth.escalation-forbidden",
                code: "auth.escalation-forbidden",
                message: "Only the agent itself, its owner, or the tenant root key can rotate its key.",
                hint: "Sign the request with the agent's current key, its owner's key, or the tenant root key.",
              });
              return;
            }
          } else {
            // /revoke
            if (target.principal === "human") {
              const isHumanDelegate =
                caller.principal === "human" &&
                hasCapability(mutableState.identity, caller.agentId, "delegate", nowIso);
              if (actorId !== target.id && !caller.isTenantRoot && !isHumanDelegate) {
                sendJson(res, 403, {
                  error: "auth.escalation-forbidden",
                  code: "auth.escalation-forbidden",
                  message: "An agent cannot revoke a human principal.",
                  hint: "Human revocation requires the human's own key, an active human delegate, or the tenant root key.",
                });
                return;
              }
            } else {
              const hasDel = hasCapability(mutableState.identity, caller.agentId, "delegate", nowIso);
              if (actorId !== target.id && actorId !== target.owner && !caller.isTenantRoot && !hasDel) {
                sendJson(res, 403, {
                  error: "auth.escalation-forbidden",
                  code: "auth.escalation-forbidden",
                  message: "Not authorized to revoke this agent.",
                  hint: "Sign the request with the agent's key, its owner's key, an active delegate, or the tenant root key.",
                });
                return;
              }
            }
          }

          const result = await commits.identity((identity) =>
            handleIdentity({ ...mutableState, identity }, pathname, method, body),
          );
          if (!result.ok || !result.state) {
            sendJson(res, statusFor(result.error?.code), result.error);
            return;
          }
          sendJson(res, 200, result.value);
        });
        return;
      }

      if ((pathname === "/identity/grants" || pathname.startsWith("/identity/grants/")) && method === "POST") {
        const grantId = pathname.split("/")[3] ?? "";

        // Read-only grant credential export: never acquires write lock or persists snapshots.
        if (pathname.endsWith("/vc") && grantId !== "") {
          if (refused(res, refuseHiddenGrant(mutableState, grantId, tenantId, "vc"))) {
            return;
          }
          const storedGrant = mutableState.identity.grants.get(grantId as HashId);
          const isGrantSubject = storedGrant?.agentId === actorId;
          if (
            !isGrantSubject &&
            !hasAuthorizedCapability(mutableState.identity, caller, ["delegate", "access-data"], nowMs)
          ) {
            sendMissingCapability(res, ["delegate", "access-data"], "Exporting another agent's capability grant VC");
            return;
          }
          const result = handleIdentity(mutableState, pathname, method, body);
          if (!result.ok) {
            sendJson(res, statusFor(result.error?.code), result.error);
            return;
          }
          sendJson(res, 200, result.value);
          return;
        }

        const requested = (body as { grant?: CapabilityGrant }).grant;
        const approving = body as { approverId?: unknown; timestamp?: unknown };

        await withTenantRecord(tenantId, "grant:" + (pathname === "/identity/grants" ? requested?.id : grantId), async () => {
          if (
            (pathname === "/identity/grants" &&
              requested !== undefined &&
              refused(
                res,
                refuseForeignRecord("identity", "grant", requested, tenantId),
                refuseHiddenAgent(mutableState, String(requested.agentId), tenantId),
              )) ||
            (pathname.endsWith("/approve") &&
              grantId !== "" &&
              Boolean(approving.approverId) &&
              Boolean(approving.timestamp) &&
              refused(res, refuseHiddenGrant(mutableState, grantId, tenantId, "approve")))
          ) {
            return;
          }

          const serverNowIso = new Date(nowMs).toISOString() as Timestamp;

          if (pathname === "/identity/grants" && requested !== undefined) {
            if (requested.requestedBy !== actorId) {
              sendActorMismatch(res, "grant.requestedBy");
              return;
            }
            if (requested.capability?.grantedBy !== undefined && requested.capability.grantedBy !== actorId) {
              sendActorMismatch(res, "grant.capability.grantedBy");
              return;
            }
            if (checkHashedValue(res, requested.requestedBy, "grant.requestedBy")) return;
            if (
              requested.agentId !== actorId &&
              !hasAuthorizedCapability(mutableState.identity, caller, ["delegate"], nowMs)
            ) {
              sendMissingCapability(res, ["delegate"], "Requesting a capability grant for another agent");
              return;
            }
            if (
              requested.status !== "pending" ||
              requested.approvedBy !== null ||
              (requested.approvedAt !== null && requested.approvedAt !== undefined)
            ) {
              sendJson(res, 400, {
                error: "identity.grant-not-pending",
                code: "identity.grant-not-pending",
                message: "A new grant must have status 'pending' and approvedBy null.",
                hint: "Submit new grants with status: 'pending', approvedBy: null, and approvedAt: null.",
              });
              return;
            }
            if (requested.capability?.kind === "delegate") {
              const tenantHasDelegate = Array.from(mutableState.identity.agents.values()).some(
                (existing) =>
                  existing.tenantId === tenantId &&
                  existing.status === "active" &&
                  hasCapability(mutableState.identity, existing.id, "delegate", serverNowIso),
              );
              if (caller.isTenantRoot && tenantHasDelegate) {
                sendJson(res, 403, {
                  error: "auth.bootstrap-already-completed",
                  code: "auth.bootstrap-already-completed",
                  message: "Tenant root key can mint a delegate capability only while the tenant has no active delegate.",
                  hint: "Use an active human delegate in the tenant to request additional delegate grants.",
                });
                return;
              }
              if (caller.principal !== "human" && !caller.isTenantRoot) {
                sendJson(res, 403, {
                  error: "auth.escalation-forbidden",
                  code: "auth.escalation-forbidden",
                  message: "An agent principal cannot grant the delegate capability.",
                  hint: "Only an active human delegate or the tenant root key at bootstrap can grant delegate.",
                });
                return;
              }
            }
          }

          if (pathname.endsWith("/approve") && grantId !== "" && Boolean(approving.approverId) && Boolean(approving.timestamp)) {
            if (approving.approverId !== actorId) {
              sendActorMismatch(res, "approverId");
              return;
            }
            if (checkHashedValue(res, approving.approverId, "approverId")) return;
            const storedGrant = mutableState.identity.grants.get(grantId as HashId);
            if (storedGrant && actorId === storedGrant.agentId) {
              sendJson(res, 403, {
                error: "auth.self-approval-forbidden",
                code: "auth.self-approval-forbidden",
                message: "A principal cannot approve a capability grant for itself.",
                hint: "Have another authorized delegate approve the grant.",
              });
              return;
            }
            if (
              !caller.isTenantRoot &&
              !hasCapability(mutableState.identity, caller.agentId, "delegate", serverNowIso)
            ) {
              sendJson(res, 403, {
                error: "auth.missing-capability",
                code: "auth.missing-capability",
                message: "Approving a capability grant requires the delegate capability.",
                hint: "Sign the approval with an active delegate principal.",
              });
              return;
            }
            if (storedGrant && storedGrant.capability.kind === "delegate") {
              const tenantHasDelegate = Array.from(mutableState.identity.agents.values()).some(
                (existing) =>
                  existing.tenantId === tenantId &&
                  existing.status === "active" &&
                  hasCapability(mutableState.identity, existing.id, "delegate", serverNowIso),
              );
              if (caller.isTenantRoot && tenantHasDelegate) {
                sendJson(res, 403, {
                  error: "auth.bootstrap-already-completed",
                  code: "auth.bootstrap-already-completed",
                  message: "Tenant root key can approve a delegate capability only while the tenant has no active delegate.",
                  hint: "Use an active human delegate in the tenant to approve delegate grants.",
                });
                return;
              }
              if (caller.principal !== "human" && !caller.isTenantRoot) {
                sendJson(res, 403, {
                  error: "auth.escalation-forbidden",
                  code: "auth.escalation-forbidden",
                  message: "An agent principal cannot grant the delegate capability.",
                  hint: "Only an active human delegate or the tenant root key at bootstrap can grant delegate.",
                });
                return;
              }
            }
          }

          const result = await commits.identity((identity) =>
            handleIdentity({ ...mutableState, identity }, pathname, method, body),
          );
          if (!result.ok || !result.state) {
            sendJson(res, result.ok ? 200 : statusFor(result.error?.code), result.ok ? result.value : result.error);
            return;
          }
          sendJson(res, 200, result.value);
        });
        return;
      }

      if (pathname === "/prompts" && method === "POST") {
        if (!hasAuthorizedCapability(mutableState.identity, caller, ["inference"], nowMs)) {
          sendMissingCapability(res, ["inference"], "Logging a prompt");
          return;
        }
        const prompt = (body as { prompt?: Prompt }).prompt;
        if (!prompt) {
          const result = handlePrompts(mutableState, pathname, method, body);
          sendJson(res, 400, result.error);
          return;
        }
        if (refused(res, refuseForeignRecord("prompts", "prompt", prompt, tenantId))) return;
        const targetModelId = resolveModelIdForVersion(
          mutableState.registry,
          prompt.modelVersionId,
          tenantId,
        );
        if (!hasAuthorizedCapability(mutableState.identity, caller, ["inference"], nowMs, targetModelId)) {
          sendMissingCapability(res, ["inference"], "Logging a prompt for this model");
          return;
        }
        if (prompt.agentId !== null && prompt.agentId !== undefined && prompt.agentId !== actorId) {
          sendActorMismatch(res, "prompt.agentId");
          return;
        }
        if (checkHashedValue(res, actorId, "prompt.agentId")) return;
        const boundPrompt: Prompt = { ...prompt, agentId: actorId };
        await withTenantRecord(tenantId, "prompt:" + boundPrompt.id, async () => {
          const watched = watchAppends(ctx.eventStore, caller.unsigned);
          const before = mutableState.prompts;
          const result = await attestLogPrompt(
            before,
            { eventStore: watched.eventStore, tenantId: boundPrompt.tenantId, actorId },
            boundPrompt,
          );
          if (!result.ok) {
            sendJson(res, statusFor(result.error.code), sanitizeRouteError(result.error));
            return;
          }
          // Replay only the pure store update, never the event append.
          await commits.prompts((current) => {
            if (current === before) return result;
            const rebased = logPrompt(current, boundPrompt);
            if (!rebased.ok) throw new Error(rebased.error.code);
            return rebased;
          });
          sendJson(res, 201, { id: boundPrompt.id, eventId: watched.eventId() });
        });
        return;
      }

      if (pathname.startsWith("/prompts/") && pathname.endsWith("/outputs") && method === "POST") {
        if (!hasAuthorizedCapability(mutableState.identity, caller, ["inference"], nowMs)) {
          sendMissingCapability(res, ["inference"], "Logging an output");
          return;
        }
        const output = (body as { output?: Output }).output;
        if (!output) {
          const result = handlePrompts(mutableState, pathname, method, body);
          sendJson(res, 400, result.error);
          return;
        }
        const promptId = pathname.split("/")[2] ?? "";
        if (checkHashedValue(res, actorId, "output.actorId")) return;
        await withTenantRecord(tenantId, "output:" + output.id, async () => {
          if (
            refused(
              res,
              output.promptId === promptId
                ? null
                : idMismatch("prompts.prompt-id-mismatch", "The output's promptId is not the prompt id in the path."),
              refuseForeignRecord("prompts", "output", output, tenantId),
              refuseHiddenPrompt(mutableState, String(output.promptId), tenantId),
            )
          ) {
            return;
          }
          const targetModelId = resolveModelIdForVersion(
            mutableState.registry,
            output.modelVersionId,
            tenantId,
          );
          if (!hasAuthorizedCapability(mutableState.identity, caller, ["inference"], nowMs, targetModelId)) {
            sendMissingCapability(res, ["inference"], "Logging an output for this model");
            return;
          }
          const watched = watchAppends(ctx.eventStore, caller.unsigned);
          const before = mutableState.prompts;
          const result = await attestLogOutput(
            before,
            { eventStore: watched.eventStore, tenantId: output.tenantId, actorId },
            output,
          );
          if (!result.ok) {
            sendJson(res, statusFor(result.error.code), sanitizeRouteError(result.error));
            return;
          }
          // Replay only the pure store update, never the event append.
          await commits.prompts((current) => {
            if (current === before) return result;
            const rebased = logOutput(current, output);
            if (!rebased.ok) throw new Error(rebased.error.code);
            return rebased;
          });
          sendJson(res, 201, { id: output.id, promptId: output.promptId, eventId: watched.eventId() });
        });
        return;
      }

      sendJson(res, 404, { error: "Not found", path: pathname, method });
    } catch {
      sendJson(res, 500, {
        error: "Internal server error",
        code: "server.internal-error",
        message: "An unexpected internal error occurred.",
      });
    }
  });

  server.on("close", () => {
    proofSubscription?.unsubscribe();
    proofSubscription = null;
    void flushSnapshots();
  });

  return { server, state: mutableState, flushSnapshots };
}

export {
  EMPTY_BODY_SHA256,
  MAX_BODY_BYTES,
  MAX_LOG_MODE_SUNSET_MS,
  TIMESTAMP_WINDOW_MS,
  TenantRootsConfigError,
  UNIFORM_UNAUTHENTICATED_BODY,
  buildCanonicalRequestString,
  canonicalizeJsonBody,
  createReplayStore,
  deriveKid,
  generateEd25519KeyPair,
  isJcsCanonicalJsonBytes,
  isValidAgentIdHeader,
  isValidKeyIdHeader,
  isValidNonceHeader,
  isValidPublicKeyBase64Url,
  isValidRequestMethod,
  isValidRequestPath,
  isValidSignatureHeader,
  isValidTimestampHeader,
  loadTenantRootsConfig,
  normalizeRequestPathname,
  sha256HexBytes,
  signCanonicalRequest,
  signedRequestsConfigFromEnv,
  tryDeriveKid,
  validateSignedRequestsConfig,
  validateTenantRootsList,
  verifyCanonicalRequestSignature,
  verifySignedRequest,
  verifySignedRequestAsync,
  type AsyncReplayStore,
  type CanonicalRequestFields,
  type Ed25519KeyPairMaterial,
  type PluggableReplayStore,
  type ReplayStore,
  type SignatureAuthResult,
  type VerifiedPrincipal,
} from "./middleware/signature.js";

export {
  createSignedClient,
  signHttpRequest,
  type SignHttpRequestParams,
  type SignedClient,
  type SignedClientOptions,
  type SignedClientRequestOptions,
  type SignedHttpRequest,
} from "./client.js";

export {
  COGNATE_STREAM_SUFFIXES,
  STREAM_SUFFIXES,
  createEventProofIndex,
  eventVisibleToTenant,
  proofErrorBody,
  proveRecordedEvent,
  statusForProof,
  type EventProofIndex,
  type ProofFailureCode,
  type ProofResult,
  type RecordedEvent,
} from "./event-proof.js";

export {
  createSnapshotWriter,
  loadSnapshots,
  saveSnapshots,
  saveSnapshotsAsync,
  type SnapshotPaths,
  type SnapshotSlice,
  type SnapshotState,
  type SnapshotWriter,
} from "./snapshot.js";
