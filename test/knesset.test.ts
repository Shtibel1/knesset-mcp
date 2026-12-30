import { describe, expect, it } from "vitest";
import { KnessetApiError, KnessetClient, factionLine } from "../src/lib/knesset.js";
import { NOW, fixtureFetch, jsonResponse, noNetwork, type Recorded } from "./helpers.js";

const client = (recorded?: Recorded) => new KnessetClient({ fetch: fixtureFetch(recorded), now: NOW, retryDelayMs: 0 });

describe("overview and factions", () => {
  it("reports the current Knesset with seat counts that add up to 120", async () => {
    const o = await client().getOverview();
    expect(o.knesset).toMatchObject({ knesset_num: 26, started: "2026-11-10" });
    expect(o.as_of).toBe("2026-11-29");
    expect(o.members).toBe(120);
    expect(o.factions[0]).toMatchObject({ name: expect.stringContaining("הליכוד"), members: 27 });
    expect(o.factions.reduce((s, f) => s + (f.members ?? 0), 0)).toBe(120);
    expect(o.bills.total_this_knesset).toBeGreaterThan(100);
    expect(o.committees_active).toBe(15);
    expect(o.committee_sessions_next_7_days).toBe(23);
    expect(o.last_plenum_session?.start).toBe("2026-11-25T11:00");
  });

  it("sorts current factions by seats", async () => {
    const f = await client().listFactions();
    expect(f.count).toBe(11);
    const seats = f.factions.map((x) => x.members as number);
    expect(seats).toEqual([...seats].sort((a, b) => b - a));
    expect(f.total_members).toBe(120);
  });

  it("lists former factions of an earlier Knesset without seat counts", async () => {
    const f = await client().listFactions({ knesset_num: 25, include_former: true });
    expect(f.count).toBe(16);
    expect(f.total_members).toBeNull();
    expect(f.factions.every((x) => x.members === null && x.knesset_num === 25)).toBe(true);
  });
});

describe("members", () => {
  it("finds a member by surname and attaches faction and current roles", async () => {
    const r = await client().searchMembers("נתניהו");
    expect(r.total_matches).toBe(1);
    expect(r.results[0]).toMatchObject({ person_id: 965, name: "בנימין נתניהו", is_current: true });
    expect(r.results[0]!.faction).toContain("הליכוד");
    expect(r.results[0]!.current_roles.map((x) => x.role)).toContain("ראש הממשלה");
  });

  it("matches several words in any order", async () => {
    const r = await client().searchMembers("נתניהו בנימין");
    expect(r.results.map((x) => x.person_id)).toEqual([965]);
  });

  it("returns an empty result for unknown names and rejects blank queries", async () => {
    expect((await client().searchMembers("אאאבבבגגג")).results).toEqual([]);
    await expect(client().searchMembers("   ")).rejects.toThrow(/must not be empty/);
  });

  it("builds a full profile", async () => {
    const m = await client().getMember(965);
    expect(m.current_faction).toContain("הליכוד");
    expect(m.knessets_served[0]).toBe(26);
    expect(m.knessets_served).toContain(12);
    expect(m.current_roles.some((r) => r.ministry === "משרד ראש הממשלה")).toBe(true);
    expect(m.factions.filter((f) => f.is_current)).toHaveLength(1);
    expect(m.past_roles.length).toBeLessThanOrEqual(25);
    expect(m.past_roles_count).toBeGreaterThan(25);
    expect(m.bills_initiated).toBeGreaterThanOrEqual(0);
    expect(m.recent_bills.length).toBeLessThanOrEqual(5);
  });

  it("explains unknown person ids", async () => {
    await expect(client().getMember(999999999)).rejects.toThrow(/No Knesset person with id 999999999/);
  });
});

