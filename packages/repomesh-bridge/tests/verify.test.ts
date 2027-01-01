// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { describe, expect, it, vi, beforeEach } from "vitest";
import { verifyRelease, verifyAll, checkTrust, anchorPartition } from "../src/verify.js";

vi.mock("@mcptoolshop/repomesh", async () => {
  const actual = await vi.importActual<typeof import("@mcptoolshop/repomesh")>("@mcptoolshop/repomesh");
  return {
    ...actual,
    computeVerifyResult: vi.fn(),
    computeVerifyAllResult: vi.fn(),
    verifyAnchorTx: vi.fn(),
  };
});

import { computeVerifyResult, computeVerifyAllResult } from "@mcptoolshop/repomesh";

describe("repomesh-bridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("verifyRelease maps PASS to Cognate result", async () => {
    vi.mocked(computeVerifyResult).mockResolvedValue({
      status: "PASS",
      exitCode: 0,
      failOn: "unverified",
      result: {
        ok: true,
        repo: "org/repo",
        version: "1.0.0",
        gate: { status: "PASS", failures: [], profile: "baseline" },
        anchor: { anchored: true },
      },
    });
    const result = await verifyRelease("org/repo", "1.0.0");
    expect(result.repo).toBe("org/repo");
    expect(result.version).toBe("1.0.0");
    expect(result.status).toBe("PASS");
    expect(result.exitCode).toBe(0);
    expect(result.trust.integrity).toBe(100);
    expect(result.trust.assurance).toBe(100);
    expect(result.trust.anchored).toBe(true);
  });

  it("verifyRelease maps FAIL to Cognate result", async () => {
    vi.mocked(computeVerifyResult).mockResolvedValue({
      status: "FAIL",
      exitCode: 1,
      failOn: "unverified",
      result: {
        ok: false,
        repo: "org/repo",
        version: "1.0.0",
        gate: { status: "FAIL", failures: [{ check: "signature.chain", reason: "invalid" }], profile: "baseline" },
      },
    });
    const result = await verifyRelease("org/repo", "1.0.0");
    expect(result.status).toBe("FAIL");
    expect(result.exitCode).toBe(1);
    expect(result.trust.integrity).toBe(0);
    expect(result.trust.assurance).toBe(80);
  });

  it("verifyRelease preserves ERROR under both failOn modes", async () => {
    vi.mocked(computeVerifyResult).mockResolvedValue({
      status: "ERROR",
      exitCode: 2,
      failOn: "unverified",
      result: { ok: false, repo: "org/repo", version: "1.0.0", error: "network" },
    });
    const strict = await verifyRelease("org/repo", "1.0.0");
    expect(strict).toMatchObject({ status: "ERROR", exitCode: 2 });

    const relaxed = await verifyRelease("org/repo", "1.0.0", { failOn: "fail" });
    expect(relaxed).toMatchObject({ status: "ERROR", exitCode: 2, trust: { integrity: 0, assurance: 0 } });
  });

  it("treats a rejected lookup as an error in relaxed mode", async () => {
    vi.mocked(computeVerifyResult).mockRejectedValueOnce(new Error("offline"));
    const result = await verifyRelease("org/repo", "1.0.0", { failOn: "fail" });
    expect(result).toMatchObject({ status: "ERROR", exitCode: 2 });
  });

  it("verifyRelease forwards config including failOn", async () => {
    vi.mocked(computeVerifyResult).mockResolvedValue({
      status: "UNVERIFIED",
      exitCode: 0,
      failOn: "fail",
      result: { ok: false, repo: "org/repo", version: "1.0.0" },
    });
    const res = await verifyRelease("org/repo", "1.0.0", {
      anchored: true,
      failOn: "fail",
      localPath: "/tmp/ledger",
    });
    expect(computeVerifyResult).toHaveBeenCalledWith(expect.objectContaining({
      anchored: true,
      local: true,
      localDir: "/tmp/ledger",
      failOn: "fail",
      human: false,
    }));
    expect(res.exitCode).toBe(0);
  });

  it("verifyAll uses computeVerifyAllResult and maps releases with failOn", async () => {
    vi.mocked(computeVerifyAllResult).mockResolvedValue({
      ok: false,
      overall: "UNVERIFIED",
      status: "UNVERIFIED",
      exitCode: 0,
      failOn: "fail",
      releases: [
        {
          ok: true,
          repo: "a/b",
          version: "1.0.0",
          gate: { status: "PASS", failures: [], profile: "baseline" },
          anchor: { anchored: true },
        },
        {
          ok: false,
          repo: "c/d",
          version: "2.0.0",
          gate: { status: "UNVERIFIED", failures: [], profile: "baseline" },
        },
        {
          ok: false,
          repo: "e/f",
          version: "3.0.0",
          error: "release not found",
        },
      ],
    });
    const results = await verifyAll({
      failOn: "fail",
      releases: [{ repo: "a/b", version: "1.0.0" }],
    });
    expect(computeVerifyAllResult).toHaveBeenCalledWith(expect.objectContaining({
      fromRegistry: false,
      failOn: "fail",
      releases: [{ repo: "a/b", version: "1.0.0" }],
    }));
    expect(results).toHaveLength(3);
    expect(results[0]?.status).toBe("PASS");
    expect(results[0]?.exitCode).toBe(0);
    expect(results[1]?.status).toBe("UNVERIFIED");
    expect(results[1]?.exitCode).toBe(0);
    expect(results[2]).toMatchObject({ status: "ERROR", exitCode: 2 });
  });

  it("verifyAll rejects batch errors with no release rows", async () => {
    vi.mocked(computeVerifyAllResult).mockResolvedValue({
      ok: false,
      overall: "ERROR",
      status: "ERROR",
      exitCode: 2,
      failOn: "unverified",
      releases: [],
      error: "empty",
    });
    await expect(verifyAll({ manifest: "/tmp/manifest.json" })).rejects.toThrow("RepoMesh batch");
    expect(computeVerifyAllResult).toHaveBeenCalledWith(expect.objectContaining({
      fromRegistry: false,
      manifest: "/tmp/manifest.json",
    }));
  });

  it("rejects an aggregate ERROR that is absent from the release rows", async () => {
    vi.mocked(computeVerifyAllResult).mockResolvedValueOnce({
      ok: false,
      overall: "ERROR",
      status: "ERROR",
      exitCode: 2,
      failOn: "fail",
      releases: [{
        ok: true,
        repo: "a/b",
        version: "1.0.0",
        gate: { status: "PASS", failures: [], profile: "baseline" },
      }],
    });
    await expect(verifyAll({ failOn: "fail" })).rejects.toThrow("RepoMesh batch");
  });

  it("checkTrust returns a trust score for a specific version", async () => {
    vi.mocked(computeVerifyResult).mockResolvedValue({
      status: "PASS",
      exitCode: 0,
      failOn: "unverified",
      result: {
        ok: true,
        repo: "mcp-tool-shop-org/cognate",
        version: "0.1.1",
        gate: { status: "PASS", failures: [], profile: "open-source" },
        anchor: { anchored: true },
      },
    });
    const score = await checkTrust("mcp-tool-shop-org/cognate", "0.1.1");
    expect(score).toEqual({
      integrity: 100,
      assurance: 100,
      anchored: true,
      profile: "open-source",
    });
  });

  it("checkTrust returns baseline when version is missing", async () => {
    const score = await checkTrust("mcp-tool-shop-org/cognate");
    expect(score).toEqual({
      integrity: 0,
      assurance: 0,
      anchored: false,
      profile: "baseline",
    });
  });

  it("anchorPartition returns pending status", async () => {
    const result = await anchorPartition("p1", "root123", "manifest456", 100);
    expect(result).toEqual({ txHash: "", status: "pending" });
  });
});
