import { request } from './http.js';
import { cached } from './cache.js';

const SPARQL = 'https://query.wikidata.org/sparql';
const API = 'https://www.wikidata.org/w/api.php';

async function query(sparql) {
  const url = `${SPARQL}?format=json&query=${encodeURIComponent(sparql)}`;
  const data = await request(url, { accept: 'application/sparql-results+json', timeoutMs: 30000 });
  return data.results.bindings;
}

const val = (binding, key) => binding[key]?.value ?? null;
const qidOf = (uri) => (uri ? uri.split('/').pop() : null);

/** Wikidata stores several release dates per film; we want the earliest. */
function earliestYear(dates) {
  const years = dates.map((d) => Number(String(d).slice(0, 4))).filter((y) => y > 1870 && y < 2200);
  return years.length ? Math.min(...years) : null;
}

/** Find the Wikidata item for a film, preferring the exact IMDb-ID match. */
export async function resolveFilm({ imdbId, title, year }) {
  if (imdbId) {
    const rows = await cached('wd-resolve-imdb', imdbId, () =>
      query(`SELECT ?film WHERE { ?film wdt:P345 "${imdbId}" . } LIMIT 1`)
    );
    if (rows.length) return qidOf(val(rows[0], 'film'));
  }

  if (!title) return null;

  // Fallback: entity search, then keep only things that are actually films.
  const search = await cached('wd-search', `${title}|${year || ''}`, () =>
    request(
      `${API}?action=wbsearchentities&format=json&language=en&limit=15&type=item&search=${encodeURIComponent(title)}&origin=*`
    )
  );

  const candidates = (search.search || []).map((s) => s.id);
  if (!candidates.length) return null;

  const values = candidates.map((id) => `wd:${id}`).join(' ');
  const rows = await cached('wd-filter-films', candidates.join(','), () =>
    query(`
      SELECT ?film (MIN(?date) AS ?first) WHERE {
        VALUES ?film { ${values} }
        ?film wdt:P31/wdt:P279* wd:Q11424 .
        OPTIONAL { ?film wdt:P577 ?date }
      } GROUP BY ?film
    `)
  );

  if (!rows.length) return null;

  if (year) {
    const match = rows.find((r) => Number(String(val(r, 'first')).slice(0, 4)) === Number(year));
    if (match) return qidOf(val(match, 'film'));
  }

  // Preserve the search API's relevance ordering among the surviving films.
  const filmQids = new Set(rows.map((r) => qidOf(val(r, 'film'))));
  return candidates.find((id) => filmQids.has(id)) || null;
}

/**
 * The factual spine: who made it, where, when, what it was adapted from, what it
 * won, and which artistic movement (if any) Wikidata files it under.
 */
export async function facts(qid) {
  const rows = await cached('wd-facts', qid, () =>
    query(`
      SELECT ?rel ?value ?valueLabel ?year WHERE {
        VALUES (?prop ?rel) {
          (wdt:P57  "director")
          (wdt:P58  "screenwriter")
          (wdt:P344 "cinematographer")
          (wdt:P86  "composer")
          (wdt:P1040 "editor")
          (wdt:P162 "producer")
          (wdt:P272 "productionCompany")
          (wdt:P495 "country")
          (wdt:P364 "language")
          (wdt:P136 "genre")
          (wdt:P135 "movement")
          (wdt:P144 "basedOn")
          (wdt:P941 "inspiredBy")
          (wdt:P166 "award")
          (wdt:P462 "color")
          (wdt:P2061 "aspectRatio")
          (wdt:P915 "filmingLocation")
        }
        wd:${qid} ?prop ?value .
        OPTIONAL { ?value wdt:P577 ?d . BIND(YEAR(?d) AS ?year) }
        SERVICE wikibase:label { bd:serviceParam wikibase:language "en,fr,de,es,it,ru,ja" }
      } LIMIT 200
    `)
  );

  const out = {};
  for (const row of rows) {
    const rel = val(row, 'rel');
    const label = val(row, 'valueLabel');
    const id = qidOf(val(row, 'value'));
    if (!label || label === id) continue; // unlabelled item — no use to a reader
    out[rel] ||= [];
    if (!out[rel].some((e) => e.qid === id)) out[rel].push({ qid: id, label });
  }

  // The item's own label and release dates. The label is the clean title —
  // Wikipedia's article title carries disambiguators like "(1979 film)".
  const selfRows = await cached('wd-self', qid, () =>
    query(`
      SELECT ?label ?date WHERE {
        OPTIONAL { wd:${qid} wdt:P577 ?date }
        wd:${qid} rdfs:label ?label . FILTER(LANG(?label) = "en")
      } LIMIT 20
    `)
  );

  return {
    qid,
    label: val(selfRows[0] || {}, 'label'),
    year: earliestYear(selfRows.map((r) => val(r, 'date')).filter(Boolean)),
    wikidataUrl: `https://www.wikidata.org/wiki/${qid}`,
    ...out,
  };
}

/**
 * The connective tissue the app exists for: for each key creative, every *other*
 * film they worked on in the same role. These are hard, checkable links between
 * filmmakers across decades — the DoP who shot both X and Y, the composer whose
 * career spans two movements.
 */
