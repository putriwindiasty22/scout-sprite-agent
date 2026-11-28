// gateway.js — the single switch between live Sprites connectors and local mock.
// Live (inside a Sprite): calls https://api.sprites.dev/v1/gateway/<provider>/<connection_id>/<path>
// with NO Authorization header — the gateway identifies the Sprite and attaches
// the stored credential. Calls from outside a Sprite are rejected 401 by design.
// Mock: fixture-backed implementations with the same shapes, so UI, script and
// shots are identical; only a small MOCK badge differs.
// See ../riset-dan-strategi-demo.md §2 and §5 for the verified mechanism.
import { readFileSync } from 'node:fs';

export const MODE = process.env.CONNECTOR_MODE === 'live' ? 'live' : 'mock';
const GATEWAY = 'https://api.sprites.dev/v1/gateway';

function loadFixture(name) {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
}

// --- deterministic toy embedding (mock only): token-hash vector, cosine sim ---
const DIM = 64;
export function embed(text) {
  const v = new Array(DIM).fill(0);
  for (const tok of String(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    let h = 2166136261;
    for (const c of tok) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
    v[Math.abs(h) % DIM] += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}
export function cosine(a, b) {
  return a.reduce((s, x, i) => s + x * b[i], 0);
}

// --- gateway discovery ---
export async function listConnections() {
  if (MODE === 'mock') return loadFixture('gateway-list.json');
  const res = await fetch(`${GATEWAY}/list`);
  if (!res.ok) throw new Error(`gateway list failed: ${res.status}`);
  return res.json();
}

// --- Apify: async 3-step flow ONLY. run-sync is blocked by the connector (403).
//   1. POST /v2/actors/<actor>/runs  -> { data: { id, defaultDatasetId } }
//   2. GET  /v2/actor-runs/<id>      -> poll until status === 'SUCCEEDED'
//   3. GET  /v2/datasets/<id>/items  -> dataset items
// Observed run times 13–68s, so polling is the visible "agent is working" moment.
export async function apifySearch(topic, onStatus = () => {}) {
  if (MODE === 'mock') {
    const fixture = loadFixture('apify-dataset.json');
    onStatus('STARTED');
    await new Promise((r) => setTimeout(r, 300));
    onStatus('RUNNING');
    await new Promise((r) => setTimeout(r, 300));
    onStatus('SUCCEEDED');
    return fixture.items.map((it) => ({ ...it, topic }));
  }
  const list = await listConnections();
  const apify = list.connected?.find((c) => c.provider === 'apify');
  if (!apify) throw new Error('Apify connector not connected (see /connected)');
  const base = `${GATEWAY}/apify/${apify.connection_id}`;
  const actor = process.env.APIFY_ACTOR || 'apify/google-search-scraper';
  const start = await fetch(`${base}/v2/actors/${encodeURIComponent(actor)}/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ queries: topic, maxPagesPerQuery: 3 }),
  });
  if (!start.ok) throw new Error(`Apify start run failed: ${start.status}`);
  const { data } = await start.json();
  for (let i = 0; i < 30; i++) {
    const poll = await fetch(`${base}/v2/actor-runs/${data.id}`);
    const run = await poll.json();
    onStatus(run.data?.status || 'UNKNOWN');
    if (run.data?.status === 'SUCCEEDED') break;
    if (run.data?.status === 'FAILED') throw new Error('Apify run failed');
    await new Promise((r) => setTimeout(r, 5000));
  }
  const items = await fetch(`${base}/v2/datasets/${data.defaultDatasetId}/items?clean=true`);
  if (!items.ok) throw new Error(`Apify dataset read failed: ${items.status}`);
  return (await items.json()).map((it) => ({ ...it, topic }));
}

// --- Pinecone: query/upsert/rerank by index name; vectors live in the index.
// Mock: in-memory store (persisted by the caller) with the same call shapes.
export function createPineconeStore() {
  const vectors = new Map(); // id -> { values, metadata }
  return {
    async upsert(items) {
      for (const it of items) vectors.set(it.id, { values: embed(it.text), metadata: it });
      return { upsertedCount: items.length };
    },
    async query(text, topK = 5) {
      const q = embed(text);
      return [...vectors.values()]
        .map((v) => ({ score: cosine(q, v.values), metadata: v.metadata }))
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
    },
    async rerank(query, docs) {
      // Mock rerank: same order, scores from cosine (live uses POST /rerank with bge-reranker-v2-m3).
      const q = embed(query);
      return docs
        .map((d) => ({ score: cosine(q, embed(d.text || '')), document: d }))
        .sort((a, b) => b.score - a.score);
    },
    count() { return vectors.size; },
    dump() { return [...vectors.values()].map((v) => v.metadata); },
    load(items) { for (const it of items) vectors.set(it.id, { values: embed(it.text), metadata: it }); },
  };
}

export async function pineconeUpsert(store, items) { return store.upsert(items); }
export async function pineconeQuery(store, text, topK) { return store.query(text, topK); }
