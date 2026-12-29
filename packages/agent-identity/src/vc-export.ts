// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
/**
 * W3C Verifiable Credential v2.0 export for approved Cognate capability grants.
 *
 * Design constraints (from the Web3 study-swarm):
 * - The registry remains the authority. The VC is a portable witness.
 * - did:web is NOT adopted. Agent IDs use urn:cognate:agent:{id}.
 * - The model does NOT hold the signing key. Proof is attached externally.
 * - The canonical hash is exposed so a tenant keypair can sign offline.
 */

import {
  createHash,
  createPublicKey,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from "node:crypto";
import type { IdentityRegistryState, IdentityResult } from "./types.js";
import type { HashId } from "@cognate/types";
import type {
  VerifiableCredential,
  DataIntegrityProof,
  VCExportOptions,
  VCExportResult,
} from "./vc-types.js";

const COGNATE_VC_CONTEXT = "https://cognate.dev/vc/v1";
const W3C_VC_CONTEXT = "https://www.w3.org/2018/credentials/v2";
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const HEX_ED25519_SIG_RE = /^[0-9a-fA-F]{128}$/;
const B64URL_ED25519_SIG_RE = /^[A-Za-z0-9_-]{86}$/;
const RAW_PUBLIC_KEY_B64URL_RE = /^[A-Za-z0-9_-]{43}$/;
const GENERIC_PROOF_VALUE_RE = /^[A-Za-z0-9_-]{8,}$/;

/** Structural subset of Node's `crypto.KeyObject` accepted alongside PEM / base64url strings. */
export interface Ed25519KeyLike {
  readonly type: "public" | "private" | "secret";
}

function err(code: string, message: string, hint: string) {
  return { code, message, hint };
}

/** Generate a deterministic URN for a Cognate agent. */
function agentURN(agentId: string): string {
  return `urn:cognate:agent:${agentId}`;
}

/** Generate a deterministic URN for a Cognate grant. */
function grantURN(grantId: string): string {
  return `urn:cognate:grant:${grantId}`;
}

/**
 * Recursively normalize a JSON value so every object at every nesting depth
 * has lexicographically sorted keys and omits `undefined` properties.
 */
function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const entry = (value as Record<string, unknown>)[key];
    if (entry !== undefined) {
      sorted[key] = canonicalizeValue(entry);
    }
  }
  return sorted;
}

/**
 * Canonicalize a credential object for signing.
 *
 * Recursively sorts object keys at every depth (never passing a top-level key
 * replacer array to `JSON.stringify`, which would strip nested claims) and
 * excludes any attached `proof` field so the digest covers all claims,
 * including `issuer.name` and every nested field of `cognateCapabilityGrant`.
 */
export function canonicalizeCredential(credential: Omit<VerifiableCredential, "proof">): string {
  const { proof: _ignored, ...withoutProof } = credential as VerifiableCredential;
  void _ignored;
  return JSON.stringify(canonicalizeValue(withoutProof));
}

/**
 * Hash a canonicalized credential with SHA-256.
 */
export function hashCanonical(canonical: string): string {
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function decodeEd25519Signature(proofValue: string): Buffer | null {
  if (HEX_ED25519_SIG_RE.test(proofValue)) {
    return Buffer.from(proofValue, "hex");
  }
  if (B64URL_ED25519_SIG_RE.test(proofValue)) {
    const raw = Buffer.from(proofValue, "base64url");
    if (raw.length === 64 && raw.toString("base64url") === proofValue) {
      return raw;
    }
  }
  return null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidIsoTimestamp(value: unknown): value is string {
  return isNonEmptyString(value) && !Number.isNaN(Date.parse(value));
}

function resolveEd25519PublicKey(publicKey: string | Ed25519KeyLike): KeyObject | null {
  if (typeof publicKey !== "string") {
    return publicKey as KeyObject;
  }
  if (RAW_PUBLIC_KEY_B64URL_RE.test(publicKey)) {
    const raw = Buffer.from(publicKey, "base64url");
    if (raw.length !== 32 || raw.toString("base64url") !== publicKey) {
      return null;
    }
    return createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
      format: "der",
      type: "spki",
    });
  }
  try {
    return createPublicKey(publicKey);
  } catch {
    return null;
  }
}

