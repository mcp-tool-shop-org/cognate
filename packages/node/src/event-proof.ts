// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
/**
 * Inclusion proof for one recorded governance event.
 *
 * The tree is the whole log in global position order. Sibling hashes can
 * belong to another tenant. The event body of another tenant is not returned.
 *
 * Maintains an append-synchronized in-memory Merkle proof index so repeated
 * `GET /events/:eventId` lookups avoid full-log reads, sorting, and re-hashing
 * while producing roots and inclusion proofs byte-for-byte identical to
 * `MerkleTree.build(leaves)`.
 */

import { createHash } from "node:crypto";
import { COGNATE_STREAM_SUFFIXES, formatCognateStreamId } from "@cognate/types";
import { isHashedEvent, type StoredEvent } from "@mcptoolshop/attestia/event-store";
import {
  hashAttestation,
  hashStoredEventLeaf,
  MerkleTree,
  type MerkleProof,
  type MerkleProofStep,
} from "@mcptoolshop/attestia/proof";

export { COGNATE_STREAM_SUFFIXES };
export const STREAM_SUFFIXES = COGNATE_STREAM_SUFFIXES;

const PLAINTEXT_KEYS = ["plaintext", "promptText", "outputText"] as const;
const LEAF_TAG = 0;
const NODE_TAG = 1;

export interface RecordedEvent {
  readonly type: string;
  readonly metadata: StoredEvent["event"]["metadata"];
  readonly payload: Record<string, unknown>;
}

export type ProofFailureCode =
  | "attestia.event-not-found"
  | "attestia.event-ambiguous"
  | "attestia.event-withheld"
  | "attestia.proof-failed";

export type ProofResult =
  | {
      readonly ok: true;
      readonly event: RecordedEvent;
      readonly proof: MerkleProof;
      readonly root: string;
      readonly leafCount: number;
    }
  | { readonly ok: false; readonly code: ProofFailureCode };

const PROOF_ERRORS: Record<ProofFailureCode, { message: string; hint: string }> = {
  "attestia.event-not-found": {
    message: "No event with that id is in the log.",
    hint: "The id is the eventId from a governance response for this tenant.",
  },
  "attestia.event-ambiguous": {
    message: "That id is on more than one event.",
    hint: "The log was not proved.",
  },
  "attestia.event-withheld": {
    message: "The recorded event holds prompt or output text.",
    hint: "The event was not returned.",
  },
  "attestia.proof-failed": {
    message: "Attestia did not produce an inclusion proof for that event.",
    hint: "The event was not returned.",
  },
};

export function proofErrorBody(code: ProofFailureCode): { code: ProofFailureCode; message: string; hint: string } {
  return { code, ...PROOF_ERRORS[code] };
}

export function statusForProof(code: ProofFailureCode): number {
  if (code === "attestia.event-not-found") return 404;
  if (code === "attestia.event-ambiguous") return 409;
  return 503;
}

export function eventVisibleToTenant(streamId: string, tenantId: string): boolean {
  return COGNATE_STREAM_SUFFIXES.some(
    (suffix) => streamId === formatCognateStreamId(tenantId, suffix),
  );
}

function attestedEvent(stored: StoredEvent): RecordedEvent {
  const payload = stored.event.payload;
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("event payload is not an object");
  }
  return {
    type: stored.event.type,
    metadata: stored.event.metadata,
    payload,
  };
}

function holdsPlaintext(payload: Record<string, unknown>): boolean {
  return PLAINTEXT_KEYS.some((key) => key in payload);
}

function hashRecordedLeaf(stored: StoredEvent, event: RecordedEvent): string {
  if (isHashedEvent(stored)) {
    return hashStoredEventLeaf({
      event,
      streamId: stored.streamId,
      version: stored.version,
      globalPosition: stored.globalPosition,
      appendedAt: stored.appendedAt,
      hash: stored.hash,
      previousHash: stored.previousHash,
    });
  }
  return hashAttestation(event);
}

function hashMerkleLeaf(leafHex: string): string {
  const buf = Buffer.allocUnsafe(33);
  buf[0] = LEAF_TAG;
  buf.set(Buffer.from(leafHex, "hex"), 1);
  return createHash("sha256").update(buf).digest("hex");
}

function hashMerklePair(leftHex: string, rightHex: string): string {
  const buf = Buffer.allocUnsafe(65);
  buf[0] = NODE_TAG;
  buf.set(Buffer.from(leftHex, "hex"), 1);
  buf.set(Buffer.from(rightHex, "hex"), 33);
  return createHash("sha256").update(buf).digest("hex");
}

