import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';
import { cached } from './cache.js';

export function isEnabled() {
  return Boolean(config.anthropicKey);
}

let client = null;
function getClient() {
  client ||= new Anthropic({ apiKey: config.anthropicKey, baseURL: config.anthropicBaseUrl });
  return client;
}

/**
 * How sure are we? The whole app is worthless if a plausible-sounding invented
 * lineage reads the same as a documented one, so every claimed connection has to
 * declare which of these it is.
 */
const CONFIDENCE = {
  type: 'string',
  enum: ['documented', 'widely-argued', 'interpretive'],
  description:
    'documented = the filmmakers or primary sources state it outright; ' +
    'widely-argued = standard critical consensus but not a stated influence; ' +
    'interpretive = a defensible reading, offered as one.',
};

const filmLink = (extra) => ({
  type: 'object',
  properties: {
    title: { type: 'string' },
    year: { type: 'integer' },
    director: { type: 'string' },
    note: { type: 'string', description: 'One or two sentences on what actually connects the two films.' },
    confidence: CONFIDENCE,
    ...extra,
  },
  required: ['title', 'year', 'director', 'note', 'confidence', ...Object.keys(extra)],
  additionalProperties: false,
});

export const DOSSIER_SCHEMA = {
  type: 'object',
  properties: {
    positioning: {
      type: 'string',
      description: 'Two or three sentences placing the film in the history of cinema. No plot summary.',
    },
    movements: {
      type: 'array',
      description: 'Movements, national cinemas or tendencies this film belongs to, reacts against, or anticipates.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          relationship: {
            type: 'string',
            enum: ['belongs-to', 'reacts-against', 'anticipates', 'transitional'],
          },
          note: { type: 'string' },
          confidence: CONFIDENCE,
        },
        required: ['name', 'relationship', 'note', 'confidence'],
        additionalProperties: false,
      },
    },
    ancestors: {
      type: 'array',
      description: 'Earlier films that fed into this one — acknowledged influences, formal precedents, films it argues with.',
      items: filmLink({
        relation: {
          type: 'string',
          enum: ['acknowledged-influence', 'formal-precedent', 'genre-antecedent', 'counter-model'],
        },
      }),
    },
    descendants: {
      type: 'array',
      description: 'Later films visibly shaped by this one.',
      items: filmLink({
        relation: {
          type: 'string',
          enum: ['acknowledged-debt', 'formal-inheritance', 'genre-descendant', 'direct-homage'],
        },
      }),
    },
    contemporaries: {
      type: 'array',
      description: 'Films from roughly the same years working on the same problem, whether or not they knew of each other.',
      items: filmLink({}),
    },
    techniques: {
      type: 'array',
      description: 'What this film did formally — and whether it invented, refined, or popularised it.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          note: { type: 'string' },
          status: { type: 'string', enum: ['innovation', 'refinement', 'popularisation', 'signature'] },
          confidence: CONFIDENCE,
        },
        required: ['name', 'note', 'status', 'confidence'],
        additionalProperties: false,
      },
    },
    trivia: {
      type: 'array',
      description:
        'Production and reception facts that change how you watch the film. Prefer the supplied source material; ' +
        'say so in `significance` when a fact is well known but not in the sources given.',
      items: {
        type: 'object',
        properties: {
          fact: { type: 'string' },
          significance: { type: 'string', description: 'Why it matters to how the film turned out.' },
          confidence: CONFIDENCE,
        },
        required: ['fact', 'significance', 'confidence'],
        additionalProperties: false,
      },
    },
    further_watching: {
      type: 'array',
      description: 'A viewing path outward, ordered so each film opens the next.',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          year: { type: 'integer' },
          director: { type: 'string' },
          why: { type: 'string' },
        },
        required: ['title', 'year', 'director', 'why'],
        additionalProperties: false,
      },
    },
    essay: {
      type: 'string',
      description:
        'Three to five paragraphs of plain prose on where this film sits in cinema history and why it still matters. ' +
        'Markdown paragraphs separated by blank lines. No headings, no bullet lists.',
    },
  },
  required: [
    'positioning', 'movements', 'ancestors', 'descendants',
    'contemporaries', 'techniques', 'trivia', 'further_watching', 'essay',
  ],
  additionalProperties: false,
};

const SYSTEM = `You are a film historian writing the contextual dossier for a single film.

Your reader already knows the plot. What they want is the film's place in a lineage: what it
came out of, what it changed, and which filmmakers it connects to across the decades.

Ground every claim in the supplied source material where you can. Where you draw on knowledge
beyond it, that is welcome — you are expected to know film history — but mark it honestly with
the confidence field. A stated influence and a critic's reading are different kinds of claim
and must not be presented as the same thing.

Never invent a film, a director, or a year. If you are unsure a connection is real, leave it out.
An empty array is a better answer than a plausible fabrication. Prefer the specific over the
general: "the long take through the Zone borrows Antonioni's habit of holding on landscape after
the actors leave it" earns its place; "it was influenced by European art cinema" does not.

Write for someone who loves films, not for a database. Keep prose concrete and readable.`;

