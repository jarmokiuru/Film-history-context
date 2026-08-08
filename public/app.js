const $ = (id) => document.getElementById(id);

const els = {
  form: $('search-form'),
  input: $('search-input'),
  button: $('search-form').querySelector('button'),
  results: $('results'),
  resultsList: $('results-list'),
  status: $('status'),
  dossier: $('dossier'),
  intro: $('intro'),
  capabilities: $('capabilities'),
};

/** Escapes text before it goes anywhere near innerHTML. */
const esc = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const show = (el, visible = true) => { el.hidden = !visible; };

function setStatus(message, { error = false, busy = false } = {}) {
  if (!message) return show(els.status, false);
  els.status.className = `status${error ? ' error' : ''}`;
  els.status.innerHTML = `${busy ? '<span class="spinner"></span>' : ''}${esc(message)}`;
  show(els.status);
}

function confidenceTag(level) {
  if (!level) return '';
  const label = { documented: 'documented', 'widely-argued': 'widely argued', interpretive: 'a reading' }[level] || level;
  return `<span class="conf conf-${esc(level)}" title="How firmly established this claim is">${esc(label)}</span>`;
}

// ---------------------------------------------------------------- search

async function runSearch(query) {
  show(els.intro, false);
  show(els.dossier, false);
  show(els.results, false);
  setStatus(`Looking for “${query}”…`, { busy: true });
  els.button.disabled = true;

  try {
    const response = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Search failed.');

    if (!data.results.length) {
      setStatus(`No film found for “${query}”. Try the original-language title, or add the year.`, { error: true });
      return;
    }

    // A single confident hit doesn't need a disambiguation step.
    if (data.results.length === 1) return loadDossier(data.results[0]);

    setStatus(null);
    renderCandidates(data.results);
  } catch (error) {
    setStatus(error.message, { error: true });
  } finally {
    els.button.disabled = false;
  }
}

function renderCandidates(results) {
  els.resultsList.innerHTML = results
    .map(
      (film, index) => `
      <li>
        <button class="result" data-index="${index}">
          ${
            film.posterPath
              ? `<img src="${esc(film.posterPath)}" alt="" loading="lazy" />`
              : '<span class="result-no-poster"></span>'
          }
          <span>
            <span class="result-title">${esc(film.title)}</span>
            <span class="result-year">${film.year ? ` (${film.year})` : ''}</span>
            ${film.director ? `<p class="result-overview">${esc(film.director)}</p>` : ''}
            ${film.overview ? `<p class="result-overview">${esc(film.overview)}</p>` : ''}
          </span>
        </button>
      </li>`
    )
    .join('');

  els.resultsList.querySelectorAll('.result').forEach((button) => {
    button.addEventListener('click', () => loadDossier(results[Number(button.dataset.index)]));
  });

  show(els.results);
}

// ---------------------------------------------------------------- dossier

