// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ActorId, Capability, CapabilityGrant, HashId, TenantId, Timestamp } from "@cognate/types";
import {
  createRegistry,
  registerAgent,
  requestGrant,
  approveGrant,
} from "../src/identity.js";
import {
  exportGrantAsVC,
  attachProof,
  signCredential,
  verifyProofStructure,
  verifyCredentialSignature,
  canonicalizeCredential,
  hashCanonical,
} from "../src/vc-export.js";
import type { VerifiableCredential } from "../src/vc-types.js";

const now = "2026-09-28T12:00:00.000Z" as Timestamp;
const expires = "2026-12-31T23:59:59.000Z" as Timestamp;

const baseAgent = {
  id: "agent-1" as ActorId,
  tenantId: "tenant-1" as TenantId,
  name: "Test Agent",
  owner: "human-1" as ActorId,
  walletAddress: null,
  publicKey: null,
  capabilities: [],
  createdAt: now,
  status: "active" as const,
};

const baseCapability: Capability = {
  id: "cap-1" as HashId,
  kind: "inference" as const,
  scope: { kind: "model", modelId: "model-v1" as HashId },
  constraints: [
    { kind: "rate-limit", maxCalls: 100, windowSeconds: 60 },
    { kind: "approval-required", approvers: ["admin-1" as ActorId] },
  ],
  grantedAt: now,
  grantedBy: "human-1" as ActorId,
  expiresAt: expires,
};

function setupApprovedGrant(capability: Capability = baseCapability) {
  let state = createRegistry();
  state = registerAgent(state, baseAgent).state;
  const grant: CapabilityGrant = {
    id: "grant-1" as HashId,
    tenantId: "tenant-1" as TenantId,
    agentId: "agent-1" as ActorId,
    capability,
    requestedBy: "human-1" as ActorId,
    requestedAt: now,
    status: "pending" as const,
    approvedBy: null,
    approvedAt: null,
  };
  state = requestGrant(state, grant).state;
  state = approveGrant(state, "grant-1" as HashId, "admin-1" as ActorId, now).state;
  return state;
}

