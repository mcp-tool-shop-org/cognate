// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
/**
 * Snapshots of the three Cognate states. These files are the records a restart
 * shows. They are not the event log. The log is Attestia's.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createRegistry as createModelRegistry } from "@cognate/model-registry";
import type { RegistryState } from "@cognate/model-registry";
import { createRegistry as createIdentityRegistry } from "@cognate/agent-identity";
import type { IdentityRegistryState } from "@cognate/agent-identity";
import { createStore, logOutput, logPrompt } from "@cognate/prompt-store";
import type { PromptStoreState } from "@cognate/prompt-store";
import type { Agent, CapabilityGrant, Output, Prompt } from "@cognate/types";

export interface SnapshotState {
  registry: RegistryState;
  identity: IdentityRegistryState;
  prompts: PromptStoreState;
}

export interface SnapshotPaths {
  readonly registry: string;
  readonly agents: string;
  readonly prompts: string;
}

export type SnapshotSlice = "registry" | "agents" | "prompts";

const ALL_SLICES: readonly SnapshotSlice[] = ["registry", "agents", "prompts"];

let asyncTempSeq = 0;

function serializeSlice(slice: SnapshotSlice, state: SnapshotState): string {
  if (slice === "registry") {
    return JSON.stringify(state.registry);
  }
  if (slice === "agents") {
    return JSON.stringify({
      agents: [...state.identity.agents.values()],
      grants: [...state.identity.grants.values()],
    });
  }
  return JSON.stringify({
    prompts: [...state.prompts.prompts.values()],
    outputs: [...state.prompts.outputs.values()],
  });
}

function writeJsonSync(path: string, serialized: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + ".tmp";
  writeFileSync(tmp, serialized, "utf8");
  renameSync(tmp, path);
}

async function writeJsonAsync(path: string, serialized: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${++asyncTempSeq}.tmp`;
  try {
    await writeFile(tmp, serialized, "utf8");
    await rename(tmp, path);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

function readJson(path: string): unknown | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return undefined;
    throw err;
  }
}

/**
 * Synchronously persist all slices (or only the specified `dirty` slices).
 * Prefer {@link createSnapshotWriter} for HTTP request handlers so disk I/O
 * never blocks the Node.js event loop.
 */
export function saveSnapshots(
  paths: SnapshotPaths,
  state: SnapshotState,
  dirty: readonly SnapshotSlice[] = ALL_SLICES,
): void {
  const unique = new Set(dirty);
  for (const slice of unique) {
    writeJsonSync(paths[slice], serializeSlice(slice, state));
  }
}

/**
 * Asynchronously persist all slices (or only the specified `dirty` slices)
 * using atomic temp-file renames via `fs/promises`.
 */
export async function saveSnapshotsAsync(
  paths: SnapshotPaths,
  state: SnapshotState,
  dirty: readonly SnapshotSlice[] = ALL_SLICES,
): Promise<void> {
  const unique = [...new Set(dirty)];
  if (unique.length === 0) return;
  await Promise.all(
    unique.map((slice) => writeJsonAsync(paths[slice], serializeSlice(slice, state))),
  );
}

export interface SnapshotWriter {
  /**
   * Persist only the specified `dirty` domain slices using non-blocking
   * `fs/promises` atomic renames. Concurrent callers arriving while a disk
   * write pass is already in flight coalesce into a single follow-up pass.
   */
  persist(state: SnapshotState, dirty: readonly SnapshotSlice[]): Promise<void>;
  /**
   * Wait until all in-flight and queued snapshot writes have settled.
   */
  flush(): Promise<void>;
}

interface PendingWaiter {
  readonly slices: readonly SnapshotSlice[];
  readonly resolve: () => void;
  readonly reject: (err: unknown) => void;
}

/**
 * Create a single-flight, dirty-slice-aware async snapshot writer.
 *
 * Only slices explicitly marked dirty are serialized and written. Multiple
 * mutations arriving while a disk pass is active coalesce so each dirty slice
 * is written at most once per pass with its latest state. Each slice settles
 * independently so a write failure on one slice rejects only callers that
 * dirtied that slice.
 */
