# Changelog

## 0.1.0 — 2026-11-29

First release.

- 12 tools over the Knesset's public OData service (`knesset.gov.il/OdataV4/ParliamentInfo`): `get_knesset_overview`, `list_factions`, `search_members`, `get_member`, `search_bills`, `get_bill`, `list_bill_statuses`, `list_committees`, `get_committee_sessions`, `get_plenum_sessions`, `search_laws`, `search_queries`.
- 4 resources (`knesset://overview`, `knesset://factions`, `knesset://committees`, `knesset://bill-statuses`) and 2 resource templates (`knesset://member/{id}`, `knesset://bill/{id}`).
- stdio transport and stateless Streamable HTTP transport (`--http`, origin guard, `/healthz`, 1 MB body cap), Dockerfile with health check.
- In-memory TTL cache with in-flight de-duplication (`--cache-ttl` / `KNESSET_CACHE_TTL`, default 5 minutes; reference tables 12 hours), shared across stateless HTTP requests.
- Works around server quirks: 100-row pages (`$skip` paging), HTTP 473 for a parenthesised `(contains(...))`, HTTP 473 for placeholder ids such as `-1` in `in (...)` lists, HTTP 404 for query strings over ~2 KB, and `+` not accepted for spaces.
- 68 vitest tests replaying fixtures recorded from the live API; CI on Node 20/22/24 and a Docker smoke test.
