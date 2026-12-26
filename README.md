# SCCF Engine

## Live

- Engine: https://sccf-engine.doctorfarrukhhabib.workers.dev (health check: `/health`)
- Cloudflare: Worker `sccf-engine`, D1 database `sccf`, R2 bucket `sccf-backups`, daily job at 03:17 UTC (re-reviews, ranking, Asset Register sync, backup; every run is recorded in `job_runs`, newest 90 kept; rankings older than the newest 14 nights are deleted).
- Daily self-check at 04:47 UTC (08:47 Dubai), `src/health.ts`: AI Analyst check-in, nightly job, backup, market ranking, returned tokens, database usage against what the hosting plan includes (guide: `docs/monitoring.md`). Result on the desk's To do tab ("Check now" reruns it); stored in `job_runs` as job `health`.
- Deploys: every merge to `main` deploys automatically (deploy command `npm run deploy:cf`).

Setup status (see `docs/switch-over.md`): database, catalog, backups, the CoinMarketCap key, Cloudflare Access for the desk, and the migration from the Review Desk (21 November 2026: 165 assets, 85 approved rulings, 9 drafts) are done. Still to do: the analyst key, a restore test, and the pilot.


Najm Screener: Shariah screening for crypto. The rulings database, the Scholar's Desk, the AI Analyst's write access and the read-only Najm Screener API, under the SCCF methodology.

## For the Shariah Scholar

- **You never need to run anything yourself.** Claude makes every change on a branch and opens a pull request. You review it on GitHub and press "Merge". Merging to `main` deploys the change.
- **Tests run automatically** on every pull request (the "test" check). Do not merge a pull request whose check is red.
- **Secrets** (keys and passwords) are entered only by you, in Cloudflare (Workers > sccf-engine > Settings > Variables and secrets) or GitHub (Settings > Secrets). Never paste them into a chat.

## For developers

```sh
npm ci          # install
npm test        # run the tests (they run inside a local Workers runtime)
npm run typecheck
npm run dev     # local server
```

Database changes go in `migrations/` as numbered SQL files. Rulings, signatures and events are append-only.

`npm run deploy:cf`, which Cloudflare runs after every merge, first runs the type check and all tests. If one fails, nothing is deployed and the version already live keeps running.
