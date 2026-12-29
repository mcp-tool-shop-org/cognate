// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
/**
 * Pure offline RepoMesh run-attestation event builders (`run.preregistered`,
 * `run.outcome`, `cognate.root.anchored`) conforming to RepoMesh
 * `schemas/event.schema.json`.
 *
 * Performs zero network I/O and holds no live ledger secrets — callers pass
 * their own Ed25519 private key only if they choose to sign offline.
 */

import {
  createHash,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from "node:crypto";

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+([-+][A-Za-z0-9.-]+)?$/;
const COMMIT_RE = /^[0-9a-fA-F]{7,40}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const RUN_ID_RE = /^[A-Za-z0-9_.-]+$/;
const ANCHOR_ID_RE = /^[A-Za-z0-9_.:-]+$/;

/** Structural subset of Node's `crypto.KeyObject` accepted alongside PEM key strings. */
export interface RepomeshKeyLike {
  readonly type: "public" | "private" | "secret";
}

export type CognateRunAttestationType =
  | "run.preregistered"
  | "run.outcome"
  | "cognate.root.anchored";

export interface RepomeshEventArtifact {
  readonly name: string;
  readonly sha256: string;
  readonly uri: string;
}

export interface RepomeshEventAttestation {
  readonly type: CognateRunAttestationType;
  readonly uri: string;
  readonly sha256: string;
}

export interface UnsignedRepomeshEvent {
  readonly type: "AttestationPublished";
  readonly repo: string;
  readonly version: string;
  readonly commit: string;
  readonly timestamp: string;
  readonly artifacts: readonly RepomeshEventArtifact[];
  readonly attestations: readonly RepomeshEventAttestation[];
  readonly notes?: string;
}

export interface RepomeshEventSignature {
  readonly alg: "ed25519";
  readonly keyId: string;
  readonly value: string;
  readonly canonicalHash: string;
}

export interface SignedRepomeshEvent extends UnsignedRepomeshEvent {
  readonly signature: RepomeshEventSignature;
}

export interface BuiltRepomeshEvent {
  readonly event: UnsignedRepomeshEvent;
  readonly canonicalHash: string;
}

export interface RunAttestationBaseInput {
  readonly repo: string;
  readonly version: string;
  readonly commit: string;
  readonly timestamp: string;
  readonly artifacts?: readonly RepomeshEventArtifact[];
  readonly notes?: string;
}

export interface RunPreRegisteredEventInput extends RunAttestationBaseInput {
  readonly runId: string;
  readonly digestSha256: string;
}

export interface RunOutcomeEventInput extends RunAttestationBaseInput {
  readonly runId: string;
  readonly outcomeSha256: string;
  readonly preRegSha256?: string;
}

export interface RootAnchoredEventInput extends RunAttestationBaseInput {
  readonly anchorId: string;
  readonly rootSha256: string;
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => canonicalizeValue(item));
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const entry = (value as Record<string, unknown>)[key];
    if (entry !== undefined) {
      sorted[key] = canonicalizeValue(entry);
    }
  }
  return sorted;
}

/** Deterministic SHA-256 canonical hash over an unsigned RepoMesh event envelope. */
export function hashRepomeshEvent(event: UnsignedRepomeshEvent): string {
  const { signature: _ignored, ...withoutSig } = event as SignedRepomeshEvent;
  void _ignored;
  const canonical = JSON.stringify(canonicalizeValue(withoutSig));
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function assertMatches(value: string, pattern: RegExp, label: string): void {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`Invalid ${label}: "${String(value)}"`);
  }
}

function assertTimestamp(timestamp: string): void {
  if (typeof timestamp !== "string" || timestamp.trim().length === 0 || Number.isNaN(Date.parse(timestamp))) {
    throw new Error(`Invalid timestamp: "${String(timestamp)}"`);
  }
}

