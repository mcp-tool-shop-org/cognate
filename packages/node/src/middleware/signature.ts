// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
/**
 * Cognate Signed Requests Middleware — `cognate-request-v1` (PR a)
 *
 * Implements Ed25519 request signing via `node:crypto`, strict header/path
 * framing, RFC 8785 JCS body verification, ordered replay protection (600 s
 * retention), uniform 401 responses, sunset-gated `log` mode, and committed
 * per-tenant root key bootstrap verification.
 */

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { canonicalize } from "json-canonicalize";
import type {
  ActorId,
  Agent,
  PrincipalKind,
  SignedRequestsMode,
  TenantId,
  TenantRootKeyEntry,
  TenantRootsConfig,
} from "@cognate/types";
import { getAgent, type IdentityRegistryState } from "@cognate/agent-identity";

/** RFC 8410 DER prefix for a raw 32-byte Ed25519 private seed (PKCS#8). */
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

/** RFC 8410 DER prefix for a raw 32-byte Ed25519 public key (SPKI). */
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** Hard body size limit before JSON parsing (1 MiB). */
export const MAX_BODY_BYTES = 1_048_576;

/** Allowed timestamp clock skew window (±300 seconds). */
export const TIMESTAMP_WINDOW_MS = 300_000;

/** Maximum allowed duration for `signedRequests: "log"` sunset (14 days). */
export const MAX_LOG_MODE_SUNSET_MS = 14 * 24 * 60 * 60 * 1000;

/** SHA-256 hex digest of an empty byte string. */
export const EMPTY_BODY_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** Fixed dummy Ed25519 public key used to equalize verification work on early post-grammar refusals. */
const DUMMY_VERIFY_PUBLIC_KEY_B64URL = "O2onvM62pC1io6jQKm8Nc2UyFXcd4kOmOsBIoYtZ2ik";

const RAW_PUBLIC_KEY_B64URL_RE = /^[A-Za-z0-9_-]{43}$/;
const SIGNATURE_B64URL_RE = /^[A-Za-z0-9_-]{86}$/;
const KID_HEX_RE = /^[0-9a-f]{64}$/;
const METHOD_RE = /^(GET|POST)$/;
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const NONCE_RE = /^[A-Za-z0-9_-]{22,64}$/;
const AGENT_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const PCT_CONTROL_RE = /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i;
const PCT_FORBIDDEN_PATH_CHAR_RE = /%(?:2e|2f|5c)/i;
const PCT_DOUBLE_ENCODING_RE = /%25[0-9a-f]{2}/i;
const DOT_SEGMENT_RE = /(?:^|\/)\.\.?(?:\/|$)/;

/**
 * Single uniform 401 response body for every pre-signature authentication failure (Ruling 8).
 */
export const UNIFORM_UNAUTHENTICATED_BODY = Object.freeze({
  error: "auth.unauthenticated",
  code: "auth.unauthenticated",
  message: "Request authentication failed.",
  hint: "Sign the request with an active key, a current UTC timestamp, and a fresh nonce.",
});

export interface CanonicalRequestFields {
  readonly method: string;
  readonly path: string;
  readonly bodySha256: string;
  readonly timestamp: string;
  readonly nonce: string;
  readonly agentId: string;
  readonly keyId: string;
}

export interface Ed25519KeyPairMaterial {
  readonly seedHex: string;
  readonly publicKey: string;
  readonly kid: string;
}

/**
 * Check whether a value is a valid 43-character base64url raw 32-byte Ed25519 public key.
 */
export function isValidPublicKeyBase64Url(value: unknown): value is string {
  if (typeof value !== "string" || !RAW_PUBLIC_KEY_B64URL_RE.test(value)) {
    return false;
  }
  const raw = Buffer.from(value, "base64url");
  return raw.length === 32 && raw.toString("base64url") === value;
}

/**
 * Derive the 64-character lowercase hex SHA-256 `kid` from a base64url raw 32-byte Ed25519 public key,
 * or return `null` if the key is malformed.
 */
export function tryDeriveKid(publicKeyBase64Url: unknown): string | null {
  if (!isValidPublicKeyBase64Url(publicKeyBase64Url)) {
    return null;
  }
  const raw = Buffer.from(publicKeyBase64Url, "base64url");
  return createHash("sha256").update(raw).digest("hex");
}

/**
 * Derive the 64-character lowercase hex SHA-256 `kid` from a base64url raw 32-byte Ed25519 public key.
 * Throws if the public key is not a valid 32-byte base64url key.
 */
export function deriveKid(publicKeyBase64Url: string): string {
  const kid = tryDeriveKid(publicKeyBase64Url);
  if (kid === null) {
    throw new Error("Invalid raw 32-byte base64url Ed25519 public key.");
  }
  return kid;
}

function createEd25519PrivateKeyFromSeedHex(seedHex: string): KeyObject {
  if (!/^[0-9a-fA-F]{64}$/.test(seedHex)) {
    throw new Error("Ed25519 private seed must be 64 hex characters (32 bytes).");
  }
  const seed = Buffer.from(seedHex, "hex");
  return createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
}

function createEd25519PublicKeyFromBase64Url(publicKeyBase64Url: string): KeyObject {
  if (!isValidPublicKeyBase64Url(publicKeyBase64Url)) {
    throw new Error("Invalid raw 32-byte base64url Ed25519 public key.");
  }
  const raw = Buffer.from(publicKeyBase64Url, "base64url");
  return createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    format: "der",
    type: "spki",
  });
}

/**
 * Generate an Ed25519 key pair (or derive it deterministically from a 32-byte hex seed).
 */
