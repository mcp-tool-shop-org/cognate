// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import type { ActorId, HashId, Output, Prompt, TenantId, Timestamp } from '@cognate/types';
import {
  createStore,
  logPrompt,
  logOutput,
  getPrompt,
  getOutput,
  getOutputsForPrompt,
  getSessionPrompts,
  getModelVersionPrompts,
  getPromptsByAgent,
  getPromptsInRange,
} from '../src/store.js';
import { PersistentIndexMap, PersistentMap } from '../src/persistent-map.js';

const now = '2026-09-28T12:00:00.000Z' as Timestamp;

const basePrompt: Prompt = {
  id: 'prompt-1' as HashId,
  tenantId: 'tenant-1' as TenantId,
  sessionId: 'session-1',
  modelVersionId: 'model-v1' as HashId,
  policyVersion: 1,
  agentId: 'agent-1' as ActorId,
  plaintextHash: 'abcd1234' as HashId,
  ciphertext: '{"c":"test","i":"test","a":"test"}',
  metadata: {
    tokensIn: 10,
    systemPromptHash: null,
    temperature: 0.7,
    topP: null,
    tags: ['test'],
  },
  submittedAt: now,
};

const baseOutput: Output = {
  id: 'output-1' as HashId,
  tenantId: 'tenant-1' as TenantId,
  promptId: 'prompt-1' as HashId,
  modelVersionId: 'model-v1' as HashId,
  plaintextHash: 'efgh5678' as HashId,
  ciphertext: '{"c":"test","i":"test","a":"test"}',
  metadata: {
    tokensOut: 20,
    latencyMs: 500,
    finishReason: 'stop',
    confidence: 0.95,
  },
  generatedAt: now,
};

