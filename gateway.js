// gateway.js — the single switch between live Sprites connectors and local mock.
// Live (inside a Sprite): calls the connection's gateway_base_url from
// GET https://api.sprites.dev/v1/gateway/list (shape: { connections: [...] })
// with NO Authorization header — the gateway identifies the Sprite and attaches
// the stored credential. Calls from outside a Sprite are rejected 401 by design.
// Mock: fixture-backed implementations with the same shapes, so UI, script and
// shots are identical; only a small MOCK badge differs.
// Verified live 2026-11-28 from inside Sprite "scout": Apify async 3-step flow,
// Pinecone classic vectors API on an API-created index (console-created
// document-schema indexes reject vector writes AND the connector blocks the
// documents API, so the index must be created via POST /indexes).
import { readFileSync } from 'node:fs';

export const MODE = process.env.CONNECTOR_MODE === 'live' ? 'live' : 'mock';
const GATEWAY = 'https://api.sprites.dev/v1/gateway';
const INDEX = process.env.PINECONE_INDEX || 'scout-memory';
const NAMESPACE = '__default__';

function loadFixture(name) {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
}

// --- deterministic toy embedding: token-hash vector, cosine sim ---
// 64 dimensions to match the Pinecone index (dimension 64, metric cosine).
const DIM = 64;
export function embed(text) {
  const v = new Array(DIM).fill(0);
  for (const tok of String(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    let h = 2166136261;
    for (const c of tok) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
    v[Math.abs(h) % DIM] += 1;
  }
  if (v.every((x) => x === 0)) {
    // Text with no [a-z0-9] tokens (empty snippet, symbols only): fall back to
    // hashing raw characters so the vector is never all-zero — Pinecone
    // rejects zero dense vectors and fails the whole upsert batch.
    const raw = String(text) || 'scout';
    for (let i = 0; i < raw.length; i++) v[(raw.charCodeAt(i) * (i + 7)) % DIM] += 1;
    if (v.every((x) => x === 0)) v[0] = 1;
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

let connCache = null;
async function connectionBase(provider) {
  if (!connCache) connCache = listConnections();
  const list = await connCache;
  const conn = (list.connections || []).find((c) => c.provider === provider);
  if (!conn) throw new Error(`${provider} connector not connected (see /connected)`);
  return conn.gateway_base_url;
}

// --- Apify: async 3-step flow ONLY. run-sync is blocked by the connector (403).
//   1. POST /v2/actors/<account>~<actor>/runs -> { data: { id, defaultDatasetId } }
//   2. GET  /v2/actor-runs/<id>               -> poll until status === 'SUCCEEDED'
//   3. GET  /v2/datasets/<id>/items           -> dataset items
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
  const base = await connectionBase('apify');
  const actor = process.env.APIFY_ACTOR || 'apify~google-search-scraper';
  const start = await fetch(`${base}/v2/actors/${actor}/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ queries: topic, maxPagesPerQuery: 3 }),
  });
  if (!start.ok) throw new Error(`Apify start run failed: ${start.status} ${await start.text()}`);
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

// --- Pinecone: classic vectors API by index name through the gateway.
// Live: POST {base}/indexes/<index>/vectors/upsert and .../query (verified).
// Mock: in-memory store with the same call shapes.
export function createPineconeStore() {
  const vectors = new Map(); // id -> { values, metadata }
  let known = 0; // live-mode count mirror (seeded by load(), grown by upsert)
  return {
    async upsert(items) {
      if (MODE === 'live') {
        const base = await connectionBase('pinecone');
        const vecs = items
          .map((it) => ({
            id: it.id,
            values: embed(it.text),
            metadata: { topic: it.topic, title: it.title, url: it.url, text: it.text, ts: it.ts },
          }))
          .filter((v) => v.values.some((x) => x !== 0)); // never send a zero vector
        if (!vecs.length) return { upsertedCount: 0 };
        const res = await fetch(`${base}/indexes/${INDEX}/vectors/upsert`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ namespace: NAMESPACE, vectors: vecs }),
        });
        if (!res.ok) throw new Error(`Pinecone upsert failed: ${res.status} ${await res.text()}`);
        const out = await res.json();
        known += out.upsertedCount ?? items.length;
        return out;
      }
      for (const it of items) vectors.set(it.id, { values: embed(it.text), metadata: it });
      return { upsertedCount: items.length };
    },
    async query(text, topK = 5) {
      if (MODE === 'live') {
        const base = await connectionBase('pinecone');
        const res = await fetch(`${base}/indexes/${INDEX}/query`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ namespace: NAMESPACE, vector: embed(text), topK, includeMetadata: true }),
        });
        if (!res.ok) throw new Error(`Pinecone query failed: ${res.status} ${await res.text()}`);
        const out = await res.json();
        return (out.matches || []).map((m) => ({ score: m.score, metadata: m.metadata }));
      }
      const q = embed(text);
      return [...vectors.values()]
        .map((v) => ({ score: cosine(q, v.values), metadata: v.metadata }))
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
    },
    async rerank(query, docs) {
      // Local rerank in both modes: cosine order (the connector also offers
      // POST /rerank with bge-reranker-v2-m3, not needed for the demo path).
      const q = embed(query);
      return docs
        .map((d) => ({ score: cosine(q, embed(d.text || '')), document: d }))
        .sort((a, b) => b.score - a.score);
    },
    count() { return MODE === 'live' ? known : vectors.size; },
    dump() { return [...vectors.values()].map((v) => v.metadata); },
    load(items) {
      known = items.length;
      for (const it of items) vectors.set(it.id, { values: embed(it.text), metadata: it });
      if (MODE === 'live' && items.length) {
        // Seed Pinecone with the on-disk memory so recall works across sleeps.
        this.upsert(items).catch((e) => console.error(`pinecone seed failed: ${e.message}`));
      }
    },
  };
}

export async function pineconeUpsert(store, items) { return store.upsert(items); }
export async function pineconeQuery(store, text, topK) { return store.query(text, topK); }
