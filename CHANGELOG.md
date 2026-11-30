# Changelog

## 0.2.0 — 2026-11-30

Plenum votes.

- `search_plenum_votes`: plenum votes back to 2003, newest first, by words in the title, an Israeli date range or `bill_id` (every plenum vote on one bill). Returns date, time (null for roll-call votes, which the API stores at midnight), method, the meaning of "for" and "against", and the item and plenum session ids.
- `get_plenum_vote`: tally (for / against / abstain / present / absent / secret ballot), outcome by count, per-faction breakdown using each member's faction on the day of the vote, and each member's vote (`include_members: false` to omit).
- `get_member_votes`: a member's voting record, newest first, filterable by date range and result, with totals per result over the same range.
- Resource template `knesset://vote/{id}`.
- `npm run record-fixtures -- --only <regex>` re-records only the matching scenarios and merges them into the manifest, so the other tests' expectations stay valid.
- 80 tests (12 new), with vote fixtures recorded from the live API on 2026-11-30.

## 0.1.0 — 2026-11-29

First release.

- 12 tools over the Knesset's public OData service (`knesset.gov.il/OdataV4/ParliamentInfo`): `get_knesset_overview`, `list_factions`, `search_members`, `get_member`, `search_bills`, `get_bill`, `list_bill_statuses`, `list_committees`, `get_committee_sessions`, `get_plenum_sessions`, `search_laws`, `search_queries`.
- 4 resources (`knesset://overview`, `knesset://factions`, `knesset://committees`, `knesset://bill-statuses`) and 2 resource templates (`knesset://member/{id}`, `knesset://bill/{id}`).
- stdio transport and stateless Streamable HTTP transport (`--http`, origin guard, `/healthz`, 1 MB body cap), Dockerfile with health check.
- In-memory TTL cache with in-flight de-duplication (`--cache-ttl` / `KNESSET_CACHE_TTL`, default 5 minutes; reference tables 12 hours), shared across stateless HTTP requests.
- Works around server quirks: 100-row pages (`$skip` paging), HTTP 473 for a parenthesised `(contains(...))`, HTTP 473 for placeholder ids such as `-1` in `in (...)` lists, HTTP 404 for query strings over ~2 KB, and `+` not accepted for spaces.
- 68 vitest tests replaying fixtures recorded from the live API; CI on Node 20/22/24 and a Docker smoke test.