describe('prompt-store', () => {
  it('creates an empty store', () => {
    const state = createStore();
    expect(state.prompts.size).toBe(0);
    expect(state.outputs.size).toBe(0);
  });

  it('logs a prompt', () => {
    const state = createStore();
    const result = logPrompt(state, basePrompt);
    expect(result.ok).toBe(true);
    expect(result.state.prompts.size).toBe(1);
    expect(getPrompt(result.state, 'prompt-1' as HashId)).toEqual(basePrompt);
  });

  it('fails to log duplicate prompt', () => {
    let state = createStore();
    state = logPrompt(state, basePrompt).state;
    const result = logPrompt(state, basePrompt);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('store.duplicate-prompt');
  });

  it('logs an output', () => {
    let state = createStore();
    state = logPrompt(state, basePrompt).state;
    const result = logOutput(state, baseOutput);
    expect(result.ok).toBe(true);
    expect(result.state.outputs.size).toBe(1);
  });

  it('fails to log output without prompt', () => {
    const state = createStore();
    const result = logOutput(state, baseOutput);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('store.prompt-not-found');
  });

  it('fails to log duplicate output', () => {
    let state = createStore();
    state = logPrompt(state, basePrompt).state;
    state = logOutput(state, baseOutput).state;
    const result = logOutput(state, baseOutput);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('store.duplicate-output');
  });

  it('gets outputs for a prompt', () => {
    let state = createStore();
    state = logPrompt(state, basePrompt).state;
    state = logOutput(state, baseOutput).state;
    expect(getOutput(state, 'output-1' as HashId)).toEqual(baseOutput);
    expect(getOutput(state, 'missing-output' as HashId)).toBeUndefined();
    const outputs = getOutputsForPrompt(state, 'prompt-1' as HashId);
    expect(outputs).toHaveLength(1);
    expect(outputs[0].id).toBe('output-1');
  });

  it('gets session prompts', () => {
    let state = createStore();
    state = logPrompt(state, basePrompt).state;
    state = logPrompt(state, { ...basePrompt, id: 'prompt-1b' as HashId }).state;
    const prompts = getSessionPrompts(state, 'session-1');
    expect(prompts).toHaveLength(2);
    expect(prompts.map((p) => p.id)).toEqual(['prompt-1', 'prompt-1b']);
    expect(getSessionPrompts(state, 'missing-session')).toEqual([]);
  });

  it('gets model version prompts', () => {
    let state = createStore();
    state = logPrompt(state, basePrompt).state;
    state = logPrompt(state, { ...basePrompt, id: 'prompt-1b' as HashId }).state;
    const prompts = getModelVersionPrompts(state, 'model-v1' as HashId);
    expect(prompts).toHaveLength(2);
    expect(prompts.map((p) => p.id)).toEqual(['prompt-1', 'prompt-1b']);
    expect(getModelVersionPrompts(state, 'missing-model' as HashId)).toEqual([]);
  });

  it('gets prompts by agent', () => {
    let state = createStore();
    state = logPrompt(state, basePrompt).state;
    state = logPrompt(state, { ...basePrompt, id: 'prompt-2' as HashId, agentId: null }).state;
    const agentPrompts = getPromptsByAgent(state, 'agent-1' as ActorId);
    expect(agentPrompts).toHaveLength(1);
    expect(agentPrompts[0].id).toBe('prompt-1');
  });

  it('gets prompts in time range', () => {
    let state = createStore();
    state = logPrompt(state, basePrompt).state;
    state = logPrompt(state, { ...basePrompt, id: 'prompt-2' as HashId, submittedAt: '2026-09-27T10:00:00.000Z' as Timestamp }).state;
    const inRange = getPromptsInRange(state, '2026-09-28T00:00:00.000Z' as Timestamp, '2026-09-28T23:59:59.000Z' as Timestamp);
    expect(inRange).toHaveLength(1);
    expect(inRange[0].id).toBe('prompt-1');
  });

  it('preserves strict snapshot immutability across forked states and plain-Map interop', () => {
    const s0 = createStore();
    const s1 = logPrompt(s0, basePrompt).state;
    const branchA = logPrompt(s1, { ...basePrompt, id: 'prompt-a' as HashId }).state;
    const branchB = logPrompt(s1, { ...basePrompt, id: 'prompt-b' as HashId }).state;

    expect(s0.prompts.size).toBe(0);
    expect(s1.prompts.size).toBe(1);
    expect(branchA.prompts.size).toBe(2);
    expect(branchB.prompts.size).toBe(2);

    expect(s1.sessionPrompts.get('session-1')).toEqual(['prompt-1']);
    expect(branchA.sessionPrompts.get('session-1')).toEqual(['prompt-1', 'prompt-a']);
    expect(branchB.sessionPrompts.get('session-1')).toEqual(['prompt-1', 'prompt-b']);
    expect(branchA.prompts.has('prompt-b' as HashId)).toBe(false);
    expect(branchB.prompts.has('prompt-a' as HashId)).toBe(false);

    // Calling logPrompt on a plain Map-backed state upgrades seamlessly
    const plainState = {
      prompts: new Map<HashId, Prompt>([[basePrompt.id, basePrompt]]),
      outputs: new Map<HashId, Output>(),
      sessionPrompts: new Map<string, readonly HashId[]>([['session-1', [basePrompt.id]]]),
      modelVersionPrompts: new Map<HashId, readonly HashId[]>([['model-v1' as HashId, [basePrompt.id]]]),
    };
    const nextFromPlain = logPrompt(plainState, { ...basePrompt, id: 'prompt-plain-2' as HashId });
    expect(nextFromPlain.ok).toBe(true);
    expect(nextFromPlain.state.prompts.size).toBe(2);
    expect(nextFromPlain.state.sessionPrompts.get('session-1')).toEqual(['prompt-1', 'prompt-plain-2']);
    expect(plainState.prompts.size).toBe(1);
  });

  it('scales cleanly to thousands of sequential prompt and output inserts on the same session and model version', () => {
    let state = createStore();
    const count = 3_000;
    for (let i = 0; i < count; i++) {
      const pid = `p-${i}` as HashId;
      const pRes = logPrompt(state, {
        ...basePrompt,
        id: pid,
        sessionId: i % 2 === 0 ? 'hot-session' : `sess-${i % 64}`,
        modelVersionId: 'hot-model' as HashId,
      });
      expect(pRes.ok).toBe(true);
      state = pRes.state;
      const oRes = logOutput(state, {
        ...baseOutput,
        id: `o-${i}` as HashId,
        promptId: pid,
        modelVersionId: 'hot-model' as HashId,
      });
      expect(oRes.ok).toBe(true);
      state = oRes.state;
    }

    expect(state.prompts.size).toBe(count);
    expect(state.outputs.size).toBe(count);
    expect(getPrompt(state, 'p-0' as HashId)?.id).toBe('p-0');
    expect(getPrompt(state, `p-${count - 1}` as HashId)?.id).toBe(`p-${count - 1}`);
    expect(getOutput(state, `o-${count - 1}` as HashId)?.id).toBe(`o-${count - 1}`);

    const modelPrompts = getModelVersionPrompts(state, 'hot-model' as HashId);
    expect(modelPrompts).toHaveLength(count);
    expect(modelPrompts[0]?.id).toBe('p-0');
    expect(modelPrompts[count - 1]?.id).toBe(`p-${count - 1}`);
    // Cached materialization returns exact same list on repeated reads
    expect(state.modelVersionPrompts.get('hot-model' as HashId)).toBe(
      state.modelVersionPrompts.get('hot-model' as HashId),
    );
    expect(getSessionPrompts(state, 'hot-session')).toHaveLength(count / 2);
  });
});