export function buildPrompt(evidence) {
  const { tmdb, wikidata, wikipedia, collaborators, descendants } = evidence;

  const lines = [];
  const push = (label, value) => {
    if (value && value.length) lines.push(`${label}: ${value}`);
  };

  lines.push('## The film');
  push('Title', tmdb?.title || wikidata?.label);
  push('Original title', tmdb?.originalTitle);
  push('Year', String(tmdb?.year || wikidata?.year || ''));
  push('Director', (tmdb?.directors || wikidata?.director?.map((d) => d.label) || []).join(', '));
  push('Writers', (tmdb?.writers || []).join(', '));
  push('Cinematography', (tmdb?.cinematographers || wikidata?.cinematographer?.map((d) => d.label) || []).join(', '));
  push('Music', (tmdb?.composers || wikidata?.composer?.map((d) => d.label) || []).join(', '));
  push('Editing', (tmdb?.editors || []).join(', '));
  push('Country', (tmdb?.countries || wikidata?.country?.map((d) => d.label) || []).join(', '));
  push('Production', (tmdb?.companies || wikidata?.productionCompany?.map((d) => d.label) || []).join(', '));
  push('Genres', (tmdb?.genres || []).join(', '));
  push('Wikidata genres', wikidata?.genre?.map((g) => g.label).join(', '));
  push('Filed under movement', wikidata?.movement?.map((m) => m.label).join(', '));
  push('Adapted from', wikidata?.basedOn?.map((b) => b.label).join(', '));
  push('Awards', wikidata?.award?.map((a) => a.label).join(', '));
  push('TMDB keywords', (tmdb?.keywords || []).join(', '));
  push('Synopsis', tmdb?.overview);

  if (collaborators?.length) {
    lines.push(
      '',
      '## Shared credits from Wikidata',
      '(People credited on this film, and the other films they are credited on. Treat these as',
      'factual and do not contradict them — but note a composer may appear because existing music',
      'was licensed rather than written for the film, so do not call that a collaboration.)'
    );
    for (const person of collaborators) {
      const films = person.films.map((f) => `${f.title}${f.year ? ` (${f.year})` : ''}`).join(', ');
      lines.push(`- ${person.name} (${person.roles.join(', ')}) — also: ${films}`);
    }
  }

  if (descendants?.length) {
    lines.push(
      '',
      '## Works Wikidata records as descending from this film',
      ...descendants.map((d) => `- ${d.title}${d.year ? ` (${d.year})` : ''} [${d.relation}]`)
    );
  }

  if (wikipedia?.summary?.extract) {
    lines.push('', '## Wikipedia summary', wikipedia.summary.extract);
  }

  for (const section of wikipedia?.sections || []) {
    lines.push('', `## Wikipedia — ${section.heading}`, section.text);
  }

  return lines.join('\n');
}

/**
 * The API call, with failures translated into something a person can act on.
 * A rejected key and an unavailable model both surface as opaque HTTP errors
 * otherwise, and those are the two most likely problems on a first run.
 */
async function requestSynthesis(evidence) {
  try {
    return await getClient().beta.messages.create({
      model: config.anthropicModel,
      max_tokens: 16000,
      system: SYSTEM,
      // Effort is the main cost/latency lever here. Medium keeps a dossier
      // responsive; raise it if the connections feel shallow.
      output_config: {
        effort: 'medium',
        format: { type: 'json_schema', schema: DOSSIER_SCHEMA },
      },
      // Safety classifiers can decline a request outright; letting the API retry
      // on its recommended fallback means a stray refusal doesn't blank the page.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [
        {
          role: 'user',
          content:
            'Write the historical and artistic context dossier for this film, using the source material below.\n\n' +
            buildPrompt(evidence),
        },
      ],
    });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      throw new Error('ANTHROPIC_API_KEY was rejected. Check the key in your .env file.');
    }
    if (error instanceof Anthropic.NotFoundError) {
      throw new Error(
        `Your account cannot reach the model "${config.anthropicModel}". Set ANTHROPIC_MODEL in .env to one you do have.`
      );
    }
    if (error instanceof Anthropic.PermissionDeniedError) {
      throw new Error(
        `Access denied for "${config.anthropicModel}" — the key is valid but lacks permission for this model.`
      );
    }
    if (error instanceof Anthropic.RateLimitError) {
      throw new Error('Rate limited by the Anthropic API. Wait a moment and reload.');
    }
    throw error;
  }
}

/**
 * Turns the gathered facts into the interpretive layer. Cached by film so a
 * second visitor to the same dossier costs nothing.
 */
export async function synthesise(evidence, { cacheKey }) {
  if (!isEnabled()) return null;

  return cached('claude-dossier', `${config.anthropicModel}|${cacheKey}`, async () => {
    const response = await requestSynthesis(evidence);

    if (response.stop_reason === 'refusal') {
      const error = new Error(
        `The model declined to write this dossier${
          response.stop_details?.category ? ` (${response.stop_details.category})` : ''
        }.`
      );
      error.code = 'SYNTHESIS_REFUSED';
      throw error;
    }

    const text = response.content.find((block) => block.type === 'text')?.text;
    if (!text) throw new Error('Synthesis returned no text content.');

    return {
      ...JSON.parse(text),
      _model: response.model,
    };
  });
}