describe("vc-export", () => {
  it("exports an approved grant as an unsigned VC with all capability grant fields", () => {
    const state = setupApprovedGrant();
    const result = exportGrantAsVC(state, "grant-1" as HashId, {
      issuerId: "mcp-tool-shop-org/cognate",
      issuerName: "Cognate Governance",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const { credential, canonicalHash } = result.value;

    // W3C VC 2.0 structure
    expect(credential["@context"]).toContain("https://www.w3.org/2018/credentials/v2");
    expect(credential["@context"]).toContain("https://cognate.dev/vc/v1");
    expect(credential.type).toContain("VerifiableCredential");
    expect(credential.type).toContain("CognateCapabilityGrant");
    expect(credential.id).toBe("urn:cognate:grant:grant-1");
    expect(credential.issuer.id).toBe("mcp-tool-shop-org/cognate");
    expect(credential.issuer.name).toBe("Cognate Governance");
    expect(credential.validFrom).toBe(now);
    expect(credential.validUntil).toBe(expires);

    // Cognate extension in credentialSubject
    expect(credential.credentialSubject.id).toBe("urn:cognate:agent:agent-1");
    expect(credential.credentialSubject.type).toBe("AIAgent");
    expect(credential.credentialSubject.cognateCapabilityGrant).toBeDefined();
    expect(credential.credentialSubject.cognateCapabilityGrant?.grantId).toBe("grant-1");
    expect(credential.credentialSubject.cognateCapabilityGrant?.approvedBy).toBe("admin-1");
    expect(credential.credentialSubject.cognateCapabilityGrant?.capabilityKind).toBe("inference");
    expect(credential.credentialSubject.cognateCapabilityGrant?.capabilityScope).toEqual({
      kind: "model",
      modelId: "model-v1",
    });
    expect(credential.credentialSubject.cognateCapabilityGrant?.constraints).toEqual(baseCapability.constraints);
    expect(credential.credentialSubject.cognateCapabilityGrant?.expiresAt).toBe(expires);

    // No proof yet
    expect("proof" in credential).toBe(false);

    // Canonical hash is a 64-char hex SHA-256
    expect(canonicalHash).toHaveLength(64);
    expect(canonicalHash).toMatch(/^[0-9a-f]+$/);
  });

  it("omits validUntil when capability has no expiry", () => {
    const state = setupApprovedGrant({ ...baseCapability, expiresAt: null });
    const result = exportGrantAsVC(state, "grant-1" as HashId, {
      issuerId: "org/example",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.credential.validUntil).toBeUndefined();
    expect(result.value.credential.credentialSubject.cognateCapabilityGrant?.expiresAt).toBeNull();
  });

  it("uses custom credentialId when provided", () => {
    const state = setupApprovedGrant();
    const result = exportGrantAsVC(state, "grant-1" as HashId, {
      issuerId: "org/example",
      credentialId: "urn:uuid:custom-123",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.credential.id).toBe("urn:uuid:custom-123");
  });

  it("fails to export a non-existent grant", () => {
    const state = createRegistry();
    const result = exportGrantAsVC(state, "missing-grant" as HashId, {
      issuerId: "org/example",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("vc.grant-not-found");
    }
  });

  it("fails to export a pending (non-approved) grant", () => {
    let state = createRegistry();
    state = registerAgent(state, baseAgent).state;
    const grant: CapabilityGrant = {
      id: "grant-pending" as HashId,
      tenantId: "tenant-1" as TenantId,
      agentId: "agent-1" as ActorId,
      capability: baseCapability,
      requestedBy: "human-1" as ActorId,
      requestedAt: now,
      status: "pending" as const,
      approvedBy: null,
      approvedAt: null,
    };
    state = requestGrant(state, grant).state;

    const result = exportGrantAsVC(state, "grant-pending" as HashId, {
      issuerId: "org/example",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("vc.grant-not-approved");
    }
  });

  it("fails to export a grant for a missing agent", () => {
    let state = createRegistry();
    state = registerAgent(state, baseAgent).state;
    const grant: CapabilityGrant = {
      id: "grant-orphan" as HashId,
      tenantId: "tenant-1" as TenantId,
      agentId: "agent-1" as ActorId,
      capability: baseCapability,
      requestedBy: "human-1" as ActorId,
      requestedAt: now,
      status: "pending" as const,
      approvedBy: null,
      approvedAt: null,
    };
    state = requestGrant(state, grant).state;
    state = approveGrant(state, "grant-orphan" as HashId, "admin-1" as ActorId, now).state;

    // Now remove the agent
    const newAgents = new Map(state.agents);
    newAgents.delete("agent-1" as ActorId);
    state = { ...state, agents: newAgents };

    const result = exportGrantAsVC(state, "grant-orphan" as HashId, {
      issuerId: "org/example",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("vc.agent-not-found");
    }
  });

  it("preserves ALL nested grant and issuer claims in canonical output and is key-order independent", () => {
    const state = setupApprovedGrant();
    const result = exportGrantAsVC(state, "grant-1" as HashId, {
      issuerId: "org/example",
      issuerName: "Cognate Governance",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const cred = result.value.credential;
    const c1 = canonicalizeCredential(cred);
    const c2 = canonicalizeCredential(cred);
    expect(c1).toBe(c2);
    expect(hashCanonical(c1)).toBe(result.value.canonicalHash);

    // Verify nested fields are NOT stripped during canonicalization
    expect(c1).toContain("Cognate Governance");
    expect(c1).toContain("cognateCapabilityGrant");
    expect(c1).toContain("grant-1");
    expect(c1).toContain("tenant-1");
    expect(c1).toContain("agent-1");
    expect(c1).toContain("inference");
    expect(c1).toContain("model-v1");
    expect(c1).toContain("rate-limit");
    expect(c1).toContain("approval-required");
    expect(c1).toContain("admin-1");
    expect(c1).toContain(expires);
    expect(c1).toContain("urn:cognate:registry:tenant-1");

    // Reordering keys at top-level and nested depths produces identical canonical JSON & hash
    const reordered: Omit<VerifiableCredential, "proof"> = {
      validUntil: cred.validUntil,
      credentialSubject: {
        cognateCapabilityGrant: {
          registryReference: cred.credentialSubject.cognateCapabilityGrant!.registryReference,
          approvedAt: cred.credentialSubject.cognateCapabilityGrant!.approvedAt,
          approvedBy: cred.credentialSubject.cognateCapabilityGrant!.approvedBy,
          expiresAt: cred.credentialSubject.cognateCapabilityGrant!.expiresAt,
          constraints: [
            { windowSeconds: 60, maxCalls: 100, kind: "rate-limit" },
            { approvers: ["admin-1" as ActorId], kind: "approval-required" },
          ],
          capabilityScope: { modelId: "model-v1", kind: "model" },
          capabilityKind: cred.credentialSubject.cognateCapabilityGrant!.capabilityKind,
          agentId: cred.credentialSubject.cognateCapabilityGrant!.agentId,
          tenantId: cred.credentialSubject.cognateCapabilityGrant!.tenantId,
          grantId: cred.credentialSubject.cognateCapabilityGrant!.grantId,
        },
        type: cred.credentialSubject.type,
        id: cred.credentialSubject.id,
      },
      validFrom: cred.validFrom,
      issuer: {
        name: cred.issuer.name,
        type: cred.issuer.type,
        id: cred.issuer.id,
      },
      type: cred.type,
      id: cred.id,
      "@context": cred["@context"],
    };

    expect(canonicalizeCredential(reordered)).toBe(c1);
    expect(hashCanonical(canonicalizeCredential(reordered))).toBe(result.value.canonicalHash);
  });

  it("mutating ANY capability grant or issuer field changes the canonical hash and invalidates the Ed25519 signature", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const rawPubB64Url = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64url");
    const pemPub = publicKey.export({ format: "pem", type: "spki" }).toString();

    const state = setupApprovedGrant();
    const exported = exportGrantAsVC(state, "grant-1" as HashId, {
      issuerId: "mcp-tool-shop-org/cognate",
      issuerName: "Cognate Governance",
    });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const signed = signCredential(exported.value.credential, privateKey, {
      verificationMethod: "urn:cognate:issuer:mcp-tool-shop-org/cognate#key-1",
      created: now,
    });

    expect(verifyProofStructure(signed)).toBe(true);
    expect(verifyCredentialSignature(signed, publicKey)).toBe(true);
    expect(verifyCredentialSignature(signed, pemPub)).toBe(true);
    expect(verifyCredentialSignature(signed, rawPubB64Url)).toBe(true);

    // Base64url-encoded 64-byte Ed25519 signature is also accepted
    const b64urlSig = cryptoSign(null, Buffer.from(exported.value.canonicalHash, "hex"), privateKey).toString("base64url");
    const signedB64Url = attachProof(exported.value.credential, b64urlSig, {
      verificationMethod: "urn:cognate:issuer:mcp-tool-shop-org/cognate#key-1",
      created: now,
    });
    expect(verifyProofStructure(signedB64Url)).toBe(true);
    expect(verifyCredentialSignature(signedB64Url, publicKey)).toBe(true);

    const originalHash = exported.value.canonicalHash;
    const origGrant = signed.credentialSubject.cognateCapabilityGrant!;

    const tamperedVariants: Array<[string, VerifiableCredential]> = [
      ["issuer.name", { ...signed, issuer: { ...signed.issuer, name: "Tampered Org" } }],
      ["issuer.id", { ...signed, issuer: { ...signed.issuer, id: "evil/org" } }],
      ["validFrom", { ...signed, validFrom: "2026-09-29T12:00:00.000Z" }],
      ["validUntil", { ...signed, validUntil: "2099-01-01T00:00:00.000Z" }],
      ["credentialSubject.id", { ...signed, credentialSubject: { ...signed.credentialSubject, id: "urn:cognate:agent:agent-2" } }],
      [
        "grantId",
        {
          ...signed,
          credentialSubject: {
            ...signed.credentialSubject,
            cognateCapabilityGrant: { ...origGrant, grantId: "grant-tampered" },
          },
        },
      ],
      [
        "tenantId",
        {
          ...signed,
          credentialSubject: {
            ...signed.credentialSubject,
            cognateCapabilityGrant: { ...origGrant, tenantId: "tenant-evil" },
          },
        },
      ],
      [
        "agentId",
        {
          ...signed,
          credentialSubject: {
            ...signed.credentialSubject,
            cognateCapabilityGrant: { ...origGrant, agentId: "agent-evil" },
          },
        },
      ],
      [
        "capabilityKind",
        {
          ...signed,
          credentialSubject: {
            ...signed.credentialSubject,
            cognateCapabilityGrant: { ...origGrant, capabilityKind: "delegate" },
          },
        },
      ],
      [
        "capabilityScope",
        {
          ...signed,
          credentialSubject: {
            ...signed.credentialSubject,
            cognateCapabilityGrant: { ...origGrant, capabilityScope: { kind: "unlimited" } },
          },
        },
      ],
      [
        "constraints",
        {
          ...signed,
          credentialSubject: {
            ...signed.credentialSubject,
            cognateCapabilityGrant: { ...origGrant, constraints: [] },
          },
        },
      ],
      [
        "expiresAt",
        {
          ...signed,
          credentialSubject: {
            ...signed.credentialSubject,
            cognateCapabilityGrant: { ...origGrant, expiresAt: null },
          },
        },
      ],
      [
        "approvedBy",
        {
          ...signed,
          credentialSubject: {
            ...signed.credentialSubject,
            cognateCapabilityGrant: { ...origGrant, approvedBy: "attacker" },
          },
        },
      ],
      [
        "approvedAt",
        {
          ...signed,
          credentialSubject: {
            ...signed.credentialSubject,
            cognateCapabilityGrant: { ...origGrant, approvedAt: "2026-10-01T00:00:00.000Z" },
          },
        },
      ],
      [
        "registryReference",
        {
          ...signed,
          credentialSubject: {
            ...signed.credentialSubject,
            cognateCapabilityGrant: { ...origGrant, registryReference: "urn:cognate:registry:other" },
          },
        },
      ],
    ];

    for (const [_label, tampered] of tamperedVariants) {
      const { proof: _p, ...unsignedTampered } = tampered;
      void _p;
      expect(hashCanonical(canonicalizeCredential(unsignedTampered))).not.toBe(originalHash);
      expect(verifyCredentialSignature(tampered, publicKey)).toBe(false);
    }

    // Wrong key also fails verification
    const wrongPair = generateKeyPairSync("ed25519");
    expect(verifyCredentialSignature(signed, wrongPair.publicKey)).toBe(false);
  });

  it("attaches a proof to an unsigned credential", () => {
    const state = setupApprovedGrant();
    const result = exportGrantAsVC(state, "grant-1" as HashId, {
      issuerId: "org/example",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const validHexSig = "ab".repeat(64);
    const signed = attachProof(result.value.credential, validHexSig, {
      verificationMethod: "urn:cognate:issuer:org/example#key-1",
      created: now,
      cryptosuite: "eddsa-rdfc-2022",
    });

    expect(signed.proof).toBeDefined();
    expect(signed.proof?.type).toBe("DataIntegrityProof");
    expect(signed.proof?.cryptosuite).toBe("eddsa-rdfc-2022");
    expect(signed.proof?.proofPurpose).toBe("assertionMethod");
    expect(signed.proof?.proofValue).toBe(validHexSig);
    expect(signed.proof?.verificationMethod).toBe("urn:cognate:issuer:org/example#key-1");
    expect(signed.proof?.created).toBe(now);
    expect(verifyProofStructure(signed)).toBe(true);
  });

  it("verifyProofStructure rejects missing, empty, or malformed proof and credential metadata", () => {
    const state = setupApprovedGrant();
    const result = exportGrantAsVC(state, "grant-1" as HashId, {
      issuerId: "org/example",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const validHexSig = "cd".repeat(64);
    const validSigned = attachProof(result.value.credential, validHexSig, {
      verificationMethod: "urn:cognate:issuer:org/example#key-1",
      created: now,
    });

    expect(verifyProofStructure(null as unknown as VerifiableCredential)).toBe(false);
    expect(verifyProofStructure(result.value.credential as VerifiableCredential)).toBe(false);
    expect(verifyProofStructure({ ...validSigned, "@context": [] })).toBe(false);
    expect(verifyProofStructure({ ...validSigned, id: "   " })).toBe(false);
    expect(verifyProofStructure({ ...validSigned, type: [] })).toBe(false);
    expect(verifyProofStructure({ ...validSigned, issuer: { id: "" } })).toBe(false);
    expect(verifyProofStructure({ ...validSigned, validFrom: "not-a-date" })).toBe(false);
    expect(verifyProofStructure({ ...validSigned, validUntil: "not-a-date" })).toBe(false);
    expect(verifyProofStructure({ ...validSigned, credentialSubject: { id: "" } })).toBe(false);

    // Proof field rejections
    expect(
      verifyProofStructure({
        ...validSigned,
        proof: { ...validSigned.proof!, type: "OtherProof" as "DataIntegrityProof" },
      }),
    ).toBe(false);
    expect(
      verifyProofStructure({
        ...validSigned,
        proof: { ...validSigned.proof!, cryptosuite: "  " },
      }),
    ).toBe(false);
    expect(
      verifyProofStructure({
        ...validSigned,
        proof: { ...validSigned.proof!, proofPurpose: "authentication" as "assertionMethod" },
      }),
    ).toBe(false);
    expect(
      verifyProofStructure({
        ...validSigned,
        proof: { ...validSigned.proof!, verificationMethod: "" },
      }),
    ).toBe(false);
    expect(
      verifyProofStructure({
        ...validSigned,
        proof: { ...validSigned.proof!, created: "not-a-timestamp" },
      }),
    ).toBe(false);
    // Empty, truncated, non-canonical base64url, or malformed signature values are rejected
    expect(
      verifyProofStructure({
        ...validSigned,
        proof: { ...validSigned.proof!, proofValue: "" },
      }),
    ).toBe(false);
    expect(
      verifyProofStructure({
        ...validSigned,
        proof: { ...validSigned.proof!, proofValue: "aabbccdd" },
      }),
    ).toBe(false);
    // 86-char non-canonical base64url (non-zero trailing padding bits)
    expect(
      verifyProofStructure({
        ...validSigned,
        proof: { ...validSigned.proof!, proofValue: "A".repeat(85) + "B" },
      }),
    ).toBe(false);

    // Non-eddsa cryptosuite validates generic non-empty proofValue
    const otherSuite = attachProof(result.value.credential, "abcdef0123456789", {
      verificationMethod: "urn:key:1",
      created: now,
      cryptosuite: "ecdsa-rdfc-2019",
    });
    expect(verifyProofStructure(otherSuite)).toBe(true);
    expect(
      verifyProofStructure({
        ...otherSuite,
        proof: { ...otherSuite.proof!, proofValue: "bad!" },
      }),
    ).toBe(false);

    // verifyCredentialSignature rejects invalid keys, non-eddsa suite, and bad structure
    expect(verifyCredentialSignature(result.value.credential as VerifiableCredential, "bad-key")).toBe(false);
    expect(verifyCredentialSignature(otherSuite, "bad-key")).toBe(false);
    expect(verifyCredentialSignature(validSigned, "not-a-pem-key")).toBe(false);
    // Non-canonical 43-char base64url public key (trailing bits non-zero)
    expect(verifyCredentialSignature(validSigned, "OU0e1p_4rG9FqAHKkPob3VddG3eBEbRs55JR2wL5TIN")).toBe(false);
    // Non-Ed25519 key type causes cryptoVerify error branch -> returns false
    const rsaPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
    expect(verifyCredentialSignature(validSigned, rsaPair.publicKey)).toBe(false);
  });

  it("fails to export an incomplete approved grant missing approvedBy or approvedAt", () => {
    const state = setupApprovedGrant();
    const badGrants = new Map(state.grants);
    const existing = badGrants.get("grant-1" as HashId)!;
    badGrants.set("grant-1" as HashId, { ...existing, approvedBy: null });
    const res1 = exportGrantAsVC({ ...state, grants: badGrants }, "grant-1" as HashId, {
      issuerId: "org/example",
    });
    expect(res1.ok).toBe(false);
    if (!res1.ok) expect(res1.error.code).toBe("vc.grant-incomplete");

    badGrants.set("grant-1" as HashId, { ...existing, approvedAt: null });
    const res2 = exportGrantAsVC({ ...state, grants: badGrants }, "grant-1" as HashId, {
      issuerId: "org/example",
    });
    expect(res2.ok).toBe(false);
    if (!res2.ok) expect(res2.error.code).toBe("vc.grant-incomplete");
  });
});
