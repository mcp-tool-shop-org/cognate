// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
/**
 * RepoMesh bridge types.
 */

export interface RepomeshReleaseTarget {
  readonly repo: string;
  readonly version: string;
}

export interface RepomeshConfig {
  /** Ledger endpoint. Defaults to GitHub-hosted ledger. */
  readonly ledgerUrl?: string;
  /** Local ledger clone path (for offline verification). */
  readonly localPath?: string;
  /** Require XRPL anchoring. */
  readonly anchored?: boolean;
  /** Fail on UNVERIFIED (strict) or allow it (relaxed). FAIL and ERROR always block. */
  readonly failOn?: "fail" | "unverified";
  /** Optional explicit release targets for batch verification (defaults to registry/trust.json). */
  readonly releases?: readonly RepomeshReleaseTarget[];
  /** Optional path to a RepoMesh batch manifest file. */
  readonly manifest?: string;
}

export interface RepomeshTrustScore {
  readonly integrity: number;   // 0-100
  readonly assurance: number;   // 0-100
  readonly anchored: boolean;
  readonly profile: string;     // baseline | open-source | regulated
}

export interface RepomeshResult {
  readonly repo: string;
  readonly version: string;
  readonly status: "PASS" | "FAIL" | "UNVERIFIED" | "ERROR";
  readonly trust: RepomeshTrustScore;
  /** Exit code: 0 = PASS (or UNVERIFIED with failOn="fail"), 1 = FAIL, 2 = ERROR, 3 = UNVERIFIED */
  readonly exitCode: number;
  readonly checkedAt: string;
}