export function generateEd25519KeyPair(seedHex?: string): Ed25519KeyPairMaterial {
  const resolvedSeedHex = (seedHex ?? randomBytes(32).toString("hex")).toLowerCase();
  const privKey = createEd25519PrivateKeyFromSeedHex(resolvedSeedHex);
  const pubDer = createPublicKey(privKey).export({ format: "der", type: "spki" }) as Buffer;
  const rawPub = pubDer.subarray(ED25519_SPKI_PREFIX.length);
  const publicKey = rawPub.toString("base64url");
  const kid = createHash("sha256").update(rawPub).digest("hex");
  return { seedHex: resolvedSeedHex, publicKey, kid };
}

export type NormalizedPathResult =
  | { readonly ok: true; readonly pathname: string }
  | {
      readonly ok: false;
      readonly error: {
        readonly error: string;
        readonly code: string;
        readonly message: string;
        readonly hint: string;
      };
    };

/**
 * Single path-normalisation function shared by the signed-path rule (`/identity/*` always signed)
 * and HTTP route dispatch. Refuses any raw path containing a percent-encoded `.`, `/` or `\`
 * (any case), a double encoding, a backslash, or a dot segment.
 */
export function normalizeRequestPathname(rawUrl: string): NormalizedPathResult {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || !rawUrl.startsWith("/")) {
    return {
      ok: false,
      error: {
        error: "auth.invalid-path",
        code: "auth.invalid-path",
        message: "Request path is malformed.",
        hint: "Send a canonical request path starting with '/'.",
      },
    };
  }
  const qIdx = rawUrl.indexOf("?");
  const hIdx = rawUrl.indexOf("#");
  let endIdx = rawUrl.length;
  if (qIdx !== -1 && qIdx < endIdx) endIdx = qIdx;
  if (hIdx !== -1 && hIdx < endIdx) endIdx = hIdx;
  const rawPath = rawUrl.slice(0, endIdx);

  if (
    rawPath.includes("..") ||
    rawPath.includes("\\") ||
    DOT_SEGMENT_RE.test(rawPath) ||
    PCT_FORBIDDEN_PATH_CHAR_RE.test(rawPath) ||
    PCT_DOUBLE_ENCODING_RE.test(rawPath)
  ) {
    return {
      ok: false,
      error: {
        error: "auth.invalid-path",
        code: "auth.invalid-path",
        message:
          "Request path contains forbidden dot segments, backslashes, double encoding, or percent-encoded path characters.",
        hint: "Send a single-encoded canonical request path without '.', '/', or '\\' escapes or dot segments.",
      },
    };
  }
  try {
    const url = new URL(rawUrl, "http://localhost");
    const pathname = url.pathname;
    if (
      pathname.includes("..") ||
      pathname.includes("\\") ||
      DOT_SEGMENT_RE.test(pathname) ||
      PCT_FORBIDDEN_PATH_CHAR_RE.test(pathname) ||
      PCT_DOUBLE_ENCODING_RE.test(pathname)
    ) {
      return {
        ok: false,
        error: {
          error: "auth.invalid-path",
          code: "auth.invalid-path",
          message: "Normalised request pathname contains forbidden segments.",
          hint: "Send a single-encoded canonical request path without dot segments.",
        },
      };
    }
    return { ok: true, pathname };
  } catch {
    return {
      ok: false,
      error: {
        error: "auth.invalid-path",
        code: "auth.invalid-path",
        message: "Request path is malformed.",
        hint: "Send a valid canonical URL path.",
      },
    };
  }
}

/**
 * Validate the strict path grammar for signed requests (Ruling 3):
 * single-line ASCII starting with `/`, no query string (`?`), no `\r`/`\n` or
 * control characters, no percent-encoded control bytes (`%00`..`%1f`, `%7f`),
 * and no dot segments, double encoding, or percent-encoded `.`, `/`, or `\`.
 */
export function isValidRequestPath(path: string): boolean {
  if (typeof path !== "string" || path.length === 0 || path.length > 2048) {
    return false;
  }
  if (!path.startsWith("/") || path.includes("?") || path.includes("#")) {
    return false;
  }
  if (path.includes("//") || !normalizeRequestPathname(path).ok) {
    return false;
  }
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (code <= 0x20 || code >= 0x7f) {
      return false;
    }
  }
  if (PCT_CONTROL_RE.test(path)) {
    return false;
  }
  return true;
}

export function isValidRequestMethod(method: string): boolean {
  return METHOD_RE.test(method);
}

export function isValidTimestampHeader(timestamp: string): boolean {
  if (!TIMESTAMP_RE.test(timestamp)) {
    return false;
  }
  return !Number.isNaN(Date.parse(timestamp));
}

export function isValidNonceHeader(nonce: string): boolean {
  return NONCE_RE.test(nonce);
}

export function isValidAgentIdHeader(agentId: string): boolean {
  return AGENT_ID_RE.test(agentId);
}

export function isValidKeyIdHeader(keyId: string): boolean {
  return KID_HEX_RE.test(keyId);
}

export function isValidSignatureHeader(signature: string): boolean {
  if (!SIGNATURE_B64URL_RE.test(signature)) {
    return false;
  }
  const raw = Buffer.from(signature, "base64url");
  return raw.length === 64 && raw.toString("base64url") === signature;
}

/**
 * Build the 8-line `cognate-request-v1` canonical UTF-8 string (`\n`-joined, no trailing newline).
 */
