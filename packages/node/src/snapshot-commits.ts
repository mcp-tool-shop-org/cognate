// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import type { RegistryState } from "@cognate/model-registry";
import { saveSnapshotsAsync, type SnapshotPaths, type SnapshotState } from "./snapshot.js";

const files = { registry: "registry", identity: "agents", prompts: "prompts" } as const;

/**
 * The HTTP server queues changes, not precomputed whole snapshots. Each pass
 * starts from the last successful rename. Work arriving during I/O belongs to
 * the next pass, even if this one fails. Only the publisher touches live state.
 * A reducer is synchronous and must not append events or send a response.
 */
function createQueue<K extends keyof SnapshotState>(
  live: SnapshotState,
  key: K,
  paths?: SnapshotPaths,
) {
  type Slice = SnapshotState[K];
  interface Change {
    apply(current: Slice): Slice;
    resolve(): void;
    reject(error: unknown): void;
  }

  const waiting: Change[] = [];
  let running: Promise<void> | undefined;

  async function drain(): Promise<void> {
    while (waiting.length > 0) {
      const batch = waiting.splice(0);
      const accepted: Change[] = [];
      let candidate = live[key];
      for (const change of batch) {
        try {
          const next = change.apply(candidate);
          if (next === candidate) {
            // A refused route has no dirty state and no durability dependency.
            change.resolve();
          } else {
            candidate = next;
            accepted.push(change);
          }
        } catch (error) {
          change.reject(error);
        }
      }
      if (accepted.length === 0) continue;

      try {
        if (paths) {
          await saveSnapshotsAsync(paths, { ...live, [key]: candidate }, [files[key]]);
        }
        live[key] = candidate;
        for (const change of accepted) change.resolve();
      } catch (error) {
        // Discard this private candidate. Never restore an older whole slice.
        for (const change of accepted) change.reject(error);
      }
    }
    running = undefined;
  }

  function commit<R extends { state?: Slice }>(reduce: (current: Slice) => R): Promise<R> {
    return new Promise<R>((resolve, reject) => {
      let result: R;
      waiting.push({
        apply(current) {
          result = reduce(current);
          return result.state ?? current;
        },
        resolve: () => resolve(result),
        reject,
      });
      // Install the flight before a synchronous refusal or in-memory pass can finish.
      running ??= Promise.resolve().then(drain);
    });
  }

  return { commit, get running() { return running; } };
}

export function createSnapshotCommits(live: SnapshotState, paths?: SnapshotPaths) {
  const registry = createQueue(live, "registry", paths);
  const identity = createQueue(live, "identity", paths);
  const prompts = createQueue(live, "prompts", paths);
  return {
    registry: registry.commit,
    identity: identity.commit,
    prompts: prompts.commit,
    async flush() {
      while (registry.running || identity.running || prompts.running) {
        await Promise.all([registry.running, identity.running, prompts.running]);
      }
    },
  };
}

/**
 * Registration, transition and evaluation attestations touch one version.
 * Preserve the exact immutable records (including the attested timestamp)
 * without copying unrelated versions from the pre-append view. The tenant
 * lock orders changes to existing versions. Creation also reserves the ID.
 */
export function applyAttestedVersion(
  current: RegistryState,
  before: RegistryState,
  after: RegistryState,
  id: string,
): RegistryState {
  if (current === before) return after;
  if (
    current.versions[id] !== before.versions[id] ||
    current.transitions[id] !== before.transitions[id] ||
    current.evaluations?.[id] !== before.evaluations?.[id]
  ) {
    throw new Error("Attested version changed before snapshot commit");
  }
  const next = { ...current };
  if (before.versions !== after.versions) {
    next.versions = { ...current.versions, [id]: after.versions[id]! };
  }
  if (before.transitions !== after.transitions) {
    next.transitions = { ...current.transitions, [id]: after.transitions[id]! };
  }
  if (before.evaluations !== after.evaluations) {
    next.evaluations = { ...current.evaluations, [id]: after.evaluations![id]! };
  }
  return next;
}
