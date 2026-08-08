import { config } from '../config.js';
import { request } from './http.js';
import { cached } from './cache.js';

const BASE = 'https://api.themoviedb.org/3';
export const IMAGE_BASE = 'https://image.tmdb.org/t/p';

function url(pathname, params = {}) {
  const u = new URL(BASE + pathname);
  u.searchParams.set('api_key', config.tmdbKey);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

export function isEnabled() {
  return Boolean(config.tmdbKey);
}

/** Candidate films for a typed title, newest-and-most-known first. */
export async function search(query) {
  if (!isEnabled()) return [];

  const data = await cached('tmdb-search', query.toLowerCase(), () =>
    request(url('/search/movie', { query, include_adult: 'false' }))
  );

  return (data.results || [])
    .slice(0, 12)
    .map((r) => ({
      tmdbId: r.id,
      title: r.title,
      originalTitle: r.original_title,
      year: r.release_date ? Number(r.release_date.slice(0, 4)) : null,
      overview: r.overview || null,
      posterPath: r.poster_path ? `${IMAGE_BASE}/w200${r.poster_path}` : null,
      popularity: r.popularity ?? 0,
    }));
}

/**
 * Everything TMDB knows in one call. `append_to_response` keeps this to a single
 * round trip instead of four.
 */
export async function details(tmdbId) {
  if (!isEnabled()) return null;

  const data = await cached('tmdb-details', String(tmdbId), () =>
    request(url(`/movie/${tmdbId}`, { append_to_response: 'credits,keywords,external_ids,release_dates' }))
  );

  const crewByJob = (job) =>
    (data.credits?.crew || [])
      .filter((c) => c.job === job)
      .map((c) => c.name);

  return {
    tmdbId: data.id,
    imdbId: data.external_ids?.imdb_id || data.imdb_id || null,
    title: data.title,
    originalTitle: data.original_title,
    year: data.release_date ? Number(data.release_date.slice(0, 4)) : null,
    releaseDate: data.release_date || null,
    runtime: data.runtime || null,
    tagline: data.tagline || null,
    overview: data.overview || null,
    genres: (data.genres || []).map((g) => g.name),
    countries: (data.production_countries || []).map((c) => c.name),
    languages: (data.spoken_languages || []).map((l) => l.english_name || l.name),
    companies: (data.production_companies || []).map((c) => c.name),
    posterPath: data.poster_path ? `${IMAGE_BASE}/w500${data.poster_path}` : null,
    backdropPath: data.backdrop_path ? `${IMAGE_BASE}/w1280${data.backdrop_path}` : null,
    directors: crewByJob('Director'),
    writers: [...new Set([...crewByJob('Screenplay'), ...crewByJob('Writer'), ...crewByJob('Story')])],
    cinematographers: crewByJob('Director of Photography'),
    editors: crewByJob('Editor'),
    composers: [...new Set([...crewByJob('Original Music Composer'), ...crewByJob('Music')])],
    productionDesigners: crewByJob('Production Design'),
    cast: (data.credits?.cast || []).slice(0, 12).map((c) => ({ name: c.name, character: c.character })),
    keywords: (data.keywords?.keywords || []).map((k) => k.name),
    imdbUrl: (data.external_ids?.imdb_id || data.imdb_id)
      ? `https://www.imdb.com/title/${data.external_ids?.imdb_id || data.imdb_id}/`
      : null,
  };
}

/** TMDB's own "similar" and "recommended" lists — an algorithmic, not historical, neighbourhood. */
export async function neighbours(tmdbId) {
  if (!isEnabled()) return { similar: [], recommended: [] };

  const shape = (results) =>
    (results || []).slice(0, 8).map((r) => ({
      tmdbId: r.id,
      title: r.title,
      year: r.release_date ? Number(r.release_date.slice(0, 4)) : null,
      posterPath: r.poster_path ? `${IMAGE_BASE}/w200${r.poster_path}` : null,
    }));

  const [similar, recommended] = await Promise.all([
    cached('tmdb-similar', String(tmdbId), () => request(url(`/movie/${tmdbId}/similar`))).catch(() => ({})),
    cached('tmdb-recommended', String(tmdbId), () => request(url(`/movie/${tmdbId}/recommendations`))).catch(() => ({})),
  ]);

  return { similar: shape(similar.results), recommended: shape(recommended.results) };
}

/** Resolve a free-text title to a single best candidate, for the CLI-ish direct path. */
export async function findBest(query, year = null) {
  const results = await search(query);
  if (!results.length) return null;
  if (year) {
    const exact = results.find((r) => r.year === Number(year));
    if (exact) return exact;
  }
  return results[0];
}