export function buildCanonicalRequestString(fields: CanonicalRequestFields): string {
  return [
    "cognate-request-v1",
    fields.method,
    fields.path,
    fields.bodySha256,
    fields.timestamp,
    fields.nonce,
    fields.agentId,
    fields.keyId,
  ].join("\n");
}

/**
 * Compute the lowercase hex SHA-256 digest of raw body bytes.
 */
export function sha256HexBytes(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Sign a canonical `cognate-request-v1` string with a 32-byte Ed25519 private seed (hex),
 * returning the 86-character base64url signature.
 */
export function signCanonicalRequest(canonical: string, seedHex: string): string {
  const privKey = createEd25519PrivateKeyFromSeedHex(seedHex);
  return sign(null, Buffer.from(canonical, "utf8"), privKey).toString("base64url");
}

/**
 * Verify an Ed25519 base64url signature over a canonical `cognate-request-v1` string.
 */
export function verifyCanonicalRequestSignature(
  canonical: string,
  signatureBase64Url: string,
  publicKeyBase64Url: string,
): boolean {
  if (!isValidSignatureHeader(signatureBase64Url) || !isValidPublicKeyBase64Url(publicKeyBase64Url)) {
    return false;
  }
  try {
    const pubKey = createEd25519PublicKeyFromBase64Url(publicKeyBase64Url);
    const sigBytes = Buffer.from(signatureBase64Url, "base64url");
    return verify(null, Buffer.from(canonical, "utf8"), pubKey, sigBytes);
  } catch {
    return false;
  }
}

/**
 * Serialize a JSON value using RFC 8785 JSON Canonicalization Scheme (JCS).
 */
export function canonicalizeJsonBody(value: unknown): string {
  return canonicalize(value);
}

/**
 * Verify that raw UTF-8 request body bytes match the RFC 8785 JCS canonicalization of the parsed JSON value.
 */
export function isJcsCanonicalJsonBytes(rawBytes: Buffer, parsed: unknown): boolean {
  try {
    const jcs = canonicalize(parsed);
    return rawBytes.equals(Buffer.from(jcs, "utf8"));
  } catch {
    return false;
  }
}

/**
 * In-memory replay store keyed by `${agentId}:${nonce}` -> expiry timestamp (ms).
 *
 * Nonces are checked read-only before signature verification, inserted only after
 * signature verification succeeds, and retained until `max(now, timestamp) + 300 s`
 * (covering the full 600 s validity span, Ruling 4).
 */
export interface ReplayStore {
  hasSeen(agentId: string, nonce: string, nowMs?: number): boolean;
  recordVerified(agentId: string, nonce: string, timestampMs: number, nowMs?: number): void;
  size(): number;
}

/**
 * Pluggable replay store interface supporting asynchronous backends (e.g. Redis
 * or SQLite) for multi-replica `@cognate/node` deployments behind a load balancer.
 */
export interface AsyncReplayStore {
  hasSeen(agentId: string, nonce: string, nowMs?: number): boolean | Promise<boolean>;
  recordVerified(
    agentId: string,
    nonce: string,
    timestampMs: number,
    nowMs?: number,
  ): void | Promise<void>;
  /**
   * Optional atomic claim-if-absent operation for distributed multi-replica stores
   * (e.g. Redis `SET NX PX`). Returns `true` if this caller claimed the nonce, or
   * `false` if another replica already recorded it.
   */
  claimVerified?(
    agentId: string,
    nonce: string,
    timestampMs: number,
    nowMs?: number,
  ): boolean | Promise<boolean>;
  size?(): number | Promise<number>;
}

export type PluggableReplayStore = ReplayStore | AsyncReplayStore;

/**
 * Per-replay-store synchronous single-flight claim set keyed by `${agentId}:${nonce}`.
 * Prevents concurrent async requests sharing a nonce from bypassing replay detection
 * across the `await hasSeen` -> `await recordVerified` boundary (TOCTOU).
 */
const inFlightReplayKeys = new WeakMap<PluggableReplayStore, Set<string>>();

function getInFlightReplaySet(store: PluggableReplayStore): Set<string> {
  let set = inFlightReplayKeys.get(store);
  if (!set) {
    set = new Set<string>();
    inFlightReplayKeys.set(store, set);
  }
  return set;
}

interface ReplayExpiryEntry {
  readonly key: string;
  readonly expiryMs: number;
}

export function createReplayStore(windowMs: number = TIMESTAMP_WINDOW_MS): ReplayStore {
  const entries = new Map<string, number>();
  const expiryHeap: ReplayExpiryEntry[] = [];

  function pushExpiry(item: ReplayExpiryEntry): void {
    expiryHeap.push(item);
    let idx = expiryHeap.length - 1;
    while (idx > 0) {
      const parentIdx = (idx - 1) >> 1;
      const parent = expiryHeap[parentIdx]!;
      if (parent.expiryMs <= item.expiryMs) {
        break;
      }
      expiryHeap[idx] = parent;
      idx = parentIdx;
    }
    expiryHeap[idx] = item;
  }

  function popOldestExpiry(): ReplayExpiryEntry {
    const oldest = expiryHeap[0]!;
    const last = expiryHeap.pop()!;
    if (expiryHeap.length > 0) {
      let idx = 0;
      const len = expiryHeap.length;
      while ((idx << 1) + 1 < len) {
        const leftIdx = (idx << 1) + 1;
        const rightIdx = leftIdx + 1;
        const smallerIdx =
          rightIdx < len && expiryHeap[rightIdx]!.expiryMs < expiryHeap[leftIdx]!.expiryMs
            ? rightIdx
            : leftIdx;
        if (last.expiryMs <= expiryHeap[smallerIdx]!.expiryMs) {
          break;
        }
        expiryHeap[idx] = expiryHeap[smallerIdx]!;
        idx = smallerIdx;
      }
      expiryHeap[idx] = last;
    }
    return oldest;
  }

  function prune(nowMs: number): void {
    while (expiryHeap.length > 0 && expiryHeap[0]!.expiryMs < nowMs) {
      const oldest = popOldestExpiry();
      if (entries.get(oldest.key) === oldest.expiryMs) {
        entries.delete(oldest.key);
      }
    }
  }

  return {
    hasSeen(agentId: string, nonce: string, nowMs = Date.now()): boolean {
      const key = `${agentId}:${nonce}`;
      const expiryMs = entries.get(key);
      return expiryMs !== undefined && expiryMs >= nowMs;
    },
    recordVerified(agentId: string, nonce: string, timestampMs: number, nowMs = Date.now()): void {
      prune(nowMs);
      const key = `${agentId}:${nonce}`;
      const expiryMs = Math.max(nowMs, timestampMs) + windowMs;
      entries.set(key, expiryMs);
      pushExpiry({ key, expiryMs });
    },
    size(): number {
      return entries.size;
    },
  };
}

export class TenantRootsConfigError extends Error {
  readonly code: string;
  readonly hint: string;

  constructor(params: { readonly code: string; readonly message: string; readonly hint: string }) {
    super(params.message);
    this.name = "TenantRootsConfigError";
    this.code = params.code;
    this.hint = params.hint;
  }
}

export interface TenantRootValidationOptions {
  readonly allowTestOnlyRoots?: boolean;
  readonly markedTestOnly?: boolean;
}

export interface LoadTenantRootsOptions extends TenantRootValidationOptions {
  readonly env?: Record<string, string | undefined>;
  readonly requireNonEmpty?: boolean;
}

const FIXTURE_TENANT_IDS = [
  "tenant-a",
  "tenant-b",
  "tenant-1",
  "tenant-2",
  "tenant-alpha",
  "tenant-beta",
  "default",
] as const;

const KNOWN_TEST_ROOT_PUBLIC_KEYS = new Set<string>(
  FIXTURE_TENANT_IDS.map(
    (tenantId) =>
      generateEd25519KeyPair(sha256HexBytes(`cognate-test-root-seed:${tenantId}`)).publicKey,
  ),
);

function isDerivedTestRootEntry(entry: TenantRootKeyEntry): boolean {
  if ((entry as { readonly testOnly?: boolean }).testOnly === true) {
    return true;
  }
  if (KNOWN_TEST_ROOT_PUBLIC_KEYS.has(entry.publicKey)) {
    return true;
  }
  const derivedSeedHex = sha256HexBytes(`cognate-test-root-seed:${entry.tenantId}`);
  const derivedPub = generateEd25519KeyPair(derivedSeedHex).publicKey;
  if (entry.publicKey === derivedPub) {
    return true;
  }
  const derivedActorId = `sha256:${sha256HexBytes(`cognate-tenant-root:${entry.tenantId}`)}`;
  return entry.actorId === derivedActorId;
}

export function validateTenantRootsList(
  roots: readonly TenantRootKeyEntry[],
  options?: TenantRootValidationOptions,
): readonly TenantRootKeyEntry[] {
  const allowTestOnlyRoots = options?.allowTestOnlyRoots === true;
  let acceptedTestOnlyRoot = false;
  const seenTenants = new Set<string>();
  const seenActorIds = new Set<string>();
  for (const entry of roots) {
    if (!entry || typeof entry.tenantId !== "string" || entry.tenantId.trim().length === 0) {
      throw new TenantRootsConfigError({
        code: "auth.invalid-tenant-roots",
        message: "Invalid tenant root config: tenantId must be a non-empty string.",
        hint: "Ensure every entry in roots specifies a non-empty tenantId string.",
      });
    }
    if (seenTenants.has(entry.tenantId)) {
      throw new TenantRootsConfigError({
        code: "auth.invalid-tenant-roots",
        message: `Invalid tenant root config: duplicate tenantId "${entry.tenantId}".`,
        hint: "Each tenant may have at most one root public key entry.",
      });
    }
    seenTenants.add(entry.tenantId);
    const derived = tryDeriveKid(entry.publicKey);
    if (derived === null) {
      throw new TenantRootsConfigError({
        code: "auth.invalid-tenant-roots",
        message: `Invalid tenant root config for "${entry.tenantId}": malformed Ed25519 publicKey.`,
        hint: "Provide a 43-character base64url raw 32-byte Ed25519 public key.",
      });
    }
    if (entry.kid !== derived) {
      throw new TenantRootsConfigError({
        code: "auth.invalid-tenant-roots",
        message: `Invalid tenant root config for "${entry.tenantId}": kid "${entry.kid}" does not match sha256(publicKey) "${derived}".`,
        hint: "Set kid to the 64-character lowercase hex SHA-256 digest of the raw 32-byte public key.",
      });
    }
    if (typeof entry.actorId !== "string" || !isValidAgentIdHeader(entry.actorId)) {
      throw new TenantRootsConfigError({
        code: "auth.invalid-tenant-roots",
        message: `Invalid tenant root config for "${entry.tenantId}": invalid actorId.`,
        hint: "Set actorId to a valid SHA-256 actor identifier.",
      });
    }
    if (seenActorIds.has(entry.actorId)) {
      throw new TenantRootsConfigError({
        code: "auth.invalid-tenant-roots",
        message: `Invalid tenant root config: duplicate actorId "${entry.actorId}".`,
        hint: "Each tenant root entry must have a distinct actorId.",
      });
    }
    seenActorIds.add(entry.actorId);
    const isTestRoot = isDerivedTestRootEntry(entry);
    if (isTestRoot) {
      acceptedTestOnlyRoot = true;
    }
    if (!allowTestOnlyRoots && isTestRoot) {
      throw new TenantRootsConfigError({
        code: "auth.test-only-root-key-forbidden",
        message: `Tenant root entry for "${entry.tenantId}" is a test-only root key and is rejected at startup.`,
        hint: "Supply operator-managed production root public keys, or set allowTestOnlyRoots: true in test harnesses.",
      });
    }
  }
  if (allowTestOnlyRoots && (acceptedTestOnlyRoot || options?.markedTestOnly === true)) {
    console.warn(
      "[cognate/security] WARNING: Test-only tenant root public keys accepted at startup (allowTestOnlyRoots: true). Do not use in production.",
    );
  }
  return roots;
}

/**
 * Load and verify the operator-supplied per-tenant root public key configuration.
 */
export function loadTenantRootsConfig(
  configPath?: string,
  options?: LoadTenantRootsOptions,
): readonly TenantRootKeyEntry[] {
  const env = options?.env ?? process.env;
  const resolvedPath = configPath?.trim() || env.COGNATE_TENANT_ROOTS_PATH?.trim();
  const allowTestOnlyRoots = options?.allowTestOnlyRoots === true;
  const requireNonEmpty = options?.requireNonEmpty ?? true;

  if (!resolvedPath) {
    throw new TenantRootsConfigError({
      code: "auth.missing-tenant-roots",
      message: "No tenant root public key configuration was supplied.",
      hint: "Pass tenantRootsPath or set COGNATE_TENANT_ROOTS_PATH to a JSON file containing tenant root public keys.",
    });
  }
  if (!existsSync(resolvedPath)) {
    throw new TenantRootsConfigError({
      code: "auth.missing-tenant-roots",
      message: `Tenant roots configuration file not found at "${resolvedPath}".`,
      hint: "Verify that tenantRootsPath or COGNATE_TENANT_ROOTS_PATH points to an existing JSON file.",
    });
  }
  let parsed: TenantRootsConfig & { readonly testOnly?: boolean };
  try {
    const raw = readFileSync(resolvedPath, "utf8");
    parsed = JSON.parse(raw) as TenantRootsConfig & { readonly testOnly?: boolean };
  } catch {
    throw new TenantRootsConfigError({
      code: "auth.invalid-tenant-roots",
      message: `Failed to parse tenant roots JSON configuration at "${resolvedPath}".`,
      hint: 'Provide valid JSON matching { "version": 1, "roots": [...] }.',
    });
  }
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.roots)) {
    throw new TenantRootsConfigError({
      code: "auth.invalid-tenant-roots",
      message: `Invalid tenant roots config at "${resolvedPath}".`,
      hint: 'Provide { "version": 1, "roots": [...] } with valid tenant root entries.',
    });
  }
  const markedTestOnly = parsed.testOnly === true || /test-only/i.test(resolvedPath);
  if (!allowTestOnlyRoots && markedTestOnly) {
    throw new TenantRootsConfigError({
      code: "auth.test-only-root-key-forbidden",
      message: `Tenant roots configuration at "${resolvedPath}" is marked test-only and is rejected at startup.`,
      hint: "Supply operator-managed production root public keys, or set allowTestOnlyRoots: true in test harnesses.",
    });
  }
  const validated = validateTenantRootsList(parsed.roots, { allowTestOnlyRoots, markedTestOnly });
  if (requireNonEmpty && validated.length === 0) {
    throw new TenantRootsConfigError({
      code: "auth.missing-tenant-roots",
      message: `Tenant roots configuration at "${resolvedPath}" contains no root keys.`,
      hint: "Configure at least one tenant root public key entry before starting in enforce mode.",
    });
  }
  return validated;
}

