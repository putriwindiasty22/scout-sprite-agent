// server.js — Scout web UI on port 8080 (the Sprite's public HTTP port).
// Routes: GET / (home + memory), GET /connected (live connector probe),
// POST /topic {topic} (Apify search -> chunk -> Pinecone upsert),
// POST /ask {question} (Pinecone recall -> answer from memory chunks),
// GET /activity (activity log). No API keys anywhere in this process:
// live mode reaches providers only through the Sprites gateway.
import http from 'node:http';
import { MODE, apifySearch, createPineconeStore, listConnections, pineconeQuery, pineconeUpsert } from './gateway.js';
import { chunkItems, loadMemory, saveMemory } from './store.js';

const PORT = process.env.PORT || 8080;
const INDEX = process.env.PINECONE_INDEX || 'scout-memory';

const memory = loadMemory();
const pinecone = createPineconeStore();
pinecone.load(memory);
const activity = [];
const log = (msg) => { activity.unshift({ ts: new Date().toISOString(), msg }); activity.length = activity.length > 50 ? 50 : activity.length; };
log(`Scout started in ${MODE} mode, Pinecone index ${INDEX}, ${memory.length} chunks in memory`);

const badge = MODE === 'mock'
  ? '<span style="background:#f59e0b;color:#000;padding:2px 8px;border-radius:4px;font-size:12px">MOCK</span>'
  : '<span style="background:#22c55e;color:#fff;padding:2px 8px;border-radius:4px;font-size:12px">LIVE Sprite</span>';

function page(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Scout — ${title}</title>
<style>body{font-family:system-ui;max-width:720px;margin:40px auto;padding:0 16px;line-height:1.5}
input,button{font-size:16px;padding:8px}input{width:70%}a{color:#2563eb}</style></head>
<body><h1>Scout ${badge}</h1><p><em>A personal research agent that lives on a Fly.io Sprite. Zero API keys on the box.</em></p>
<p><a href="/">Home</a> · <a href="/connected">/connected</a> · <a href="/activity">Activity</a></p>${body}</body></html>`;
}
function home(extra = '') {
  const rows = memory.slice(-10).reverse().map((m) =>
    `<li><b>${esc(m.topic)}</b> — ${esc(m.title)} <a href="${esc(m.url)}">source</a></li>`).join('');
  return page('Home', `${extra}
<form method="post" action="/topic"><input name="topic" placeholder="Give Scout a topic…" required>
<button>Research it</button></form>
<form method="post" action="/ask"><input name="question" placeholder="Ask from memory…" required>
<button>Ask</button></form>
<h2>Memory (${memory.length} chunks, index ${esc(INDEX)})</h2><ul>${rows || '<li>Nothing remembered yet — give Scout a topic.</li>'}</ul>`);
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function readBody(req) {
  return new Promise((resolve) => { let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => resolve(new URLSearchParams(d))); });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html' }); res.end(home());
    } else if (req.method === 'GET' && url.pathname === '/connected') {
      const list = await listConnections();
      const rows = (list.connected || []).map((c) =>
        `<li>✅ ${esc(c.provider)} — connection ${esc(c.connection_id)} — ${esc(c.gateway_base_url || '')}</li>`).join('');
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(page('Connected', `<h2>Connectors (probed live via gateway list)</h2><ul>${rows || '<li>None connected yet.</li>'}</ul>
<p>Mode: <b>${MODE}</b>. No Authorization header is ever sent from this box; the gateway attaches stored credentials.</p>`));
    } else if (req.method === 'GET' && url.pathname === '/activity') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(page('Activity', `<ul>${activity.map((a) => `<li>${esc(a.ts)} — ${esc(a.msg)}</li>`).join('')}</ul>`));
    } else if (req.method === 'POST' && url.pathname === '/topic') {
      const body = await readBody(req);
      const topic = body.get('topic')?.trim();
      if (!topic) { res.writeHead(400); return res.end('topic required'); }
      log(`Researching topic: ${topic}`);
      const items = await apifySearch(topic, (s) => log(`Apify run: ${s}`));
      const chunks = chunkItems(items, topic);
      await pineconeUpsert(pinecone, chunks);
      memory.push(...chunks); saveMemory(memory);
      log(`Learned ${chunks.length} chunks about ${topic} (Pinecone index ${INDEX}, ${pinecone.count()} vectors)`);
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(home(`<p>✅ Researched <b>${esc(topic)}</b>: ${items.length} sources → ${chunks.length} chunks remembered.</p>`));
    } else if (req.method === 'POST' && url.pathname === '/ask') {
      const body = await readBody(req);
      const q = body.get('question')?.trim();
      if (!q) { res.writeHead(400); return res.end('question required'); }
      const hits = await pineconeQuery(pinecone, q, 5);
      const answer = hits.length
        ? hits.map((h, i) => `${i + 1}. ${esc(h.metadata.text)} — <a href="${esc(h.metadata.url)}">${esc(h.metadata.title)}</a> (score ${h.score.toFixed(2)})`).join('<br>')
        : 'No memory matches yet — research a topic first.';
      log(`Asked: ${q} → ${hits.length} hits`);
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(home(`<h2>Answer (from memory)</h2><p>${answer}</p>`));
    } else { res.writeHead(404); res.end('not found'); }
  } catch (e) {
    log(`Error: ${e.message}`);
    res.writeHead(500, { 'content-type': 'text/html' });
    res.end(page('Error', `<p>Error: ${esc(e.message)}</p><p><a href="/">Back home</a></p>`));
  }
});

if (process.argv[1] === new URL(import.meta.url).pathname) {
  server.listen(PORT, () => console.log(`Scout (${MODE}) listening on http://localhost:${PORT}`));
}
export { server };
