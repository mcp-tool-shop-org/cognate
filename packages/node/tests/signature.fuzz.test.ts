// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  buildCanonicalRequestString,
  canonicalizeJsonBody,
  deriveKid,
  generateEd25519KeyPair,
  isJcsCanonicalJsonBytes,
  isValidPublicKeyBase64Url,
  isValidRequestPath,
  normalizeRequestPathname,
  sha256HexBytes,
  signCanonicalRequest,
  verifyCanonicalRequestSignature,
} from "../src/middleware/signature.js";

const SEED = 20261208;

const seedHexArb = fc
  .uint8Array({ minLength: 32, maxLength: 32 })
  .map((bytes) => Buffer.from(bytes).toString("hex"));

const segmentArb = fc
  .array(
    fc.constantFrom(
      ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_".split(""),
    ),
    { minLength: 1, maxLength: 16 },
  )
  .map((chars) => chars.join(""));

describe("node signed-request & path parser property-based fuzz invariants", () => {
  it("normalizes safe request paths idempotently and rejects traversal/escaped-slash encodings", () => {
    fc.assert(
      fc.property(fc.array(segmentArb, { minLength: 1, maxLength: 5 }), (segments) => {
        const cleanPath = `/${segments.join("/")}`;
        expect(isValidRequestPath(cleanPath)).toBe(true);
        const norm = normalizeRequestPathname(cleanPath);
        expect(norm).toEqual({ ok: true, pathname: cleanPath });

        for (const attack of [
          `${cleanPath}/../admin`,
          `${cleanPath}\\admin`,
          `${cleanPath}/%2e%2e/admin`,
          `${cleanPath}%2fadmin`,
          `${cleanPath}%5cadmin`,
          `${cleanPath}/%252e`,
        ]) {
          expect(normalizeRequestPathname(attack).ok).toBe(false);
          expect(isValidRequestPath(attack)).toBe(false);
        }
      }),
      { seed: SEED, numRuns: 80 },
    );
  });

  it("derives valid Ed25519 keyids and rejects any tampered field in cognate-request-v1 signatures", () => {
    fc.assert(
      fc.property(
        seedHexArb,
        fc.constantFrom("GET", "POST"),
        fc.array(segmentArb, { minLength: 1, maxLength: 4 }),
        fc.jsonValue(),
        (seedHex, method, segments, bodyValue) => {
          const kp = generateEd25519KeyPair(seedHex);
          expect(isValidPublicKeyBase64Url(kp.publicKey)).toBe(true);
          expect(deriveKid(kp.publicKey)).toBe(kp.kid);

          const jcs = canonicalizeJsonBody(bodyValue);
          const rawBytes = Buffer.from(jcs, "utf8");
          expect(isJcsCanonicalJsonBytes(rawBytes, JSON.parse(jcs))).toBe(true);

          const fields = {
            method,
            path: `/${segments.join("/")}`,
            bodySha256: sha256HexBytes(rawBytes),
            timestamp: "2026-10-28T12:00:00.000Z",
            nonce: "nonce_0123456789abcdefABCDEF",
            agentId: "agent-fuzz",
            keyId: kp.kid,
          };
          const canonical = buildCanonicalRequestString(fields);
          const sig = signCanonicalRequest(canonical, kp.seedHex);

          expect(verifyCanonicalRequestSignature(canonical, sig, kp.publicKey)).toBe(true);

          const tamperedCanonical = buildCanonicalRequestString({
            ...fields,
            path: `${fields.path}-tampered`,
          });
          expect(verifyCanonicalRequestSignature(tamperedCanonical, sig, kp.publicKey)).toBe(
            false,
          );
        },
      ),
      { seed: SEED + 1, numRuns: 60 },
    );
  });
});
