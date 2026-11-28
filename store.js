// store.js — Scout's memory. On a Sprite this lives on the Sprite disk
// (persistent across sleeps); locally it is data/memory.json.
// One record per chunk: { id, topic, title, url, text, ts }.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'data');
const file = join(dir, 'memory.json');

export function loadMemory() {
  if (!existsSync(file)) return [];
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return []; }
}
export function saveMemory(items) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(items, null, 2));
}
export function chunkItems(items, topic) {
  return items.flatMap((it, i) => {
    const text = [it.title, it.text || it.description || ''].filter(Boolean).join(' — ');
    return [{ id: `${topic}-${Date.now()}-${i}`, topic, title: it.title || it.url, url: it.url || '', text, ts: new Date().toISOString() }];
  });
}