export async function collaboratorNetwork(qid, { perPerson = 8 } = {}) {
  const rows = await cached('wd-collaborators', qid, () =>
    query(`
      SELECT ?role ?person ?personLabel ?death ?other ?otherLabel ?sitelinks (MIN(?date) AS ?first) WHERE {
        VALUES (?prop ?role) {
          (wdt:P57  "director")
          (wdt:P344 "cinematographer")
          (wdt:P86  "composer")
          (wdt:P58  "screenwriter")
          (wdt:P1040 "editor")
        }
        wd:${qid} ?prop ?person .
        ?other ?prop ?person .
        ?other wdt:P31/wdt:P279* wd:Q11424 .
        FILTER(?other != wd:${qid})
        OPTIONAL { ?other wdt:P577 ?date }
        # Date of death, used to drop people who cannot have worked on this film.
        OPTIONAL { ?person wdt:P570 ?death }
        # Number of Wikipedia language editions covering the film — the cheapest
        # decent proxy for notability, so a career is represented by the work
        # people actually know rather than by whatever came first alphabetically.
        ?other wikibase:sitelinks ?sitelinks .
        SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
      }
      GROUP BY ?role ?person ?personLabel ?death ?other ?otherLabel ?sitelinks
      ORDER BY DESC(?sitelinks)
      LIMIT 600
    `)
  );

  /** @type {Map<string, {role: string, qid: string, name: string, films: any[]}>} */
  const people = new Map();

  for (const row of rows) {
    const role = val(row, 'role');
    const personQid = qidOf(val(row, 'person'));
    const personName = val(row, 'personLabel');
    const filmQid = qidOf(val(row, 'other'));
    const filmTitle = val(row, 'otherLabel');
    if (!personName || personName === personQid) continue;
    if (!filmTitle || filmTitle === filmQid) continue;

    const key = `${role}:${personQid}`;
    if (!people.has(key)) {
      const death = val(row, 'death');
      people.set(key, {
        role,
        qid: personQid,
        name: personName,
        deathYear: death ? Number(String(death).slice(0, 4)) : null,
        films: [],
      });
    }

    const entry = people.get(key);
    // Wikidata often holds one item per release/version; collapse by title.
    if (entry.films.some((f) => f.title === filmTitle)) continue;
    entry.films.push({
      qid: filmQid,
      title: filmTitle,
      year: val(row, 'first') ? Number(String(val(row, 'first')).slice(0, 4)) : null,
      sitelinks: Number(val(row, 'sitelinks')) || 0,
    });
  }

  // Someone who both wrote and directed is one person, not two rows. Merge by
  // identity and keep every role they held.
  const merged = new Map();
  for (const person of people.values()) {
    const existing = merged.get(person.qid);
    if (!existing) {
      merged.set(person.qid, { ...person, roles: [person.role] });
      continue;
    }
    existing.deathYear ??= person.deathYear;
    if (!existing.roles.includes(person.role)) existing.roles.push(person.role);
    for (const film of person.films) {
      if (!existing.films.some((f) => f.title === film.title)) existing.films.push(film);
    }
  }

  return [...merged.values()]
    .map(({ role, ...person }) => ({
      ...person,
      // Pick the best-known works, then show them as a chronology.
      films: person.films
        .sort((a, b) => b.sitelinks - a.sitelinks)
        .slice(0, perPerson)
        .sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999)),
    }))
    .filter((person) => person.films.length > 0)
    .sort((a, b) => b.films.length - a.films.length);
}

/**
 * Wikidata's `composer` property does not distinguish "wrote the score for this
 * film" from "wrote music the film later licensed". That is how Richard Strauss,
 * dead since 1949, ends up credited on a 1968 film alongside its actual crew.
 *
 * Death date is the one unambiguous test available: a person who died before the
 * film existed did not work on it. It is a floor, not a solution — a living
 * composer whose concert work gets licensed still slips through, which is why the
 * UI describes this section as a shared credit rather than a collaboration.
 */
export function excludePosthumousCredits(people, filmYear) {
  if (!filmYear) return people;
  return people.filter((person) => !person.deathYear || person.deathYear >= filmYear);
}

/**
 * Anything Wikidata explicitly records as descending from this film: remakes,
 * sequels, derivative works, films that name it as an inspiration. Sparse in
 * practice, but when it fires it is authoritative rather than inferred.
 */
export async function descendants(qid) {
  const rows = await cached('wd-descendants', qid, () =>
    query(`
      SELECT ?rel ?work ?workLabel (MIN(?date) AS ?first) WHERE {
        VALUES (?prop ?rel) {
          (wdt:P941 "inspiredBy")
          (wdt:P144 "basedOn")
          (wdt:P4969 "derivativeWork")
          (wdt:P155 "sequelTo")
        }
        ?work ?prop wd:${qid} .
        OPTIONAL { ?work wdt:P577 ?date }
        SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
      }
      GROUP BY ?rel ?work ?workLabel
      LIMIT 60
    `)
  );

  const seen = new Set();
  return rows
    .map((row) => ({
      relation: val(row, 'rel'),
      qid: qidOf(val(row, 'work')),
      title: val(row, 'workLabel'),
      year: val(row, 'first') ? Number(String(val(row, 'first')).slice(0, 4)) : null,
    }))
    .filter((entry) => {
      if (!entry.title || entry.title === entry.qid) return false;
      if (seen.has(entry.title)) return false;
      seen.add(entry.title);
      return true;
    });
}

/** English Wikipedia article title for a Wikidata item, used to fetch prose. */
export async function wikipediaTitle(qid) {
  const data = await cached('wd-sitelink', qid, () =>
    request(`${API}?action=wbgetentities&format=json&props=sitelinks&ids=${qid}&sitefilter=enwiki&origin=*`)
  );
  return data.entities?.[qid]?.sitelinks?.enwiki?.title || null;
}
