import { config } from '../config.js';

export class HttpError extends Error {
  constructor(status, url, body) {
    super(`HTTP ${status} from ${url}`);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
    this.body = body;
  }
}

const RETRYABLE = new Set([429, 500, 502, 503, 504]);

/**
 * fetch with a timeout, an identifying User-Agent, and backoff on the status
 * codes that are actually worth retrying. Wikidata's SPARQL endpoint throttles
 * aggressively, so this is not optional.
 */
export async function request(url, { method = 'GET', headers = {}, body, timeoutMs = 20000, retries = 3, accept = 'application/json' } = {}) {
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) {
      const backoffMs = 500 * 2 ** (attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        method,
        headers: { 'User-Agent': config.userAgent, Accept: accept, ...headers },
        body,
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        const error = new HttpError(response.status, url, text.slice(0, 500));
        if (RETRYABLE.has(response.status) && attempt < retries) {
          lastError = error;
          continue;
        }
        throw error;
      }

      return accept.includes('json') ? response.json() : response.text();
    } catch (error) {
      // Timeouts and transport errors are worth another go; 4xx are not.
      if (error instanceof HttpError) throw error;
      lastError = error;
      if (attempt === retries) break;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError;
}

/**
 * Runs a set of independent lookups and never lets one failure sink the others.
 * Returns { key: value } for the ones that worked plus a list of what broke —
 * a partial dossier is far more useful than an error page.
 */
export async function gatherSettled(tasks) {
  const entries = Object.entries(tasks);
  const results = await Promise.allSettled(entries.map(([, fn]) => fn()));
  const data = {};
  const failures = [];

  results.forEach((result, i) => {
    const key = entries[i][0];
    if (result.status === 'fulfilled') {
      data[key] = result.value;
    } else {
      data[key] = null;
      failures.push({ source: key, error: String(result.reason?.message || result.reason) });
    }
  });

  return { data, failures };
}