describe("bills", () => {
  it("lists the current Knesset's bills by default, newest activity first", async () => {
    const r = await client().searchBills({ limit: 5 });
    expect(r.returned).toBe(5);
    expect(r.results.every((b) => b.knesset_num === 26)).toBe(true);
    const dates = r.results.map((b) => b.last_updated as string);
    expect(dates).toEqual([...dates].sort().reverse());
    expect(r.results[0]!.status).toBeTruthy();
  });

  it("filters by words and Knesset term", async () => {
    const r = await client().searchBills({ query: "חינוך", knesset_num: 25, limit: 5 });
    expect(r.total_matches).toBeGreaterThan(5);
    expect(r.results.every((b) => b.name.includes("חינוך") && b.knesset_num === 25)).toBe(true);
  });

  it("filters by kind and status text", async () => {
    const r = await client().searchBills({ kind: "private", status: "קריאה ראשונה", knesset_num: 26, limit: 5 });
    expect(r.results.length).toBeGreaterThan(0);
    expect(r.results.every((b) => b.kind === "פרטית" && b.status?.includes("קריאה ראשונה"))).toBe(true);
  });

  it("finds bills that became law", async () => {
    const r = await client().searchBills({ passed_only: true, knesset_num: 25, limit: 5 });
    expect(r.results.every((b) => b.passed && b.status === "התקבלה בקריאה שלישית")).toBe(true);
    expect(r.results[0]!.law_number).toBeGreaterThan(0);
  });

  it("finds the bills initiated by a member", async () => {
    const r = await client().searchBills({ initiator_person_id: 30693, limit: 5 });
    expect(r.returned).toBe(5);
  });

  it("rejects a status text that matches nothing", async () => {
    await expect(client().searchBills({ status: "אאאבבב" })).rejects.toThrow(/list_bill_statuses/);
  });

  it("returns a full bill with initiators and documents", async () => {
    const b = await client().getBill(2247079);
    expect(b).toMatchObject({ bill_id: 2247079, knesset_num: 26, kind: "פרטית" });
    expect(b.name).toContain("חוק-יסוד");
    expect(b.initiators.length).toBe(4);
    expect(b.initiators[0]).toMatchObject({ person_id: 30121, name: "עודד פורר" });
    expect(b.documents.length).toBeGreaterThan(0);
    expect(b.documents[0]!.url).toMatch(/^https:\/\/fs\.knesset\.gov\.il\//);
    expect(b.documents[0]!.url).not.toContain("\\");
  });

  it("explains unknown bill ids", async () => {
    await expect(client().getBill(1)).rejects.toThrow(/No bill with id 1/);
  });

  it("lists the distinct bill statuses", async () => {
    const s = await client().listBillStatuses();
    expect(s.passed_status_id).toBe(118);
    expect(s.statuses.find((x) => x.description === "התקבלה בקריאה שלישית")?.status_ids).toContain(118);
    expect(new Set(s.statuses.map((x) => x.description)).size).toBe(s.count);
  });
});

describe("committee membership", () => {
  it("lists an active committee's chair, members and seats per faction as of today", async () => {
    const c = await client().getCommittee(4288);
    expect(c).toMatchObject({ committee_id: 4288, name: "הוועדה המסדרת", knesset_num: 26, is_current: true, as_of: "2026-11-29" });
    expect(c.chairs).toEqual([{ person_id: 30084, name: "רועי פולקמן", faction: expect.stringContaining("איזנקוט") }]);
    expect(c.counts).toEqual({ members: 22, chairs: 1, substitutes: 0, observers: 0, other: 0 });
    // The chair also holds a plain "member" position; they are listed once, as chair.
    expect(c.members.filter((m) => m.person_id === 30084)).toHaveLength(1);
    expect(c.members[0]!.role).toBe("chair");
    expect(c.members.every((m) => m.name && m.faction)).toBe(true);
    expect(c.by_faction.reduce((s, f) => s + f.members, 0)).toBe(22);
    expect(c.by_faction[0]).toMatchObject({ faction: expect.stringContaining("הליכוד"), members: 5 });
    expect(c.former_members_count).toBe(3);
    expect(c).not.toHaveProperty("former_members");
    expect(c.sessions_total).toBe(11);
    expect(c.upcoming_sessions.length).toBeGreaterThan(0);
    expect(c.upcoming_sessions.every((s) => (s.start as string) >= "2026-11-29")).toBe(true);
  });

  it("lists members who left, latest first, when asked", async () => {
    const c = await client().getCommittee(4288, { include_former: true });
    expect(c.former_members!.map((m) => m.person_id).sort()).toEqual([30470, 30807, 30960]);
    expect(c.former_members![0]).toMatchObject({ finish_date: "2026-11-23", role: "member" });
    expect(c.former_members!.at(-1)).toMatchObject({ person_id: 30470, finish_date: "2026-11-18" });
  });

  it("shows a former committee as of its last day, with factions of its own Knesset", async () => {
    const c = await client().getCommittee(4186);
    expect(c).toMatchObject({ name: "ועדת הכספים", knesset_num: 25, is_current: false, as_of: "2026-11-10", sessions_total: 1154 });
    expect(c.chairs).toEqual([{ person_id: 30842, name: "חנוך דב מלביצקי", faction: "הליכוד" }]);
    expect(c.counts).toMatchObject({ members: 20, substitutes: 5 });
    // On the swearing-in day of the 26th Knesset the 25th Knesset's faction must win, trimmed ("הליכוד ", not a 26th Knesset list).
    expect(c.by_faction[0]).toEqual({ faction: "הליכוד", members: 5 });
    expect(c.by_faction.some((f) => f.faction?.includes("איזנקוט"))).toBe(false);
    expect(c.upcoming_sessions).toEqual([]);
    expect(c.members.filter((m) => m.role === "substitute").every((m) => m.position === 'מ"מ חבר ועדה')).toBe(true);
  });

  it("shows the committee on any earlier day with as_of", async () => {
    const c = await client().getCommittee(4186, { as_of: "2024-01-01", include_former: true });
    expect(c.as_of).toBe("2024-01-01");
    expect(c.chairs).toEqual([{ person_id: 526, name: "משה גפני", faction: "יהדות התורה" }]);
    expect(c.counts).toMatchObject({ members: 19, substitutes: 7 });
    expect(c.former_members).toHaveLength(11);
    expect(c.former_members!.every((m) => (m.finish_date as string) < "2024-01-01")).toBe(true);
  });

  it("explains unknown committees and validates as_of before calling the API", async () => {
    await expect(client().getCommittee(999999999)).rejects.toThrow(/No committee with id 999999999/);
    const offline = new KnessetClient({ fetch: noNetwork, now: NOW });
    await expect(offline.getCommittee(4288, { as_of: "2026-02-30" })).rejects.toThrow(/as_of must be a valid/);
  });
});

describe("committees and sessions", () => {
  it("lists the active committees", async () => {
    const c = await client().listCommittees();
    expect(c.knesset_num).toBe(26);
    expect(c.count).toBe(15);
    expect(c.committees.every((x) => x.is_current)).toBe(true);
  });

  it("lists every committee of an earlier Knesset on request", async () => {
    const c = await client().listCommittees({ knesset_num: 25, current_only: false });
    expect(c.count).toBe(90);
  });

  it("lists the next 7 days of sessions by default, with committee names", async () => {
    const s = await client().getCommitteeSessions({ limit: 5 });
    expect([s.from_date, s.to_date]).toEqual(["2026-11-29", "2026-12-06"]);
    expect(s.total_matches).toBe(23);
    expect(s.returned).toBe(5);
    const starts = s.sessions.map((x) => x.start as string);
    expect(starts).toEqual([...starts].sort());
    expect(starts[0]!.startsWith("2026-11-29")).toBe(true);
    expect(s.sessions.every((x) => x.committee)).toBe(true);
  });

  it("includes the agenda when asked", async () => {
    const s = await client().getCommitteeSessions({ from_date: "2026-11-29", to_date: "2026-11-29", include_items: true, limit: 3 });
    expect(s.sessions.every((x) => "agenda" in x)).toBe(true);
    expect(s.sessions[0]!.agenda![0]).toMatchObject({ ordinal: 1, status: "הכנה לקריאה ראשונה" });
  });

  it("validates date ranges before calling the API", async () => {
    const offline = new KnessetClient({ fetch: noNetwork, now: NOW });
    await expect(offline.getCommitteeSessions({ from_date: "2026-11-29", to_date: "2026-01-01" })).rejects.toThrow(/must not be before/);
    await expect(offline.getCommitteeSessions({ from_date: "2026-02-30" })).rejects.toThrow(/valid YYYY-MM-DD/);
    await expect(offline.getCommitteeSessions({ from_date: "2026-01-01", to_date: "2026-12-31" })).rejects.toThrow(/at most 62 days/);
    await expect(offline.getPlenumSessions({ from_date: "2026-12-01", to_date: "2026-11-01" })).rejects.toThrow(/must not be before/);
  });

  it("lists recent plenum sessions, latest first", async () => {
    const p = await client().getPlenumSessions({ limit: 5 });
    expect([p.from_date, p.to_date]).toEqual(["2026-10-30", "2026-11-29"]);
    expect(p.sessions[0]).toMatchObject({ number: 8, start: "2026-11-25T11:00", knesset_num: 26 });
    const starts = p.sessions.map((x) => x.start as string);
    expect(starts).toEqual([...starts].sort().reverse());
  });
});

describe("laws and parliamentary questions", () => {
  it("lists Basic Laws", async () => {
    const l = await client().searchLaws({ basic_only: true, limit: 5 });
    expect(l.total_matches).toBe(19);
    expect(l.results.every((x) => x.basic_law && x.name.includes("חוק-יסוד"))).toBe(true);
  });

  it("searches laws in force by words", async () => {
    const l = await client().searchLaws({ query: "חוק החינוך", valid_only: true, limit: 5 });
    expect(l.results[0]).toMatchObject({ validity: "תקף", published: "2005-06-26" });
  });

  it("searches questions by ministry and status", async () => {
    const q = await client().searchQueries({ ministry: "משרד הבריאות", status: "נענתה", knesset_num: 25, limit: 5 });
    expect(q.total_matches).toBeGreaterThan(5);
    expect(q.results.every((x) => x.ministry === "משרד הבריאות" && x.status === "נענתה" && x.replied)).toBe(true);
    expect(q.results[0]!.asked_by.name).toBeTruthy();
  });

  it("lists a member's questions", async () => {
    const q = await client().searchQueries({ person_id: 30720, limit: 3 });
    expect(q.total_matches).toBe(65);
    expect(q.results.every((x) => x.asked_by.person_id === 30720)).toBe(true);
  });

  it("lists the newest questions across all Knessets with no filters", async () => {
    const q = await client().searchQueries({ limit: 5 });
    expect(q.total_matches).toBeGreaterThan(40_000);
    expect(q.results[0]!.submitted).toBe("2026-07-07");
  });
});

describe("plenum votes", () => {
  it("finds every plenum vote on a bill", async () => {
    const r = await client().searchPlenumVotes({ bill_id: 2247079 });
    expect(r.total_matches).toBe(1);
    expect(r.votes[0]).toMatchObject({ vote_id: 46750, date: "2026-11-25", time: null, method: "שמית", item_id: 2247079, against_option: "לדחות את ההצעה" });
    expect(r.votes[0]!.title).toContain("חוק-יסוד: הממשלה");
  });

  it("searches by title words within an Israeli date range", async () => {
    const recorded: Recorded = { urls: [] };
    const r = await client(recorded).searchPlenumVotes({ query: "שירות ביטחון", from_date: "2026-11-01", to_date: "2026-11-30", limit: 5 });
    expect(r.votes.map((v) => v.vote_id)).toEqual([46756, 46755]);
    expect(r.votes.every((v) => v.title!.includes("שירות ביטחון"))).toBe(true);
    const filter = recorded.urls[0]!.searchParams.get("$filter")!;
    expect(filter).toContain("VoteDateTime ge 2026-11-01T00:00:00+02:00");
    expect(filter).toContain("VoteDateTime lt 2026-12-01T00:00:00+02:00");
  });

  it("lists the votes of a period newest first, keeping times of electronic votes", async () => {
    const r = await client().searchPlenumVotes({ from_date: "2026-11-01", to_date: "2026-11-30", limit: 50 });
    expect(r.total_matches).toBe(18);
    const dates = r.votes.map((v) => v.date!);
    expect(dates).toEqual([...dates].sort().reverse());
    expect(r.votes.find((v) => v.vote_id === 46732)).toMatchObject({ method: "אלקטרונית", time: "14:22" });
    expect(r.votes.find((v) => v.vote_id === 46730)).toMatchObject({ time: null, subject: expect.stringContaining("מתן כהנא") });
  });

  it("validates date ranges before calling the API", async () => {
    const c = new KnessetClient({ fetch: noNetwork });
    await expect(c.searchPlenumVotes({ from_date: "2026-11-30", to_date: "2026-11-01" })).rejects.toThrow(/before/);
    await expect(c.searchPlenumVotes({ from_date: "30/11/2026" })).rejects.toThrow(/YYYY-MM-DD/);
    await expect(c.getMemberVotes(965, { to_date: "2026-02-30" })).rejects.toThrow(/YYYY-MM-DD/);
  });

  it("tallies a roll-call vote and breaks it down by faction", async () => {
    const v = await client().getPlenumVote(46750);
    expect(v.recorded_members).toBe(113);
    expect(v.tally).toEqual({ for: 65, against: 48, abstain: 0, present: 0, voted: 0, absent: 0 });
    expect(v.outcome_by_count).toBe("for");
    expect(v.by_faction.reduce((s, f) => s + f.members, 0)).toBe(113);
    expect(v.by_faction.find((f) => f.faction?.includes("הליכוד"))).toMatchObject({ members: 25, for: 0, against: 25 });
    expect(v.by_faction.find((f) => f.faction?.includes("איזנקוט"))).toMatchObject({ members: 21, for: 21, against: 0 });
    expect(v.members!.filter((m) => m.faction === null)).toHaveLength(0);
  });

  it("lists each member's vote, 'for' first, and can leave members out", async () => {
    const v = await client().getPlenumVote(46756);
    expect(v.tally.for).toBe(50);
    expect(v.tally.against).toBe(62);
    expect(v.outcome_by_count).toBe("against");
    expect(v.members![0]!.result).toBe("for");
    expect(v.members!.at(-1)!.result).toBe("against");
    expect(v.members!.find((m) => m.person_id === 965)).toMatchObject({ name: "בנימין נתניהו", result: "for", faction: expect.stringContaining("הליכוד") });
    const brief = await client().getPlenumVote(46756, { include_members: false });
    expect(brief).not.toHaveProperty("members");
    expect(brief.tally).toEqual(v.tally);
  });

  it("uses each member's faction on the day of the vote, also for old votes", async () => {
    const v = await client().getPlenumVote(6);
    expect(v).toMatchObject({ date: "2003-10-20", time: "19:54", no_confidence_motion: null });
    expect(v.tally).toMatchObject({ for: 20, against: 46, abstain: 19, present: 1 });
    expect(v.by_faction[0]).toMatchObject({ faction: "הליכוד", members: 30, against: 30 });
    expect(v.by_faction.some((f) => f.faction === "שינוי התנועה החילונית")).toBe(true);
  });

  it("explains unknown vote ids", async () => {
    await expect(client().getPlenumVote(999999999)).rejects.toThrow(/No plenum vote with id 999999999/);
  });

  it("returns a member's voting record with totals for the range", async () => {
    const r = await client().getMemberVotes(965, { from_date: "2026-11-01", to_date: "2026-11-30", limit: 10 });
    expect(r).toMatchObject({ name: "בנימין נתניהו", total_matches: 10, returned: 10 });
    expect(r.summary).toEqual({ for: 4, against: 5, abstain: 0, present: 1, voted: 0, absent: 0 });
    expect(r.results[0]).toMatchObject({ vote_id: 46756, date: "2026-11-25", result: "for", item_id: 2247328 });
    expect(r.results.every((x) => x.title)).toBe(true);
  });

  it("filters a member's record by result", async () => {
    const recorded: Recorded = { urls: [] };
    const r = await client(recorded).getMemberVotes(30121, { from_date: "2026-11-01", to_date: "2026-11-30", result: "against", limit: 5 });
    expect(r.total_matches).toBe(3);
    expect(r.results.every((x) => x.result === "against")).toBe(true);
    expect(r.summary.against).toBe(3);
    expect(recorded.urls.some((u) => u.searchParams.get("$filter")?.includes("ResultCode eq 8") && u.searchParams.get("$orderby") === "VoteDate desc,Id desc")).toBe(true);
  });

  it("explains unknown people and bad result filters", async () => {
    await expect(client().getMemberVotes(999999999)).rejects.toThrow(/No Knesset person with id 999999999/);
    await expect(new KnessetClient({ fetch: noNetwork }).getMemberVotes(965, { result: "maybe" as never })).rejects.toThrow(/result must be one of/);
  });
});

describe("member vote statistics", () => {
  it("counts votes cast, participation and faction loyalty over a range", async () => {
    const s = await client().getMemberVoteStats(965, { from_date: "2026-11-10", to_date: "2026-11-30" });
    expect(s).toMatchObject({ name: "בנימין נתניהו", from_date: "2026-11-10", to_date: "2026-11-30", votes_in_range: 29, votes_analysed: 29, truncated: false });
    expect(s.participation).toMatchObject({ votes_with_member_records: 29, for: 5, against: 10, abstain: 0, present: 1, did_not_vote: 13, votes_cast: 15, participation_pct: 51.7 });
    expect(s.participation.average_members_recorded_per_vote).toBe(91.4);
    expect(s.faction_loyalty).toMatchObject({ votes_with_faction_line: 15, with_faction: 15, against_faction_line: 0, loyalty_pct: 100 });
    // Only the 26th Knesset faction voted in the range, although the 25th Knesset stint ended on its first day.
    expect(s.factions.map((f) => f.faction_id)).toEqual([1096, 1113]);
    expect(s.faction_loyalty.by_faction).toHaveLength(1);
    expect(s.caveats.join(" ")).toMatch(/not the faction's official whip/);
  });

  it("lists the votes where a member broke from the faction line", async () => {
    const s = await client().getMemberVoteStats(30993, { from_date: "2026-11-10", to_date: "2026-11-30" });
    expect(s.faction_loyalty).toMatchObject({ votes_cast: 23, with_faction: 22, against_faction_line: 1, loyalty_pct: 95.7 });
    expect(s.departures_total).toBe(1);
    expect(s.departures_from_faction_line[0]).toMatchObject({ vote_id: 46742, date: "2026-11-24", voted: "abstain", faction_line: "for", faction_votes: { for: 6, against: 0, abstain: 0 } });
  });

  it("follows a member across a faction split, using the faction of each vote's day", async () => {
    const recorded: Recorded = { urls: [] };
    const s = await client(recorded).getMemberVoteStats(1027, { from_date: "2024-03-01", to_date: "2024-03-31", max_votes: 400 });
    expect(s).toMatchObject({ votes_in_range: 378, votes_analysed: 378, truncated: false });
    expect(s.faction_loyalty.by_faction.map((f) => [f.faction, f.votes_cast, f.loyal])).toEqual([
      ["הימין הממלכתי", 175, 167],
      ["המחנה הממלכתי", 2, 1],
    ]);
    expect(s.departures_from_faction_line.every((d) => d.date === "2024-03-13" && d.voted === "for" && d.faction_line === "against")).toBe(true);
    const expand = recorded.urls.map((u) => u.searchParams.get("$expand")).filter(Boolean);
    expect(expand).toContain("VoteResults($count=true;$top=0)");
    expect(expand.some((e) => /^VoteResults\(\$filter=MkId in \([\d,]+\);\$select=MkId,ResultCode\)$/.test(e!))).toBe(true);
  });

  it("analyses only the newest max_votes votes and says so", async () => {
    const s = await client().getMemberVoteStats(532, { from_date: "2025-06-01", to_date: "2025-07-31", max_votes: 50 });
    expect(s).toMatchObject({ votes_in_range: 203, votes_analysed: 50, truncated: true, analysed_since: "2025-07-16" });
    expect(s.participation).toMatchObject({ votes_cast: 5, did_not_vote: 45, non_participation_pct: 90 });
    expect(s.caveats.at(-1)).toMatch(/newest 50 of 203 votes/);
  });

  it("defaults to the current Knesset up to today, and to a member's term with knesset_num", async () => {
    const s = await client().getMemberVoteStats(30121);
    expect(s).toMatchObject({ from_date: "2026-11-10", to_date: "2026-11-29", votes_in_range: 26 });
    expect(s.faction_loyalty).toMatchObject({ with_faction: 16, no_clear_faction_line: 2 });
    await expect(client().getMemberVoteStats(965, { knesset_num: 11 })).rejects.toThrow(/not a faction member in Knesset 11/);
  });

  it("validates people and ranges", async () => {
    await expect(client().getMemberVoteStats(999999999)).rejects.toThrow(/No Knesset person with id 999999999/);
    await expect(new KnessetClient({ fetch: noNetwork }).getMemberVoteStats(965, { from_date: "2026-11-30", to_date: "2026-11-01" })).rejects.toThrow(/to_date must not be before/);
  });

  it("derives the faction line only from a clear plurality", () => {
    expect(factionLine({ for: 5, against: 1, abstain: 0 })).toBe("for");
    expect(factionLine({ for: 0, against: 0, abstain: 2 })).toBe("abstain");
    expect(factionLine({ for: 2, against: 2, abstain: 0 })).toBeNull();
    expect(factionLine({ for: 1, against: 0, abstain: 0 })).toBeNull();
  });
});

describe("HTTP behaviour", () => {
  it("retries transient failures with a growing delay and then succeeds", async () => {
    let calls = 0;
    const flaky = (async () => {
      calls++;
      if (calls < 3) return new Response("oops", { status: 503 });
      return jsonResponse({ value: [{ Id: 1, Desc: "x" }] });
    }) as unknown as typeof fetch;
    const c = new KnessetClient({ fetch: flaky, retryDelayMs: 0 });
    const page = await c.query("KNS_Status");
    expect(page.rows).toHaveLength(1);
    expect(calls).toBe(3);
  });

  it("gives up after the configured retries", async () => {
    let calls = 0;
    const down = (async () => {
      calls++;
      return new Response("down", { status: 500 });
    }) as unknown as typeof fetch;
    const c = new KnessetClient({ fetch: down, retries: 1, retryDelayMs: 0 });
    await expect(c.query("KNS_Status")).rejects.toThrow(/HTTP 500/);
    expect(calls).toBe(2);
  });

  it("does not retry client errors and surfaces the server's message", async () => {
    let calls = 0;
    const bad = (async () => {
      calls++;
      return jsonResponse({ error: { message: "Could not find a property named 'Nope'" } }, 400);
    }) as unknown as typeof fetch;
    const c = new KnessetClient({ fetch: bad, retryDelayMs: 0 });
    const err = await c.query("KNS_Bill").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KnessetApiError);
    expect((err as KnessetApiError).message).toContain("Could not find a property named 'Nope'");
    expect((err as KnessetApiError).status).toBe(400);
    expect(calls).toBe(1);
  });

  it("reports network errors and malformed responses clearly", async () => {
    const offline = new KnessetClient({ fetch: noNetwork, retries: 0 });
    await expect(offline.query("KNS_Bill")).rejects.toThrow(/Could not reach the Knesset API/);
    const html = (async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch;
    await expect(new KnessetClient({ fetch: html, retries: 0 }).query("KNS_Bill")).rejects.toThrow(/not JSON/);
    const odd = (async () => jsonResponse({ nope: 1 })) as unknown as typeof fetch;
    await expect(new KnessetClient({ fetch: odd, retries: 0 }).query("KNS_Bill")).rejects.toThrow(/unexpected response shape/);
  });

  it("pages with $skip in blocks of 100", async () => {
    const urls: URL[] = [];
    const paged = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      urls.push(url);
      const skip = Number(url.searchParams.get("$skip") ?? 0);
      const n = skip === 0 ? 100 : skip === 100 ? 100 : 7;
      return jsonResponse({ value: Array.from({ length: n }, (_, i) => ({ Id: skip + i })) });
    }) as unknown as typeof fetch;
    const rows = await new KnessetClient({ fetch: paged }).queryAll("KNS_Person");
    expect(rows).toHaveLength(207);
    expect(urls.map((u) => u.searchParams.get("$skip"))).toEqual([null, "100", "200"]);
    expect(urls.every((u) => u.searchParams.get("$top") === "100")).toBe(true);
  });

  it("sends a descriptive User-Agent", async () => {
    let ua = "";
    const spy = (async (_: unknown, init?: RequestInit) => {
      ua = String((init?.headers as Record<string, string>)["User-Agent"]);
      return jsonResponse({ value: [] });
    }) as unknown as typeof fetch;
    await new KnessetClient({ fetch: spy }).query("KNS_Status");
    expect(ua).toMatch(/^knesset-mcp\/\d+\.\d+\.\d+ /);
  });
});


