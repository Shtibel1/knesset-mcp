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
  ],
};
