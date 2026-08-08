import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Minimal .env loader. Node 20 has --env-file but we want `npm start` to work
 * without extra flags, and we want missing files to be a non-event.
 */
function loadEnvFile(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    // Real environment variables win over the file.
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFile(path.join(ROOT, '.env'));

const contact = process.env.CONTACT_EMAIL?.trim();

export const config = {
  port: Number(process.env.PORT) || 3000,
  tmdbKey: process.env.TMDB_API_KEY?.trim() || null,
  anthropicKey: process.env.ANTHROPIC_API_KEY?.trim() || null,
  // Keep in step with ANTHROPIC_MODEL in .env.example.
  anthropicModel: process.env.ANTHROPIC_MODEL?.trim() || 'claude-opus-5',
  anthropicBaseUrl: (process.env.ANTHROPIC_BASE_URL?.trim() || 'https://api.anthropic.com').replace(/\/$/, ''),
  cacheDir: path.join(ROOT, '.cache'),
  cacheTtlMs: (Number(process.env.CACHE_TTL_HOURS) || 168) * 3600 * 1000,
  // Wikimedia's user-agent policy asks for an identifying string with contact info.
  userAgent: `FilmHistoryContext/0.1 (https://github.com/jarmokiuru/film-history-context${contact ? `; ${contact}` : ''})`,
};

/** Which layers of the dossier are available given the configured keys. */
export function capabilities() {
  return {
    search: config.tmdbKey ? 'tmdb' : 'wikidata',
    posters: Boolean(config.tmdbKey),
    facts: true, // Wikidata and Wikipedia need no key
    synthesis: Boolean(config.anthropicKey),
  };
}