describe("getBillHistory (v0.5.0)", () => {
  it("builds a chronological timeline with split origin, name changes and Reshumot publication", async () => {
    const h = await client().getBillHistory(2240465);
    expect(h.bill_id).toBe(2240465);
    expect(h.knesset_num).toBe(25);
    expect(h.passed).toBe(true);
    expect(h.committee).toBe("ועדת הפנים והגנת הסביבה");
    expect(h.publication_date).toBe("2026-07-29");
    expect(h.summary).toEqual({
      committee_sessions: 2,
      plenum_appearances: 3,
      plenum_discussions: 2,
      plenum_votes: 2,
      first_activity_date: "2026-07-05",
      last_activity_date: "2026-07-29",
      days_in_process: 24,
    });
    expect(h.timeline.map((e) => e.kind)).toEqual([
      "committee_session",
      "committee_session",
      "plenum_session",
      "plenum_session",
      "plenum_session",
      "plenum_vote",
      "plenum_vote",
      "published",
    ]);
    // Chronological dates are non-decreasing
    const dates = h.timeline.map((e) => e.date!);
    expect(dates).toEqual([...dates].sort());
    // Consecutive duplicate names in KNS_BillName are deduplicated (5 raw rows -> 4 distinct steps)
    expect(h.name_history).toHaveLength(4);
    expect(h.name_history[0]!.stage).toBe("לקריאה הראשונה");
    expect(h.name_history[h.name_history.length - 1]!.name).toContain("תיקון מס' 170");
    // Split from the 2026 Economic Plan bill
    expect(h.related_bills.split_from).toHaveLength(1);
    expect(h.related_bills.split_from[0]!.bill_id).toBe(1046680);
    expect(h.related_bills.split_from[0]!.name).toContain("התוכנית הכלכלית");
    expect(h.related_bills.split_into).toEqual([]);
  });

  it("orders midnight roll-call votes after the plenum session on the same day", async () => {
    const h = await client().getBillHistory(2247079);
    expect(h.knesset_num).toBe(26);
    expect(h.passed).toBe(false);
    expect(h.publication_date).toBeNull();
    expect(h.summary.committee_sessions).toBe(2);
    expect(h.summary.plenum_appearances).toBe(2);
    expect(h.summary.plenum_discussions).toBe(1);
    expect(h.summary.plenum_votes).toBe(1);
    const nov25 = h.timeline.filter((e) => e.date === "2026-11-25");
    expect(nov25.map((e) => e.kind)).toEqual(["plenum_session", "plenum_vote"]);
    const vote = nov25[1]!;
    expect(vote.kind).toBe("plenum_vote");
    if (vote.kind === "plenum_vote") {
      expect(vote.vote_id).toBe(46750);
      expect(vote.time).toBeNull();
    }
  });

  it("tracks a full multi-reading lifecycle and merged bills", async () => {
    const h = await client().getBillHistory(2228513);
    expect(h.passed).toBe(true);
    expect(h.committee).toBe("ועדת העבודה והרווחה");
    expect(h.summary).toMatchObject({
      committee_sessions: 5,
      plenum_appearances: 8,
      plenum_discussions: 5,
      plenum_votes: 4,
      days_in_process: 504,
    });
    expect(h.timeline).toHaveLength(18);
    expect(h.timeline[0]!.date).toBe("2025-03-03");
    expect(h.timeline[h.timeline.length - 1]!.kind).toBe("published");
    expect(h.name_history).toHaveLength(4);
    expect(h.related_bills.merged_bills.map((b) => b.bill_id)).toEqual([2233344, 2240556, 2240954]);
    expect(h.related_bills.merged_bills.every((b) => b.status === "מוזגה עם הצעת חוק אחרת")).toBe(true);
  });

  it("throws KnessetApiError for an unknown bill id", async () => {
    await expect(client().getBillHistory(999999999)).rejects.toThrow(/No bill with id 999999999/);
  });
});