/**
 * Validate `signedRequests` mode and `signedRequestsLogUntil` sunset at startup (Ruling 7).
 */
export function validateSignedRequestsConfig(
  mode: SignedRequestsMode = "enforce",
  logUntil?: string,
  nowMs: number = Date.now(),
): { readonly mode: SignedRequestsMode; readonly logUntilMs: number | null } {
  if (mode !== "enforce" && mode !== "log") {
    throw new Error(
      `Invalid signedRequests mode ${JSON.stringify(mode)}: must be "enforce" or "log".`,
    );
  }
  if (mode === "enforce") {
    return { mode: "enforce", logUntilMs: null };
  }
  if (typeof logUntil !== "string" || !isValidTimestampHeader(logUntil)) {
    throw new Error(
      'signedRequests: "log" requires signedRequestsLogUntil set to a strict RFC 3339 UTC timestamp.',
    );
  }
  const logUntilMs = Date.parse(logUntil);
  if (logUntilMs <= nowMs) {
    throw new Error(
      `signedRequestsLogUntil (${logUntil}) must be in the future when starting in "log" mode.`,
    );
  }
  if (logUntilMs - nowMs > MAX_LOG_MODE_SUNSET_MS) {
    throw new Error(
      `signedRequestsLogUntil (${logUntil}) cannot be more than 14 days in the future.`,
    );
  }
  return { mode: "log", logUntilMs };
}

