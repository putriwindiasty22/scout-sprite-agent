// Smoke test: boots the server on an ephemeral port in mock mode and
// exercises /, /connected, POST /topic, POST /ask. No network, no keys.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = 18099;
const child = spawn('node', ['server.js'], {
  cwd: new URL('.', import.meta.url).pathname,
  env: { ...process.env, CONNECTOR_MODE: 'mock', PORT: String(PORT) },
});
const base = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = false;
try {
  for (let i = 0; i < 20; i++) {
    try { const r = await fetch(`${base}/`); if (r.ok) break; } catch { /* not up yet */ }
    await sleep(250);
  }
  const home = await (await fetch(`${base}/`)).text();
  assert.match(home, /Scout/);
  assert.match(home, /MOCK/);

  const connected = await (await fetch(`${base}/connected`)).text();
  assert.match(connected, /apify/);
  assert.match(connected, /pinecone/);

  const topic = await fetch(`${base}/topic`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ topic: 'Fly.io Hacksgiving 2026' }),
  });
  assert.equal(topic.status, 200);
  assert.match(await topic.text(), /Researched/);

  const ask = await fetch(`${base}/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ question: 'When does Hacksgiving close?' }),
  });
  const askText = await ask.text();
  assert.equal(ask.status, 200);
  assert.match(askText, /Hacksgiving/); // answered from memory, with citation
  ok = true;
  console.log('smoke test: PASS (/, /connected, /topic, /ask all good in mock mode)');
} finally {
  child.kill();
  process.exit(ok ? 0 : 1);
}