describe("secondary legislation (v0.6.0)", () => {
  it("lists secondary legislation and resolves every kind of authorizing reference", async () => {
    const r = await client().searchSecondaryLaws({ knesset_num: 26, limit: 5 });
    expect(r).toMatchObject({ total_matches: 6, returned: 5, offset: 0, sort: "updated", next_offset: 5 });
    expect(r.results.every((x) => x.knesset_num === 26 && x.type === "חקיקת משנה")).toBe(true);
    expect(r.results[0]).toMatchObject({
      secondary_law_id: 2248751,
      kind: "צו",
      status: "לדיון בוועדה",
      committee: "ועדת העבודה והרווחה",
      regulators: [{ name: "משרד האוצר", type: "משרדים" }],
    });
    const authorities = r.results.flatMap((x) => x.authorizing_laws);
    expect(authorities.every((a) => a.name !== null)).toBe(true);
    expect([...new Set(authorities.map((a) => a.record_type))].sort()).toEqual(["bill", "law", "secondary_law"]);
  });

  it("combines title, kind, status and inclusive publication dates", async () => {
    const recorded: Recorded = { urls: [] };
    const r = await client(recorded).searchSecondaryLaws({ query: "צו", kind: "order", knesset_num: 25, published_from: "2025-07-01", published_to: "2025-07-31", status: "פורסם", limit: 3 });
    expect(r.sort).toBe("published");
    expect(r.results.map((x) => [x.secondary_law_id, x.published])).toEqual([[2233623, "2025-07-23"], [2233632, "2025-07-01"]]);
    expect(r.results[1]!.regulators.map((x) => x.name).sort()).toEqual(["המשרד לביטחון לאומי", "משרד המשפטים"].sort());
    expect(recorded.urls[0]!.searchParams.get("$filter")).toContain("PublicationDate lt 2025-08-01T00:00:00+03:00");
    expect(r.next_offset).toBeNull();
  });

  it("pages through instruments made under a law without repeating duplicates", async () => {
    const c = client();
    const first = await c.searchSecondaryLaws({ authorizing_law_id: 2000002, query: "תקנות", limit: 3 });
    const second = await c.searchSecondaryLaws({ authorizing_law_id: 2000002, query: "תקנות", limit: 3, offset: first.next_offset! });
    expect(first.authorizing_law).toMatchObject({ law_id: 2000002, name: "חוק התקשורת (בזק ושידורים), התשמ\"ב-1982" });
    const ids = [...first.results, ...second.results].map((x) => x.secondary_law_id);
    expect(ids).toEqual([2224866, 2242167, 2199892, 2193120, 2161575, 2067697]);

    const covid = await c.searchSecondaryLaws({ authorizing_law_id: 2143516, query: "שדות תעופה", limit: 5 });
    expect(covid.results.map((x) => x.secondary_law_id)).toEqual([2169628, 2161798, 2192190, 2191339, 2159195]);
    expect(covid.next_offset).toBe(5);
  });

  it("deduplicates repeated links across API pages before applying the offset", async () => {
    const skips: number[] = [];
    const row = (id: number) => ({ SecondaryLawID: id, KNS_SecondaryLaw: { Id: id, Name: "תקנות " + id, TypeID: 6100 } });
    const synthetic = (async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      if (u.pathname.endsWith("/KNS_SecLawRegulator") && u.searchParams.has("$expand")) {
        const skip = Number(u.searchParams.get("$skip") ?? "0");
        skips.push(skip);
        return jsonResponse({ value: skip === 0 ? Array.from({ length: 100 }, () => row(10)) : [row(10), row(9), row(8), row(8)] });
      }
      return jsonResponse({ value: [] });
    }) as typeof fetch;
    const c = new KnessetClient({ fetch: synthetic, now: NOW });
    const r = await c.searchSecondaryLaws({ regulator: "משרד הבריאות", limit: 1, offset: 1 });
    expect(skips).toEqual([0, 100]);
    expect(r).toMatchObject({ total_matches: 3, returned: 1, next_offset: 2 });
    expect(r.results.map((x) => x.secondary_law_id)).toEqual([9]);
  });

  it("filters by regulator, alone and together with an authorizing law", async () => {
    const c = client();
    const health = await c.searchSecondaryLaws({ regulator: "משרד הבריאות", limit: 3 });
    expect(health.results).toHaveLength(3);
    expect(health.results.every((x) => x.regulators.some((g) => g.name === "משרד הבריאות"))).toBe(true);
    const both = await c.searchSecondaryLaws({ authorizing_law_id: 2000985, regulator: "חקלאות", limit: 3 });
    expect(both).toMatchObject({ total_matches: 2, returned: 2, next_offset: null });
    expect(both.results.map((x) => x.secondary_law_id)).toEqual([2233763, 2078140]);
    for (const x of both.results) {
      expect(x.authorizing_laws.some((a) => a.law_id === 2000985)).toBe(true);
      expect(x.regulators.some((g) => g.name?.includes("חקלאות"))).toBe(true);
    }
  });

  it("supports emergency, publication, committee and other statutory action filters", async () => {
    const c = client();
    const emergency = await c.searchSecondaryLaws({ emergency_only: true, published_only: true, limit: 2, offset: 1 });
    expect(emergency.results.map((x) => x.secondary_law_id)).toEqual([2211297, 2210803]);
    expect(emergency.results.every((x) => x.emergency && x.published !== null)).toBe(true);
    const other = await c.searchSecondaryLaws({ committee_id: 4310, include_other_actions: true, limit: 3 });
    expect(other.results[0]).toMatchObject({ secondary_law_id: 2248886, committee_id: 4310, type: "פעולה אחרת על פי חוק" });
    expect(await c.searchSecondaryLaws({ query: "אאאבבבגגג", limit: 3 })).toMatchObject({ total_matches: 0, results: [], next_offset: null });
  });

  it("returns committee proceedings, publication details and document links", async () => {
    const d = await client().getSecondaryLaw(2233763);
    expect(d).toMatchObject({
      secondary_law_id: 2233763,
      status: "הושלם טיפול",
      completion: "אישור ועדה",
      published: "2025-12-24",
      publication: { magazine_number: "12141", page_number: "446" },
      truncated: [],
    });
    expect(d.authorizing_laws[0]).toMatchObject({ law_id: 2000985, record_type: "law", validity: "תקף" });
    expect(d.timeline.map((e) => [e.kind, e.date])).toEqual([
      ["committee_received", "2025-06-12"],
      ["committee_session", "2025-12-08"],
      ["committee_approved", "2025-12-08"],
      ["published", "2025-12-24"],
    ]);
    expect(d.timeline[1]).toMatchObject({ session_id: 2237483, committee: "ועדת הכלכלה" });
    expect(d.documents.map((x) => x.url)).toEqual([
      "https://fs.knesset.gov.il/25/SecondaryLaw/25_scl_rv_7514358.docx",
      "https://fs.knesset.gov.il/25/SecondaryLaw/25_scl_r_10050214.pdf",
    ]);
  });

  it("connects secondary legislation to plenum votes and related instruments", async () => {
    const c = client();
    const covid = await c.getSecondaryLaw(2160191);
    expect(covid.authorizing_laws).toHaveLength(1);
    expect(covid.timeline.map((e) => e.kind)).toEqual(["published", "committee_received", "plenum_session", "plenum_vote"]);
    expect(covid.timeline[3]).toMatchObject({ vote_id: 34539, for_meaning: "לאשר את חקיקת המשנה" });
    expect(covid.documents[0]!.url).toBe("https://fs.knesset.gov.il/24/SecondaryLaw/24_scl_r_603856.pdf");
    expect(covid.caveats.length).toBeGreaterThan(0);

    const amendment = await c.getSecondaryLaw(2226003);
    expect(amendment.related_legislation[0]).toMatchObject({ direction: "refers_to", id: 2128068, record_type: "secondary_law", relation: "מתקן" });
    const original = await c.getSecondaryLaw(2128068);
    expect(original.related_legislation[0]).toMatchObject({ direction: "referred_to_by", id: 2226003, record_type: "secondary_law" });
    expect(original.authorizing_laws).toContainEqual({ law_id: 2020845, name: null, validity: null, record_type: "unknown" });
  });

  it("rejects unknown ids and invalid searches", async () => {
    const c = client();
    await expect(c.getSecondaryLaw(999999999)).rejects.toThrow(/No secondary law with id 999999999/);
    await expect(c.searchSecondaryLaws({ authorizing_law_id: 999999999 })).rejects.toThrow(/No law with id 999999999/);
    const offline = new KnessetClient({ fetch: noNetwork });
    await expect(offline.searchSecondaryLaws({ published_from: "2025-02-30" })).rejects.toThrow(/valid YYYY-MM-DD/);
    await expect(offline.searchSecondaryLaws({ published_from: "2025-02-02", published_to: "2025-02-01" })).rejects.toThrow(/must not be before/);
    await expect(offline.searchSecondaryLaws({ offset: -1 })).rejects.toThrow(/offset/);
    await expect(offline.getSecondaryLaw(0)).rejects.toThrow(/positive integer/);
  });
});