describe('PersistentMap & PersistentIndexMap internals', () => {
  it('supports full ReadonlyMap interface, updates, hash collisions, high-bit shifts, and multi-level merges', () => {
    // Custom hash function that triggers:
    // - exact hash collision (k1, k2, k3 share hash 0x8000001f -> fragment 31 on level 0!)
    // - shared prefix across multiple levels (k4 shares low 10 bits with k1..k3, differs at shift 10)
    // - reversed branch ordering (fragB < fragA vs fragA < fragB)
    const hashes: Record<string, number> = {
      k1: 0x0000001f,
      k2: 0x0000001f,
      k3: 0x0000001f,
      k4: 0x0000041f, // shares bottom 10 bits (0x1f, 0x00), differs at shift 10
      k5: 0x00000001, // lower fragment than 0x1f
      k6: 0x8000001f, // bit 31 set
    };
    const customHash = (k: string) => hashes[k] ?? 0;

    let m = new PersistentMap<string, number>(null, 0, customHash);
    expect(m.size).toBe(0);
    expect(m.get('k1')).toBeUndefined();
    expect(m.has('k1')).toBe(false);
    expect([...m]).toEqual([]);

    // Insert single leaf, update same leaf key, then force collision node
    m = m.with('k1', 1);
    expect(m.size).toBe(1);
    expect(m.get('k1')).toBe(1);
    expect(m.get('k2')).toBeUndefined();

    m = m.with('k1', 10);
    expect(m.size).toBe(1);
    expect(m.get('k1')).toBe(10);

    // Collide k2 and k3 into the same hash bucket as k1
    m = m.with('k2', 20).with('k3', 30);
    expect(m.size).toBe(3);
    expect(m.get('k1')).toBe(10);
    expect(m.get('k2')).toBe(20);
    expect(m.get('k3')).toBe(30);
    expect(m.get('missing-same-hash' as string)).toBeUndefined();
    // Update existing key inside collision node
    m = m.with('k2', 22);
    expect(m.size).toBe(3);
    expect(m.get('k2')).toBe(22);

    // Insert key with different hash into collision node (triggers collision -> branch merge)
    m = m.with('k4', 40).with('k5', 50).with('k6', 60);
    expect(m.size).toBe(6);
    expect(m.has('k4')).toBe(true);
    expect(m.has('k5')).toBe(true);
    expect(m.has('k6')).toBe(true);
    expect(m.get('k4')).toBe(40);
    expect(m.get('k5')).toBe(50);
    expect(m.get('k6')).toBe(60);

    // Verify all ReadonlyMap iterators & forEach
    const keys = [...m.keys()].sort();
    expect(keys).toEqual(['k1', 'k2', 'k3', 'k4', 'k5', 'k6']);
    const vals = [...m.values()].sort((a, b) => a - b);
    expect(vals).toEqual([10, 22, 30, 40, 50, 60]);
    expect([...m]).toHaveLength(6);

    const seen = new Map<string, number>();
    m.forEach((v, k) => seen.set(k, v));
    expect(seen.get('k2')).toBe(22);
    expect(seen.size).toBe(6);

    // PersistentMap.from returns same instance when hashFn matches
    expect(PersistentMap.from(m, customHash)).toBe(m);
  });

  it('exposes full ReadonlyMap interface on PersistentIndexMap', () => {
    const idx = new PersistentIndexMap<string, string>()
      .append('s1', 'a')
      .append('s1', 'b')
      .append('s2', 'c');

    expect(idx.size).toBe(2);
    expect(idx.has('s1')).toBe(true);
    expect(idx.has('s3')).toBe(false);
    expect(idx.get('s1')).toEqual(['a', 'b']);
    expect(idx.get('s3')).toBeUndefined();
    expect([...idx.keys()].sort()).toEqual(['s1', 's2']);
    expect([...idx.values()]).toHaveLength(2);
    expect([...idx]).toHaveLength(2);

    const collected: Array<[string, readonly string[]]> = [];
    idx.forEach((v, k) => collected.push([k, v]));
    expect(collected).toHaveLength(2);

    expect(PersistentIndexMap.from(idx)).toBe(idx);
  });
});
