import type { DynamicRange } from '../shared/types';
import { hasExplicitSdr } from './metadata';

export interface RangeCacheEntry {
  range: DynamicRange;
  fn?: string;
  verified?: boolean;
}

const STORAGE_KEY = 'tf_range_map_v8';
const MAX_CACHE_ENTRIES = 800;

const memoryCache = new Map<string, RangeCacheEntry>();
let initialized = false;
let saveTimer: any = null;

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [k, val] of Object.entries(parsed)) {
          if (val && typeof val === 'object' && (val as any).r) {
            memoryCache.set(k, {
              range: (val as any).r as DynamicRange,
              fn: (val as any).fn || undefined,
              verified: Boolean((val as any).v)
            });
          }
        }
      }
    }
  } catch {}
}

function scheduleFlush(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      // Keep only the most recent MAX_CACHE_ENTRIES entries
      if (memoryCache.size > MAX_CACHE_ENTRIES) {
        const excess = memoryCache.size - MAX_CACHE_ENTRIES;
        let removed = 0;
        for (const k of memoryCache.keys()) {
          memoryCache.delete(k);
          if (++removed >= excess) break;
        }
      }
      const obj: Record<string, { r: DynamicRange; fn?: string; v?: 1 }> = {};
      for (const [k, entry] of memoryCache.entries()) {
        obj[k] = {
          r: entry.range,
          ...(entry.fn ? { fn: entry.fn } : {}),
          ...(entry.verified ? { v: 1 } : {})
        };
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
    } catch {}
  }, 400);
}

/**
 * Retrieves cached dynamic range & filename in 0ms from memory,
 * transparently migrating any legacy per-item v8 keys if present.
 */
export function getCachedRange(id: string): RangeCacheEntry | null {
  ensureInitialized();
  const inMem = memoryCache.get(id);
  if (inMem) return inMem;

  // Legacy fallback for previously saved individual localStorage keys
  try {
    const cachedRange = localStorage.getItem(`tf_range_v8_${id}`);
    const cachedFn = localStorage.getItem(`tf_fn_v8_${id}`) || undefined;
    const isVerified = localStorage.getItem(`tf_verified_v8_${id}`) === '1';
    if (cachedRange && cachedRange !== 'unknown') {
      const entry: RangeCacheEntry = {
        range: cachedRange as DynamicRange,
        fn: cachedFn,
        verified: isVerified || Boolean(cachedFn && hasExplicitSdr(cachedFn))
      };
      memoryCache.set(id, entry);
      scheduleFlush();
      return entry;
    }
  } catch {}

  return null;
}

/**
 * Stores dynamic range & release filename immediately in memory and batches disk persistence.
 */
export function setCachedRange(
  id: string,
  range: DynamicRange,
  fn?: string,
  verified?: boolean
): void {
  ensureInitialized();
  const prev = memoryCache.get(id);
  const nextFn = fn || prev?.fn;
  const nextVerified = Boolean(verified || prev?.verified);
  if (
    prev &&
    prev.range === range &&
    prev.fn === nextFn &&
    Boolean(prev.verified) === nextVerified
  ) {
    return;
  }
  memoryCache.set(id, {
    range,
    ...(nextFn ? { fn: nextFn } : {}),
    ...(nextVerified ? { verified: true } : {})
  });
  scheduleFlush();
}
