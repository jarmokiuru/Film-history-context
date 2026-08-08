import express from 'express';
import path from 'node:path';
import { config, ROOT, capabilities } from './config.js';
import * as dossier from './lib/dossier.js';
import { clearCache } from './lib/cache.js';

const app = express();
app.use(express.json());
app.use(express.static(path.join(ROOT, 'public')));

app.get('/api/capabilities', (req, res) => {
  res.json(capabilities());
});

app.get('/api/search', async (req, res) => {
  const query = (req.query.q || '').toString().trim();
  if (!query) return res.status(400).json({ error: 'Pass a film title as ?q=' });

  try {
    res.json({ results: await dossier.search(query) });
  } catch (error) {
    console.error('search failed:', error);
    res.status(502).json({ error: `Search failed: ${error.message}` });
  }
});

app.get('/api/dossier', async (req, res) => {
  const { tmdbId, qid, title, year } = req.query;
  if (!tmdbId && !qid && !title) {
    return res.status(400).json({ error: 'Pass tmdbId, qid, or title.' });
  }

  try {
    const result = await dossier.build({
      tmdbId: tmdbId ? Number(tmdbId) : null,
      qid: qid?.toString() || null,
      title: title?.toString() || null,
      year: year ? Number(year) : null,
    });
    res.json(result);
  } catch (error) {
    console.error('dossier failed:', error);
    res.status(502).json({ error: `Could not build the dossier: ${error.message}` });
  }
});

app.post('/api/cache/clear', async (req, res) => {
  await clearCache();
  res.json({ cleared: true });
});

app.listen(config.port, () => {
  const caps = capabilities();
  console.log(`\n  Film History Context — http://localhost:${config.port}\n`);
  console.log(`  search      ${caps.search === 'tmdb' ? 'TMDB' : 'Wikidata (no TMDB key set)'}`);
  console.log(`  facts       Wikidata + Wikipedia`);
  console.log(`  synthesis   ${caps.synthesis ? config.anthropicModel : 'off (no ANTHROPIC_API_KEY set)'}\n`);
});
