// Shared between scripts/record-fixtures.mjs (live) and the tests (replay):
// every request the tests make was recorded from the real Knesset API by these calls.

/** Stable fixture key for an API URL: path + sorted query string. */
export function fixtureKey(url) {
  const u = new URL(String(url));
  const params = [...u.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
  return `${u.pathname}?${new URLSearchParams(params).toString()}`;
}

export const SCENARIOS = {
  /** Fixtures were recorded on Sunday 2026-11-29 (Israel); the 26th Knesset is current. */
  now: "2026-11-29T07:30:00Z",
  cases: [
    { name: "overview", run: (c) => c.getOverview() },
    { name: "factions", run: (c) => c.listFactions() },
    { name: "factions 25 incl. former", run: (c) => c.listFactions({ knesset_num: 25, include_former: true }) },
    { name: "member search: נתניהו", run: (c) => c.searchMembers("נתניהו") },
    { name: "member search: two words reversed", run: (c) => c.searchMembers("נתניהו בנימין") },
    { name: "member search: unknown", run: (c) => c.searchMembers("אאאבבבגגג") },
    { name: "member 965", run: (c) => c.getMember(965) },
    { name: "member unknown", run: (c) => c.getMember(999999999), expectError: true },
    { name: "bills default", run: (c) => c.searchBills({ limit: 5 }) },
    { name: "bills text + knesset", run: (c) => c.searchBills({ query: "חינוך", knesset_num: 25, limit: 5 }) },
    { name: "bills private + status", run: (c) => c.searchBills({ kind: "private", status: "קריאה ראשונה", knesset_num: 26, limit: 5 }) },
    { name: "bills passed", run: (c) => c.searchBills({ passed_only: true, knesset_num: 25, limit: 5 }) },
    { name: "bills by initiator", run: (c) => c.searchBills({ initiator_person_id: 30693, limit: 5 }) },
    { name: "bills bad status", run: (c) => c.searchBills({ status: "אאאבבב" }), expectError: true },
    { name: "bill 2247079", run: (c) => c.getBill(2247079) },
    { name: "bill unknown", run: (c) => c.getBill(1), expectError: true },
    { name: "bill statuses", run: (c) => c.listBillStatuses() },
    { name: "committees", run: (c) => c.listCommittees() },
    { name: "committees 25 incl. former", run: (c) => c.listCommittees({ knesset_num: 25, current_only: false }) },
    { name: "committee sessions this week", run: (c) => c.getCommitteeSessions({ limit: 5 }) },
    { name: "committee sessions with items", run: (c) => c.getCommitteeSessions({ from_date: "2026-11-29", to_date: "2026-11-29", include_items: true, limit: 3 }) },
    { name: "committee sessions bad range", run: (c) => c.getCommitteeSessions({ from_date: "2026-11-29", to_date: "2026-01-01" }), expectError: true },
    { name: "plenum sessions", run: (c) => c.getPlenumSessions({ limit: 5 }) },
    { name: "laws basic", run: (c) => c.searchLaws({ basic_only: true, limit: 5 }) },
    { name: "laws text valid", run: (c) => c.searchLaws({ query: "חוק החינוך", valid_only: true, limit: 5 }) },
    { name: "queries default", run: (c) => c.searchQueries({ limit: 5 }) },
    { name: "queries ministry + status", run: (c) => c.searchQueries({ ministry: "משרד הבריאות", status: "נענתה", knesset_num: 25, limit: 5 }) },
    { name: "queries by person", run: (c) => c.searchQueries({ person_id: 30720, limit: 3 }) },
    // v0.2.0 plenum votes (recorded 2026-11-30 with explicit dates/ids so they do not depend on `now`)
    { name: "votes on bill 2247079", run: (c) => c.searchPlenumVotes({ bill_id: 2247079 }) },
    { name: "votes text + range", run: (c) => c.searchPlenumVotes({ query: "שירות ביטחון", from_date: "2026-11-01", to_date: "2026-11-30", limit: 5 }) },
    { name: "votes knesset 26 start", run: (c) => c.searchPlenumVotes({ from_date: "2026-11-01", to_date: "2026-11-30", limit: 50 }) },
    { name: "votes bad range", run: (c) => c.searchPlenumVotes({ from_date: "2026-11-30", to_date: "2026-11-01" }), expectError: true },
    { name: "vote 46750", run: (c) => c.getPlenumVote(46750) },
    { name: "vote 46756", run: (c) => c.getPlenumVote(46756) },
    { name: "vote electronic 46732", run: (c) => c.getPlenumVote(46732) },
    { name: "vote 2003", run: (c) => c.getPlenumVote(6) },
    { name: "vote unknown", run: (c) => c.getPlenumVote(999999999), expectError: true },
    { name: "member votes 965 range", run: (c) => c.getMemberVotes(965, { from_date: "2026-11-01", to_date: "2026-11-30", limit: 10 }) },
    { name: "member votes 30121 against", run: (c) => c.getMemberVotes(30121, { from_date: "2026-11-01", to_date: "2026-11-30", result: "against", limit: 5 }) },
    { name: "member votes unknown", run: (c) => c.getMemberVotes(999999999), expectError: true },
    // v0.3.0 committee membership (recorded 2026-12-03; `now` stays 2026-11-29, so "today" is 2026-11-29)
    { name: "get committee 4288", run: (c) => c.getCommittee(4288) },
    { name: "get committee 4288 incl. former", run: (c) => c.getCommittee(4288, { include_former: true }) },
    { name: "get committee 4186 (25th Knesset)", run: (c) => c.getCommittee(4186) },
    { name: "get committee 4186 as of 2024-01-01", run: (c) => c.getCommittee(4186, { as_of: "2024-01-01", include_former: true }) },
    { name: "get committee unknown", run: (c) => c.getCommittee(999999999), expectError: true },
    // v0.4.0 member vote statistics (recorded 2026-12-10; `now` stays 2026-11-29)
    { name: "vote stats 965 knesset 26", run: (c) => c.getMemberVoteStats(965, { from_date: "2026-11-10", to_date: "2026-11-30" }) },
    { name: "vote stats 30993 departures", run: (c) => c.getMemberVoteStats(30993, { from_date: "2026-11-10", to_date: "2026-11-30" }) },
    { name: "vote stats 30121 default range", run: (c) => c.getMemberVoteStats(30121) },
    { name: "vote stats 1027 faction switch", run: (c) => c.getMemberVoteStats(1027, { from_date: "2024-03-01", to_date: "2024-03-31", max_votes: 400 }) },
    { name: "vote stats 532 truncated", run: (c) => c.getMemberVoteStats(532, { from_date: "2025-06-01", to_date: "2025-07-31", max_votes: 50 }) },
    { name: "vote stats 965 knesset 11", run: (c) => c.getMemberVoteStats(965, { knesset_num: 11 }), expectError: true },
    { name: "vote stats unknown", run: (c) => c.getMemberVoteStats(999999999), expectError: true },
    // v0.5.0 bill legislative history (recorded 2026-12-20; `now` stays 2026-11-29)
    { name: "bill history 2240465 (passed + split + names)", run: (c) => c.getBillHistory(2240465) },
    { name: "bill history 2247079 (active knesset 26)", run: (c) => c.getBillHistory(2247079) },
    { name: "bill history 2228513 (merged bills)", run: (c) => c.getBillHistory(2228513) },
    { name: "bill history unknown", run: (c) => c.getBillHistory(999999999), expectError: true },
    // v0.6.0 secondary legislation (recorded 2026-12-30)
    { name: "secondary default", run: (c) => c.searchSecondaryLaws({ knesset_num: 26, limit: 5 }) },
    { name: "secondary published orders", run: (c) => c.searchSecondaryLaws({ query: "צו", kind: "order", knesset_num: 25, published_from: "2025-07-01", published_to: "2025-07-31", status: "פורסם", limit: 3 }) },
    { name: "secondary by authorizing law", run: (c) => c.searchSecondaryLaws({ authorizing_law_id: 2000002, query: "תקנות", limit: 3 }) },
    { name: "secondary by authorizing law page 2", run: (c) => c.searchSecondaryLaws({ authorizing_law_id: 2000002, query: "תקנות", limit: 3, offset: 3 }) },
    { name: "secondary covid duplicates", run: (c) => c.searchSecondaryLaws({ authorizing_law_id: 2143516, query: "שדות תעופה", limit: 5 }) },
    { name: "secondary regulator", run: (c) => c.searchSecondaryLaws({ regulator: "משרד הבריאות", limit: 3 }) },
    { name: "secondary law and regulator", run: (c) => c.searchSecondaryLaws({ authorizing_law_id: 2000985, regulator: "חקלאות", limit: 3 }) },
    { name: "secondary emergency", run: (c) => c.searchSecondaryLaws({ emergency_only: true, published_only: true, limit: 2, offset: 1 }) },
    { name: "secondary other actions", run: (c) => c.searchSecondaryLaws({ committee_id: 4310, include_other_actions: true, limit: 3 }) },
    { name: "secondary no matches", run: (c) => c.searchSecondaryLaws({ query: "אאאבבבגגג", limit: 3 }) },
    { name: "secondary unknown authorizing law", run: (c) => c.searchSecondaryLaws({ authorizing_law_id: 999999999 }), expectError: true },
    { name: "secondary 2233763 (committee)", run: (c) => c.getSecondaryLaw(2233763) },
    { name: "secondary 2160191 (plenum vote)", run: (c) => c.getSecondaryLaw(2160191) },
    { name: "secondary 2128068 (amended)", run: (c) => c.getSecondaryLaw(2128068) },
    { name: "secondary 2226003 (amendment)", run: (c) => c.getSecondaryLaw(2226003) },
    { name: "secondary unknown", run: (c) => c.getSecondaryLaw(999999999), expectError: true },
  ],
};
