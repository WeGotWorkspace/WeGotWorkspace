# Spike: Collab mesh scaling

Measurements behind the design "Collab mesh scaling" (A relayed signaling, B partial
mesh with gossip, C one saver per room). Nothing here is product code: it lives outside
`packages/` and changes no behaviour on `main`. Findings: [RESULTS.md](RESULTS.md).
Advice: [RECOMMENDATION.md](RECOMMENDATION.md).

| Path | What it is |
| --- | --- |
| `stack/php-server.sh` | The dev PHP server with 5 workers (like the reference PHP-FPM pool) and a request log |
| `stack/router.php`, `stack/count-requests.php` | Logs every API request: time, PHP ms, status, method, path, user, JMAP methods |
| `stack/seed-users.php` | Adds local test users `spike01`…`spike20` to the dev Team (local dev database only) |
| `baseline/run-baseline.mjs` | Question 1: N headless browsers, one user each, in one Docs room of the real app |
| `baseline/analyze-baseline.mjs` | Requests per minute per phase and category, from the request log |
| `harness/sim.mjs` | Deterministic event loop, seeded random source, simulated data channels |
| `harness/save-model.mjs`, `harness/saver-scenarios.mjs` | Question 2: today's save path and one saver, against a mock of the sidecar contract (C7) |
| `harness/relay/peer-page.js`, `harness/relay/run-relay.mjs` | Question 3: bare pages in Chromium, real PHP signaling, relayed and signed offers/answers |
| `harness/gossip-sim.mjs` | Question 4: Yjs over a 3–4-neighbour mesh with out-of-order, multi-path gossip |
| `results/` | Raw outputs (JSON) and summaries the documents quote |

## Run it

Local stack (production build of the app, API with five workers):

```bash
composer --working-dir packages/api install && pnpm install
php packages/api/artisan wgw:dev-install
(cd packages/api && php ../../spike/collab-mesh-scaling/stack/seed-users.php 20)
VITE_WGW_USE_LIVE_API=1 VITE_WGW_API_BASE_URL=/api/v1 pnpm --filter @wgw/apps run build
spike/collab-mesh-scaling/stack/php-server.sh &
WGW_PROXY_TARGET=http://127.0.0.1:9080 pnpm --filter @wgw/apps run preview &
```

Then:

```bash
SIZES="2 5 10 20" spike/collab-mesh-scaling/baseline/run-all.sh
node spike/collab-mesh-scaling/baseline/analyze-baseline.mjs spike/collab-mesh-scaling/results/requests.tsv spike/collab-mesh-scaling/results/baseline/phases-5.json
SEEDS=10 node spike/collab-mesh-scaling/harness/saver-scenarios.mjs spike/collab-mesh-scaling/results/saver-scenarios.json
node spike/collab-mesh-scaling/harness/relay/run-relay.mjs spike/collab-mesh-scaling/results/relay.json
node spike/collab-mesh-scaling/harness/gossip-sim.mjs spike/collab-mesh-scaling/results/gossip.json
```

Run one measurement at a time: two harnesses on the same test users mix their requests in the log.

The relay files in `results/` came from these runs (`harness/relay/run-all-relay.sh` holds the
same commands). A `.log` keeps one JSON row per trial, so a run that ended early still counts:

| File | Env |
| --- | --- |
| `relay-5-10.log` | `SIZES=5,10 REPS=4` (ended after the first 10-peer trial) |
| `relay-10.json` | `SIZES=10 REPS=3` |
| `relay-20.log`, `relay-20b.json` | `SIZES=20` (the first ended after one round), then `REPS=2` |
| `relay-intro-leaves(-5).json` | `MODES=relay INTRO_LEAVES=1`, 10 and 5 peers |
| `relay-drop20(-5).json` | `MODES=relay RELAY_DROP=0.2`, 10 and 5 peers |

```bash
node spike/collab-mesh-scaling/harness/relay/summarize-relay.mjs spike/collab-mesh-scaling/results/relay-10.json
node spike/collab-mesh-scaling/harness/estimate.mjs
```
