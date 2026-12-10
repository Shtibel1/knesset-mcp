# Fixtures

Every `*.json` file here is a real response from `https://knesset.gov.il/OdataV4/ParliamentInfo`, recorded on **2026-11-29** (Asia/Jerusalem; the 26th Knesset, sworn in 2026-11-10); the plenum-vote scenarios were added on **2026-11-30**, the committee-membership scenarios on **2026-12-03** and the member vote-statistics scenarios on **2026-12-10** with `--only` by `npm run record-fixtures` (`scripts/record-fixtures.mjs`). `manifest.json` maps each request (path + sorted query string) to its file, and `test/helpers.ts` replays them so the tests never touch the network.

The requests are exactly the ones made by the scenarios in `test/scenarios.mjs`. To refresh: `npm run record-fixtures` (or `npm run record-fixtures -- --only '<regex>'` for just some scenarios), then update the expected numbers in the tests (the Knesset data changes daily: faction seats, bill statuses, session schedules).

Never hand-edit or invent API data here. Synthetic responses (paging, retries, errors) live inline in the tests and are labelled as such.