/**
 * Append-synchronized in-memory Merkle proof index over Attestia `StoredEvent`s.
 *
 * Maintains:
 * - Contiguous global-position integrity tracking
 * - An `O(1)` `eventId -> leafIndices` lookup table
 * - Precomputed leaf hashes (`hashStoredEventLeaf` for hash-chained stored events, `hashAttestation` fallback for unchained events)
 * - Incrementally updated Merkle tree levels (`O(log N)` per append, `O(log N)` per proof)
 */
export interface EventProofIndex {
  /** Number of indexed events (0 when empty). */
  size(): number;
  /** Whether the index has been hydrated at least once. */
  isHydrated(): boolean;
  /** Incrementally append one contiguous `StoredEvent` in `O(log N)`. */
  appendOne(stored: StoredEvent): void;
  /** Incrementally append a batch of contiguous `StoredEvent`s. */
  appendBatch(events: readonly StoredEvent[]): void;
  /**
   * Synchronize the index from a full snapshot returned by `eventStore.readAll()`.
   * Reuses cached leaves and Merkle levels when the snapshot is an append-only
   * continuation of the current index; rebuilds only when reordered, gapped, or mutated.
   */
  syncFromSnapshot(events: readonly StoredEvent[]): void;
  /**
   * Produce a verified Merkle inclusion proof for `eventId` visible to `tenantId`
   * in `O(log N)` time without re-hashing the log.
   */
  prove(eventId: string, tenantId: string): ProofResult;
}

