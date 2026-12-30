import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { BILL_SUBTYPES, DEFAULT_STATS_VOTES, KnessetClient, MAX_STATS_VOTES, MEMBER_VOTE_FILTERS, SECONDARY_LAW_KINDS, SECONDARY_LAW_SORTS, VERSION, type KnessetClientOptions, type MemberVoteFilter } from "./lib/knesset.js";

const json = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  structuredContent: value as Record<string, unknown>,
});

const fail = (err: unknown) => ({
  isError: true,
  content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }],
});

function safe<A>(fn: (args: A) => unknown | Promise<unknown>) {
  return async (args: A) => {
    try {
      return json(await fn(args));
    } catch (err) {
      return fail(err);
    }
  };
}

const isoDate = (what: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD").describe(what);
const knessetNum = z.number().int().min(1).max(60).describe("Knesset term number, e.g. 25 or 26 (default: the current Knesset)");
const limit = (def: number) => z.number().int().min(1).max(100).optional().describe(`Max results, 1-100 (default ${def})`);
const personId = z.number().int().min(1).describe("Knesset person id (find it with search_members)");

const resource = (uri: URL, value: unknown) => ({
  contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(value, null, 2) }],
});

const idParam = (value: string | string[], what: string): number => {
  const n = Number(Array.isArray(value) ? value[0] : value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`Invalid ${what}: ${value}`);
  return n;
};

/**
 * Build the MCP server. Pass client options, or an existing KnessetClient to share
 * its response cache across server instances (the stateless HTTP transport does this).
 */
