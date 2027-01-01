// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
/**
 * RepoMesh verification bridge -- real implementation over @mcptoolshop/repomesh.
 */

import {
  computeVerifyResult,
  computeVerifyAllResult,
  createVerifyContext,
  exitCodeForStatus,
  verifyAnchorTx,
  type VerifyReleaseResult,
} from "@mcptoolshop/repomesh";
import type { RepomeshConfig, RepomeshResult, RepomeshTrustScore } from "./types.js";

function normalizeStatus(rawStatus: string | undefined): RepomeshResult["status"] {
  if (rawStatus === "PASS" || rawStatus === "FAIL" || rawStatus === "UNVERIFIED") {
    return rawStatus;
  }
  return "ERROR";
}

function mapTrust(status: RepomeshResult["status"], result?: VerifyReleaseResult | null): RepomeshTrustScore {
  if (status === "ERROR") {
    return { integrity: 0, assurance: 0, anchored: false, profile: "baseline" };
  }
  const gate = result?.gate;
  const failures = gate?.failures?.length ?? 0;
  const anchored = result?.anchor?.anchored === true;
  const integrity = status === "PASS" ? 100 : status === "FAIL" ? 0 : anchored ? 50 : 25;
  const assurance = status === "PASS" ? 100 : failures > 0 ? Math.max(0, 100 - failures * 20) : anchored ? 50 : 25;
  const profile = gate?.profile ?? "baseline";
  return { integrity, assurance, anchored, profile };
}

function mapResult(
  repo: string,
  version: string,
  rawStatus: string | undefined,
  result: VerifyReleaseResult | undefined,
  failOn?: RepomeshConfig["failOn"],
): RepomeshResult {
  const status = normalizeStatus(rawStatus);
  const exit = exitCodeForStatus(status, failOn);
  return {
    repo,
    version,
    status,
    trust: mapTrust(status, result),
    exitCode: exit,
    checkedAt: new Date().toISOString(),
  };
}

export async function verifyRelease(
  repo: string,
  version: string,
  config: RepomeshConfig = {},
): Promise<RepomeshResult> {
  const raw = await computeVerifyResult({
    repo,
    version,
    anchored: config.anchored ?? false,
    anchoredOrLocal: false,
    ledgerUrl: config.ledgerUrl,
    local: config.localPath !== undefined,
    localDir: config.localPath,
    failOn: config.failOn,
    human: false,
  }).catch(() => undefined);
  return mapResult(repo, version, raw?.status, raw?.result, config.failOn);
}

export async function verifyAll(config: RepomeshConfig = {}): Promise<RepomeshResult[]> {
  const ctx = createVerifyContext();
  try {
    const batch = await computeVerifyAllResult({
      fromRegistry: config.releases === undefined && config.manifest === undefined,
      ...(config.releases !== undefined
        ? { releases: config.releases.map((r) => ({ repo: r.repo, version: r.version })) }
        : {}),
      ...(config.manifest !== undefined ? { manifest: config.manifest } : {}),
      anchored: config.anchored ?? false,
      ledgerUrl: config.ledgerUrl,
      local: config.localPath !== undefined,
      localDir: config.localPath,
      failOn: config.failOn,
      ctx,
    });
    // A batch failure has no release identity. Reject instead of returning
    // an empty list that would pass an every() check.
    if (batch?.error || !Array.isArray(batch?.releases) || batch.releases.length === 0) {
      throw new Error("RepoMesh batch verification failed");
    }
    const results = batch.releases.map((row) => {
      const rowStatus = row.error ? "ERROR" : row.gate?.status;
      return mapResult(row.repo ?? "", row.version ?? "", rowStatus, row, config.failOn);
    });
    if (batch.status === "ERROR" && !results.some((row) => row.status === "ERROR")) {
      throw new Error("RepoMesh batch verification failed");
    }
    return results;
  } finally {
    await ctx.close();
  }
}

export async function checkTrust(
  repo: string,
  version?: string,
  config?: RepomeshConfig,
): Promise<RepomeshTrustScore> {
  if (!version) return mapTrust("ERROR");
  return (await verifyRelease(repo, version, config)).trust;
}

export async function anchorPartition(
  partitionId: string,
  merkleRoot: string,
  manifestHash: string,
  eventCount: number,
): Promise<{ txHash: string; status: "pending" | "confirmed" }> {
  void partitionId;
  void merkleRoot;
  void manifestHash;
  void eventCount;
  void verifyAnchorTx;
  // Cognate does not hold XRPL signing keys. The anchor is broadcast by the
  // repomesh-xrpl-anchor node. This bridge returns pending until the anchor
  // cycle publishes the on-chain transaction and it appears in the ledger.
  return { txHash: "", status: "pending" };
}