export function createEventProofIndex(): EventProofIndex {
  let hydrated = false;
  let corrupted = false;
  let hasMalformedEvent = false;
  let storedEvents: StoredEvent[] = [];
  let recordedEvents: Array<RecordedEvent | null> = [];
  let leafHashes: string[] = [];
  let levels: string[][] = [];
  let byEventId = new Map<string, number[]>();

  function clear(): void {
    corrupted = false;
    hasMalformedEvent = false;
    storedEvents = [];
    recordedEvents = [];
    leafHashes = [];
    levels = [];
    byEventId = new Map<string, number[]>();
  }

  function pushMerkleLeaf(leafHashHex: string): void {
    const leafNodeHash = hashMerkleLeaf(leafHashHex);
    if (levels.length === 0) {
      levels.push([leafNodeHash]);
      return;
    }
    levels[0]!.push(leafNodeHash);
    let depth = 0;
    while (levels[depth]!.length > 1) {
      const currentLevel = levels[depth]!;
      const pos = currentLevel.length - 1;
      const parentPos = pos >> 1;
      if (levels.length === depth + 1) {
        levels.push([]);
      }
      const parentHash =
        pos % 2 === 0
          ? currentLevel[pos]!
          : hashMerklePair(currentLevel[pos - 1]!, currentLevel[pos]!);
      levels[depth + 1]![parentPos] = parentHash;
      depth += 1;
    }
  }

  function appendOne(stored: StoredEvent): void {
    const expectedPosition = storedEvents.length + 1;
    if (stored.globalPosition !== expectedPosition) {
      corrupted = true;
      storedEvents.push(stored);
      return;
    }
    const index = storedEvents.length;
    storedEvents.push(stored);

    const eventId = stored.event?.metadata?.eventId;
    if (typeof eventId === "string") {
      const existing = byEventId.get(eventId);
      if (existing) {
        existing.push(index);
      } else {
        byEventId.set(eventId, [index]);
      }
    } else {
      hasMalformedEvent = true;
    }

    try {
      const recorded = attestedEvent(stored);
      const leafHash = hashRecordedLeaf(stored, recorded);
      recordedEvents.push(recorded);
      leafHashes.push(leafHash);
      if (!hasMalformedEvent) {
        pushMerkleLeaf(leafHash);
      }
    } catch {
      hasMalformedEvent = true;
      recordedEvents.push(null);
      leafHashes.push("");
    }
  }

  function appendBatch(events: readonly StoredEvent[]): void {
    for (const stored of events) {
      appendOne(stored);
    }
  }

  function rebuildFromSnapshot(events: readonly StoredEvent[]): void {
    clear();
    hydrated = true;
    if (events.length === 0) return;

    let alreadyOrdered = true;
    for (let i = 0; i < events.length; i++) {
      if (events[i]?.globalPosition !== i + 1) {
        alreadyOrdered = false;
        break;
      }
    }

    const ordered = alreadyOrdered
      ? events
      : [...events].sort((a, b) => a.globalPosition - b.globalPosition);

    for (let i = 0; i < ordered.length; i++) {
      if (ordered[i]?.globalPosition !== i + 1) {
        corrupted = true;
        storedEvents = [...ordered];
        return;
      }
    }

    appendBatch(ordered);
  }

  function syncFromSnapshot(events: readonly StoredEvent[]): void {
    if (!hydrated || corrupted || events.length < storedEvents.length) {
      rebuildFromSnapshot(events);
      return;
    }

    // Verify existing prefix references match; if mutated or reordered, rebuild cleanly.
    const existingLen = storedEvents.length;
    if (existingLen > 0) {
      const prefixIntact =
        events[0] === storedEvents[0] &&
        events[existingLen - 1] === storedEvents[existingLen - 1] &&
        events[existingLen >> 1] === storedEvents[existingLen >> 1];
      if (!prefixIntact) {
        rebuildFromSnapshot(events);
        return;
      }
    }

    if (events.length === existingLen) {
      return;
    }

    // Check whether the tail is already in contiguous globalPosition order.
    for (let i = existingLen; i < events.length; i++) {
      if (events[i]?.globalPosition !== i + 1) {
        rebuildFromSnapshot(events);
        return;
      }
    }

    for (let i = existingLen; i < events.length; i++) {
      appendOne(events[i]!);
    }
  }

  function buildProof(leafIndex: number): { proof: MerkleProof; root: string } | null {
    if (levels.length === 0 || leafIndex < 0 || leafIndex >= leafHashes.length) {
      return null;
    }
    const root = levels[levels.length - 1]?.[0];
    const leafHash = leafHashes[leafIndex];
    if (!root || !leafHash) {
      return null;
    }
    if (leafHashes.length === 1) {
      return {
        root,
        proof: {
          leafHash,
          leafIndex,
          siblings: [],
          root,
        },
      };
    }

    const siblings: MerkleProofStep[] = [];
    let currentIndex = leafIndex;
    for (let depth = 0; depth < levels.length - 1; depth++) {
      const currentLevel = levels[depth]!;
      const isLeft = currentIndex % 2 === 0;
      const siblingIndex = isLeft ? currentIndex + 1 : currentIndex - 1;
      if (siblingIndex < currentLevel.length) {
        siblings.push({
          hash: currentLevel[siblingIndex]!,
          direction: isLeft ? "right" : "left",
        });
      }
      currentIndex = currentIndex >> 1;
    }

    return {
      root,
      proof: {
        leafHash,
        leafIndex,
        siblings,
        root,
      },
    };
  }

  function prove(eventId: string, tenantId: string): ProofResult {
    if (corrupted) {
      return { ok: false, code: "attestia.proof-failed" };
    }

    const indices = byEventId.get(eventId);
    if (!indices || indices.length === 0) {
      return { ok: false, code: "attestia.event-not-found" };
    }
    if (indices.length > 1) {
      return { ok: false, code: "attestia.event-ambiguous" };
    }

    const index = indices[0]!;
    const stored = storedEvents[index];
    if (!stored || !eventVisibleToTenant(stored.streamId, tenantId)) {
      return { ok: false, code: "attestia.event-not-found" };
    }

    if (hasMalformedEvent) {
      return { ok: false, code: "attestia.proof-failed" };
    }

    const event = recordedEvents[index];
    if (!event) {
      return { ok: false, code: "attestia.proof-failed" };
    }
    if (holdsPlaintext(event.payload)) {
      return { ok: false, code: "attestia.event-withheld" };
    }

    try {
      const built = buildProof(index);
      if (
        !built ||
        built.proof.leafHash !== leafHashes[index] ||
        built.proof.root !== built.root ||
        !MerkleTree.verifyProof(built.proof)
      ) {
        return { ok: false, code: "attestia.proof-failed" };
      }
      return {
        ok: true,
        event,
        proof: built.proof,
        root: built.root,
        leafCount: leafHashes.length,
      };
    } catch {
      return { ok: false, code: "attestia.proof-failed" };
    }
  }

  return {
    size: () => storedEvents.length,
    isHydrated: () => hydrated,
    appendOne,
    appendBatch,
    syncFromSnapshot,
    prove,
  };
}

/**
 * Prove `eventId` against `events` as Attestia stored them.
 * Leaves are `hashStoredEventLeaf(stored)` for hash-chained events (binding store
 * envelope + chain link into the Merkle leaf) and `hashAttestation({ type, metadata, payload })`
 * for legacy unchained events.
 */
export function proveRecordedEvent(
  events: readonly StoredEvent[],
  eventId: string,
  tenantId: string,
): ProofResult {
  const index = createEventProofIndex();
  index.syncFromSnapshot(events);
  return index.prove(eventId, tenantId);
}