export function createServer(options: KnessetClientOptions | KnessetClient = {}): McpServer {
  const server = new McpServer({ name: "knesset-mcp", version: VERSION });
  const knesset = options instanceof KnessetClient ? options : new KnessetClient(options);

  server.registerTool(
    "get_knesset_overview",
    {
      title: "Knesset overview",
      description:
        "Snapshot of the current Knesset: term number and start date, seats per faction (סיעה), number of bills (total, private members' bills, passed their third reading), active committees, committee sessions in the next 7 days and the latest plenum session. A good first call.",
      inputSchema: {},
    },
    safe(() => knesset.getOverview()),
  );

  server.registerTool(
    "list_factions",
    {
      title: "Knesset factions",
      description: "Factions (סיעות) of a Knesset term. For the current Knesset each current faction includes its number of members (seats). Former factions are hidden unless include_former is true.",
      inputSchema: {
        knesset_num: knessetNum.optional(),
        include_former: z.boolean().optional().describe("Include factions that no longer exist (default false)"),
      },
    },
    safe((a: { knesset_num?: number; include_former?: boolean }) => knesset.listFactions(a)),
  );

  server.registerTool(
    "search_members",
    {
      title: "Search Knesset members",
      description:
        "Find Knesset members and ministers by Hebrew name (first name, last name or both, any order, e.g. 'נתניהו', 'בנימין נתניהו'). Returns person_id (use it with get_member, search_bills and search_queries), current faction and current roles (minister, committee chair/member, Knesset speaker...). Searches current members by default.",
      inputSchema: {
        query: z.string().min(1).describe("Hebrew name or part of it; several words must all match"),
        current_only: z.boolean().optional().describe("Only people currently serving (default true); set false to include former members"),
        limit: limit(20),
      },
    },
    safe((a: { query: string; current_only?: boolean; limit?: number }) => knesset.searchMembers(a.query, a)),
  );

  server.registerTool(
    "get_member",
    {
      title: "Knesset member profile",
      description:
        "Profile of one person: current faction and roles (ministerial offices with ministry, committee positions), every faction and Knesset term served, number of bills initiated and parliamentary questions asked, the five most recently updated bills they initiated and their earlier roles.",
      inputSchema: { person_id: personId },
    },
    safe(({ person_id }: { person_id: number }) => knesset.getMember(person_id)),
  );

  server.registerTool(
    "search_bills",
    {
      title: "Search bills",
      description:
        "Search bills (הצעות חוק) by Hebrew words in the title, Knesset term, kind (government / private members' / committee), legislative status text (e.g. 'קריאה ראשונה', 'התקבלה בקריאה שלישית'), or initiator (the 150 most recent bills they initiated). Newest activity first. Returns status, handling committee and law number. With no filters it lists the current Knesset's most recently updated bills.",
      inputSchema: {
        query: z.string().optional().describe("Hebrew words that must all appear in the bill's name"),
        knesset_num: knessetNum.optional(),
        kind: z.enum(Object.keys(BILL_SUBTYPES) as [keyof typeof BILL_SUBTYPES, ...(keyof typeof BILL_SUBTYPES)[]]).optional().describe("government, private (private member's bill) or committee"),
        status: z.string().optional().describe("Text contained in the status, e.g. 'קריאה ראשונה' (see list_bill_statuses)"),
        passed_only: z.boolean().optional().describe("Only bills that passed their third reading, i.e. became law (ignores status)"),
        initiator_person_id: personId.optional(),
        limit: limit(20),
      },
    },
    safe((a: Parameters<KnessetClient["searchBills"]>[0]) => knesset.searchBills(a)),
  );

  server.registerTool(
    "get_bill",
    {
      title: "Bill details",
      description: "Full record of one bill: name, kind, status, handling committee, law number and publication details (Reshumot), initiators and co-signers with names, and links to the bill documents.",
      inputSchema: { bill_id: z.number().int().min(1).describe("Bill id (find it with search_bills)") },
    },
    safe(({ bill_id }: { bill_id: number }) => knesset.getBill(bill_id)),
  );

  server.registerTool(
    "get_bill_history",
    {
      title: "Bill legislative history",
      description:
        "Chronological legislative timeline of one bill: every committee session (with committee name and stage status), plenum appearance and reading (flagging whether it was discussed), plenum vote, and Reshumot publication, plus historical name changes across readings, split/merged related bills, and former initiators who withdrew.",
      inputSchema: { bill_id: z.number().int().min(1).describe("Bill id (find it with search_bills)") },
    },
    safe(({ bill_id }: { bill_id: number }) => knesset.getBillHistory(bill_id)),
  );

  server.registerTool(
    "list_bill_statuses",
    {
      title: "Bill statuses",
      description: "All legislative statuses a bill can have (e.g. 'אושרה בוועדה לקריאה ראשונה', 'התקבלה בקריאה שלישית') with their ids, to use as the `status` filter of search_bills.",
      inputSchema: {},
    },
    safe(() => knesset.listBillStatuses()),
  );

  server.registerTool(
    "list_committees",
    {
      title: "Knesset committees",
      description: "Committees of a Knesset term (standing, special, joint, sub-committees) with type, parent committee and contact email. Only currently active committees unless current_only is false.",
      inputSchema: {
        knesset_num: knessetNum.optional(),
        current_only: z.boolean().optional().describe("Only active committees (default true)"),
      },
    },
    safe((a: { knesset_num?: number; current_only?: boolean }) => knesset.listCommittees(a)),
  );

  server.registerTool(
    "get_committee",
    {
      title: "Committee members and chairs",
      description:
        "One committee (ועדה) and who sits on it: chair(s), members, substitute members (ממלא מקום) and observers, each with their faction, seats per faction, members who left, the total number of sessions and (for an active committee) the next five sessions. Membership is as of today for an active committee and as of its last day for a former one; pass as_of to see the committee on any other day.",
      inputSchema: {
        committee_id: z.number().int().min(1).describe("Committee id (find it with list_committees)"),
        as_of: isoDate("Membership on this Israeli date, YYYY-MM-DD (default: today, or the last day of a former committee)").optional(),
        include_former: z.boolean().optional().describe("List members who left before as_of with their dates (default false: only their number)"),
      },
    },
    safe((a: { committee_id: number; as_of?: string; include_former?: boolean }) => knesset.getCommittee(a.committee_id, a)),
  );

  server.registerTool(
    "get_committee_sessions",
    {
      title: "Committee sessions",
      description:
        "Committee sessions in a date range (Israel time), earliest first, with committee name, start time, location, status and links. Defaults to the next 7 days from today. Set include_items to also return each session's agenda (bills and topics). Range is limited to 62 days.",
      inputSchema: {
        committee_id: z.number().int().min(1).optional().describe("Only this committee (see list_committees)"),
        from_date: isoDate("First day, YYYY-MM-DD (default: today in Israel)").optional(),
        to_date: isoDate("Last day, inclusive (default: from_date + 7 days)").optional(),
        include_items: z.boolean().optional().describe("Include the agenda items of each session (default false)"),
        limit: limit(50),
      },
    },
    safe((a: Parameters<KnessetClient["getCommitteeSessions"]>[0]) => knesset.getCommitteeSessions(a)),
  );

  server.registerTool(
    "get_plenum_sessions",
    {
      title: "Plenum sessions",
      description: "Plenum (מליאה) sessions in a date range, latest first. Defaults to the last 30 days up to today (Israel time).",
      inputSchema: {
        from_date: isoDate("First day, YYYY-MM-DD (default: 30 days before to_date)").optional(),
        to_date: isoDate("Last day, inclusive (default: today in Israel)").optional(),
        limit: limit(30),
      },
    },
    safe((a: Parameters<KnessetClient["getPlenumSessions"]>[0]) => knesset.getPlenumSessions(a)),
  );

  server.registerTool(
    "search_laws",
    {
      title: "Search Israeli laws",
      description: "Search the Knesset's register of Israeli laws (חוקי מדינת ישראל) by Hebrew words in the name. Filter to Basic Laws (חוקי יסוד) or laws still in force. Returns publication dates, latest amendment and validity.",
      inputSchema: {
        query: z.string().optional().describe("Hebrew words that must all appear in the law's name, e.g. 'חוק החינוך'"),
        basic_only: z.boolean().optional().describe("Only Basic Laws (חוקי יסוד)"),
        valid_only: z.boolean().optional().describe("Only laws currently in force (תקף)"),
        limit: limit(20),
      },
    },
    safe((a: Parameters<KnessetClient["searchLaws"]>[0]) => knesset.searchLaws(a)),
  );

  server.registerTool(
    "search_queries",
    {
      title: "Search parliamentary questions",
      description:
        "Search parliamentary questions (שאילתות) put to ministers: by Hebrew words in the subject, asking member, ministry name (e.g. 'משרד הבריאות'), Knesset term or status (e.g. 'נענתה'). Newest first (all Knesset terms unless filtered). Shows who asked which ministry, when, and whether and when it was answered.",
      inputSchema: {
        query: z.string().optional().describe("Hebrew words that must all appear in the subject"),
        person_id: personId.optional(),
        ministry: z.string().optional().describe("Text contained in the ministry's name"),
        status: z.string().optional().describe("Text contained in the status, e.g. 'נענתה'"),
        knesset_num: knessetNum.optional(),
        limit: limit(20),
      },
    },
    safe((a: Parameters<KnessetClient["searchQueries"]>[0]) => knesset.searchQueries(a)),
  );

  server.registerTool(
    "search_secondary_laws",
    {
      title: "Search secondary legislation",
      description:
        "Search Israeli secondary legislation (חקיקת משנה): regulations (תקנות), orders (צווים), rules, notices and decisions, by Hebrew title words, authorizing law (authorizing_law_id from search_laws), regulator or ministry, committee, Knesset term, kind, status, emergency flag and publication dates. Returns the authorizing laws, responsible bodies and Reshumot publication, with next_offset for further pages. Searches all Knesset terms unless filtered. These records do not establish current legal validity.",
      inputSchema: {
        query: z.string().max(300).optional().describe("Hebrew words that must all appear in the title, e.g. 'תקנות התעבורה'"),
        knesset_num: z.number().int().min(1).max(60).optional().describe("Knesset term number (default: all terms)"),
        authorizing_law_id: z.number().int().min(1).optional().describe("Only instruments made under this law (law_id from search_laws)"),
        regulator: z.string().max(200).optional().describe("Text in the name of the responsible body, e.g. 'משרד הבריאות'"),
        committee_id: z.number().int().min(1).optional().describe("Only instruments handled by this committee (see list_committees)"),
        kind: z.enum(Object.keys(SECONDARY_LAW_KINDS) as [keyof typeof SECONDARY_LAW_KINDS, ...(keyof typeof SECONDARY_LAW_KINDS)[]]).optional().describe("Type of instrument: regulation, order, rules, decision, notice, declaration or other"),
        status: z.string().max(200).optional().describe("Text contained in the status, e.g. 'לדיון בוועדה' or 'פורסם ברשומות'"),
        emergency_only: z.boolean().optional().describe("Only instruments marked as emergency"),
        published_only: z.boolean().optional().describe("Only instruments with a Reshumot publication date"),
        published_from: isoDate("First publication day, inclusive (YYYY-MM-DD, Israel time)").optional(),
        published_to: isoDate("Last publication day, inclusive (YYYY-MM-DD, Israel time)").optional(),
        include_other_actions: z.boolean().optional().describe("Also include statutory reports and other actions under a law (default false)"),
        sort: z.enum(SECONDARY_LAW_SORTS).optional().describe("updated: most recently updated first; published: latest publication first, published instruments only. Default published when a publication filter is set, otherwise updated"),
        limit: limit(20),
        offset: z.number().int().min(0).max(1000).optional().describe("Number of results to skip; use next_offset from the previous response (default 0)"),
      },
    },
    safe((a: Parameters<KnessetClient["searchSecondaryLaws"]>[0]) => knesset.searchSecondaryLaws(a)),
  );

  server.registerTool(
    "get_secondary_law",
    {
      title: "Secondary legislation details",
      description:
        "Full record of one instrument of secondary legislation (חקיקת משנה): status, authorizing laws, responsible regulators, documents, a chronological timeline of committee and plenum sessions, approvals, votes and Reshumot publication, and the related legislation it changed or that changed it.",
      inputSchema: { secondary_law_id: z.number().int().min(1).describe("Secondary legislation id (find it with search_secondary_laws)") },
    },
    safe(({ secondary_law_id }: { secondary_law_id: number }) => knesset.getSecondaryLaw(secondary_law_id)),
  );

  // ---- resources --------------------------------------------------------------------

  server.registerTool(
    "search_plenum_votes",
    {
      title: "Search plenum votes",
      description:
        "Plenum (מליאה) votes (הצבעות), newest first, back to 2003: by Hebrew words in the vote title, a date range, or bill_id to get every plenum vote on one bill (its preliminary, first, second and third readings). Returns vote_id (use it with get_plenum_vote), date, title, voting method and what 'for' and 'against' meant.",
      inputSchema: {
        query: z.string().optional().describe("Hebrew words that must all appear in the vote title, e.g. 'שירות ביטחון'"),
        from_date: isoDate("First day, inclusive (YYYY-MM-DD, Israel time)").optional(),
        to_date: isoDate("Last day, inclusive (YYYY-MM-DD, Israel time)").optional(),
        bill_id: z.number().int().min(1).optional().describe("Only votes on this bill (bill_id from search_bills / get_bill)"),
        limit: limit(20),
      },
    },
    safe((a: { query?: string; from_date?: string; to_date?: string; bill_id?: number; limit?: number }) => knesset.searchPlenumVotes(a)),
  );

  server.registerTool(
    "get_plenum_vote",
    {
      title: "Plenum vote result",
      description:
        "One plenum vote in full: the tally (for / against / abstain / present / absent), the outcome by count, a per-faction breakdown using each member's faction on the day of the vote, and how every member voted. Set include_members false for just the tally and factions.",
      inputSchema: {
        vote_id: z.number().int().min(1).describe("Plenum vote id (from search_plenum_votes or get_member_votes)"),
        include_members: z.boolean().optional().describe("List each member's vote (default true)"),
      },
    },
    safe((a: { vote_id: number; include_members?: boolean }) => knesset.getPlenumVote(a.vote_id, a)),
  );

  server.registerTool(
    "get_member_votes",
    {
      title: "Member voting record",
      description:
        "A member's plenum voting record, newest first: each vote's title, date and how they voted, plus totals of for / against / abstain / absent in the same date range. Filter by date range or by result (e.g. only the votes they opposed).",
      inputSchema: {
        person_id: personId,
        from_date: isoDate("First day, inclusive (YYYY-MM-DD, Israel time)").optional(),
        to_date: isoDate("Last day, inclusive (YYYY-MM-DD, Israel time)").optional(),
        result: z.enum(MEMBER_VOTE_FILTERS).optional().describe("Only votes where the member voted this way"),
        limit: limit(20),
      },
    },
    safe((a: { person_id: number; from_date?: string; to_date?: string; result?: MemberVoteFilter; limit?: number }) => knesset.getMemberVotes(a.person_id, a)),
  );

  server.registerTool(
    "get_member_vote_stats",
    {
      title: "Member voting statistics and faction loyalty",
      description:
        "Voting-behaviour statistics of a member over a date range or a Knesset term: votes cast for / against / abstain, participation and non-participation in the votes that have per-member records (with the average turnout for context), and faction loyalty: how often they voted with the majority of their own faction colleagues on that day, per faction if they switched, plus the most recent votes where they broke from the faction line. Defaults to the current Knesset term; analyses the newest max_votes votes. Read the caveats in the result before drawing conclusions.",
      inputSchema: {
        person_id: personId,
        from_date: isoDate("First day, inclusive (YYYY-MM-DD, Israel time; default: start of the current Knesset, or of the member's term in knesset_num)").optional(),
        to_date: isoDate("Last day, inclusive (YYYY-MM-DD, Israel time; default: today, or the end of the member's term in knesset_num)").optional(),
        knesset_num: knessetNum.optional().describe("Limit to the member's factions in this Knesset term and default the range to their time in it"),
        max_votes: z
          .number()
          .int()
          .min(1)
          .max(MAX_STATS_VOTES)
          .optional()
          .describe(`Newest plenum votes in the range to analyse, 1-${MAX_STATS_VOTES} (default ${DEFAULT_STATS_VOTES}); larger values are slower`),
      },
    },
    safe((a: { person_id: number; from_date?: string; to_date?: string; knesset_num?: number; max_votes?: number }) => knesset.getMemberVoteStats(a.person_id, a)),
  );

  server.registerResource(
    "overview",
    "knesset://overview",
    { title: "Knesset overview", description: "Current Knesset snapshot (same as get_knesset_overview).", mimeType: "application/json" },
    async (uri) => resource(uri, await knesset.getOverview()),
  );

  server.registerResource(
    "factions",
    "knesset://factions",
    { title: "Current factions", description: "Factions of the current Knesset with their seat counts.", mimeType: "application/json" },
    async (uri) => resource(uri, await knesset.listFactions()),
  );

  server.registerResource(
    "committees",
    "knesset://committees",
    { title: "Active committees", description: "Active committees of the current Knesset.", mimeType: "application/json" },
    async (uri) => resource(uri, await knesset.listCommittees()),
  );

  server.registerResource(
    "bill-statuses",
    "knesset://bill-statuses",
    { title: "Bill statuses", description: "Every legislative status a bill can have.", mimeType: "application/json" },
    async (uri) => resource(uri, await knesset.listBillStatuses()),
  );

  server.registerResource(
    "member",
    new ResourceTemplate("knesset://member/{id}", { list: undefined }),
    { title: "Knesset member profile", description: "Profile of a Knesset person by id (same as get_member).", mimeType: "application/json" },
    async (uri, { id }) => resource(uri, await knesset.getMember(idParam(id, "person id"))),
  );

  server.registerResource(
    "bill",
    new ResourceTemplate("knesset://bill/{id}", { list: undefined }),
    { title: "Bill details", description: "Full record of a bill by id (same as get_bill).", mimeType: "application/json" },
    async (uri, { id }) => resource(uri, await knesset.getBill(idParam(id, "bill id"))),
  );

  server.registerResource(
    "bill-history",
    new ResourceTemplate("knesset://bill/{id}/history", { list: undefined }),
    { title: "Bill legislative history", description: "Chronological timeline, name changes and split/merged bills of a bill by id (same as get_bill_history).", mimeType: "application/json" },
    async (uri, { id }) => resource(uri, await knesset.getBillHistory(idParam(id, "bill id"))),
  );

  server.registerResource(
    "committee",
    new ResourceTemplate("knesset://committee/{id}", { list: undefined }),
    { title: "Committee members", description: "A committee with its chairs, members and seats per faction by id (same as get_committee).", mimeType: "application/json" },
    async (uri, { id }) => resource(uri, await knesset.getCommittee(idParam(id, "committee id"))),
  );

  server.registerResource(
    "vote",
    new ResourceTemplate("knesset://vote/{id}", { list: undefined }),
    { title: "Plenum vote", description: "Tally, faction breakdown and member votes of a plenum vote by id (same as get_plenum_vote).", mimeType: "application/json" },
    async (uri, { id }) => resource(uri, await knesset.getPlenumVote(idParam(id, "vote id"))),
  );

  server.registerResource(
    "secondary-law",
    new ResourceTemplate("knesset://secondary-law/{id}", { list: undefined }),
    { title: "Secondary legislation", description: "Secondary legislation details, timeline and documents by id (same as get_secondary_law).", mimeType: "application/json" },
    async (uri, { id }) => resource(uri, await knesset.getSecondaryLaw(idParam(id, "secondary law id"))),
  );

  return server;
}