/**
 * Parse `signedRequests` and `signedRequestsLogUntil` from environment variables.
 */
export function signedRequestsConfigFromEnv(
  env: Record<string, string | undefined>,
  nowMs: number = Date.now(),
): { readonly signedRequests: SignedRequestsMode; readonly signedRequestsLogUntil?: string } {
  const rawMode = env.COGNATE_SIGNED_REQUESTS?.trim();
  const mode = (rawMode === undefined || rawMode === "" ? "enforce" : rawMode) as SignedRequestsMode;
  const logUntil = env.COGNATE_SIGNED_REQUESTS_LOG_UNTIL?.trim();
  validateSignedRequestsConfig(mode, logUntil, nowMs);
  return {
    signedRequests: mode,
    ...(logUntil ? { signedRequestsLogUntil: logUntil } : {}),
  };
}

export interface VerifiedPrincipal {
  readonly agentId: ActorId;
  readonly actorId: ActorId;
  readonly tenantId: TenantId;
  readonly kid: string | null;
  readonly principal: PrincipalKind;
  readonly isTenantRoot: boolean;
  readonly unsigned: boolean;
  readonly agent?: Agent;
}

export type SignatureAuthResult =
  | { readonly ok: true; readonly principal: VerifiedPrincipal }
  | { readonly ok: false; readonly reason: string };