/**
 * Export an approved capability grant as a W3C Verifiable Credential v2.0.
 *
 * The returned credential is UNSIGNED. The caller must sign `canonicalHash`
 * with the tenant's private key and then call `attachProof()` (or `signCredential()`).
 *
 * @param state         The identity registry state
 * @param grantId       The grant to export
 * @param options       VC metadata (issuer, optional credential ID, etc.)
 * @returns             The unsigned VC + the canonical hash to sign
 */
export function exportGrantAsVC(
  state: IdentityRegistryState,
  grantId: HashId,
  options: VCExportOptions
): IdentityResult<VCExportResult> {
  const grant = state.grants.get(grantId);
  if (!grant) {
    return {
      ok: false,
      error: err("vc.grant-not-found", `Grant ${grantId} not found`, "Check the grant ID."),
      state,
    };
  }
  if (grant.status !== "approved") {
    return {
      ok: false,
      error: err(
        "vc.grant-not-approved",
        `Grant ${grantId} is ${grant.status}, not approved`,
        "Only approved grants can be exported as VCs."
      ),
      state,
    };
  }
  if (!grant.approvedBy || !grant.approvedAt) {
    return {
      ok: false,
      error: err(
        "vc.grant-incomplete",
        `Grant ${grantId} lacks approver or approval timestamp`,
        "The grant record is corrupt."
      ),
      state,
    };
  }

  const agent = state.agents.get(grant.agentId);
  if (!agent) {
    return {
      ok: false,
      error: err("vc.agent-not-found", `Agent ${grant.agentId} not found`, "The grant references a missing agent."),
      state,
    };
  }

  const credentialId = options.credentialId ?? grantURN(grantId);

  const credential: Omit<VerifiableCredential, "proof"> = {
    "@context": [W3C_VC_CONTEXT, COGNATE_VC_CONTEXT],
    id: credentialId,
    type: ["VerifiableCredential", "CognateCapabilityGrant"],
    issuer: {
      id: options.issuerId,
      type: "Organization",
      ...(options.issuerName ? { name: options.issuerName } : {}),
    },
    validFrom: grant.approvedAt,
    ...(grant.capability.expiresAt !== null ? { validUntil: grant.capability.expiresAt } : {}),
    credentialSubject: {
      id: agentURN(grant.agentId),
      type: "AIAgent",
      cognateCapabilityGrant: {
        grantId: grant.id,
        tenantId: grant.tenantId,
        agentId: grant.agentId,
        capabilityKind: grant.capability.kind,
        capabilityScope: grant.capability.scope,
        constraints: grant.capability.constraints,
        expiresAt: grant.capability.expiresAt,
        approvedBy: grant.approvedBy,
        approvedAt: grant.approvedAt,
        registryReference: `urn:cognate:registry:${grant.tenantId}`,
      },
    },
  };

  const canonical = canonicalizeCredential(credential);
  const canonicalHash = hashCanonical(canonical);

  return { ok: true, value: { credential, canonicalHash }, state };
}

/**
 * Attach a Data Integrity proof to an unsigned credential.
 *
 * @param credential    The unsigned credential (from exportGrantAsVC)
 * @param signatureHex  The Ed25519 signature as a 128-char hex or 86-char base64url string
 * @param options       Proof metadata
 * @returns             The signed VerifiableCredential
 */
export function attachProof(
  credential: Omit<VerifiableCredential, "proof">,
  signatureHex: string,
  options: {
    readonly verificationMethod: string;
    readonly created: string;
    readonly cryptosuite?: string;
  }
): VerifiableCredential {
  const proof: DataIntegrityProof = {
    type: "DataIntegrityProof",
    cryptosuite: options.cryptosuite ?? "eddsa-rdfc-2022",
    proofPurpose: "assertionMethod",
    verificationMethod: options.verificationMethod,
    proofValue: signatureHex,
    created: options.created,
  };

  return { ...credential, proof };
}

