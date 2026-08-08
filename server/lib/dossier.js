import * as tmdb from './tmdb.js';
import * as wikidata from './wikidata.js';
import * as wikipedia from './wikipedia.js';
import * as claude from './claude.js';
import { gatherSettled } from './http.js';
import { capabilities } from '../config.js';

/**
 * Search across whichever catalogue is configured. TMDB gives much better title
 * matching and posters; Wikidata is the keyless fallback so the app is usable
 * before anyone signs up for anything.
 */
export async function search(query) {
  if (tmdb.isEnabled()) return tmdb.search(query);

  const qid = await wikidata.resolveFilm({ title: query });
  if (!qid) return [];

  const facts = await wikidata.facts(qid);
  return [
    {
      qid,
      title: facts.label || query,
      year: facts.year,
      director: facts.director?.map((d) => d.label).join(', ') || null,
      posterPath: null,
    },
  ];
}

/**
 * Assembles the full dossier: hard facts from TMDB and Wikidata, prose from
 * Wikipedia, the influence lineage from Claude. Any one source can fail without
 * taking the page down — a partial dossier still teaches you something.
 */
export async function build({ tmdbId, qid, title, year }) {
  const failures = [];

  // 1. Identify the film well enough to look it up everywhere else.
  const tmdbDetails = tmdbId ? await tmdb.details(tmdbId).catch((error) => {
    failures.push({ source: 'tmdb', error: error.message });
    return null;
  }) : null;

  const resolvedQid =
    qid ||
    (await wikidata
      .resolveFilm({
        imdbId: tmdbDetails?.imdbId,
        title: tmdbDetails?.title || title,
        year: tmdbDetails?.year || year,
      })
      .catch((error) => {
        failures.push({ source: 'wikidata-resolve', error: error.message });
        return null;
      }));

  // 2. Fan out. These are independent, so one slow endpoint doesn't serialise
  //    behind another and one failure doesn't sink the rest.
  const { data, failures: gatherFailures } = await gatherSettled({
    facts: () => (resolvedQid ? wikidata.facts(resolvedQid) : null),
    collaborators: () => (resolvedQid ? wikidata.collaboratorNetwork(resolvedQid) : []),
    descendants: () => (resolvedQid ? wikidata.descendants(resolvedQid) : []),
    neighbours: () => (tmdbId ? tmdb.neighbours(tmdbId) : { similar: [], recommended: [] }),
    wikipediaTitle: () => (resolvedQid ? wikidata.wikipediaTitle(resolvedQid) : null),
  });
  failures.push(...gatherFailures);

  // 3. Wikipedia prose needs the article title from step 2.
  let wikipediaData = null;
  if (data.wikipediaTitle) {
    const { data: wp, failures: wpFailures } = await gatherSettled({
      summary: () => wikipedia.summary(data.wikipediaTitle),
      sections: () => wikipedia.contextSections(data.wikipediaTitle),
    });
    failures.push(...wpFailures);
    wikipediaData = {
      title: data.wikipediaTitle,
      summary: wp.summary,
      sections: wp.sections || [],
      trivia: wikipedia.mineTrivia(wp.sections || []),
    };
  }

  // Needs the film's year, so it runs after the parallel batch rather than inside it.
  const collaborators = wikidata.excludePosthumousCredits(
    data.collaborators || [],
    tmdbDetails?.year || data.facts?.year
  );

  const evidence = {
    tmdb: tmdbDetails,
    wikidata: data.facts,
    wikipedia: wikipediaData,
    collaborators,
    descendants: data.descendants || [],
  };

  // 4. The interpretive layer, over everything gathered above.
  const cacheKey = `${tmdbDetails?.imdbId || resolvedQid || `${title}-${year}`}`;
  let synthesis = null;
  if (claude.isEnabled()) {
    synthesis = await claude.synthesise(evidence, { cacheKey }).catch((error) => {
      failures.push({ source: 'claude', error: error.message });
      return null;
    });
  }

  const identity = {
    // Wikipedia titles carry disambiguators ("Stalker (1979 film)"), so the
    // Wikidata label is the better fallback when TMDB is not configured.
    title: tmdbDetails?.title || data.facts?.label || wikipediaData?.summary?.title || title || 'Unknown',
    originalTitle: tmdbDetails?.originalTitle || null,
    year: tmdbDetails?.year || data.facts?.year || year || null,
    directors:
      tmdbDetails?.directors?.length
        ? tmdbDetails.directors
        : (data.facts?.director || []).map((d) => d.label),
    runtime: tmdbDetails?.runtime || null,
    tagline: tmdbDetails?.tagline || null,
    overview: tmdbDetails?.overview || wikipediaData?.summary?.extract || null,
    poster: tmdbDetails?.posterPath || wikipediaData?.summary?.thumbnail || null,
    backdrop: tmdbDetails?.backdropPath || null,
    countries: tmdbDetails?.countries || (data.facts?.country || []).map((c) => c.label),
    genres: tmdbDetails?.genres || (data.facts?.genre || []).map((g) => g.label),
    links: {
      imdb: tmdbDetails?.imdbUrl || null,
      wikipedia: wikipediaData?.summary?.url || null,
      wikidata: data.facts?.wikidataUrl || null,
      tmdb: tmdbId ? `https://www.themoviedb.org/movie/${tmdbId}` : null,
    },
  };

  return {
    identity,
    credits: {
      writers: tmdbDetails?.writers || (data.facts?.screenwriter || []).map((w) => w.label),
      cinematographers:
        tmdbDetails?.cinematographers || (data.facts?.cinematographer || []).map((c) => c.label),
      composers: tmdbDetails?.composers || (data.facts?.composer || []).map((c) => c.label),
      editors: tmdbDetails?.editors || [],
      productionDesigners: tmdbDetails?.productionDesigners || [],
      cast: tmdbDetails?.cast || [],
      companies: tmdbDetails?.companies || (data.facts?.productionCompany || []).map((c) => c.label),
    },
    facts: {
      basedOn: (data.facts?.basedOn || []).map((b) => b.label),
      inspiredBy: (data.facts?.inspiredBy || []).map((b) => b.label),
      movements: (data.facts?.movement || []).map((m) => m.label),
      awards: (data.facts?.award || []).map((a) => a.label),
      filmingLocations: (data.facts?.filmingLocation || []).map((l) => l.label),
      keywords: tmdbDetails?.keywords || [],
    },
    // The hard-data half of the app: real, checkable links between filmmakers.
    collaborators: evidence.collaborators,
    recordedDescendants: evidence.descendants,
    neighbours: data.neighbours || { similar: [], recommended: [] },
    sourcedTrivia: wikipediaData?.trivia || [],
    // The interpretive half.
    synthesis,
    meta: {
      capabilities: capabilities(),
      failures,
      qid: resolvedQid,
      tmdbId: tmdbId || null,
    },
  };
}
