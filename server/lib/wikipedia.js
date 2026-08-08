import { request } from './http.js';
import { cached } from './cache.js';

const REST = 'https://en.wikipedia.org/api/rest_v1';
const ACTION = 'https://en.wikipedia.org/w/api.php';

/** Sections whose prose actually carries historical context, in priority order. */
const SECTIONS_OF_INTEREST = [
  'production', 'development', 'writing', 'filming', 'cinematography', 'style',
  'themes', 'themes and interpretation', 'analysis', 'influences', 'influence',
  'legacy', 'reception', 'critical reception', 'release', 'music', 'soundtrack',
  'background', 'pre-production', 'post-production', 'casting', 'accolades',
];

export async function summary(title) {
  const data = await cached('wp-summary', title, () =>
    request(`${REST}/page/summary/${encodeURIComponent(title)}`)
  );
  return {
    title: data.title,
    extract: data.extract || null,
    url: data.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    thumbnail: data.thumbnail?.source || null,
  };
}

function stripWikitext(text) {
  return text
    .replace(/\{\{[^{}]*\}\}/g, ' ')          // templates
    .replace(/<ref[^>]*\/>/g, '')             // self-closing refs
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/g, '') // refs with bodies
    .replace(/<[^>]+>/g, '')                  // stray html
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2') // piped links
    .replace(/\[\[([^\]]+)\]\]/g, '$1')       // plain links
    .replace(/'''?/g, '')                     // bold/italic
    .replace(/^[*#:;]+\s*/gm, '')             // list markers
    .replace(/^=+\s*.*?\s*=+\s*$/gm, '')      // sub-headings within the section
    .replace(/&nbsp;/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Pull the prose sections that describe how the film was made and what it did to
 * the culture afterwards. This is the grounding material the synthesis layer
 * reasons over — without it, an LLM is working from memory alone.
 */
export async function contextSections(title, { maxChars = 24000 } = {}) {
  const index = await cached('wp-sections', title, () =>
    request(`${ACTION}?action=parse&format=json&prop=sections&page=${encodeURIComponent(title)}&origin=*`)
  ).catch(() => null);

  const sections = index?.parse?.sections || [];
  const wanted = sections.filter((s) => SECTIONS_OF_INTEREST.includes(s.line.trim().toLowerCase()));

  if (!wanted.length) return [];

  const fetched = await Promise.allSettled(
    wanted.slice(0, 10).map(async (section) => {
      const data = await cached('wp-section', `${title}#${section.index}`, () =>
        request(
          `${ACTION}?action=parse&format=json&prop=wikitext&page=${encodeURIComponent(title)}&section=${section.index}&origin=*`
        )
      );
      const wikitext = data?.parse?.wikitext?.['*'] || '';
      return { heading: section.line, text: stripWikitext(wikitext.replace(/^=+.*?=+\s*/, '')) };
    })
  );

  const out = [];
  let budget = maxChars;
  for (const result of fetched) {
    if (result.status !== 'fulfilled') continue;
    const { heading, text } = result.value;
    if (!text || text.length < 80) continue;
    const slice = text.slice(0, Math.max(0, budget));
    if (!slice) break;
    out.push({ heading, text: slice });
    budget -= slice.length;
    if (budget <= 0) break;
  }

  return out;
}

/**
 * Wikipedia has no trivia API, so we mine the prose for sentences carrying the
 * markers of a production anecdote. Crude, but it surfaces genuinely good
 * material and every line is traceable back to the article.
 */
const TRIVIA_MARKERS = /\b(originally|initially|reportedly|famously|first film to|only film|inspired by|based on a|improvis|refused|insisted|shot on|filmed over|took \d+|budget of|banned|censor|walked out|reshot|rewrote|cameo|uncredited|real[- ]life|actually|never|nearly|almost didn't|was cut|deleted scene)\b/i;

export function mineTrivia(sections, { limit = 14 } = {}) {
  const found = [];

  for (const section of sections) {
    const sentences = section.text
      .replace(/\n+/g, ' ')
      .split(/(?<=[.!?])\s+(?=[A-Z"“])/);

    for (const sentence of sentences) {
      const clean = sentence.trim();
      if (clean.length < 60 || clean.length > 400) continue;
      if (!TRIVIA_MARKERS.test(clean)) continue;
      if (found.some((f) => f.text === clean)) continue;
      found.push({ text: clean, section: section.heading });
      if (found.length >= limit) return found;
    }
  }

  return found;
}