async function loadDossier(film) {
  show(els.results, false);
  show(els.intro, false);
  show(els.dossier, false);
  setStatus(`Tracing ${film.title}${film.year ? ` (${film.year})` : ''} through film history — the synthesis pass can take a minute…`, { busy: true });

  const params = new URLSearchParams();
  if (film.tmdbId) params.set('tmdbId', film.tmdbId);
  if (film.qid) params.set('qid', film.qid);
  if (film.title) params.set('title', film.title);
  if (film.year) params.set('year', film.year);

  try {
    const response = await fetch(`/api/dossier?${params}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not build the dossier.');

    setStatus(null);
    renderDossier(data);
    els.dossier.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    setStatus(error.message, { error: true });
  }
}

function filmNode(entry) {
  return `
    <li class="node">
      <div>
        <span class="node-title">${esc(entry.title)} <span class="year">${entry.year || ''}</span></span>
        ${confidenceTag(entry.confidence)}
      </div>
      ${entry.director ? `<div class="node-director">${esc(entry.director)}</div>` : ''}
      <p class="node-note">${esc(entry.note)}</p>
    </li>`;
}

function section(heading, body) {
  if (!body) return '';
  return `<section><h2 class="section-heading">${esc(heading)}</h2>${body}</section>`;
}

function renderDossier(data) {
  const { identity, credits, facts, collaborators, sourcedTrivia, synthesis, meta } = data;
  const html = [];

  // --- header -------------------------------------------------------------
  const movementChips = [
    ...new Set([...(facts.movements || []), ...(synthesis?.movements || []).map((m) => m.name)]),
  ].map((name) => `<li class="chip movement">${esc(name)}</li>`);

  const genreChips = (identity.genres || []).map((g) => `<li class="chip">${esc(g)}</li>`);
  const countryChips = (identity.countries || []).map((c) => `<li class="chip">${esc(c)}</li>`);

  const links = Object.entries(identity.links)
    .filter(([, url]) => url)
    .map(([name, url]) => `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(name)}</a>`);

  html.push(`
    <div class="film-head${identity.poster ? '' : ' no-poster'}">
      ${identity.poster ? `<div><img src="${esc(identity.poster)}" alt="Poster for ${esc(identity.title)}" /></div>` : ''}
      <div>
        <h1 class="film-title">${esc(identity.title)} <span class="year">${identity.year || ''}</span></h1>
        ${
          identity.originalTitle && identity.originalTitle !== identity.title
            ? `<p class="film-original">${esc(identity.originalTitle)}</p>`
            : ''
        }
        ${identity.directors?.length ? `<p class="film-byline">Directed by ${esc(identity.directors.join(', '))}${
          credits.cinematographers?.length ? ` · Shot by ${esc(credits.cinematographers.join(', '))}` : ''
        }${credits.composers?.length ? ` · Music by ${esc(credits.composers.join(', '))}` : ''}</p>` : ''}
        ${synthesis?.positioning ? `<p class="film-positioning">${esc(synthesis.positioning)}</p>` : ''}
        <ul class="chips">${[...movementChips, ...genreChips, ...countryChips].join('')}</ul>
        ${links.length ? `<p class="outlinks">${links.join('')}</p>` : ''}
      </div>
    </div>`);

  // --- lineage ------------------------------------------------------------
  if (synthesis?.ancestors?.length || synthesis?.descendants?.length) {
    html.push(
      section(
        'The line it sits on',
        `<div class="lineage">
          <div>
            <p class="stream-label before">← What fed into it</p>
            <ul class="stream before">${
              synthesis.ancestors.length
                ? synthesis.ancestors.map(filmNode).join('')
                : '<li class="note-empty">No clear antecedents surfaced.</li>'
            }</ul>
          </div>
          <div>
            <p class="stream-label after">What came out of it →</p>
            <ul class="stream after">${
              synthesis.descendants.length
                ? synthesis.descendants.map(filmNode).join('')
                : '<li class="note-empty">No clear descendants surfaced.</li>'
            }</ul>
          </div>
        </div>`
      )
    );
  }

  // --- contemporaries -----------------------------------------------------
  if (synthesis?.contemporaries?.length) {
    html.push(
      section(
        'Working on the same problem',
        `<div class="cards">${synthesis.contemporaries
          .map(
            (film) => `
          <div class="card">
            <p class="card-title">${esc(film.title)} <span class="year">${film.year || ''}</span>${confidenceTag(film.confidence)}</p>
            <p>${esc(film.director)} — ${esc(film.note)}</p>
          </div>`
          )
          .join('')}</div>`
      )
    );
  }

  // --- movements ----------------------------------------------------------
  if (synthesis?.movements?.length) {
    html.push(
      section(
        'Movements and tendencies',
        `<div class="cards">${synthesis.movements
          .map(
            (m) => `
          <div class="card">
            <p class="card-title">${esc(m.name)}${confidenceTag(m.confidence)}</p>
            <p><em>${esc(m.relationship.replace(/-/g, ' '))}</em> — ${esc(m.note)}</p>
          </div>`
          )
          .join('')}</div>`
      )
    );
  }

  // --- collaborator network (hard data) -----------------------------------
  if (collaborators?.length) {
    html.push(
      section(
        'Careers that run through this film',
        `<p class="note-empty">From Wikidata: people credited on this film, and the other films they are
          credited on. Usually that means they worked on both — but for music it can also mean an
          existing composition was licensed, so a composer here did not necessarily write for the film.</p>
        <div>${collaborators
          .map(
            (person) => `
          <div class="collab">
            <div class="collab-who">
              <span class="collab-name">${esc(person.name)}</span>
              <span class="collab-role">${esc(person.roles.join(' · '))}</span>
            </div>
            <ul class="collab-films">${person.films
              .map(
                (f) => `<li class="collab-film">${esc(f.title)} <span class="year">${f.year || ''}</span></li>`
              )
              .join('')}</ul>
          </div>`
          )
          .join('')}</div>`
      )
    );
  }

  // --- techniques ---------------------------------------------------------
  if (synthesis?.techniques?.length) {
    html.push(
      section(
        'What it did with the camera',
        `<div class="cards">${synthesis.techniques
          .map(
            (t) => `
          <div class="card">
            <p class="card-title">${esc(t.name)}${confidenceTag(t.confidence)}</p>
            <p>${esc(t.note)}</p>
            <p class="card-source">${esc(t.status)}</p>
          </div>`
          )
          .join('')}</div>`
      )
    );
  }

  // --- trivia -------------------------------------------------------------
  const trivia = [
    ...(synthesis?.trivia || []).map((t) => ({ text: t.fact, why: t.significance, confidence: t.confidence })),
    ...(sourcedTrivia || []).map((t) => ({ text: t.text, source: t.section })),
  ];

  if (trivia.length) {
    html.push(
      section(
        'How it got made',
        `<div class="cards">${trivia
          .map(
            (item) => `
          <div class="card">
            <p>${esc(item.text)}${confidenceTag(item.confidence)}</p>
            ${item.why ? `<p class="card-source">${esc(item.why)}</p>` : ''}
            ${item.source ? `<p class="card-source">Wikipedia — ${esc(item.source)}</p>` : ''}
          </div>`
          )
          .join('')}</div>`
      )
    );
  }

  // --- essay --------------------------------------------------------------
  if (synthesis?.essay) {
    html.push(
      section(
        'In context',
        `<div class="essay">${synthesis.essay
          .split(/\n{2,}/)
          .filter(Boolean)
          .map((p) => `<p>${esc(p.trim())}</p>`)
          .join('')}</div>`
      )
    );
  }

  // --- further watching ---------------------------------------------------
  if (synthesis?.further_watching?.length) {
    html.push(
      section(
        'Where to go next',
        `<ol class="watch">${synthesis.further_watching
          .map(
            (film) => `
          <li>
            <span class="node-title">${esc(film.title)} <span class="year">${film.year || ''}</span></span>
            <span class="node-director"> — ${esc(film.director)}</span>
            <p class="watch-why">${esc(film.why)}</p>
          </li>`
          )
          .join('')}</ol>`
      )
    );
  }

  // --- what was missing ---------------------------------------------------
  // A key that is set but rejected is the likeliest problem when someone first
  // runs this, so show what actually broke rather than just naming the source.
  const synthesisFailure = meta.failures?.find((f) => f.source === 'claude');
  if (synthesisFailure) {
    html.push(`
      <div class="status error" style="max-width:none">
        <strong>The historical synthesis failed.</strong> The factual sections above are unaffected.
        <br />${esc(synthesisFailure.error)}
      </div>`);
  } else if (!synthesis && !meta.capabilities.synthesis) {
    html.push(
      '<p class="colophon">Historical synthesis is off — set ANTHROPIC_API_KEY to get the influence lineage and essay.</p>'
    );
  }

  const otherFailures = (meta.failures || []).filter((f) => f.source !== 'claude');
  if (otherFailures.length) {
    html.push(
      `<p class="colophon">${esc(
        `Some sources did not answer: ${otherFailures.map((f) => `${f.source} (${f.error})`).join('; ')}.`
      )}</p>`
    );
  }

  els.dossier.innerHTML = html.join('');

  // Posters come from third-party CDNs and sometimes 404. Collapse the column
  // rather than leaving a broken-image stub next to the title.
  const poster = els.dossier.querySelector('.film-head img');
  if (poster) {
    const drop = () => {
      poster.closest('.film-head')?.classList.add('no-poster');
      poster.parentElement?.remove();
    };
    poster.addEventListener('error', drop);
    // innerHTML starts the fetch immediately, so a fast failure can beat the
    // listener above. A complete image with no intrinsic width has failed.
    if (poster.complete && poster.naturalWidth === 0) drop();
  }

  show(els.dossier);
}

// ---------------------------------------------------------------- wiring

els.form.addEventListener('submit', (event) => {
  event.preventDefault();
  const query = els.input.value.trim();
  if (query) runSearch(query);
});

document.querySelectorAll('.example').forEach((button) => {
  button.addEventListener('click', () => {
    els.input.value = button.dataset.title;
    runSearch(button.dataset.title);
  });
});

fetch('/api/capabilities')
  .then((r) => r.json())
  .then((caps) => {
    const off = [];
    if (!caps.posters) off.push('TMDB_API_KEY (posters, better title search)');
    if (!caps.synthesis) off.push('ANTHROPIC_API_KEY (influence lineage, essay)');
    if (!off.length) return;
    els.capabilities.textContent = `Running without ${off.join(' and ')}.`;
    show(els.capabilities);
  })
  .catch(() => {});