type PreparedSignedRequest =
  | { readonly kind: "early-reject"; readonly reason: string }
  | {
      readonly kind: "unsigned";
      readonly pathname: string;
      readonly agentId: string;
      readonly timestampMs: number;
    }
  | {
      readonly kind: "dummy-reject";
      readonly reason: string;
      readonly agentId: string;
      readonly nonce: string;
      readonly canonical: string;
      readonly signature: string;
    }
  | {
      readonly kind: "ready";
      readonly agentId: string;
      readonly nonce: string;
      readonly timestampMs: number;
      readonly canonical: string;
      readonly signature: string;
      readonly publicKeyBase64Url: string;
      readonly resolvedPrincipal: Omit<VerifiedPrincipal, "unsigned">;
    };

function prepareSignedRequest(params: {
  readonly method: string;
  readonly rawUrl: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly rawBody: Buffer;
  readonly identity: IdentityRegistryState;
  readonly tenantRoots: readonly TenantRootKeyEntry[];
  readonly nowMs: number;
}): PreparedSignedRequest {
  const { method, rawUrl, headers, rawBody, identity, tenantRoots, nowMs } = params;

  if (!isValidRequestMethod(method)) {
    return { kind: "early-reject", reason: "invalid-method" };
  }
  const normalizedPath = normalizeRequestPathname(rawUrl);
  if (!normalizedPath.ok || !isValidRequestPath(rawUrl)) {
    return { kind: "early-reject", reason: "invalid-path" };
  }
  const pathname = normalizedPath.pathname;
  if (method === "GET" && rawBody.length > 0) {
    return { kind: "early-reject", reason: "get-with-body" };
  }

  const agentIdHeader = headers["x-agent-id"];
  const timestampHeader = headers["x-timestamp"];
  const nonceHeader = headers["x-nonce"];
  const keyIdHeader = headers["x-key-id"];
  const signatureHeader = headers["x-signature"];

  if (typeof agentIdHeader !== "string" || !isValidAgentIdHeader(agentIdHeader)) {
    return { kind: "early-reject", reason: "missing-or-invalid-agent-id" };
  }
  if (typeof timestampHeader !== "string" || !isValidTimestampHeader(timestampHeader)) {
    return { kind: "early-reject", reason: "missing-or-invalid-timestamp" };
  }

  const timestampMs = Date.parse(timestampHeader);
  const hasAnySignatureHeader =
    nonceHeader !== undefined || keyIdHeader !== undefined || signatureHeader !== undefined;

  if (!hasAnySignatureHeader) {
    return { kind: "unsigned", pathname, agentId: agentIdHeader, timestampMs };
  }

  // Step 1: Strict header grammar check
  if (
    typeof nonceHeader !== "string" ||
    !isValidNonceHeader(nonceHeader) ||
    typeof keyIdHeader !== "string" ||
    !isValidKeyIdHeader(keyIdHeader) ||
    typeof signatureHeader !== "string" ||
    !isValidSignatureHeader(signatureHeader)
  ) {
    return { kind: "early-reject", reason: "malformed-signature-headers" };
  }

  const bodySha256 = rawBody.length === 0 ? EMPTY_BODY_SHA256 : sha256HexBytes(rawBody);
  const canonical = buildCanonicalRequestString({
    method,
    path: rawUrl,
    bodySha256,
    timestamp: timestampHeader,
    nonce: nonceHeader,
    agentId: agentIdHeader,
    keyId: keyIdHeader,
  });

  const dummyReject = (reason: string): PreparedSignedRequest => ({
    kind: "dummy-reject",
    reason,
    agentId: agentIdHeader,
    nonce: nonceHeader,
    canonical,
    signature: signatureHeader,
  });

  // Step 2 & 3: Principal lookup (tenantRoots checked first) and active key (`kid`) verification
  let publicKeyBase64Url: string;
  let resolvedPrincipal: Omit<VerifiedPrincipal, "unsigned">;

  const rootEntry = tenantRoots.find((r) => r.actorId === agentIdHeader);
  if (rootEntry) {
    if (rootEntry.kid !== keyIdHeader) {
      return dummyReject("root-kid-mismatch");
    }
    publicKeyBase64Url = rootEntry.publicKey;
    resolvedPrincipal = {
      agentId: rootEntry.actorId,
      actorId: rootEntry.actorId,
      tenantId: rootEntry.tenantId,
      kid: rootEntry.kid,
      principal: "human",
      isTenantRoot: true,
    };
  } else {
    const agent = getAgent(identity, agentIdHeader as ActorId);
    if (!agent) {
      return dummyReject("unknown-principal");
    }
    if (agent.status !== "active") {
      return dummyReject("inactive-agent");
    }
    if (agent.publicKey === null || !isValidPublicKeyBase64Url(agent.publicKey)) {
      return dummyReject("missing-or-invalid-agent-public-key");
    }
    if (agent.revokedKids?.includes(keyIdHeader)) {
      return dummyReject("revoked-kid");
    }
    const expectedKid = agent.kid ?? tryDeriveKid(agent.publicKey);
    if (expectedKid === null || expectedKid !== keyIdHeader) {
      return dummyReject("kid-mismatch");
    }
    publicKeyBase64Url = agent.publicKey;
    resolvedPrincipal = {
      agentId: agent.id,
      actorId: agent.id,
      tenantId: agent.tenantId,
      kid: keyIdHeader,
      principal: agent.principal ?? "agent",
      isTenantRoot: false,
      agent,
    };
  }

  // Step 4: Timestamp within ±300 s of server time
  if (Math.abs(nowMs - timestampMs) > TIMESTAMP_WINDOW_MS) {
    return dummyReject("stale-timestamp");
  }

  return {
    kind: "ready",
    agentId: agentIdHeader,
    nonce: nonceHeader,
    timestampMs,
    canonical,
    signature: signatureHeader,
    publicKeyBase64Url,
    resolvedPrincipal,
  };
}

