// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  decrypt,
  deserializePayload,
  encrypt,
  hashPlaintext,
  serializePayload,
} from "../src/crypto.js";

const SEED = 20261208;
const keyHexArb = fc
  .uint8Array({ minLength: 32, maxLength: 32 })
  .map((bytes) => Buffer.from(bytes).toString("hex"));

describe("prompt-store AES-256-GCM crypto property-based fuzz invariants", () => {
  it("round-trips arbitrary UTF-8 plaintexts through encrypt, serialize, deserialize, and decrypt", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 2048 }), keyHexArb, (plaintext, keyHex) => {
        const expectedHash = hashPlaintext(plaintext);
        expect(expectedHash).toMatch(/^[0-9a-f]{64}$/);

        const encrypted = encrypt(plaintext, keyHex);
        const packed = serializePayload(encrypted);
        const unpacked = deserializePayload(packed);
        const recovered = decrypt(unpacked, keyHex);

        expect(recovered).toBe(plaintext);
        expect(hashPlaintext(recovered)).toBe(expectedHash);
      }),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("fails closed on decryption with any distinct key or flipped authentication tag byte", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 512 }),
        keyHexArb,
        keyHexArb,
        (plaintext, keyA, keyB) => {
          const payload = encrypt(plaintext, keyA);

          if (keyA !== keyB) {
            expect(() => decrypt(payload, keyB)).toThrow();
          }

          const tagBuf = Buffer.from(payload.authTag, "base64");
          tagBuf[0] = (tagBuf[0] ?? 0) ^ 0xff;
          const tampered = { ...payload, authTag: tagBuf.toString("base64") };
          expect(() => decrypt(tampered, keyA)).toThrow();
        },
      ),
      { seed: SEED + 1, numRuns: 80 },
    );
  });
});