/**
 * Sign an unsigned Verifiable Credential with an Ed25519 private key over its
 * canonical SHA-256 digest and attach the resulting Data Integrity proof.
 */
export function signCredential(
  credential: Omit<VerifiableCredential, "proof">,
  privateKey: string | Ed25519KeyLike,
  options: {
    readonly verificationMethod: string;
    readonly created: string;
    readonly cryptosuite?: string;
  }
): VerifiableCredential {
  const canonicalHash = hashCanonical(canonicalizeCredential(credential));
  const signatureHex = cryptoSign(null, Buffer.from(canonicalHash, "hex"), privateKey as string | KeyObject).toString("hex");
  return attachProof(credential, signatureHex, options);
}

/**
 * Verify that a signed credential's proof and core envelope fields are structurally valid.
 *
 * Rejects missing proofs, empty/malformed signatures, invalid proof metadata, and
 * malformed timestamps. For cryptographic verification against the issuer's Ed25519
 * public key, call {@link verifyCredentialSignature}.
 *
 * @param credential    The signed VC
 * @returns             true if the proof metadata and signature encoding are structurally valid
 */
export function verifyProofStructure(credential: VerifiableCredential): boolean {
  if (!credential || typeof credential !== "object") return false;
  if (!Array.isArray(credential["@context"]) || credential["@context"].length === 0) return false;
  if (!isNonEmptyString(credential.id)) return false;
  if (!Array.isArray(credential.type) || credential.type.length === 0) return false;
  if (!credential.issuer || !isNonEmptyString(credential.issuer.id)) return false;
  if (!isValidIsoTimestamp(credential.validFrom)) return false;
  if (credential.validUntil !== undefined && !isValidIsoTimestamp(credential.validUntil)) return false;
  if (!credential.credentialSubject || !isNonEmptyString(credential.credentialSubject.id)) return false;

  const { proof, ...withoutProof } = credential;
  if (!proof || typeof proof !== "object") return false;
  if (proof.type !== "DataIntegrityProof") return false;
  if (!isNonEmptyString(proof.cryptosuite)) return false;
  if (proof.proofPurpose !== "assertionMethod") return false;
  if (!isNonEmptyString(proof.verificationMethod)) return false;
  if (!isValidIsoTimestamp(proof.created)) return false;
  if (typeof proof.proofValue !== "string" || proof.proofValue.length === 0) return false;

  if (proof.cryptosuite === "eddsa-rdfc-2022") {
    if (decodeEd25519Signature(proof.proofValue) === null) return false;
  } else if (!GENERIC_PROOF_VALUE_RE.test(proof.proofValue)) {
    return false;
  }

  const canonical = canonicalizeCredential(withoutProof as Omit<VerifiableCredential, "proof">);
  const expectedHash = hashCanonical(canonical);
  return expectedHash.length === 64 && /^[0-9a-f]+$/.test(expectedHash);
}

/**
 * Cryptographically verify a signed Verifiable Credential's Ed25519 Data Integrity proof
 * against the issuer's public key (SPKI PEM, 43-char base64url raw 32-byte key, or KeyObject).
 *
 * Mutating any top-level or nested claim (issuer name, capability kind, scope,
 * constraints, expiresAt, approver, etc.) invalidates the signature and returns `false`.
 */
export function verifyCredentialSignature(
  credential: VerifiableCredential,
  publicKey: string | Ed25519KeyLike
): boolean {
  if (!verifyProofStructure(credential)) return false;
  const proof = credential.proof!;
  if (proof.cryptosuite !== "eddsa-rdfc-2022") return false;
  const sigBytes = decodeEd25519Signature(proof.proofValue);
  if (sigBytes === null) return false;
  const keyObj = resolveEd25519PublicKey(publicKey);
  if (keyObj === null) return false;

  const { proof: _ignored, ...withoutProof } = credential;
  void _ignored;
  const expectedHash = hashCanonical(canonicalizeCredential(withoutProof as Omit<VerifiableCredential, "proof">));
  try {
    return cryptoVerify(null, Buffer.from(expectedHash, "hex"), keyObj, sigBytes);
  } catch {
    return false;
  }
}