function verifyUnsignedLogMode(params: {
  readonly method: string;
  readonly pathname: string;
  readonly agentId: string;
  readonly timestampMs: number;
  readonly identity: IdentityRegistryState;
  readonly mode: SignedRequestsMode;
  readonly logUntilMs: number | null;
  readonly nowMs: number;
  readonly onLogModeWarning?: (entry: {
    readonly method: string;
    readonly pathname: string;
    readonly agentId: string;
    readonly code: string;
  }) => void;
}): SignatureAuthResult {
  const { method, pathname, agentId, timestampMs, identity, mode, logUntilMs, nowMs } = params;
  const isIdentityRoute = pathname === "/identity" || pathname.startsWith("/identity/");
  if (mode !== "log" || isIdentityRoute) {
    return { ok: false, reason: "missing-signature-headers" };
  }
  if (logUntilMs === null || nowMs >= logUntilMs) {
    return { ok: false, reason: "log-mode-sunset-expired" };
  }
  if (Math.abs(nowMs - timestampMs) > TIMESTAMP_WINDOW_MS) {
    return { ok: false, reason: "stale-timestamp" };
  }
  const agent = getAgent(identity, agentId as ActorId);
  if (!agent) {
    return { ok: false, reason: "unknown-agent" };
  }
  if (agent.status !== "active") {
    return { ok: false, reason: "inactive-agent" };
  }
  params.onLogModeWarning?.({
    method,
    pathname,
    agentId,
    code: "auth.unsigned-request-logged",
  });
  return {
    ok: true,
    principal: {
      agentId: agent.id,
      actorId: agent.id,
      tenantId: agent.tenantId,
      kid: null,
      principal: agent.principal ?? "agent",
      isTenantRoot: false,
      unsigned: true,
      agent,
    },
  };
}

/**
 * Verify a request against the identity state and per-tenant root keys.
 *
 * Verification order (refusing with uniform 401 on any failure):
 * 1. Headers present and match strict single-line ASCII grammar; path valid (no query string or control bytes).
 * 2. Principal exists and is active (registered active agent or configured tenant root key).
 * 3. `X-Key-Id` matches the principal's current active key (and is not in `revokedKids`).
 * 4. `X-Timestamp` is within ±300 s of server time.
 * 5. `(agentId, nonce)` is unseen in the replay store (read-only check before signature verification).
 * 6. Ed25519 signature over the 8-line `cognate-request-v1` canonical byte string is valid.
 * 7. `(agentId, nonce)` is recorded in the replay store with 600 s span retention.
 */
export function verifySignedRequest(params: {
  readonly method: string;
  readonly rawUrl: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly rawBody: Buffer;
  readonly identity: IdentityRegistryState;
  readonly tenantRoots: readonly TenantRootKeyEntry[];
  readonly replayStore: ReplayStore;
  readonly mode: SignedRequestsMode;
  readonly logUntilMs: number | null;
  readonly nowMs?: number;
  readonly onLogModeWarning?: (entry: {
    readonly method: string;
    readonly pathname: string;
    readonly agentId: string;
    readonly code: string;
  }) => void;
}): SignatureAuthResult {
  const nowMs = params.nowMs ?? Date.now();
  const { replayStore } = params;
  const prepared = prepareSignedRequest({
    method: params.method,
    rawUrl: params.rawUrl,
    headers: params.headers,
    rawBody: params.rawBody,
    identity: params.identity,
    tenantRoots: params.tenantRoots,
    nowMs,
  });

  if (prepared.kind === "early-reject") {
    return { ok: false, reason: prepared.reason };
  }
  if (prepared.kind === "unsigned") {
    return verifyUnsignedLogMode({
      method: params.method,
      pathname: prepared.pathname,
      agentId: prepared.agentId,
      timestampMs: prepared.timestampMs,
      identity: params.identity,
      mode: params.mode,
      logUntilMs: params.logUntilMs,
      nowMs,
      onLogModeWarning: params.onLogModeWarning,
    });
  }
  if (prepared.kind === "dummy-reject") {
    replayStore.hasSeen(prepared.agentId, prepared.nonce, nowMs);
    verifyCanonicalRequestSignature(
      prepared.canonical,
      prepared.signature,
      DUMMY_VERIFY_PUBLIC_KEY_B64URL,
    );
    return { ok: false, reason: prepared.reason };
  }

  // Step 5: Read-only nonce check (including any concurrent async in-flight claim)
  const replayKey = `${prepared.agentId}:${prepared.nonce}`;
  const inFlight = inFlightReplayKeys.get(replayStore);
  if (inFlight?.has(replayKey) || replayStore.hasSeen(prepared.agentId, prepared.nonce, nowMs)) {
    verifyCanonicalRequestSignature(
      prepared.canonical,
      prepared.signature,
      DUMMY_VERIFY_PUBLIC_KEY_B64URL,
    );
    return { ok: false, reason: "replay-detected" };
  }

  // Step 6: Ed25519 signature verification over 8-line `cognate-request-v1` canonical string
  if (
    !verifyCanonicalRequestSignature(
      prepared.canonical,
      prepared.signature,
      prepared.publicKeyBase64Url,
    )
  ) {
    return { ok: false, reason: "invalid-signature" };
  }

  // Step 7: Record `(agentId, nonce)` in replay store only after signature verifies (Ruling 4)
  replayStore.recordVerified(prepared.agentId, prepared.nonce, prepared.timestampMs, nowMs);

  return {
    ok: true,
    principal: {
      ...prepared.resolvedPrincipal,
      unsigned: false,
    },
  };
}

