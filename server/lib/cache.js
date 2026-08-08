import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';

function cachePath(namespace, key) {
  const hash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
  return path.join(config.cacheDir, namespace, `${hash}.json`);
}

/**
 * Read-through disk cache. Matters for two reasons: Wikidata asks callers not to
 * hammer the SPARQL endpoint, and every Claude synthesis costs real money — a
 * film's historical context does not change between page loads.
 */
export async function cached(namespace, key, producer, { ttlMs = config.cacheTtlMs } = {}) {
  const file = cachePath(namespace, key);

  try {
    const raw = await fs.readFile(file, 'utf8');
    const entry = JSON.parse(raw);
    if (Date.now() - entry.storedAt < ttlMs) return entry.value;
  } catch {
    // Cache miss, unreadable, or corrupt — fall through and regenerate.
  }

  const value = await producer();

  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ key, storedAt: Date.now(), value }));
  } catch {
    // A cache that cannot write is a slow cache, not a broken app.
  }

  return value;
}

export async function clearCache() {
  await fs.rm(config.cacheDir, { recursive: true, force: true });
}
