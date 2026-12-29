// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
/**
 * Persistent (structural-sharing) 32-way Hash Array Mapped Trie (HAMT) and
 * O(1)-append persistent list index map implementing `ReadonlyMap`.
 *
 * Eliminates O(N) full-map and index-array cloning on append-heavy workloads
 * while preserving strict snapshot immutability across arbitrary forks.
 */

const MASK = 0x1f;
const BITS = 5;

export type StringHashFn = (key: string) => number;

/** 32-bit FNV-1a hash for string keys. */
export function fnv1a32(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function popcount32(x: number): number {
  let v = x - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

type LeafNode<K extends string, V> = {
  readonly kind: "leaf";
  readonly hash: number;
  readonly key: K;
  readonly value: V;
};

type CollisionNode<K extends string, V> = {
  readonly kind: "collision";
  readonly hash: number;
  readonly entries: readonly (readonly [K, V])[];
};

type BranchNode<K extends string, V> = {
  readonly kind: "branch";
  readonly bitmap: number;
  readonly children: readonly HamtNode<K, V>[];
};

type HamtNode<K extends string, V> =
  | LeafNode<K, V>
  | CollisionNode<K, V>
  | BranchNode<K, V>;

function bitIndex(bitmap: number, bit: number): number {
  return popcount32(bitmap & ((bit >>> 0) - 1));
}

function hamtGet<K extends string, V>(
  node: HamtNode<K, V> | null,
  hash: number,
  key: K,
): { readonly found: true; readonly value: V } | { readonly found: false } {
  let cur = node;
  let shift = 0;
  while (cur !== null) {
    if (cur.kind === "leaf") {
      return cur.key === key ? { found: true, value: cur.value } : { found: false };
    }
    if (cur.kind === "collision") {
      for (const [k, v] of cur.entries) {
        if (k === key) return { found: true, value: v };
      }
      return { found: false };
    }
    const bit = 1 << ((hash >>> shift) & MASK);
    if ((cur.bitmap & bit) === 0) return { found: false };
    cur = cur.children[bitIndex(cur.bitmap, bit)]!;
    shift += BITS;
  }
  return { found: false };
}

function mergeNodes<K extends string, V>(
  a: LeafNode<K, V> | CollisionNode<K, V>,
  b: LeafNode<K, V>,
  shift: number,
): HamtNode<K, V> {
  const fragA = (a.hash >>> shift) & MASK;
  const fragB = (b.hash >>> shift) & MASK;
  if (fragA === fragB) {
    return {
      kind: "branch",
      bitmap: 1 << fragA,
      children: [mergeNodes(a, b, shift + BITS)],
    };
  }
  const bitA = 1 << fragA;
  const bitB = 1 << fragB;
  return {
    kind: "branch",
    bitmap: bitA | bitB,
    children: fragA < fragB ? [a, b] : [b, a],
  };
}

function hamtSet<K extends string, V>(
  node: HamtNode<K, V> | null,
  hash: number,
  shift: number,
  key: K,
  value: V,
): { readonly node: HamtNode<K, V>; readonly added: boolean } {
  if (node === null) {
    return { node: { kind: "leaf", hash, key, value }, added: true };
  }
  if (node.kind === "leaf") {
    if (node.key === key) {
      return { node: { kind: "leaf", hash, key, value }, added: false };
    }
    if (node.hash === hash) {
      return {
        node: { kind: "collision", hash, entries: [[node.key, node.value], [key, value]] },
        added: true,
      };
    }
    return { node: mergeNodes(node, { kind: "leaf", hash, key, value }, shift), added: true };
  }
  if (node.kind === "collision") {
    if (node.hash === hash) {
      const idx = node.entries.findIndex(([k]) => k === key);
      if (idx >= 0) {
        const next = node.entries.slice();
        next[idx] = [key, value];
        return { node: { kind: "collision", hash, entries: next }, added: false };
      }
      return {
        node: { kind: "collision", hash, entries: [...node.entries, [key, value]] },
        added: true,
      };
    }
    return { node: mergeNodes(node, { kind: "leaf", hash, key, value }, shift), added: true };
  }

  const bit = 1 << ((hash >>> shift) & MASK);
  const idx = bitIndex(node.bitmap, bit);
  if ((node.bitmap & bit) === 0) {
    const nextChildren = node.children.slice();
    nextChildren.splice(idx, 0, { kind: "leaf", hash, key, value });
    return {
      node: { kind: "branch", bitmap: node.bitmap | bit, children: nextChildren },
      added: true,
    };
  }
  const updated = hamtSet(node.children[idx]!, hash, shift + BITS, key, value);
  const nextChildren = node.children.slice();
  nextChildren[idx] = updated.node;
  return {
    node: { kind: "branch", bitmap: node.bitmap, children: nextChildren },
    added: updated.added,
  };
}

function* iterateNode<K extends string, V>(
  node: HamtNode<K, V> | null,
): IterableIterator<[K, V]> {
  if (node === null) return;
  if (node.kind === "leaf") {
    yield [node.key, node.value];
    return;
  }
  if (node.kind === "collision") {
    for (const [k, v] of node.entries) {
      yield [k, v];
    }
    return;
  }
  for (const child of node.children) {
    yield* iterateNode(child);
  }
}

/**
 * Immutable structural-sharing map backed by a 32-way HAMT.
 * Lookup and `with()` updates run in O(log32 N) time and space.
 */
export class PersistentMap<K extends string, V> implements ReadonlyMap<K, V> {
  private readonly root: HamtNode<K, V> | null;
  readonly size: number;
  private readonly hashFn: StringHashFn;

  constructor(
    root: HamtNode<K, V> | null = null,
    size = 0,
    hashFn: StringHashFn = fnv1a32,
  ) {
    this.root = root;
    this.size = size;
    this.hashFn = hashFn;
  }

  static from<K extends string, V>(
    source: ReadonlyMap<K, V>,
    hashFn: StringHashFn = fnv1a32,
  ): PersistentMap<K, V> {
    if (source instanceof PersistentMap && source.hashFn === hashFn) {
      return source;
    }
    let map = new PersistentMap<K, V>(null, 0, hashFn);
    for (const [k, v] of source.entries()) {
      map = map.with(k, v);
    }
    return map;
  }

  with(key: K, value: V): PersistentMap<K, V> {
    const hash = this.hashFn(key) >>> 0;
    const { node, added } = hamtSet(this.root, hash, 0, key, value);
    return new PersistentMap(node, added ? this.size + 1 : this.size, this.hashFn);
  }

  get(key: K): V | undefined {
    const result = hamtGet(this.root, this.hashFn(key) >>> 0, key);
    return result.found ? result.value : undefined;
  }

  has(key: K): boolean {
    return hamtGet(this.root, this.hashFn(key) >>> 0, key).found;
  }

  entries(): MapIterator<[K, V]> {
    return iterateNode(this.root) as MapIterator<[K, V]>;
  }

  *keys(): MapIterator<K> {
    for (const [k] of iterateNode(this.root)) {
      yield k;
    }
  }

  *values(): MapIterator<V> {
    for (const [, v] of iterateNode(this.root)) {
      yield v;
    }
  }

  forEach(callbackfn: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown): void {
    for (const [k, v] of iterateNode(this.root)) {
      callbackfn.call(thisArg, v, k, this);
    }
  }

  [Symbol.iterator](): MapIterator<[K, V]> {
    return this.entries();
  }
}

interface ListNode<T> {
  readonly prev: ListNode<T> | null;
  readonly value: T;
  readonly length: number;
  cached?: readonly T[];
}

function appendList<T>(prev: ListNode<T> | null, value: T): ListNode<T> {
  return { prev, value, length: prev ? prev.length + 1 : 1 };
}

function materializeList<T>(head: ListNode<T>): readonly T[] {
  if (head.cached !== undefined) {
    return head.cached;
  }
  const out = new Array<T>(head.length);
  let cur: ListNode<T> | null = head;
  for (let i = head.length - 1; i >= 0 && cur !== null; i--) {
    out[i] = cur.value;
    cur = cur.prev;
  }
  head.cached = Object.freeze(out);
  return head.cached;
}

/**
 * Immutable index map from key to ordered list of values.
 * Appending an item to a key's list allocates one O(1) list node and updates
 * the underlying persistent HAMT in O(log32 N), avoiding O(N) array cloning.
 */
export class PersistentIndexMap<K extends string, V> implements ReadonlyMap<K, readonly V[]> {
  private readonly inner: PersistentMap<K, ListNode<V>>;

  constructor(inner: PersistentMap<K, ListNode<V>> = new PersistentMap()) {
    this.inner = inner;
  }

  static from<K extends string, V>(
    source: ReadonlyMap<K, readonly V[]>,
  ): PersistentIndexMap<K, V> {
    if (source instanceof PersistentIndexMap) {
      return source;
    }
    let map = new PersistentIndexMap<K, V>();
    for (const [k, list] of source.entries()) {
      for (const item of list) {
        map = map.append(k, item);
      }
    }
    return map;
  }

  get size(): number {
    return this.inner.size;
  }

  append(key: K, value: V): PersistentIndexMap<K, V> {
    const prev = this.inner.get(key) ?? null;
    return new PersistentIndexMap(this.inner.with(key, appendList(prev, value)));
  }

  get(key: K): readonly V[] | undefined {
    const head = this.inner.get(key);
    return head ? materializeList(head) : undefined;
  }

  has(key: K): boolean {
    return this.inner.has(key);
  }

  *entries(): MapIterator<[K, readonly V[]]> {
    for (const [k, head] of this.inner.entries()) {
      yield [k, materializeList(head)];
    }
  }

  keys(): MapIterator<K> {
    return this.inner.keys();
  }

  *values(): MapIterator<readonly V[]> {
    for (const head of this.inner.values()) {
      yield materializeList(head);
    }
  }

  forEach(
    callbackfn: (value: readonly V[], key: K, map: ReadonlyMap<K, readonly V[]>) => void,
    thisArg?: unknown,
  ): void {
    for (const [k, list] of this.entries()) {
      callbackfn.call(thisArg, list, k, this);
    }
  }

  [Symbol.iterator](): MapIterator<[K, readonly V[]]> {
    return this.entries();
  }
}
