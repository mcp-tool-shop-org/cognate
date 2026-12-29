// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
/**
 * @cognate/agent-identity — Agent Identity and Capability Management
 *
 * Pure functions for registering agents, managing capability grants,
 * approvals, and revocations. Zero side effects.
 */

export type { IdentityRegistryState, IdentityState, IdentityError, IdentityResult } from "./types.js";
export type {
  VerifiableCredential,
  DataIntegrityProof,
  VCExportOptions,
  VCExportResult,
  CognateCapabilityGrantSubject,
} from "./vc-types.js";
export {
  createRegistry,
  deriveKeyIdFromPublicKey,
  registerAgent,
  getAgent,
  requestGrant,
  approveGrant,
  rejectGrant,
  revokeCapability,
  rotateAgentKey,
  revokeAgent,
  getActiveCapabilities,
  isCapabilityActive,
  hasCapability,
  getGrantsForAgent,
} from "./identity.js";
export type { Ed25519KeyLike } from "./vc-export.js";
export {
  exportGrantAsVC,
  attachProof,
  signCredential,
  verifyProofStructure,
  verifyCredentialSignature,
  canonicalizeCredential,
  hashCanonical,
} from "./vc-export.js";
