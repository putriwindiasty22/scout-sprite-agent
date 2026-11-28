# Scout — personal research agent on a Fly.io Sprite

Built 2026-11-28 from `../riset-dan-strategi-demo.md` (the Hacksgiving research +
demo strategy). One service on port 8080, zero dependencies (Node stdlib only).

**What it does:** a topic goes in → Apify connector scours the web (async
3-step flow: start run → poll → read dataset; run-sync is blocked 403 by the
connector) → chunks are embedded and upserted to Pinecone index
`scout-memory` → later questions are answered from that memory, across
sleeps. `/connected` probes the Sprites gateway list live as zero-key proof.

## Run it (mock — no accounts, no keys)

```sh
CONNECTOR_MODE=mock PORT=8080 npm start
# or: npm test   (smoke test: /, /connected, research a topic, ask from memory)
```

Open http://localhost:8080 — research the sample topic, then ask a question
about it. Memory persists in `data/memory.json` (on a Sprite: the Sprite disk).

## Flip to live (needs the three accounts first)

1. Fly.io account (Free plan) → `sprite create scout` and deploy this folder
   as a service on port 8080.
2. Apify account + token, Pinecone account + key — paste both in the Sprites
   dashboard (Organization → Connectors → Add connection, BYOK); set the
   access policy for this Sprite; create index `scout-memory` from the
   Pinecone console first (index deletion stays 403 by design).
3. `CONNECTOR_MODE=live npm start` — same code, same UI; the badge flips
   from MOCK to LIVE Sprite. No code change, no keys in the repo.

## Demo

Script + 7 shots in `../riset-dan-strategi-demo.md` §4 — identical in mock and
live, only the footer badge differs. If Sprite + connectors are not green in
the Gateway Playground by **Sun 29 Nov 12:00 WIB**, record from mock and
submit anyway; flip `CONNECTOR_MODE` when deploy lands.

## Submit deadline

**Mon 30 Nov 2026 15:00 WIB** (before midnight PST Sun 29 Nov). Form needs:
code link + demo link + 1–2 sentence description, plus a public post tagging
@flydotio. Prizes: Grand $2,500 / 2nd $1,500 / Weird Uncle $1,000.
