// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
/**
 * Attestia integration for the prompt store.
 *
 * Wraps pure store functions with cryptographic event logging.
 * Each log operation is mirrored as an append-only Attestia event.
 */

import { randomUUID } from "node:crypto";
import {
  formatCognateStreamId,
  type CognateStreamSuffix,
  type Prompt,
  type Output,
} from "@cognate/types";
import type {
  AppendOptions,
  DomainEvent,
  EventStore,
  ExpectedVersion,
} from "@mcptoolshop/attestia/event-store";
import type { PromptStoreState, StoreResult, StoreError } from "./store.js";
import { logPrompt, logOutput } from "./store.js";

function cognateEvent(
  type: string,
  actor: string,
  timestamp: string,
  correlationId: string,
  payload: Record<string, unknown>,
): DomainEvent {
  return {
    type,
    metadata: {
      eventId: randomUUID(),
      timestamp,
      actor,
      correlationId,
      source: "cognate",
    },
    payload,
  };
}

export interface AttestLogConfig {
  readonly eventStore: Pick<EventStore, "append"> &
    Partial<Pick<EventStore, "streamVersion">>;
  readonly tenantId: string;
  readonly actorId?: string;
  readonly streamPrefix?: string;
  /**
   * Optional optimistic concurrency expectation forwarded to Attestia's `append()`.
   * When omitted and `eventStore.streamVersion` is implemented, the current stream
   * version is captured before append and enforced automatically.
   */
  readonly expectedVersion?: ExpectedVersion;
}

function makeStreamId(config: AttestLogConfig, suffix: CognateStreamSuffix): string {
  return formatCognateStreamId(config.tenantId, suffix, config.streamPrefix);
}

function toStoreError(code: string, message: string, hint: string): StoreError {
  return { code, message, hint };
}

function isConcurrencyConflict(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "CONCURRENCY_CONFLICT"
  );
}

async function resolveAppendOptions(
  config: AttestLogConfig,
  streamId: string,
): Promise<AppendOptions | undefined> {
  if (config.expectedVersion !== undefined) {
    return { expectedVersion: config.expectedVersion };
  }
  if (typeof config.eventStore.streamVersion === "function") {
    const currentVersion = await config.eventStore.streamVersion(streamId);
    return { expectedVersion: currentVersion === 0 ? "no_stream" : currentVersion };
  }
  return undefined;
}

async function appendEvent(
  config: AttestLogConfig,
  streamId: string,
  event: DomainEvent,
  what: "prompt" | "output",
): Promise<StoreError | null> {
  const options = await resolveAppendOptions(config, streamId);
  try {
    if (options !== undefined) {
      await config.eventStore.append(streamId, [event], options);
    } else {
      await config.eventStore.append(streamId, [event]);
    }
    return null;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (isConcurrencyConflict(err)) {
      return toStoreError(
        "attestia.concurrency-conflict",
        `Attestia stream concurrency conflict: ${detail}`,
        `Reload the latest ${what} store state and retry with the updated stream version.`,
      );
    }
    return toStoreError(
      "attestia.append-failed",
      `Attestia append failed: ${detail}`,
      `The ${what} was not logged. The event store rejected the append.`,
    );
  }
}

/**
 * Log a prompt and append the Attestia event.
 *
 * The next store is computed first. It is returned only after the append
 * succeeds. A failed append leaves the caller on the store they passed in.
 */
export async function attestLogPrompt(
  state: PromptStoreState,
  config: AttestLogConfig,
  prompt: Prompt
): Promise<StoreResult<void>> {
  const result = logPrompt(state, prompt);
  if (!result.ok) return result;

  const actorId = config.actorId ?? prompt.agentId ?? prompt.tenantId;
  const appendErr = await appendEvent(
    config,
    makeStreamId(config, "prompts"),
    cognateEvent(
      "cognate.prompt.logged",
      actorId,
      prompt.submittedAt,
      prompt.id,
      {
        promptId: prompt.id,
        tenantId: prompt.tenantId,
        ...(config.actorId ?? prompt.agentId ? { actorId } : {}),
        modelVersionId: prompt.modelVersionId,
        plaintextHash: prompt.plaintextHash,
        submittedAt: prompt.submittedAt,
      },
    ),
    "prompt",
  );
  if (appendErr !== null) {
    return { ok: false, error: appendErr, state };
  }

  return result;
}

/**
 * Log an output to the store AND append a cryptographic event to Attestia.
 */
export async function attestLogOutput(
  state: PromptStoreState,
  config: AttestLogConfig,
  output: Output
): Promise<StoreResult<void>> {
  const result = logOutput(state, output);
  if (!result.ok) return result;

  const parentPrompt = state.prompts.get(output.promptId);
  const actorId = config.actorId ?? parentPrompt?.agentId ?? output.tenantId;
  const appendErr = await appendEvent(
    config,
    makeStreamId(config, "outputs"),
    cognateEvent(
      "cognate.output.logged",
      actorId,
      output.generatedAt,
      output.id,
      {
        outputId: output.id,
        tenantId: output.tenantId,
        ...(config.actorId ?? parentPrompt?.agentId ? { actorId } : {}),
        promptId: output.promptId,
        modelVersionId: output.modelVersionId,
        plaintextHash: output.plaintextHash,
        generatedAt: output.generatedAt,
      },
    ),
    "output",
  );
  if (appendErr !== null) {
    return { ok: false, error: appendErr, state };
  }

  return result;
}
