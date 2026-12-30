# Changelog

## 0.6.0 — 2026-12-30

Secondary legislation.

- `search_secondary_laws`: paginated search of regulations, orders, rules, notices and decisions by title words, authorizing law, regulator, committee, Knesset term, kind, status, emergency flag and publication dates. Authorizing references are resolved to laws, amending bills or other instruments; repeated links are removed before paging.
- `get_secondary_law`: full record with authorizing laws, regulators, normalized document links, related instruments in both directions and a chronological timeline of approvals, committee and plenum sessions, votes and Reshumot publication.
- Resource template `knesset://secondary-law/{id}`.
- 110 tests (10 new), with secondary legislation fixtures recorded from the live API on 2026-12-30.

## 0.5.0 — 2026-12-20

Bill legislative history timeline.

- `get_bill_history`: chronological legislative timeline of a bill combining committee sessions (`KNS_CmtSessionItem` + `KNS_CommitteeSession`, with committee name and stage status), plenum appearances and readings (`KNS_PlmSessionItem` + `KNS_PlenumSession`, distinguishing table-layings from discussions via `is_discussion`), plenum votes (`KNS_PlenumVote`, sorting midnight roll-call votes after the day's plenum session), and Reshumot publication (`PublicationDate`, series, magazine and page).
- Includes deduplicated `name_history` across readings (`KNS_BillName`), `related_bills` (`split_from`, `split_into`, `merged_into`, `merged_bills` via `KNS_BillSplit` and `KNS_BillUnion` with resolved names and statuses), `former_initiators` (`KNS_BillHistoryInitiator`), and a `summary` with counts and `days_in_process`.
- Resource template `knesset://bill/{id}/history`.
- 100 tests (5 new), with bill-history fixtures recorded from the live API on 2026-12-20.

## 0.4.0 — 2026-12-10

Member voting statistics and faction loyalty.

- `get_member_vote_stats`: for a member over a date range or a Knesset term (default: the current Knesset), the votes cast for / against / abstain, "present" records, and the votes with per-member records in which they did not vote, as participation and non-participation rates next to the average number of members recorded per vote. Faction loyalty is the share of their votes that matched the majority (for / against / abstain) of their own faction colleagues on that day; votes where fewer than 2 colleagues voted or the faction split evenly count as "no clear faction line". Members who switched faction are measured against the faction of each vote's day, with a per-faction breakdown, and the 20 latest departures from the faction line are listed with how the faction voted. The newest `max_votes` votes (default 300, up to 1000) are analysed, and the output says when the range was cut.
- The result carries caveats: show-of-hands and secret votes have no per-member records and are left out; the API has no "absent" rows for recent votes; the faction line is the colleagues' majority, not an official whip instruction, and pairing (קיזוז) is not recorded.
- The OData query builder supports `$expand`; vote statistics read 100 votes with the member's faction colleagues' results per request (expanded collections are cut at 100 rows by the server, which the request respects).
- 95 tests (9 new), with fixtures recorded from the live API on 2026-12-10.

## 0.3.0 — 2026-12-03

Committee membership.

- `get_committee`: one committee with its chair(s), members, substitute members (ממלא מקום) and observers, each with their faction, seats per faction, the number of members who left (or the list with dates via `include_former`), the total number of sessions held and, for an active committee, the next five sessions. Membership is as of today for an active committee and as of its last day for a former one; `as_of` shows the committee on any date (e.g. the 25th Knesset's Finance Committee on 2024-01-01).
- Resource template `knesset://committee/{id}`.
- Faction names are trimmed ("הליכוד " and "הליכוד" no longer show up as two factions in vote breakdowns), and a member's faction can be limited to one Knesset term, so a committee seen on the day a new Knesset was sworn in shows its own term's factions.
- 86 tests (6 new), with committee fixtures recorded from the live API on 2026-12-03.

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