function buildEnvelope(
  base: RunAttestationBaseInput,
  attestation: RepomeshEventAttestation,
  defaultArtifactName: string,
): BuiltRepomeshEvent {
  assertMatches(base.repo, REPO_RE, "repo");
  assertMatches(base.version, VERSION_RE, "version");
  assertMatches(base.commit, COMMIT_RE, "commit");
  assertTimestamp(base.timestamp);

  if (base.notes !== undefined && base.notes.length > 2000) {
    throw new Error("Invalid notes: exceeds 2000 characters");
  }

  const artifacts: readonly RepomeshEventArtifact[] =
    base.artifacts && base.artifacts.length > 0
      ? base.artifacts
      : [
          {
            name: defaultArtifactName,
            sha256: attestation.sha256,
            uri: attestation.uri,
          },
        ];

  for (const artifact of artifacts) {
    assertMatches(artifact.sha256, SHA256_RE, `artifact.sha256 (${artifact.name})`);
  }

  const event: UnsignedRepomeshEvent = {
    type: "AttestationPublished",
    repo: base.repo,
    version: base.version,
    commit: base.commit,
    timestamp: base.timestamp,
    artifacts,
    attestations: [attestation],
    ...(base.notes !== undefined ? { notes: base.notes } : {}),
  };

  return {
    event,
    canonicalHash: hashRepomeshEvent(event),
  };
}

/** Build an offline unsigned RepoMesh `run.preregistered` event envelope. */
export function buildRunPreRegisteredEvent(input: RunPreRegisteredEventInput): BuiltRepomeshEvent {
  assertMatches(input.runId, RUN_ID_RE, "runId");
  assertMatches(input.digestSha256, SHA256_RE, "digestSha256");
  const uri = `urn:cognate:run:prereg:${input.runId}`;
  return buildEnvelope(
    input,
    { type: "run.preregistered", uri, sha256: input.digestSha256 },
    `run-prereg-${input.runId}`,
  );
}

/** Build an offline unsigned RepoMesh `run.outcome` event envelope. */
export function buildRunOutcomeEvent(input: RunOutcomeEventInput): BuiltRepomeshEvent {
  assertMatches(input.runId, RUN_ID_RE, "runId");
  assertMatches(input.outcomeSha256, SHA256_RE, "outcomeSha256");
  if (input.preRegSha256 !== undefined) {
    assertMatches(input.preRegSha256, SHA256_RE, "preRegSha256");
  }
  const uri =
    input.preRegSha256 !== undefined
      ? `urn:cognate:run:outcome:${input.runId}:prereg:${input.preRegSha256}`
      : `urn:cognate:run:outcome:${input.runId}`;
  return buildEnvelope(
    input,
    { type: "run.outcome", uri, sha256: input.outcomeSha256 },
    `run-outcome-${input.runId}`,
  );
}

/** Build an offline unsigned RepoMesh `cognate.root.anchored` event envelope. */
export function buildRootAnchoredEvent(input: RootAnchoredEventInput): BuiltRepomeshEvent {
  assertMatches(input.anchorId, ANCHOR_ID_RE, "anchorId");
  assertMatches(input.rootSha256, SHA256_RE, "rootSha256");
  const uri = `urn:cognate:root:anchored:${input.anchorId}`;
  return buildEnvelope(
    input,
    { type: "cognate.root.anchored", uri, sha256: input.rootSha256 },
    `cognate-root-${input.anchorId}`,
  );
}

/** Sign an unsigned RepoMesh event envelope offline with an Ed25519 private key. */
export function signRepomeshEvent(
  event: UnsignedRepomeshEvent,
  options: { readonly keyId: string; readonly privateKey: string | RepomeshKeyLike },
): SignedRepomeshEvent {
  if (typeof options.keyId !== "string" || options.keyId.trim().length === 0 || options.keyId.length > 120) {
    throw new Error(`Invalid keyId: "${String(options.keyId)}"`);
  }
  const canonicalHash = hashRepomeshEvent(event);
  const value = cryptoSign(
    null,
    Buffer.from(canonicalHash, "hex"),
    options.privateKey as string | KeyObject,
  ).toString("base64");
  return {
    ...event,
    signature: {
      alg: "ed25519",
      keyId: options.keyId,
      value,
      canonicalHash,
    },
  };
}

/** Verify an offline-signed RepoMesh event envelope against an Ed25519 public key. */
export function verifyRepomeshEventSignature(
  event: SignedRepomeshEvent,
  publicKey: string | RepomeshKeyLike,
): boolean {
  const { signature, ...unsigned } = event;
  if (!signature || signature.alg !== "ed25519") return false;
  const expectedHash = hashRepomeshEvent(unsigned);
  if (expectedHash !== signature.canonicalHash) return false;
  return cryptoVerify(
    null,
    Buffer.from(expectedHash, "hex"),
    publicKey as string | KeyObject,
    Buffer.from(signature.value, "base64"),
  );
}