/**
 * Asynchronous counterpart to {@link verifySignedRequest} supporting pluggable
 * external replay stores (`AsyncReplayStore`, e.g. Redis or SQLite) for
 * multi-replica deployments.
 *
 * Uses a synchronous single-flight claim per `(replayStore, agentId, nonce)` before
 * any `await` so concurrent identical signed requests cannot bypass replay protection.
 * Claims are released on verification failure without poisoning the replay store, and
 * committed atomically before release on verification success.
 */
export async function verifySignedRequestAsync(params: {
  readonly method: string;
  readonly rawUrl: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly rawBody: Buffer;
  readonly identity: IdentityRegistryState;
  readonly tenantRoots: readonly TenantRootKeyEntry[];
  readonly replayStore: PluggableReplayStore;
  readonly mode: SignedRequestsMode;
  readonly logUntilMs: number | null;
  readonly nowMs?: number;
  readonly onLogModeWarning?: (entry: {
    readonly method: string;
    readonly pathname: string;
    readonly agentId: string;
    readonly code: string;
  }) => void;
}): Promise<SignatureAuthResult> {
  const nowMs = params.nowMs ?? Date.now();
  const { replayStore } = params;
  const prepared = prepareSignedRequest({
    method: params.method,
    rawUrl: params.rawUrl,
    headers: params.headers,
    rawBody: params.rawBody,
    identity: params.identity,
    tenantRoots: params.tenantRoots,
    nowMs,
  });

  if (prepared.kind === "early-reject") {
    return { ok: false, reason: prepared.reason };
  }
  if (prepared.kind === "unsigned") {
    return verifyUnsignedLogMode({
      method: params.method,
      pathname: prepared.pathname,
      agentId: prepared.agentId,
      timestampMs: prepared.timestampMs,
      identity: params.identity,
      mode: params.mode,
      logUntilMs: params.logUntilMs,
      nowMs,
      onLogModeWarning: params.onLogModeWarning,
    });
  }
  if (prepared.kind === "dummy-reject") {
    await replayStore.hasSeen(prepared.agentId, prepared.nonce, nowMs);
    verifyCanonicalRequestSignature(
      prepared.canonical,
      prepared.signature,
      DUMMY_VERIFY_PUBLIC_KEY_B64URL,
    );
    return { ok: false, reason: prepared.reason };
  }

  // Synchronous single-flight claim BEFORE any `await` prevents concurrent TOCTOU replay bypass.
  const replayKey = `${prepared.agentId}:${prepared.nonce}`;
  const inFlight = getInFlightReplaySet(replayStore);
  if (inFlight.has(replayKey)) {
    verifyCanonicalRequestSignature(
      prepared.canonical,
      prepared.signature,
      DUMMY_VERIFY_PUBLIC_KEY_B64URL,
    );
    return { ok: false, reason: "replay-detected" };
  }

  inFlight.add(replayKey);
  try {
    if (await replayStore.hasSeen(prepared.agentId, prepared.nonce, nowMs)) {
      verifyCanonicalRequestSignature(
        prepared.canonical,
        prepared.signature,
        DUMMY_VERIFY_PUBLIC_KEY_B64URL,
      );
      return { ok: false, reason: "replay-detected" };
    }

    if (
      !verifyCanonicalRequestSignature(
        prepared.canonical,
        prepared.signature,
        prepared.publicKeyBase64Url,
      )
    ) {
      return { ok: false, reason: "invalid-signature" };
    }

    const asyncStore = replayStore as AsyncReplayStore;
    if (typeof asyncStore.claimVerified === "function") {
      const claimed = await asyncStore.claimVerified(
        prepared.agentId,
        prepared.nonce,
        prepared.timestampMs,
        nowMs,
      );
      if (!claimed) {
        return { ok: false, reason: "replay-detected" };
      }
    } else {
      await replayStore.recordVerified(
        prepared.agentId,
        prepared.nonce,
        prepared.timestampMs,
        nowMs,
      );
    }

    return {
      ok: true,
      principal: {
        ...prepared.resolvedPrincipal,
        unsigned: false,
      },
    };
  } finally {
    inFlight.delete(replayKey);
  }
}