export function createSnapshotWriter(paths: SnapshotPaths): SnapshotWriter {
  let inFlight: Promise<void> | null = null;
  const pendingDirty = new Set<SnapshotSlice>();
  let pendingRegistry: RegistryState | null = null;
  let pendingIdentity: IdentityRegistryState | null = null;
  let pendingPrompts: PromptStoreState | null = null;
  const pendingWaiters: PendingWaiter[] = [];

  async function drain(): Promise<void> {
    while (pendingDirty.size > 0) {
      const slicesToWrite = [...pendingDirty];
      const batchState: SnapshotState = {
        registry: pendingRegistry ?? createModelRegistry(),
        identity: pendingIdentity ?? createIdentityRegistry(),
        prompts: pendingPrompts ?? createStore(),
      };
      const waiters = pendingWaiters.splice(0, pendingWaiters.length);
      pendingDirty.clear();

      const outcomes = await Promise.allSettled(
        slicesToWrite.map((slice) =>
          writeJsonAsync(paths[slice], serializeSlice(slice, batchState)),
        ),
      );

      const failures = new Map<SnapshotSlice, unknown>();
      for (let i = 0; i < slicesToWrite.length; i++) {
        const outcome = outcomes[i];
        if (outcome && outcome.status === "rejected") {
          failures.set(slicesToWrite[i]!, outcome.reason);
        }
      }

      for (const waiter of waiters) {
        let failedErr: unknown = undefined;
        let hasFailure = false;
        for (const slice of waiter.slices) {
          if (failures.has(slice)) {
            failedErr = failures.get(slice);
            hasFailure = true;
            break;
          }
        }
        if (hasFailure) {
          waiter.reject(failedErr);
        } else {
          waiter.resolve();
        }
      }
    }
  }

  function kick(): void {
    if (inFlight !== null) return;
    inFlight = drain().finally(() => {
      inFlight = null;
      if (pendingDirty.size > 0) {
        kick();
      }
    });
  }

  return {
    persist(state: SnapshotState, dirty: readonly SnapshotSlice[]): Promise<void> {
      const unique = [...new Set(dirty)];
      if (unique.length === 0) {
        return Promise.resolve();
      }
      for (const slice of unique) {
        pendingDirty.add(slice);
        if (slice === "registry") pendingRegistry = state.registry;
        else if (slice === "agents") pendingIdentity = state.identity;
        else pendingPrompts = state.prompts;
      }
      return new Promise<void>((resolve, reject) => {
        pendingWaiters.push({ slices: unique, resolve, reject });
        kick();
      });
    },
    async flush(): Promise<void> {
      while (inFlight !== null || pendingDirty.size > 0) {
        if (inFlight === null) {
          kick();
        }
        const current = inFlight;
        if (current) {
          await current;
        }
      }
    },
  };
}

export function loadSnapshots(paths: SnapshotPaths): SnapshotState {
  return {
    registry: loadRegistry(paths.registry),
    identity: loadIdentity(paths.agents),
    prompts: loadPrompts(paths.prompts),
  };
}

function loadRegistry(path: string): RegistryState {
  const raw = readJson(path);
  if (raw === undefined) return createModelRegistry();
  const saved = raw as RegistryState;
  return {
    models: saved.models ?? {},
    versions: saved.versions ?? {},
    transitions: saved.transitions ?? {},
    // Optional maps: a snapshot saved before they existed has none, and keeps loading.
    ...(saved.evaluations !== undefined ? { evaluations: saved.evaluations } : {}),
    ...(saved.runPreRegistrations !== undefined ? { runPreRegistrations: saved.runPreRegistrations } : {}),
    ...(saved.runOutcomes !== undefined ? { runOutcomes: saved.runOutcomes } : {}),
  };
}

function loadIdentity(path: string): IdentityRegistryState {
  const raw = readJson(path);
  if (raw === undefined) return createIdentityRegistry();
  const saved = raw as { agents?: Agent[]; grants?: CapabilityGrant[] };
  return {
    agents: new Map((saved.agents ?? []).map((agent) => [agent.id, agent])),
    grants: new Map((saved.grants ?? []).map((grant) => [grant.id, grant])),
  };
}

function loadPrompts(path: string): PromptStoreState {
  const raw = readJson(path);
  if (raw === undefined) return createStore();
  const saved = raw as { prompts?: Prompt[]; outputs?: Output[] };
  let state = createStore();
  for (const prompt of saved.prompts ?? []) {
    const result = logPrompt(state, prompt);
    if (!result.ok) {
      throw new Error(`Prompt snapshot rejected ${prompt.id}: ${result.error.message}`);
    }
    state = result.state;
  }
  for (const output of saved.outputs ?? []) {
    const result = logOutput(state, output);
    if (!result.ok) {
      throw new Error(`Output snapshot rejected ${output.id}: ${result.error.message}`);
    }
    state = result.state;
  }
  return state;
}
