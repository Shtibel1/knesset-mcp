import { TtlCache } from "./cache.js";
import { addDays, dayStart, isIsoDate, israelToday } from "./dates.js";
import { and, buildQueryString, containsAll, idsFilter, odataString, type ODataQuery } from "./odata.js";
import { VERSION } from "../version.js";

export { VERSION };

export const DEFAULT_BASE_URL = "https://knesset.gov.il/OdataV4/ParliamentInfo";
export const DEFAULT_USER_AGENT = `knesset-mcp/${VERSION} (+https://github.com/Shtibel1/knesset-mcp)`;
export const DEFAULT_TIMEOUT_MS = 20_000;
export const DEFAULT_RETRIES = 2;
export const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
export const DEFAULT_REFERENCE_CACHE_TTL_MS = 12 * 60 * 60_000;
export const DEFAULT_CACHE_MAX_ENTRIES = 256;
/** The OData service never returns more than 100 rows per request. */
export const PAGE_SIZE = 100;
export const MAX_LIMIT = 100;
export const MAX_SESSION_DAYS = 62;
/** Bills of one initiator considered by search_bills (newest first); keeps the request URL short. */
export const MAX_INITIATOR_BILLS = 150;
export const SOURCE = "Israeli Knesset open data (הכנסת, מידע פרלמנטרי), knesset.gov.il/OdataV4/ParliamentInfo";

/** Position ids with a fixed meaning in KNS_Position. */
export const POSITION_FACTION_MEMBER = 54;

export const BILL_SUBTYPES = { government: 53, private: 54, committee: 55 } as const;
export type BillKind = keyof typeof BILL_SUBTYPES;
/** KNS_Status id for "התקבלה בקריאה שלישית" (passed its third reading). */
export const STATUS_PASSED = 118;

/** KNS_PlenumVoteResult.ResultCode values. */
export const VOTE_RESULTS = { present: 6, for: 7, against: 8, abstain: 9, absent: 10, voted: 11 } as const;
export type VoteResult = keyof typeof VOTE_RESULTS;
/** Results a member's voting record can be filtered by. */
export const MEMBER_VOTE_FILTERS = ["for", "against", "abstain", "absent"] as const;
export type MemberVoteFilter = (typeof MEMBER_VOTE_FILTERS)[number];
const RESULT_BY_CODE = new Map<number, VoteResult>(Object.entries(VOTE_RESULTS).map(([k, v]) => [v, k as VoteResult]));
const RESULT_ORDER: VoteResult[] = ["for", "against", "abstain", "present", "voted", "absent"];

/** Votes get_member_vote_stats analyses by default / at most (newest first). */
export const DEFAULT_STATS_VOTES = 300;
export const MAX_STATS_VOTES = 1000;
/** A faction line needs at least this many other faction members casting a vote. */
export const FACTION_LINE_MIN_VOTERS = 2;
/**
 * Faction colleagues (plus the member) in one `$expand` filter: the server returns at most 100 rows of an
 * expanded collection, and the id list must keep the request under its ~2 KB limit.
 */
const MAX_FACTION_MATES = 100;
const MAX_DEPARTURES = 20;

/** Committee roles, derived from KNS_Position ids, in display order. */
export const COMMITTEE_ROLES = ["chair", "member", "substitute", "observer", "other"] as const;
export type CommitteeRole = (typeof COMMITTEE_ROLES)[number];
const COMMITTEE_ROLE_ORDER: readonly CommitteeRole[] = COMMITTEE_ROLES;
/** 41 יו"ר ועדה, 42/66 חבר/ת ועדה, 67 מ"מ חבר ועדה, 663 משקיף ועדה. */
const COMMITTEE_ROLE_BY_POSITION = new Map<number, CommitteeRole>([
  [41, "chair"],
  [42, "member"],
  [66, "member"],
  [67, "substitute"],
  [663, "observer"],
]);

export class KnessetApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "KnessetApiError";
  }
}

export interface KnessetClientOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  userAgent?: string;
  timeoutMs?: number;
  retries?: number;
  /** Delay before retry n is n * retryDelayMs. Default 400 ms. */
  retryDelayMs?: number;
  /** TTL for query results. 0 disables all caching. Default 5 minutes. */
  cacheTtlMs?: number;
  /** TTL for reference tables (statuses, positions, ministries, Knesset terms). Default 12 hours (0 when caching is disabled). */
  referenceCacheTtlMs?: number;
  cacheMaxEntries?: number;
  /** Clock, for tests. */
  now?: () => Date;
}

type Row = Record<string, any>;

interface Page {
  rows: Row[];
  count?: number;
}

const date10 = (v: unknown): string | null => (typeof v === "string" && v.length >= 10 ? v.slice(0, 10) : null);
const dateTime = (v: unknown): string | null => (typeof v === "string" && v.length >= 16 ? v.slice(0, 16) : null);
const clip = (v: string | null, max: number): string | null => (v !== null && v.length > max ? `${v.slice(0, max - 1)}…` : v);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
/** Roll-call (שמית) votes are stored at midnight with no time of day. */
const voteTime = (v: unknown): string | null => (typeof v === "string" && v.length >= 16 && !v.slice(11).startsWith("00:00:00") ? v.slice(11, 16) : null);

function validateRange(from?: string, to?: string): void {
  for (const d of [from, to]) if (d !== undefined && !isIsoDate(d)) throw new KnessetApiError("from_date and to_date must be valid YYYY-MM-DD dates");
  if (from && to && to < from) throw new KnessetApiError("to_date must not be before from_date");
}

/** `field ge <from> and field lt <day after to>`, in Israeli day boundaries; either side optional. */
function dateRange(field: string, from?: string, to?: string): (string | undefined)[] {
  return [from ? `${field} ge ${dayStart(from)}` : undefined, to ? `${field} lt ${dayStart(addDays(to, 1))}` : undefined];
}

type Tally = Record<VoteResult, number>;
type CastVote = "for" | "against" | "abstain";
const CAST: readonly VoteResult[] = ["for", "against", "abstain"];
const isCast = (r: VoteResult | undefined): r is CastVote => r !== undefined && CAST.includes(r);
const pct = (part: number, whole: number): number | null => (whole > 0 ? Math.round((1000 * part) / whole) / 10 : null);

/** A "faction member" (PositionID 54) record: who sat in which faction from when to when (Israeli dates). */
interface FactionStint {
  person_id: number;
  faction_id: number;
  faction: string | null;
  knesset_num: number | null;
  start: string;
  finish: string | null;
}
const stintFrom = (r: Row): FactionStint | null => {
  const start = date10(r.StartDate);
  if (!start || r.FactionID == null) return null;
  return { person_id: r.PersonID, faction_id: r.FactionID, faction: text(r.FactionName), knesset_num: r.KnessetNum ?? null, start, finish: date10(r.FinishDate) };
};
const covers = (s: FactionStint, day: string) => s.start <= day && (s.finish === null || s.finish >= day);
/** The stint covering a day; on a switch day both cover it, and the newer one wins. */
const stintOn = (stints: readonly FactionStint[], day: string): FactionStint | undefined =>
  stints.filter((s) => covers(s, day)).sort((a, b) => b.start.localeCompare(a.start))[0];

/** How a member's faction colleagues voted on one vote, counting each colleague once (some hold several records of the same faction). */
function factionTally(mates: readonly FactionStint[], stint: FactionStint, day: string, results: ReadonlyMap<number, VoteResult>, personId: number): Record<CastVote, number> {
  const seen = new Set<number>();
  const out: Record<CastVote, number> = { for: 0, against: 0, abstain: 0 };
  for (const m of mates) {
    if (m.person_id === personId || seen.has(m.person_id) || m.faction_id !== stint.faction_id || !covers(m, day)) continue;
    seen.add(m.person_id);
    const r = results.get(m.person_id);
    if (isCast(r)) out[r]++;
  }
  return out;
}

/** Most common cast vote among `counts`, or null when fewer than `min` voted or the top two tie. */
export function factionLine(counts: Record<CastVote, number>, min = FACTION_LINE_MIN_VOTERS): CastVote | null {
  const ranked = (Object.entries(counts) as [CastVote, number][]).sort((a, b) => b[1] - a[1]);
  const total = ranked.reduce((s, [, n]) => s + n, 0);
  if (total < min || ranked[0]![1] === ranked[1]![1]) return null;
  return ranked[0]![0];
}
const emptyTally = (): Tally => ({ for: 0, against: 0, abstain: 0, present: 0, voted: 0, absent: 0 });


export interface RelatedBillRef {
  bill_id: number;
  name: string | null;
  knesset_num: number | null;
  status: string | null;
}

export type BillHistoryEvent =
  | {
      kind: "committee_session";
      date: string | null;
      time: string | null;
      session_id: number;
      committee_id: number | null;
      committee: string | null;
      status_id: number | null;
      status: string | null;
      session_type: string | null;
      location: string | null;
      url: string | null;
    }
  | {
      kind: "plenum_session";
      date: string | null;
      time: string | null;
      session_id: number;
      session_number: number | null;
      session_name: string | null;
      status_id: number | null;
      status: string | null;
      is_discussion: boolean;
    }
  | {
      kind: "plenum_vote";
      date: string | null;
      time: string | null;
      vote_id: number;
      session_id: number | null;
      method: string | null;
      title: string | null;
      for_meaning: string | null;
      against_meaning: string | null;
    }
  | {
      kind: "published";
      date: string;
      time: null;
      publication_series: string | null;
      magazine_number: number | null;
      page_number: number | null;
    };

const HISTORY_KIND_ORDER: Record<BillHistoryEvent["kind"], number> = {
  committee_session: 0,
  plenum_session: 1,
  plenum_vote: 2,
  published: 3,
};

const timeOf = (v: unknown): string | null => (typeof v === "string" && v.length >= 16 ? v.slice(11, 16) : null);

function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}


/** KNS_SecondaryLaw.ClassificationID values. */
export const SECONDARY_LAW_KINDS = {
  declaration: 6021,
  notice: 6022,
  decision: 6023,
  rules: 6024,
  order: 6025,
  regulation: 6026,
  other: 6028,
} as const;
export type SecondaryLawKind = keyof typeof SECONDARY_LAW_KINDS;
export const SECONDARY_LAW_SORTS = ["updated", "published"] as const;
/** Link rows (which can repeat the same instrument) read at most for one linked secondary-law search. */
const MAX_SECONDARY_LINK_SCAN = 2000;

export interface SecondaryLawSearchOptions {
  query?: string;
  knesset_num?: number;
  authorizing_law_id?: number;
  regulator?: string;
  committee_id?: number;
  kind?: SecondaryLawKind;
  status?: string;
  emergency_only?: boolean;
  published_only?: boolean;
  published_from?: string;
  published_to?: string;
  include_other_actions?: boolean;
  sort?: (typeof SECONDARY_LAW_SORTS)[number];
  limit?: number;
  offset?: number;
}

const SECONDARY_FIELDS = [
  "Id", "KnessetNum", "Name", "TypeID", "TypeDesc", "ClassificationID", "ClassificationDesc",
  "StatusID", "StatusName", "CommitteeID", "IsEmergency", "PublicationDate", "MagazineNumber",
  "PageNumber", "PublicationSeriesDesc", "LastUpdatedDate",
];
const positiveId = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;
const idOrNull = (v: unknown): number | null => (positiveId(v) ? v : null);
function requireId(v: number, what: string): void {
  if (!positiveId(v)) throw new KnessetApiError(`${what} must be a positive integer`);
}

export interface SecondaryLawEvent {
  kind: "committee_received" | "committee_approved" | "approved_without_discussion" | "secretary_received" | "plenum_approved" | "committee_session" | "plenum_session" | "plenum_vote" | "published";
  date: string | null;
  time: string | null;
  [key: string]: unknown;
}

export class KnessetClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly retryDelayMs: number;
  private readonly cache: TtlCache<Page>;
  private readonly cacheTtlMs: number;
  private readonly referenceTtlMs: number;
  private readonly now: () => Date;

  constructor(options: KnessetClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? fetch;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.retries = options.retries ?? DEFAULT_RETRIES;
    this.retryDelayMs = options.retryDelayMs ?? 400;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.referenceTtlMs = options.referenceCacheTtlMs ?? (this.cacheTtlMs > 0 ? DEFAULT_REFERENCE_CACHE_TTL_MS : 0);
    this.now = options.now ?? (() => new Date());
    this.cache = new TtlCache<Page>(this.cacheTtlMs, options.cacheMaxEntries ?? DEFAULT_CACHE_MAX_ENTRIES, () => this.now().getTime());
  }

  get cacheSize(): number {
    return this.cache.size;
  }

  /** One OData request (at most 100 rows). Cached; identical concurrent calls share one request. */
  async query(entity: string, q: ODataQuery = {}, ttlMs: number = this.cacheTtlMs): Promise<Page> {
    const url = `${this.baseUrl}/${entity}?${buildQueryString({ top: PAGE_SIZE, ...q })}`;
    return this.cache.getOrCreate(url, () => this.fetchPage(url), ttlMs);
  }

  /** Follow $skip until `max` rows (or the end). */
  async queryAll(entity: string, q: ODataQuery = {}, max = 1000, ttlMs: number = this.cacheTtlMs): Promise<Row[]> {
    const rows: Row[] = [];
    for (let skip = 0; rows.length < max; skip += PAGE_SIZE) {
      const page = await this.query(entity, { ...q, top: PAGE_SIZE, skip }, ttlMs);
      rows.push(...page.rows);
      if (page.rows.length < PAGE_SIZE) break;
    }
    return rows.slice(0, max);
  }

  private async fetchPage(url: string): Promise<Page> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, attempt * this.retryDelayMs));
      try {
        return await this.fetchOnce(url);
      } catch (err) {
        lastError = err;
        if (err instanceof KnessetApiError && !err.retryable) throw err;
      }
    }
    throw lastError instanceof Error ? lastError : new KnessetApiError(String(lastError));
  }

  private async fetchOnce(url: string): Promise<Page> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        headers: { Accept: "application/json", "User-Agent": this.userAgent },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new KnessetApiError(`Could not reach the Knesset API: ${(err as Error).message}`, undefined, true);
    }
    const body = await res.text();
    if (!res.ok) {
      let detail = "";
      try {
        detail = (JSON.parse(body) as { error?: { message?: string } }).error?.message ?? "";
      } catch {
        /* not JSON */
      }
      const retryable = res.status >= 500 || res.status === 429;
      throw new KnessetApiError(`Knesset API returned HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`, res.status, retryable);
    }
    let json: { value?: Row[]; "@odata.count"?: number };
    try {
      json = JSON.parse(body);
    } catch {
      throw new KnessetApiError("Knesset API returned a response that is not JSON", res.status, true);
    }
    if (!Array.isArray(json.value)) throw new KnessetApiError("Knesset API returned an unexpected response shape", res.status, false);
    return { rows: json.value, count: json["@odata.count"] };
  }

  // ---- reference tables --------------------------------------------------------------

  private async lookup(entity: string, select: string[], valueField: string, extra?: ODataQuery): Promise<Map<number, string>> {
    const rows = await this.queryAll(entity, { select: ["Id", ...select], orderby: "Id", ...extra }, 2000, this.referenceTtlMs);
    return new Map(rows.map((r) => [r.Id as number, String(r[valueField] ?? "")]));
  }

  statusNames(): Promise<Map<number, string>> {
    return this.lookup("KNS_Status", ["Desc"], "Desc");
  }

  ministryNames(): Promise<Map<number, string>> {
    return this.lookup("KNS_GovMinistry", ["Name"], "Name");
  }

  positionNames(): Promise<Map<number, string>> {
    return this.lookup("KNS_Position", ["Description"], "Description");
  }

  /** Current Knesset term (number, Hebrew name, start date). */
  async currentKnesset(): Promise<{ knesset_num: number; name_he: string | null; started: string | null }> {
    const page = await this.query("KNS_KnessetDates", { filter: "IsCurrent eq true", orderby: "KnessetNum desc", top: 1 }, this.referenceTtlMs);
    const row = page.rows[0];
    if (!row) throw new KnessetApiError("The Knesset API did not report a current Knesset");
    return { knesset_num: row.KnessetNum, name_he: text(row.Name), started: date10(row.PlenumStart) };
  }

  private async knessetNum(requested?: number): Promise<number> {
    return requested ?? (await this.currentKnesset()).knesset_num;
  }

  private async personNames(ids: number[]): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += 100) {
      const rows = await this.queryAll("KNS_Person", { filter: idsFilter("Id", unique.slice(i, i + 100)), select: ["Id", "FirstName", "LastName"] });
      for (const r of rows) out.set(r.Id, `${r.FirstName ?? ""} ${r.LastName ?? ""}`.trim());
    }
    return out;
  }

  private async committeeNames(ids: number[]): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += 100) {
      const rows = await this.queryAll("KNS_Committee", { filter: idsFilter("Id", unique.slice(i, i + 100)), select: ["Id", "Name"] });
      for (const r of rows) out.set(r.Id, r.Name);
    }
    return out;
  }

  // ---- overview / factions -----------------------------------------------------------

  /** Members per current faction of a Knesset term, from "faction member" position records. */
  private async factionMemberCounts(knessetNum: number): Promise<Map<number, number>> {
    const rows = await this.queryAll("KNS_PersonToPosition", {
      filter: and(`PositionID eq ${POSITION_FACTION_MEMBER}`, "IsCurrent eq true", `KnessetNum eq ${knessetNum}`),
      select: ["PersonID", "FactionID"],
      orderby: "Id",
    });
    const seen = new Set<string>();
    const counts = new Map<number, number>();
    for (const r of rows) {
      const key = `${r.PersonID}:${r.FactionID}`;
      if (seen.has(key) || r.FactionID == null) continue;
      seen.add(key);
      counts.set(r.FactionID, (counts.get(r.FactionID) ?? 0) + 1);
    }
    return counts;
  }

  async listFactions(opts: { knesset_num?: number; include_former?: boolean } = {}) {
    const knessetNum = await this.knessetNum(opts.knesset_num);
    const current = (await this.currentKnesset()).knesset_num;
    const rows = await this.queryAll("KNS_Faction", {
      filter: and(`KnessetNum eq ${knessetNum}`, opts.include_former ? undefined : "IsCurrent eq true"),
      orderby: "Name",
    });
    const counts = knessetNum === current ? await this.factionMemberCounts(knessetNum) : new Map<number, number>();
    const factions = rows
      .map((f) => ({
        faction_id: f.Id as number,
        name: f.Name as string,
        knesset_num: f.KnessetNum as number,
        start_date: date10(f.StartDate),
        finish_date: date10(f.FinishDate),
        is_current: Boolean(f.IsCurrent),
        members: knessetNum === current && f.IsCurrent ? (counts.get(f.Id) ?? 0) : null,
      }))
      .sort((a, b) => (b.members ?? -1) - (a.members ?? -1) || a.name.localeCompare(b.name, "he"));
    return {
      knesset_num: knessetNum,
      count: factions.length,
      total_members: knessetNum === current ? factions.reduce((s, f) => s + (f.members ?? 0), 0) : null,
      factions,
      source: SOURCE,
    };
  }

  async getOverview() {
    const knesset = await this.currentKnesset();
    const today = israelToday(this.now());
    const weekEnd = addDays(today, 7);
    const [factions, bills, privateBills, passed, committees, week, plenum] = await Promise.all([
      this.listFactions({ knesset_num: knesset.knesset_num }),
      this.query("KNS_Bill", { filter: and(`KnessetNum eq ${knesset.knesset_num}`, "TypeID eq 2"), select: ["Id"], top: 1, count: true }),
      this.query("KNS_Bill", { filter: and(`KnessetNum eq ${knesset.knesset_num}`, `SubTypeID eq ${BILL_SUBTYPES.private}`), select: ["Id"], top: 1, count: true }),
      this.query("KNS_Bill", { filter: and(`KnessetNum eq ${knesset.knesset_num}`, `StatusID eq ${STATUS_PASSED}`), select: ["Id"], top: 1, count: true }),
      this.query("KNS_Committee", { filter: and(`KnessetNum eq ${knesset.knesset_num}`, "IsCurrent eq true"), select: ["Id"], top: 1, count: true }),
      this.query("KNS_CommitteeSession", {
        filter: and(`StartDate ge ${dayStart(today)}`, `StartDate lt ${dayStart(weekEnd)}`),
        select: ["Id"],
        top: 1,
        count: true,
      }),
      this.query("KNS_PlenumSession", { filter: `StartDate lt ${dayStart(addDays(today, 1))}`, orderby: "StartDate desc", top: 1 }),
    ]);
    const lastPlenum = plenum.rows[0];
    return {
      as_of: today,
      knesset,
      members: factions.total_members ?? 0,
      factions: factions.factions.map((f) => ({ faction_id: f.faction_id, name: f.name, members: f.members })),
      bills: {
        total_this_knesset: bills.count ?? null,
        private_members_bills: privateBills.count ?? null,
        passed_third_reading: passed.count ?? null,
      },
      committees_active: committees.count ?? null,
      committee_sessions_next_7_days: week.count ?? null,
      last_plenum_session: lastPlenum
        ? { session_id: lastPlenum.Id, number: lastPlenum.Number ?? null, name: text(lastPlenum.Name), start: dateTime(lastPlenum.StartDate) }
        : null,
      source: SOURCE,
    };
  }

  // ---- members -----------------------------------------------------------------------

  private summarizePositions(rows: Row[], positionNames: Map<number, string>) {
    const roles = rows
      .filter((r) => r.PositionID !== POSITION_FACTION_MEMBER)
      .map((r) => ({
        role: positionNames.get(r.PositionID) ?? `position ${r.PositionID}`,
        duty: text(r.DutyDesc),
        ministry: text(r.GovMinistryName),
        committee: text(r.CommitteeName),
        faction: text(r.FactionName),
        knesset_num: r.KnessetNum as number | null,
        start_date: date10(r.StartDate),
        finish_date: date10(r.FinishDate),
        is_current: Boolean(r.IsCurrent),
      }));
    const factionRows = rows.filter((r) => r.PositionID === POSITION_FACTION_MEMBER && r.FactionName);
    return { roles, factionRows };
  }

  async searchMembers(query: string, opts: { current_only?: boolean; limit?: number } = {}) {
    const tokens = query.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) throw new KnessetApiError("query must not be empty");
    const limit = Math.min(opts.limit ?? 20, MAX_LIMIT);
    const currentOnly = opts.current_only ?? true;
    // The server only takes one `contains` over the full name reliably, so it narrows by the longest word and the rest is matched here.
    const longest = [...tokens].sort((a, b) => b.length - a.length)[0]!;
    const rows = await this.queryAll(
      "KNS_Person",
      { filter: and(`contains(concat(concat(FirstName,' '),LastName),${odataString(longest)})`, currentOnly ? "IsCurrent eq true" : undefined), orderby: "LastName,FirstName" },
      500,
    );
    const matches = rows.filter((r) => {
      const full = `${r.FirstName ?? ""} ${r.LastName ?? ""}`;
      return tokens.every((t) => full.includes(t));
    });
    const page = { rows: matches.slice(0, limit), count: matches.length };
    const ids = page.rows.map((r) => r.Id as number);
    const [positions, positionNames] = await Promise.all([
      ids.length ? this.queryAll("KNS_PersonToPosition", { filter: and(idsFilter("PersonID", ids), "IsCurrent eq true"), orderby: "StartDate desc" }, 600) : Promise.resolve([]),
      this.positionNames(),
    ]);
    const results = page.rows.map((p) => {
      const { roles, factionRows } = this.summarizePositions(
        positions.filter((r) => r.PersonID === p.Id),
        positionNames,
      );
      return {
        person_id: p.Id as number,
        name: `${p.FirstName ?? ""} ${p.LastName ?? ""}`.trim(),
        first_name: text(p.FirstName),
        last_name: text(p.LastName),
        gender: text(p.GenderDesc),
        is_current: Boolean(p.IsCurrent),
        email: typeof p.Email === "string" && p.Email.includes("@") ? p.Email : null,
        faction: factionRows[0]?.FactionName ?? null,
        current_roles: roles.map(({ role, duty, ministry, committee }) => ({ role, duty, ministry, committee })),
      };
    });
    return { query, total_matches: page.count ?? results.length, returned: results.length, results, source: SOURCE };
  }

  async getMember(personId: number) {
    const personPage = await this.query("KNS_Person", { filter: `Id eq ${personId}`, top: 1 });
    const p = personPage.rows[0];
    if (!p) throw new KnessetApiError(`No Knesset person with id ${personId} (find ids with search_members)`);
    const [positions, positionNames, initiated, queries, initiators] = await Promise.all([
      this.queryAll("KNS_PersonToPosition", { filter: `PersonID eq ${personId}`, orderby: "StartDate desc" }, 400),
      this.positionNames(),
      this.query("KNS_BillInitiator", { filter: and(`PersonID eq ${personId}`, "IsInitiator eq true"), select: ["Id"], top: 1, count: true }),
      this.query("KNS_Query", { filter: `PersonID eq ${personId}`, select: ["Id"], top: 1, count: true }),
      this.query("KNS_BillInitiator", { filter: and(`PersonID eq ${personId}`, "IsInitiator eq true"), orderby: "LastUpdatedDate desc", top: 5 }),
    ]);
    const { roles, factionRows } = this.summarizePositions(positions, positionNames);
    const recent = initiators.rows.length
      ? await this.queryAll("KNS_Bill", { filter: idsFilter("Id", initiators.rows.map((r) => r.BillID)), select: ["Id", "Name", "KnessetNum", "StatusID", "LastUpdatedDate"] })
      : [];
    const statuses = await this.statusNames();
    const factions = factionRows.map((r) => ({
      faction: r.FactionName as string,
      knesset_num: r.KnessetNum as number,
      start_date: date10(r.StartDate),
      finish_date: date10(r.FinishDate),
      is_current: Boolean(r.IsCurrent),
    }));
    const knessets = [...new Set(positions.map((r) => r.KnessetNum).filter((n): n is number => typeof n === "number"))].sort((a, b) => b - a);
    return {
      person_id: p.Id as number,
      name: `${p.FirstName ?? ""} ${p.LastName ?? ""}`.trim(),
      gender: text(p.GenderDesc),
      is_current: Boolean(p.IsCurrent),
      email: typeof p.Email === "string" && p.Email.includes("@") ? p.Email : null,
      current_faction: factions.find((f) => f.is_current)?.faction ?? null,
      knessets_served: knessets,
      factions,
      current_roles: roles.filter((r) => r.is_current),
      past_roles_count: roles.filter((r) => !r.is_current).length,
      past_roles: roles.filter((r) => !r.is_current).slice(0, 25),
      bills_initiated: initiated.count ?? 0,
      parliamentary_questions: queries.count ?? 0,
      recent_bills: recent
        .map((b) => ({ bill_id: b.Id as number, name: b.Name as string, knesset_num: b.KnessetNum as number, status: statuses.get(b.StatusID) ?? null, last_updated: date10(b.LastUpdatedDate) }))
        .sort((a, b) => String(b.last_updated).localeCompare(String(a.last_updated))),
      source: SOURCE,
    };
  }

  // ---- bills -------------------------------------------------------------------------

  private async matchStatusIds(statusText: string): Promise<number[]> {
    const statuses = await this.statusNames();
    const needle = statusText.trim();
    const ids = [...statuses.entries()].filter(([, desc]) => desc.includes(needle)).map(([id]) => id);
    if (ids.length === 0) {
      throw new KnessetApiError(`No bill status contains "${statusText}". Use list_bill_statuses to see the available statuses.`);
    }
    return ids;
  }

  async listBillStatuses() {
    const rows = await this.queryAll("KNS_Status", { filter: "TypeID eq 2", select: ["Id", "Desc", "IsActive"], orderby: "Id" }, 500, this.referenceTtlMs);
    const unique = new Map<string, { status_ids: number[]; description: string }>();
    for (const r of rows) {
      const entry: { status_ids: number[]; description: string } = unique.get(r.Desc) ?? { status_ids: [], description: r.Desc };
      entry.status_ids.push(r.Id);
      unique.set(r.Desc, entry);
    }
    return { count: unique.size, statuses: [...unique.values()], passed_status_id: STATUS_PASSED, source: SOURCE };
  }

  private async billRows(rows: Row[], summaryMax = 300) {
    const [statuses, committees] = await Promise.all([
      this.statusNames(),
      this.committeeNames(rows.map((r) => r.CommitteeID).filter((x): x is number => typeof x === "number")),
    ]);
    return rows.map((b) => ({
      bill_id: b.Id as number,
      name: b.Name as string,
      knesset_num: b.KnessetNum as number,
      type: text(b.TypeDesc),
      kind: text(b.SubTypeDesc),
      private_number: (b.PrivateNumber as number | null) ?? null,
      law_number: (b.Number as number | null) ?? null,
      status_id: b.StatusID as number,
      status: statuses.get(b.StatusID) ?? null,
      passed: b.StatusID === STATUS_PASSED,
      committee: typeof b.CommitteeID === "number" ? (committees.get(b.CommitteeID) ?? null) : null,
      publication_date: date10(b.PublicationDate),
      summary: clip(text(b.SummaryLaw), summaryMax),
      last_updated: date10(b.LastUpdatedDate),
    }));
  }

  async searchBills(opts: { query?: string; knesset_num?: number; kind?: BillKind; status?: string; initiator_person_id?: number; passed_only?: boolean; limit?: number }) {
    const limit = Math.min(opts.limit ?? 20, MAX_LIMIT);
    const clauses: (string | undefined)[] = [];
    if (opts.query?.trim()) clauses.push(...containsAll("Name", opts.query));
    if (opts.knesset_num !== undefined) clauses.push(`KnessetNum eq ${opts.knesset_num}`);
    if (opts.kind) clauses.push(`SubTypeID eq ${BILL_SUBTYPES[opts.kind]}`);
    if (opts.passed_only) clauses.push(`StatusID eq ${STATUS_PASSED}`);
    else if (opts.status?.trim()) clauses.push(idsFilter("StatusID", await this.matchStatusIds(opts.status)));
    if (opts.initiator_person_id !== undefined) {
      const initiators = await this.queryAll("KNS_BillInitiator", { filter: and(`PersonID eq ${opts.initiator_person_id}`, "IsInitiator eq true"), select: ["BillID"], orderby: "BillID desc" }, MAX_INITIATOR_BILLS);
      clauses.push(idsFilter("Id", initiators.map((r) => r.BillID)));
    }
    if (clauses.length === 0) clauses.push(`KnessetNum eq ${await this.knessetNum()}`);
    const page = await this.query("KNS_Bill", { filter: and(...clauses), orderby: "LastUpdatedDate desc", top: limit, count: true });
    const results = await this.billRows(page.rows);
    return { total_matches: page.count ?? results.length, returned: results.length, results, source: SOURCE };
  }

  async getBill(billId: number) {
    const page = await this.query("KNS_Bill", { filter: `Id eq ${billId}`, top: 1 });
    const b = page.rows[0];
    if (!b) throw new KnessetApiError(`No bill with id ${billId} (find ids with search_bills)`);
    const [[bill], initiators, documents] = await Promise.all([
      this.billRows([b], 5000),
      this.queryAll("KNS_BillInitiator", { filter: `BillID eq ${billId}`, orderby: "Ordinal" }, 200),
      this.queryAll("KNS_DocumentBill", { filter: `BillID eq ${billId}`, orderby: "Id" }, 100),
    ]);
    const names = await this.personNames(initiators.map((r) => r.PersonID));
    return {
      ...bill,
      postponement_reason: text(b.PostponementReasonDesc),
      publication_series: text(b.PublicationSeriesDesc),
      magazine_number: (b.MagazineNumber as number | null) ?? null,
      page_number: (b.PageNumber as number | null) ?? null,
      is_continuation_bill: (b.IsContinuationBill as boolean | null) ?? null,
      initiators: initiators
        .filter((r) => r.IsInitiator)
        .map((r) => ({ person_id: r.PersonID as number, name: names.get(r.PersonID) ?? null })),
      co_signers: initiators.filter((r) => !r.IsInitiator).map((r) => ({ person_id: r.PersonID as number, name: names.get(r.PersonID) ?? null })),
      documents: documents.map((d) => ({
        type: text(d.GroupTypeDesc),
        format: text(d.ApplicationDesc),
        url: typeof d.FilePath === "string" ? d.FilePath.replace(/\\/g, "/") : null,
      })),
      source: SOURCE,
    };
  }


  /**
   * Full legislative history of a bill: chronological timeline of committee sessions, plenum appearances
   * and readings, plenum votes, and Reshumot publication, plus historical name changes, split/merged
   * related bills, and former initiators who withdrew or stepped down.
   */
  async getBillHistory(billId: number) {
    const page = await this.query("KNS_Bill", { filter: `Id eq ${billId}`, top: 1 });
    const b = page.rows[0];
    if (!b) throw new KnessetApiError(`No bill with id ${billId} (find ids with search_bills)`);

    const [statuses, cmtItems, plmItems, votes, nameRows, splitRows, unionRows, formerInitRows] = await Promise.all([
      this.statusNames(),
      this.queryAll("KNS_CmtSessionItem", { filter: `ItemID eq ${billId} and ItemTypeID eq 2`, select: ["Id", "CommitteeSessionID", "StatusID", "Ordinal"], orderby: "Id" }, 500),
      this.queryAll("KNS_PlmSessionItem", { filter: `ItemID eq ${billId} and ItemTypeID eq 2`, select: ["Id", "PlenumSessionID", "StatusID", "Ordinal", "IsDiscussion"], orderby: "Id" }, 500),
      this.queryAll("KNS_PlenumVote", { filter: `ItemID eq ${billId}`, select: ["Id", "VoteDateTime", "SessionID", "VoteMethodDesc", "VoteTitle", "ForOptionDesc", "AgainstOptionDesc"], orderby: "VoteDateTime" }, 200),
      this.queryAll("KNS_BillName", { filter: `BillID eq ${billId}`, select: ["Id", "Name", "NameHistoryTypeDesc", "LastUpdatedDate"], orderby: "Id" }, 100),
      this.queryAll("KNS_BillSplit", { filter: `MainBillID eq ${billId} or SplitBillID eq ${billId}`, select: ["Id", "MainBillID", "SplitBillID"], orderby: "Id" }, 100),
      this.queryAll("KNS_BillUnion", { filter: `MainBillID eq ${billId} or UnionBillID eq ${billId}`, select: ["Id", "MainBillID", "UnionBillID"], orderby: "Id" }, 100),
      this.queryAll("KNS_BillHistoryInitiator", { filter: `BillID eq ${billId}`, select: ["Id", "PersonID", "IsInitiator", "StartDate", "EndDate", "ReasonDesc"], orderby: "Id" }, 100),
    ]);

    const cmtSessionIds = [...new Set(cmtItems.map((r) => r.CommitteeSessionID).filter((id): id is number => typeof id === "number" && id > 0))];
    const plmSessionIds = [...new Set(plmItems.map((r) => r.PlenumSessionID).filter((id): id is number => typeof id === "number" && id > 0))];
    const relatedIds = [
      ...new Set(
        [
          ...splitRows.flatMap((r) => [r.MainBillID, r.SplitBillID]),
          ...unionRows.flatMap((r) => [r.MainBillID, r.UnionBillID]),
        ].filter((id): id is number => typeof id === "number" && id > 0 && id !== billId),
      ),
    ];
    const formerPersonIds = formerInitRows.map((r) => r.PersonID).filter((id): id is number => typeof id === "number" && id > 0);

    const fetchBatched = async (entity: string, ids: number[], select: string[]): Promise<Map<number, Row>> => {
      const out = new Map<number, Row>();
      for (let i = 0; i < ids.length; i += 100) {
        const rows = await this.queryAll(entity, { filter: idsFilter("Id", ids.slice(i, i + 100)), select });
        for (const r of rows) out.set(r.Id as number, r);
      }
      return out;
    };

    const [cmtSessions, plmSessions, relatedBillRows, formerNames] = await Promise.all([
      fetchBatched("KNS_CommitteeSession", cmtSessionIds, ["Id", "CommitteeID", "StartDate", "TypeDesc", "Location", "SessionUrl"]),
      fetchBatched("KNS_PlenumSession", plmSessionIds, ["Id", "Name", "Number", "StartDate"]),
      fetchBatched("KNS_Bill", relatedIds, ["Id", "Name", "KnessetNum", "StatusID"]),
      formerPersonIds.length ? this.personNames(formerPersonIds) : Promise.resolve(new Map<number, string>()),
    ]);

    const committeeIds = [
      ...(typeof b.CommitteeID === "number" && b.CommitteeID > 0 ? [b.CommitteeID] : []),
      ...[...cmtSessions.values()].map((s) => s.CommitteeID).filter((id): id is number => typeof id === "number" && id > 0),
    ];
    const committees = committeeIds.length ? await this.committeeNames(committeeIds) : new Map<number, string>();

    const timeline: BillHistoryEvent[] = [];

    for (const item of cmtItems) {
      const sess = cmtSessions.get(item.CommitteeSessionID);
      const committeeId = (sess?.CommitteeID as number | null) ?? null;
      const statusId = (item.StatusID as number | null) ?? null;
      timeline.push({
        kind: "committee_session",
        date: date10(sess?.StartDate),
        time: timeOf(sess?.StartDate),
        session_id: item.CommitteeSessionID as number,
        committee_id: committeeId,
        committee: committeeId !== null ? (committees.get(committeeId) ?? null) : null,
        status_id: statusId,
        status: statusId !== null ? (statuses.get(statusId) ?? null) : null,
        session_type: text(sess?.TypeDesc),
        location: text(sess?.Location),
        url: text(sess?.SessionUrl),
      });
    }

    for (const item of plmItems) {
      const sess = plmSessions.get(item.PlenumSessionID);
      const statusId = (item.StatusID as number | null) ?? null;
      timeline.push({
        kind: "plenum_session",
        date: date10(sess?.StartDate),
        time: timeOf(sess?.StartDate),
        session_id: item.PlenumSessionID as number,
        session_number: (sess?.Number as number | null) ?? null,
        session_name: text(sess?.Name),
        status_id: statusId,
        status: statusId !== null ? (statuses.get(statusId) ?? null) : null,
        is_discussion: Boolean(item.IsDiscussion),
      });
    }

    for (const v of votes) {
      timeline.push({
        kind: "plenum_vote",
        date: date10(v.VoteDateTime),
        time: voteTime(v.VoteDateTime),
        vote_id: v.Id as number,
        session_id: (v.SessionID as number | null) ?? null,
        method: text(v.VoteMethodDesc),
        title: text(v.VoteTitle),
        for_meaning: text(v.ForOptionDesc),
        against_meaning: text(v.AgainstOptionDesc),
      });
    }

    const pubDate = date10(b.PublicationDate);
    if (pubDate) {
      timeline.push({
        kind: "published",
        date: pubDate,
        time: null,
        publication_series: text(b.PublicationSeriesDesc),
        magazine_number: (b.MagazineNumber as number | null) ?? null,
        page_number: (b.PageNumber as number | null) ?? null,
      });
    }

    const sortTime = (e: BillHistoryEvent): string =>
      e.time ?? (e.kind === "plenum_vote" || e.kind === "published" ? "99:99" : "00:00");
    timeline.sort(
      (a, bEvent) =>
        (a.date ?? "9999-99-99").localeCompare(bEvent.date ?? "9999-99-99") ||
        sortTime(a).localeCompare(sortTime(bEvent)) ||
        HISTORY_KIND_ORDER[a.kind] - HISTORY_KIND_ORDER[bEvent.kind],
    );

    const nameHistory: { stage: string | null; name: string; updated_at: string | null }[] = [];
    for (const r of nameRows) {
      const name = text(r.Name);
      if (!name) continue;
      const stage = text(r.NameHistoryTypeDesc);
      const prev = nameHistory[nameHistory.length - 1];
      if (prev && prev.stage === stage && prev.name === name) continue;
      nameHistory.push({ stage, name, updated_at: date10(r.LastUpdatedDate) });
    }

    const toRef = (id: number): RelatedBillRef => {
      const row = relatedBillRows.get(id);
      const stId = (row?.StatusID as number | null) ?? null;
      return {
        bill_id: id,
        name: text(row?.Name),
        knesset_num: (row?.KnessetNum as number | null) ?? null,
        status: stId !== null ? (statuses.get(stId) ?? null) : null,
      };
    };
    const uniqIds = (ids: number[]) => [...new Set(ids.filter((id) => id > 0 && id !== billId))];
    const relatedBills = {
      split_from: uniqIds(splitRows.filter((r) => r.SplitBillID === billId).map((r) => r.MainBillID as number)).map(toRef),
      split_into: uniqIds(splitRows.filter((r) => r.MainBillID === billId).map((r) => r.SplitBillID as number)).map(toRef),
      merged_into: uniqIds(unionRows.filter((r) => r.UnionBillID === billId).map((r) => r.MainBillID as number)).map(toRef),
      merged_bills: uniqIds(unionRows.filter((r) => r.MainBillID === billId).map((r) => r.UnionBillID as number)).map(toRef),
    };

    const formerInitiators = formerInitRows.map((r) => ({
      person_id: r.PersonID as number,
      name: formerNames.get(r.PersonID) ?? null,
      is_initiator: Boolean(r.IsInitiator),
      start_date: date10(r.StartDate),
      end_date: date10(r.EndDate),
      reason: text(r.ReasonDesc),
    }));

    const datedEvents = timeline.map((e) => e.date).filter((d): d is string => d !== null);
    const firstDate = datedEvents[0] ?? null;
    const lastDate = datedEvents[datedEvents.length - 1] ?? null;

    return {
      bill_id: b.Id as number,
      name: b.Name as string,
      knesset_num: b.KnessetNum as number,
      kind: text(b.SubTypeDesc),
      status_id: (b.StatusID as number | null) ?? null,
      status: b.StatusID != null ? (statuses.get(b.StatusID) ?? null) : null,
      passed: b.StatusID === STATUS_PASSED,
      committee_id: typeof b.CommitteeID === "number" && b.CommitteeID > 0 ? b.CommitteeID : null,
      committee: typeof b.CommitteeID === "number" && b.CommitteeID > 0 ? (committees.get(b.CommitteeID) ?? null) : null,
      publication_date: pubDate,
      summary: {
        committee_sessions: cmtItems.length,
        plenum_appearances: plmItems.length,
        plenum_discussions: plmItems.filter((r) => Boolean(r.IsDiscussion)).length,
        plenum_votes: votes.length,
        first_activity_date: firstDate,
        last_activity_date: lastDate,
        days_in_process: firstDate && lastDate ? daysBetween(firstDate, lastDate) : null,
      },
      timeline,
      name_history: nameHistory,
      related_bills: relatedBills,
      former_initiators: formerInitiators,
      source: SOURCE,
    };
  }

  // ---- committees & sessions ---------------------------------------------------------

  async listCommittees(opts: { knesset_num?: number; current_only?: boolean } = {}) {
    const knessetNum = await this.knessetNum(opts.knesset_num);
    const rows = await this.queryAll("KNS_Committee", {
      filter: and(`KnessetNum eq ${knessetNum}`, opts.current_only === false ? undefined : "IsCurrent eq true"),
      orderby: "CommitteeTypeID,Name",
    });
    const committees = rows.map((c) => ({
      committee_id: c.Id as number,
      name: c.Name as string,
      type: text(c.CommitteeTypeDesc),
      permanence: text(c.AdditionalTypeDesc),
      parent_committee: text(c.CommitteeParentName),
      email: text(c.Email),
      start_date: date10(c.StartDate),
      finish_date: date10(c.FinishDate),
      is_current: Boolean(c.IsCurrent),
    }));
    return { knesset_num: knessetNum, count: committees.length, committees, source: SOURCE };
  }

  /**
   * One committee with its membership on a given day: chairs, members, substitute members and observers,
   * each with their faction on that day, seats per faction, and the committee's session count and next sessions.
   * Defaults to today for an active committee and to its last day for a former one.
   */
  async getCommittee(committeeId: number, opts: { as_of?: string; include_former?: boolean } = {}) {
    if (opts.as_of !== undefined && !isIsoDate(opts.as_of)) throw new KnessetApiError("as_of must be a valid YYYY-MM-DD date");
    const page = await this.query("KNS_Committee", { filter: `Id eq ${committeeId}`, top: 1 });
    const c = page.rows[0];
    if (!c) throw new KnessetApiError(`No committee with id ${committeeId} (find ids with list_committees)`);
    const today = israelToday(this.now());
    const isCurrent = Boolean(c.IsCurrent);
    const asOf = opts.as_of ?? (isCurrent ? today : (date10(c.FinishDate) ?? today));
    const [positions, positionNames, sessionCount, upcoming] = await Promise.all([
      this.queryAll(
        "KNS_PersonToPosition",
        { filter: `CommitteeID eq ${committeeId}`, select: ["Id", "PersonID", "PositionID", "StartDate", "FinishDate"], orderby: "Id" },
        1000,
      ),
      this.positionNames(),
      this.query("KNS_CommitteeSession", { filter: `CommitteeID eq ${committeeId}`, select: ["Id"], top: 1, count: true }),
      isCurrent
        ? this.query("KNS_CommitteeSession", {
            filter: and(`CommitteeID eq ${committeeId}`, `StartDate ge ${dayStart(today)}`),
            select: ["Id", "StartDate", "TypeDesc", "StatusDesc", "Location", "SessionUrl"],
            orderby: "StartDate",
            top: 5,
          })
        : Promise.resolve({ rows: [] } as Page),
    ]);
    // A position counts on `asOf` if it started by the end of that day and had not finished before it.
    const activeOn = (r: Row) => {
      const start = date10(r.StartDate);
      const finish = date10(r.FinishDate);
      return (start === null || start <= asOf) && (finish === null || finish >= asOf);
    };
    const active = new Map<number, { role: CommitteeRole; position: string; start_date: string | null }>();
    const former = new Map<number, { role: CommitteeRole; position: string; start_date: string | null; finish_date: string | null }>();
    for (const r of positions) {
      const role = COMMITTEE_ROLE_BY_POSITION.get(r.PositionID) ?? "other";
      const entry = { role, position: positionNames.get(r.PositionID) ?? String(r.PositionID), start_date: date10(r.StartDate) };
      if (activeOn(r)) {
        const prev = active.get(r.PersonID);
        if (!prev || COMMITTEE_ROLE_ORDER.indexOf(role) < COMMITTEE_ROLE_ORDER.indexOf(prev.role)) active.set(r.PersonID, entry);
      } else if ((date10(r.StartDate) ?? "") <= asOf) {
        const finish = date10(r.FinishDate);
        const prev = former.get(r.PersonID);
        if (!prev || String(finish) > String(prev.finish_date)) former.set(r.PersonID, { ...entry, finish_date: finish });
      }
    }
    for (const id of active.keys()) former.delete(id);
    const ids = [...active.keys(), ...(opts.include_former ? former.keys() : [])];
    const [names, factions] = await Promise.all([
      ids.length ? this.personNames(ids) : Promise.resolve(new Map<number, string>()),
      active.size ? this.factionsOn([...active.keys()], asOf, c.KnessetNum as number) : Promise.resolve(new Map<number, string>()),
    ]);
    const members = [...active]
      .map(([id, e]) => ({ person_id: id, name: names.get(id) ?? null, faction: factions.get(id) ?? null, role: e.role, position: e.position, since: e.start_date }))
      .sort((a, b) => COMMITTEE_ROLE_ORDER.indexOf(a.role) - COMMITTEE_ROLE_ORDER.indexOf(b.role) || (a.name ?? "").localeCompare(b.name ?? "", "he"));
    const voting = members.filter((m) => m.role === "chair" || m.role === "member");
    const seats = new Map<string, number>();
    for (const m of voting) seats.set(m.faction ?? "", (seats.get(m.faction ?? "") ?? 0) + 1);
    const count = (role: CommitteeRole) => members.filter((m) => m.role === role).length;
    return {
      committee_id: c.Id as number,
      name: c.Name as string,
      knesset_num: c.KnessetNum as number,
      type: text(c.CommitteeTypeDesc),
      permanence: text(c.AdditionalTypeDesc),
      parent_committee: text(c.CommitteeParentName),
      email: text(c.Email),
      start_date: date10(c.StartDate),
      finish_date: date10(c.FinishDate),
      is_current: isCurrent,
      as_of: asOf,
      chairs: members.filter((m) => m.role === "chair").map((m) => ({ person_id: m.person_id, name: m.name, faction: m.faction })),
      counts: { members: voting.length, chairs: count("chair"), substitutes: count("substitute"), observers: count("observer"), other: count("other") },
      by_faction: [...seats]
        .map(([faction, n]) => ({ faction: faction || null, members: n }))
        .sort((a, b) => b.members - a.members || (a.faction ?? "").localeCompare(b.faction ?? "", "he")),
      members,
      ...(opts.include_former
        ? {
            former_members: [...former]
              .map(([id, e]) => ({ person_id: id, name: names.get(id) ?? null, role: e.role, position: e.position, start_date: e.start_date, finish_date: e.finish_date }))
              .sort((a, b) => String(b.finish_date).localeCompare(String(a.finish_date)) || (a.name ?? "").localeCompare(b.name ?? "", "he")),
          }
        : { former_members_count: former.size }),
      sessions_total: sessionCount.count ?? null,
      upcoming_sessions: upcoming.rows.map((s) => ({
        session_id: s.Id as number,
        start: dateTime(s.StartDate),
        type: text(s.TypeDesc),
        status: text(s.StatusDesc),
        location: text(s.Location),
        url: text(s.SessionUrl),
      })),
      note:
        members.length === 0
          ? `No membership records on ${asOf}. Committees of a new Knesset are staffed in the weeks after they are formed; try as_of or include_former.`
          : "members counts the chair and regular members (חבר/ת ועדה); substitutes (ממלא מקום) and observers (משקיף) are listed separately. Factions are as of as_of.",
      source: SOURCE,
    };
  }

  async getCommitteeSessions(opts: { committee_id?: number; from_date?: string; to_date?: string; include_items?: boolean; limit?: number }) {
    const from = opts.from_date ?? israelToday(this.now());
    const to = opts.to_date ?? addDays(from, 7);
    if (!isIsoDate(from) || !isIsoDate(to)) throw new KnessetApiError("from_date and to_date must be valid YYYY-MM-DD dates");
    if (to < from) throw new KnessetApiError("to_date must not be before from_date");
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_SESSION_DAYS) throw new KnessetApiError(`The date range may span at most ${MAX_SESSION_DAYS} days`);
    const limit = Math.min(opts.limit ?? 50, MAX_LIMIT);
    // `to_date` is inclusive, so the exclusive upper bound is the start of the next day.
    const page = await this.query("KNS_CommitteeSession", {
      filter: and(
        `StartDate ge ${dayStart(from)}`,
        `StartDate lt ${dayStart(addDays(to, 1))}`,
        opts.committee_id !== undefined ? `CommitteeID eq ${opts.committee_id}` : undefined,
      ),
      orderby: "StartDate",
      top: limit,
      count: true,
    });
    const names = await this.committeeNames(page.rows.map((r) => r.CommitteeID));
    const statuses = await this.statusNames();
    const itemsBySession = new Map<number, { ordinal: number | null; name: string; status: string | null }[]>();
    if (opts.include_items && page.rows.length) {
      const ids = page.rows.map((r) => r.Id as number);
      for (let i = 0; i < ids.length; i += 25) {
        const items = await this.queryAll("KNS_CmtSessionItem", { filter: idsFilter("CommitteeSessionID", ids.slice(i, i + 25)), orderby: "CommitteeSessionID,Ordinal" }, 1000);
        for (const it of items) {
          const list = itemsBySession.get(it.CommitteeSessionID) ?? [];
          list.push({ ordinal: it.Ordinal ?? null, name: String(it.Name ?? ""), status: statuses.get(it.StatusID) ?? null });
          itemsBySession.set(it.CommitteeSessionID, list);
        }
      }
    }
    const sessions = page.rows.map((s) => ({
      session_id: s.Id as number,
      committee_id: s.CommitteeID as number,
      committee: names.get(s.CommitteeID) ?? null,
      start: dateTime(s.StartDate),
      finish: dateTime(s.FinishDate),
      type: text(s.TypeDesc),
      status: text(s.StatusDesc),
      location: text(s.Location),
      note: text(s.Note),
      url: text(s.SessionUrl),
      broadcast_url: text(s.BroadcastUrl),
      ...(opts.include_items ? { agenda: itemsBySession.get(s.Id) ?? [] } : {}),
    }));
    return { from_date: from, to_date: to, total_matches: page.count ?? sessions.length, returned: sessions.length, sessions, source: SOURCE };
  }

  async getPlenumSessions(opts: { from_date?: string; to_date?: string; limit?: number } = {}) {
    const to = opts.to_date ?? israelToday(this.now());
    const from = opts.from_date ?? addDays(to, -30);
    if (!isIsoDate(from) || !isIsoDate(to)) throw new KnessetApiError("from_date and to_date must be valid YYYY-MM-DD dates");
    if (to < from) throw new KnessetApiError("to_date must not be before from_date");
    const limit = Math.min(opts.limit ?? 30, MAX_LIMIT);
    const page = await this.query("KNS_PlenumSession", {
      filter: and(`StartDate ge ${dayStart(from)}`, `StartDate lt ${dayStart(addDays(to, 1))}`),
      orderby: "StartDate desc",
      top: limit,
      count: true,
    });
    const sessions = page.rows.map((s) => ({
      session_id: s.Id as number,
      knesset_num: s.KnessetNum as number,
      number: (s.Number as number | null) ?? null,
      name: text(s.Name),
      start: dateTime(s.StartDate),
      finish: dateTime(s.FinishDate),
      special_meeting: Boolean(s.IsSpecialMeeting),
    }));
    return { from_date: from, to_date: to, total_matches: page.count ?? sessions.length, returned: sessions.length, sessions, source: SOURCE };
  }

  // ---- secondary legislation ---------------------------------------------------------

  private async recordsById(entity: string, ids: unknown[], select?: string[]): Promise<Map<number, Row>> {
    const out = new Map<number, Row>();
    const unique = [...new Set(ids.filter(positiveId))];
    for (let i = 0; i < unique.length; i += 60) {
      const rows = await this.queryAll(entity, { filter: idsFilter("Id", unique.slice(i, i + 60)), ...(select ? { select } : {}), orderby: "Id" });
      for (const r of rows) out.set(r.Id as number, r);
    }
    return out;
  }

  private async linksForSecondary(entity: string, ids: number[], select: string[]): Promise<Row[]> {
    const out: Row[] = [];
    for (let i = 0; i < ids.length; i += 60) {
      const batch = ids.slice(i, i + 60);
      // Fetch each batch through queryAll so duplicate links do not silently cut the results.
      const rows = await this.queryAll(entity, { filter: idsFilter("SecondaryLawID", batch), select, orderby: "Id" }, 3001);
      if (rows.length > 3000) {
        if (batch.length === 1) throw new KnessetApiError(`Too many linked records in ${entity} for secondary law ${batch[0]}`);
        const middle = Math.ceil(batch.length / 2);
        out.push(...(await this.linksForSecondary(entity, batch.slice(0, middle), select)));
        out.push(...(await this.linksForSecondary(entity, batch.slice(middle), select)));
      } else out.push(...rows);
    }
    return out;
  }

  private async secondarySummaries(rows: Row[]) {
    const ids = rows.map((r) => r.Id as number);
    const [authorizing, regulators, committees] = await Promise.all([
      this.linksForSecondary("KNS_SecLawAuthorizingLaw", ids, ["Id", "SecondaryLawID", "AuthorizingLawID"]),
      this.linksForSecondary("KNS_SecLawRegulator", ids, ["Id", "SecondaryLawID", "RegulatorID", "RegulatorDesc", "RegulatorTypeDesc"]),
      this.recordsById("KNS_Committee", rows.map((r) => r.CommitteeID), ["Id", "Name"]),
    ]);
    const authorityIds = [...new Set([...authorizing.map((a) => a.AuthorizingLawID), ...rows.map((r) => r.MajorAuthorizingLawID)].filter(positiveId))];
    const authorities = await this.resolveAuthorities(authorityIds);
    return rows.map((r) => {
      const lawIds = [...new Set([
        r.MajorAuthorizingLawID,
        ...authorizing.filter((a) => a.SecondaryLawID === r.Id).map((a) => a.AuthorizingLawID),
      ].filter(positiveId))];
      const seenRegulators = new Set<string>();
      const ownRegulators = regulators.filter((g) => g.SecondaryLawID === r.Id).flatMap((g) => {
        const key = JSON.stringify([g.RegulatorID ?? null, text(g.RegulatorDesc), text(g.RegulatorTypeDesc)]);
        if (seenRegulators.has(key)) return [];
        seenRegulators.add(key);
        return [{ name: text(g.RegulatorDesc), type: text(g.RegulatorTypeDesc) }];
      });
      const committeeId = idOrNull(r.CommitteeID);
      return {
        secondary_law_id: r.Id as number,
        name: text(r.Name),
        knesset_num: (r.KnessetNum as number | null) ?? null,
        type: text(r.TypeDesc),
        kind: text(r.ClassificationDesc),
        // Several secondary-law statuses have a null description in KNS_Status.
        status_id: idOrNull(r.StatusID),
        status: text(r.StatusName),
        committee_id: committeeId,
        committee: committeeId !== null ? text(committees.get(committeeId)?.Name) : null,
        emergency: typeof r.IsEmergency === "boolean" ? (r.IsEmergency as boolean) : null,
        published: date10(r.PublicationDate),
        publication: {
          series: text(r.PublicationSeriesDesc),
          magazine_number: r.MagazineNumber == null ? null : String(r.MagazineNumber),
          page_number: r.PageNumber == null ? null : String(r.PageNumber),
        },
        authorizing_laws: lawIds.map((id) => authorities.get(id) ?? { law_id: id, name: null, validity: null, record_type: "unknown" as const }),
        regulators: ownRegulators,
        last_updated: date10(r.LastUpdatedDate),
      };
    });
  }

  /** Authorizing references usually point to the law register, but some point to a bill or another instrument. */
  private async resolveAuthorities(ids: number[]) {
    const out = new Map<number, { law_id: number; name: string | null; validity: string | null; record_type: "law" | "bill" | "secondary_law" | "unknown" }>();
    const laws = await this.recordsById("KNS_IsraelLaw", ids, ["Id", "Name", "LawValidityDesc"]);
    for (const [id, r] of laws) out.set(id, { law_id: id, name: text(r.Name), validity: text(r.LawValidityDesc), record_type: "law" });
    const missing = ids.filter((id) => !out.has(id));
    if (missing.length) {
      const [bills, secondary] = await Promise.all([
        this.recordsById("KNS_Bill", missing, ["Id", "Name"]),
        this.recordsById("KNS_SecondaryLaw", missing, ["Id", "Name"]),
      ]);
      for (const [id, r] of bills) out.set(id, { law_id: id, name: text(r.Name), validity: null, record_type: "bill" });
      for (const [id, r] of secondary) if (!out.has(id)) out.set(id, { law_id: id, name: text(r.Name), validity: null, record_type: "secondary_law" });
    }
    return out;
  }

  /**
   * Secondary legislation: regulations, orders, rules, notices and other instruments.
   * Authorizing-law and regulator searches start from the link tables, because the server rejects
   * collection (lambda) filters; link rows often repeat, so they are deduplicated before paging.
   */
  async searchSecondaryLaws(opts: SecondaryLawSearchOptions = {}) {
    validateRange(opts.published_from, opts.published_to);
    const limit = opts.limit ?? 20;
    const offset = opts.offset ?? 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new KnessetApiError(`limit must be an integer from 1 to ${MAX_LIMIT}`);
    if (!Number.isInteger(offset) || offset < 0 || offset > 1000) throw new KnessetApiError("offset must be an integer from 0 to 1000");
    const regulator = opts.regulator?.trim();
    if (opts.authorizing_law_id !== undefined) requireId(opts.authorizing_law_id, "authorizing_law_id");
    if (opts.committee_id !== undefined) requireId(opts.committee_id, "committee_id");
    if (opts.knesset_num !== undefined) requireId(opts.knesset_num, "knesset_num");
    if (opts.kind !== undefined && !Object.hasOwn(SECONDARY_LAW_KINDS, opts.kind)) throw new KnessetApiError(`Unknown secondary law kind: ${opts.kind}`);
    if (opts.sort !== undefined && !SECONDARY_LAW_SORTS.includes(opts.sort)) throw new KnessetApiError(`Unknown secondary law sort: ${opts.sort}`);

    let authorizingLaw: { law_id: number; name: string | null } | undefined;
    if (opts.authorizing_law_id !== undefined) {
      const law = (await this.resolveAuthorities([opts.authorizing_law_id])).get(opts.authorizing_law_id);
      if (!law) throw new KnessetApiError(`No law with id ${opts.authorizing_law_id} (find ids with search_laws)`);
      authorizingLaw = { law_id: law.law_id, name: law.name };
    }

    const linked = opts.authorizing_law_id !== undefined || Boolean(regulator);
    const p = linked ? "KNS_SecondaryLaw/" : "";
    const sort = opts.sort ?? (opts.published_only || opts.published_from || opts.published_to ? "published" : "updated");
    const clauses: (string | undefined)[] = [];
    if (!opts.include_other_actions) clauses.push(`${p}TypeID eq 6100`);
    if (opts.query?.trim()) clauses.push(...containsAll(`${p}Name`, opts.query));
    if (opts.knesset_num !== undefined) clauses.push(`${p}KnessetNum eq ${opts.knesset_num}`);
    if (opts.committee_id !== undefined) clauses.push(`${p}CommitteeID eq ${opts.committee_id}`);
    if (opts.kind !== undefined) clauses.push(`${p}ClassificationID eq ${SECONDARY_LAW_KINDS[opts.kind]}`);
    if (opts.status?.trim()) clauses.push(...containsAll(`${p}StatusName`, opts.status));
    if (opts.emergency_only) clauses.push(`${p}IsEmergency eq true`);
    const dates = dateRange(`${p}PublicationDate`, opts.published_from, opts.published_to);
    clauses.push(...dates);
    if ((opts.published_only || sort === "published") && !opts.published_from && !opts.published_to) clauses.push(`${p}PublicationDate ne null`);
    const sortField = sort === "published" ? "PublicationDate" : "LastUpdatedDate";

    let rows: Row[];
    let total: number | null;
    let hasMore: boolean;
    let scanLimited = false;
    if (!linked) {
      const page = await this.query("KNS_SecondaryLaw", {
        filter: and(...clauses),
        select: SECONDARY_FIELDS,
        orderby: `${sortField} desc,Id desc`,
        top: limit,
        skip: offset,
        count: true,
      });
      rows = page.rows;
      total = page.count ?? null;
      hasMore = total !== null ? offset + rows.length < total : rows.length === limit;
    } else {
      const byLaw = opts.authorizing_law_id !== undefined;
      const linkEntity = byLaw ? "KNS_SecLawAuthorizingLaw" : "KNS_SecLawRegulator";
      if (byLaw) clauses.unshift(`AuthorizingLawID eq ${opts.authorizing_law_id}`);
      else clauses.unshift(...containsAll("RegulatorDesc", regulator!));
      const filter = and(...clauses);
      const unique = new Map<number, Row>();
      let exhausted = false;
      for (let skip = 0; skip < MAX_SECONDARY_LINK_SCAN; skip += PAGE_SIZE) {
        const page = await this.query(linkEntity, {
          filter,
          select: ["Id", "SecondaryLawID"],
          orderby: `KNS_SecondaryLaw/${sortField} desc,SecondaryLawID desc,Id desc`,
          expand: `KNS_SecondaryLaw($select=${SECONDARY_FIELDS.join(",")})`,
          top: PAGE_SIZE,
          skip,
        });
        let batch: Row[] = [];
        const inBatch = new Set<number>();
        for (const link of page.rows) {
          const r = link.KNS_SecondaryLaw as Row | null | undefined;
          if (!r || unique.has(r.Id) || inBatch.has(r.Id)) continue;
          inBatch.add(r.Id);
          batch.push(r);
        }
        if (byLaw && regulator && batch.length) {
          const matching: number[] = [];
          const batchIds = batch.map((r) => r.Id as number);
          for (let i = 0; i < batchIds.length; i += 60) {
            const found = await this.queryAll("KNS_SecLawRegulator", {
              filter: and(idsFilter("SecondaryLawID", batchIds.slice(i, i + 60)), ...containsAll("RegulatorDesc", regulator)),
              select: ["Id", "SecondaryLawID"],
              orderby: "Id",
            }, 3000);
            matching.push(...found.map((g) => g.SecondaryLawID as number));
          }
          const allowed = new Set(matching);
          batch = batch.filter((r) => allowed.has(r.Id));
        }
        for (const r of batch) unique.set(r.Id, r);
        if (page.rows.length < PAGE_SIZE) {
          exhausted = true;
          break;
        }
        if (unique.size > offset + limit) break;
      }
      const all = [...unique.values()];
      rows = all.slice(offset, offset + limit);
      total = exhausted ? all.length : null;
      hasMore = all.length > offset + limit;
      scanLimited = !exhausted && !hasMore;
    }

    const results = await this.secondarySummaries(rows);
    const next = offset + results.length;
    return {
      ...(authorizingLaw ? { authorizing_law: authorizingLaw } : {}),
      total_matches: total,
      returned: results.length,
      offset,
      sort,
      next_offset: hasMore && next <= 1000 ? next : null,
      ...(scanLimited ? { scan_limited: true } : {}),
      ...(linked || (hasMore && next > 1000)
        ? {
            notes: [
              ...(linked ? ["Repeated links to the same instrument are removed. total_matches is null when the search stopped before reading every matching link."] : []),
              ...(scanLimited ? [`Stopped after reading ${MAX_SECONDARY_LINK_SCAN} links; narrow the search with title words, a Knesset term or publication dates.`] : []),
              ...(hasMore && next > 1000 ? ["The maximum offset was reached; narrow the search to see further results."] : []),
            ],
          }
        : {}),
      results,
      source: SOURCE,
    };
  }

  /** One secondary legislation record with its authorizing laws, documents, proceedings and related instruments. */
  async getSecondaryLaw(secondaryLawId: number) {
    requireId(secondaryLawId, "secondary_law_id");
    const page = await this.query("KNS_SecondaryLaw", { filter: `Id eq ${secondaryLawId}`, top: 1 });
    const r = page.rows[0];
    if (!r) throw new KnessetApiError(`No secondary law with id ${secondaryLawId} (find ids with search_secondary_laws)`);

    const truncated: string[] = [];
    const limited = async (label: string, entity: string, filter: string | undefined, max = 100, select?: string[]): Promise<Row[]> => {
      const rows = await this.queryAll(entity, { filter, ...(select ? { select } : {}), orderby: "Id" }, max + 1);
      if (rows.length > max) truncated.push(label);
      return rows.slice(0, max);
    };
    const [summaries, documents, cmtItems, plmItems, votes, outgoing, incoming] = await Promise.all([
      this.secondarySummaries([r]),
      limited("documents", "KNS_DocumentSecondaryLaw", `SecondaryLawId eq ${secondaryLawId}`),
      limited("committee_sessions", "KNS_CmtSessionItem", `ItemID eq ${secondaryLawId} and ItemTypeID eq 6000`, 100, ["Id", "CommitteeSessionID"]),
      limited("plenum_sessions", "KNS_PlmSessionItem", `ItemID eq ${secondaryLawId} and ItemTypeID eq 6000`, 100, ["Id", "PlenumSessionID", "IsDiscussion"]),
      limited("plenum_votes", "KNS_PlenumVote", `ItemID eq ${secondaryLawId}`, 100),
      limited("related_legislation", "KNS_SecToSecBinding", `SecChildID eq ${secondaryLawId} and SecChildTypeID eq 6000`),
      limited("amended_by", "KNS_SecToSecBinding", `SecParentID eq ${secondaryLawId} and SecParentTypeID eq 6000`),
    ]);

    type Reference = { direction: "refers_to" | "referred_to_by"; id: number; type: number | null; binding: Row };
    const refs: Reference[] = [
      ...outgoing.map((b): Reference => ({ direction: "refers_to", id: b.SecParentID, type: b.SecParentTypeID ?? null, binding: b })),
      ...incoming.map((b): Reference => ({ direction: "referred_to_by", id: b.SecChildID, type: b.SecChildTypeID ?? null, binding: b })),
    ].filter((x) => positiveId(x.id));
    const refEntity = (type: number | null): string | null =>
      type === 6000 ? "KNS_SecondaryLaw" : type === 2 || type === 6002 ? "KNS_Bill" : type === 6003 ? "KNS_IsraelLaw" : null;
    const refEntities = ["KNS_SecondaryLaw", "KNS_Bill", "KNS_IsraelLaw"];
    const [cmtSessions, plmSessions, resolved] = await Promise.all([
      this.recordsById("KNS_CommitteeSession", cmtItems.map((i) => i.CommitteeSessionID), ["Id", "CommitteeID", "StartDate", "StatusDesc", "Location", "SessionUrl", "BroadcastUrl"]),
      this.recordsById("KNS_PlenumSession", plmItems.map((i) => i.PlenumSessionID), ["Id", "Name", "Number", "StartDate"]),
      Promise.all(refEntities.map(async (entity) => [
        entity,
        await this.recordsById(entity, refs.filter((x) => refEntity(x.type) === entity).map((x) => x.id), ["Id", "Name"]),
      ] as const)),
    ]);
    const committees = await this.recordsById("KNS_Committee", [...cmtSessions.values()].map((s) => s.CommitteeID), ["Id", "Name"]);
    const resolvedByEntity = new Map(resolved);

    const timeline: SecondaryLawEvent[] = [];
    const addDate = (kind: SecondaryLawEvent["kind"], value: unknown, extra: Record<string, unknown> = {}) => {
      const date = date10(value);
      if (date) timeline.push({ kind, date, time: kind === "published" ? null : voteTime(value), ...extra });
    };
    addDate("committee_received", r.CommitteeReceivedDate, { committee_id: idOrNull(r.CommitteeID), committee: summaries[0]!.committee });
    addDate("committee_approved", r.CommitteeApprovalDate);
    addDate("approved_without_discussion", r.ApprovalDateWithoutDiscussion);
    addDate("secretary_received", r.SecretaryReceivedDate);
    addDate("plenum_approved", r.PlenumApprovalDate);

    const seen = new Set<string>();
    for (const item of cmtItems) {
      const key = `c${item.CommitteeSessionID}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const s = cmtSessions.get(item.CommitteeSessionID);
      timeline.push({
        kind: "committee_session",
        date: date10(s?.StartDate),
        time: date10(s?.StartDate) ? timeOf(s?.StartDate) : null,
        session_id: item.CommitteeSessionID as number,
        committee_id: idOrNull(s?.CommitteeID),
        committee: text(committees.get(s?.CommitteeID)?.Name),
        status: text(s?.StatusDesc),
        location: text(s?.Location),
        url: text(s?.SessionUrl),
        broadcast_url: text(s?.BroadcastUrl),
      });
    }
    for (const item of plmItems) {
      const key = `p${item.PlenumSessionID}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const s = plmSessions.get(item.PlenumSessionID);
      timeline.push({
        kind: "plenum_session",
        date: date10(s?.StartDate),
        time: date10(s?.StartDate) ? timeOf(s?.StartDate) : null,
        session_id: item.PlenumSessionID as number,
        session_number: (s?.Number as number | null) ?? null,
        session_name: text(s?.Name),
        is_discussion: Boolean(item.IsDiscussion),
      });
    }
    for (const v of votes) {
      timeline.push({
        kind: "plenum_vote",
        date: date10(v.VoteDateTime),
        time: voteTime(v.VoteDateTime),
        vote_id: v.Id as number,
        title: text(v.VoteTitle),
        method: text(v.VoteMethodDesc),
        for_meaning: text(v.ForOptionDesc),
        against_meaning: text(v.AgainstOptionDesc),
      });
    }
    addDate("published", r.PublicationDate, { ...summaries[0]!.publication });
    const eventOrder: SecondaryLawEvent["kind"][] = [
      "committee_received", "committee_session", "committee_approved", "approved_without_discussion",
      "secretary_received", "plenum_session", "plenum_vote", "plenum_approved", "published",
    ];
    const eventTime = (e: SecondaryLawEvent) =>
      e.kind === "published" ? "99:99" : (e.time ?? (e.kind === "plenum_vote" ? "99:98" : "00:00"));
    timeline.sort(
      (a, b) =>
        (a.date ?? "9999-99-99").localeCompare(b.date ?? "9999-99-99") ||
        eventTime(a).localeCompare(eventTime(b)) ||
        eventOrder.indexOf(a.kind) - eventOrder.indexOf(b.kind),
    );

    const related = new Map<string, Record<string, unknown>>();
    for (const ref of refs) {
      const entity = refEntity(ref.type);
      const entry = {
        direction: ref.direction,
        id: ref.id,
        record_type: entity === "KNS_SecondaryLaw" ? "secondary_law" : entity === "KNS_Bill" ? "bill" : entity === "KNS_IsraelLaw" ? "law" : "other",
        name: entity ? text(resolvedByEntity.get(entity)?.get(ref.id)?.Name) : null,
        relation: text(ref.binding.BindingTypeDesc),
        amendment_type: text(ref.binding.AmendmentTypeDesc),
        temporary: typeof ref.binding.IsTempLegislation === "boolean" ? ref.binding.IsTempLegislation as boolean : null,
        correction_number: (ref.binding.CorrectionNumber as number | null) ?? null,
        paragraph: text(ref.binding.ParagraphNumber),
      };
      const key = JSON.stringify(entry);
      if (!related.has(key)) related.set(key, entry);
    }

    const seenDocs = new Set<string>();
    const docs = documents.flatMap((d) => {
      const raw = text(d.FilePath);
      if (!raw) return [];
      const normalized = raw.replace(/\\/g, "/").replace(/^(https?:\/\/)(.*)$/, (_, origin: string, rest: string) => origin + rest.replace(/\/{2,}/g, "/"));
      let url = normalized;
      try { url = new URL(normalized).href; } catch { /* keep the recorded path */ }
      if (seenDocs.has(url)) return [];
      seenDocs.add(url);
      return [{ type: text(d.GroupTypeDesc), format: text(d.ApplicationDesc), url }];
    });

    return {
      ...summaries[0]!,
      knesset_involvement: text(r.KnessetInvolvementDesc),
      completion: text(r.CompletionCauseDesc),
      postponement_reason: text(r.PostponementReasonDesc),
      timeline,
      related_legislation: [...related.values()],
      documents: docs,
      truncated: [...new Set(truncated)],
      caveats: [
        "The timeline reflects dates recorded by the Knesset, which can be incomplete or entered later. Publication in Reshumot does not by itself establish that the instrument is currently in force.",
      ],
      source: SOURCE,
    };
  }

  // ---- laws & questions --------------------------------------------------------------

  async searchLaws(opts: { query?: string; basic_only?: boolean; valid_only?: boolean; limit?: number }) {
    const limit = Math.min(opts.limit ?? 20, MAX_LIMIT);
    const clauses = [...(opts.query?.trim() ? containsAll("Name", opts.query) : []), opts.basic_only ? "IsBasicLaw eq true" : undefined, opts.valid_only ? "LawValidityDesc eq " + odataString("תקף") : undefined];
    const page = await this.query("KNS_IsraelLaw", { filter: and(...clauses), orderby: "PublicationDate desc", top: limit, count: true });
    const results = page.rows.map((l) => ({
      law_id: l.Id as number,
      name: l.Name as string,
      knesset_num: (l.KnessetNum as number | null) ?? null,
      basic_law: Boolean(l.IsBasicLaw),
      budget_law: (l.IsBudgetLaw as boolean | null) ?? null,
      validity: text(l.LawValidityDesc),
      published: date10(l.PublicationDate),
      latest_amendment_published: date10(l.LatestPublicationDate),
      validity_start: date10(l.ValidityStartDate),
      validity_finish: date10(l.ValidityFinishDate),
    }));
    return { total_matches: page.count ?? results.length, returned: results.length, results, source: SOURCE };
  }

  async searchQueries(opts: { query?: string; knesset_num?: number; person_id?: number; ministry?: string; status?: string; limit?: number }) {
    const limit = Math.min(opts.limit ?? 20, MAX_LIMIT);
    const clauses: (string | undefined)[] = [];
    if (opts.query?.trim()) clauses.push(...containsAll("Name", opts.query));
    if (opts.knesset_num !== undefined) clauses.push(`KnessetNum eq ${opts.knesset_num}`);
    if (opts.person_id !== undefined) clauses.push(`PersonID eq ${opts.person_id}`);
    const ministries = await this.ministryNames();
    if (opts.ministry?.trim()) {
      const needle = opts.ministry.trim();
      const ids = [...ministries.entries()].filter(([, name]) => name.includes(needle)).map(([id]) => id);
      if (ids.length === 0) throw new KnessetApiError(`No ministry name contains "${opts.ministry}"`);
      clauses.push(idsFilter("GovMinistryID", ids));
    }
    if (opts.status?.trim()) {
      const statuses = await this.statusNames();
      const ids = [...statuses.entries()].filter(([, d]) => d.includes(opts.status!.trim())).map(([id]) => id);
      if (ids.length === 0) throw new KnessetApiError(`No status contains "${opts.status}"`);
      clauses.push(idsFilter("StatusID", ids));
    }
    const page = await this.query("KNS_Query", { filter: and(...clauses), orderby: "SubmitDate desc", top: limit, count: true });
    const [names, statuses] = await Promise.all([this.personNames(page.rows.map((r) => r.PersonID)), this.statusNames()]);
    const results = page.rows.map((q) => ({
      query_id: q.Id as number,
      number: (q.Number as number | null) ?? null,
      knesset_num: q.KnessetNum as number,
      subject: q.Name as string,
      type: text(q.TypeDesc),
      status: statuses.get(q.StatusID) ?? null,
      asked_by: { person_id: q.PersonID as number, name: names.get(q.PersonID) ?? null },
      ministry: ministries.get(q.GovMinistryID) ?? null,
      submitted: date10(q.SubmitDate),
      reply_planned: date10(q.ReplyDatePlanned),
      replied: date10(q.ReplyMinisterDate),
    }));
    return { total_matches: page.count ?? results.length, returned: results.length, results, source: SOURCE };
  }

  // ---- plenum votes ------------------------------------------------------------------

  private voteSummary(v: Row) {
    return {
      vote_id: v.Id as number,
      date: date10(v.VoteDateTime),
      time: voteTime(v.VoteDateTime),
      title: text(v.VoteTitle),
      subject: text(v.VoteSubject),
      method: text(v.VoteMethodDesc),
      for_option: text(v.ForOptionDesc),
      against_option: text(v.AgainstOptionDesc),
      no_confidence_motion: (v.IsNoConfidenceInGov as boolean | null) ?? null,
      item_id: (v.ItemID as number | null) ?? null,
      plenum_session_id: (v.SessionID as number | null) ?? null,
    };
  }

  /** Plenum votes, newest first: by words in the title, date range or the bill (agenda item) voted on. */
  async searchPlenumVotes(opts: { query?: string; from_date?: string; to_date?: string; bill_id?: number; limit?: number } = {}) {
    validateRange(opts.from_date, opts.to_date);
    const limit = Math.min(opts.limit ?? 20, MAX_LIMIT);
    const page = await this.query("KNS_PlenumVote", {
      filter: and(
        ...(opts.query?.trim() ? containsAll("VoteTitle", opts.query) : []),
        ...dateRange("VoteDateTime", opts.from_date, opts.to_date),
        opts.bill_id !== undefined ? `ItemID eq ${opts.bill_id}` : undefined,
      ),
      orderby: "VoteDateTime desc,Id desc",
      top: limit,
      count: true,
    });
    const votes = page.rows.map((v) => this.voteSummary(v));
    return { total_matches: page.count ?? votes.length, returned: votes.length, votes, source: SOURCE };
  }

  /**
   * Faction of each person on an Israeli calendar day, from "faction member" position records.
   * Pass `knessetNum` to only consider that term's factions: on the day a new Knesset is sworn in,
   * both the outgoing and the incoming faction records cover the same day.
   */
  private async factionsOn(personIds: number[], date: string, knessetNum?: number): Promise<Map<number, string>> {
    const out = new Map<number, { name: string; start: string }>();
    const unique = [...new Set(personIds)];
    for (let i = 0; i < unique.length; i += 120) {
      const rows = await this.queryAll(
        "KNS_PersonToPosition",
        {
          filter: and(
            idsFilter("PersonID", unique.slice(i, i + 120)),
            `PositionID eq ${POSITION_FACTION_MEMBER}`,
            `StartDate lt ${dayStart(addDays(date, 1))}`,
            `FinishDate ge ${dayStart(date)} or FinishDate eq null`,
            knessetNum !== undefined ? `KnessetNum eq ${knessetNum}` : undefined,
          ),
          select: ["PersonID", "FactionName", "StartDate"],
          orderby: "Id",
        },
        600,
      );
      for (const r of rows) {
        const prev = out.get(r.PersonID);
        const start = String(r.StartDate ?? "");
        // Some faction names carry a trailing space ("הליכוד "); trim so they group with the clean spelling.
        const name = text(r.FactionName);
        if (name && (!prev || start > prev.start)) out.set(r.PersonID, { name, start });
      }
    }
    return new Map([...out].map(([id, f]) => [id, f.name]));
  }

  /** One plenum vote with its tally, a per-faction breakdown and (optionally) how each member voted. */
  async getPlenumVote(voteId: number, opts: { include_members?: boolean } = {}) {
    const votePage = await this.query("KNS_PlenumVote", { filter: `Id eq ${voteId}`, top: 1 });
    const v = votePage.rows[0];
    if (!v) throw new KnessetApiError(`No plenum vote with id ${voteId} (find ids with search_plenum_votes)`);
    const results = await this.queryAll(
      "KNS_PlenumVoteResult",
      { filter: `VoteID eq ${voteId}`, select: ["MkId", "ResultCode", "FirstName", "LastName"], orderby: "Id" },
      300,
    );
    const date = date10(v.VoteDateTime);
    const factions = date && results.length ? await this.factionsOn(results.map((r) => r.MkId), date) : new Map<number, string>();
    const tally = emptyTally();
    const byFaction = new Map<string, Tally>();
    const members = results.map((r) => {
      const result = RESULT_BY_CODE.get(r.ResultCode) ?? "present";
      const faction = factions.get(r.MkId) ?? null;
      tally[result]++;
      const f = byFaction.get(faction ?? "") ?? emptyTally();
      f[result]++;
      byFaction.set(faction ?? "", f);
      return { person_id: r.MkId as number, name: `${r.FirstName ?? ""} ${r.LastName ?? ""}`.trim(), faction, result };
    });
    const decided = tally.for + tally.against;
    const outcome = decided === 0 ? null : tally.for > tally.against ? "for" : tally.against > tally.for ? "against" : "tie";
    const factionRows = [...byFaction]
      .map(([faction, t]) => ({ faction: faction || null, members: Object.values(t).reduce((a, b) => a + b, 0), ...t }))
      .sort((a, b) => b.members - a.members || (a.faction ?? "").localeCompare(b.faction ?? "", "he"));
    members.sort((a, b) => RESULT_ORDER.indexOf(a.result) - RESULT_ORDER.indexOf(b.result) || a.name.localeCompare(b.name, "he"));
    return {
      ...this.voteSummary(v),
      recorded_members: results.length,
      tally,
      outcome_by_count: outcome,
      outcome_note:
        "outcome_by_count compares the recorded for/against votes only; some decisions need a special majority (e.g. 61 members for parts of Basic Laws), and secret or show-of-hands votes may have no per-member records.",
      by_faction: factionRows,
      ...(opts.include_members ?? true ? { members } : {}),
      source: SOURCE,
    };
  }

  /** A member's plenum voting record, newest first, with totals per result in the same date range. */
  async getMemberVotes(personId: number, opts: { from_date?: string; to_date?: string; result?: MemberVoteFilter; limit?: number } = {}) {
    validateRange(opts.from_date, opts.to_date);
    if (opts.result !== undefined && !MEMBER_VOTE_FILTERS.includes(opts.result)) throw new KnessetApiError(`result must be one of ${MEMBER_VOTE_FILTERS.join(", ")}`);
    const limit = Math.min(opts.limit ?? 20, MAX_LIMIT);
    const base = [`MkId eq ${personId}`, ...dateRange("VoteDate", opts.from_date, opts.to_date)];
    const names = await this.personNames([personId]);
    if (!names.has(personId)) throw new KnessetApiError(`No Knesset person with id ${personId} (find ids with search_members)`);
    const countFor = (code: number) => this.query("KNS_PlenumVoteResult", { filter: and(...base, `ResultCode eq ${code}`), select: ["Id"], top: 1, count: true });
    const [page, ...counts] = await Promise.all([
      this.query("KNS_PlenumVoteResult", {
        filter: and(...base, opts.result ? `ResultCode eq ${VOTE_RESULTS[opts.result]}` : undefined),
        select: ["VoteID", "ResultCode"],
        orderby: "VoteDate desc,Id desc",
        top: limit,
        count: true,
      }),
      ...RESULT_ORDER.map((r) => countFor(VOTE_RESULTS[r])),
    ]);
    const voteRows = page.rows.length
      ? await this.queryAll("KNS_PlenumVote", {
          filter: idsFilter("Id", page.rows.map((r) => r.VoteID)),
          select: ["Id", "VoteDateTime", "VoteTitle", "VoteSubject", "VoteMethodDesc", "ItemID", "SessionID"],
        })
      : [];
    const votes = new Map(voteRows.map((v) => [v.Id as number, v]));
    const summary = Object.fromEntries(RESULT_ORDER.map((r, i) => [r, counts[i]!.count ?? null])) as Record<VoteResult, number | null>;
    const results = page.rows.map((r) => {
      const v = votes.get(r.VoteID);
      return {
        vote_id: r.VoteID as number,
        date: v ? date10(v.VoteDateTime) : null,
        time: v ? voteTime(v.VoteDateTime) : null,
        title: v ? text(v.VoteTitle) : null,
        subject: v ? text(v.VoteSubject) : null,
        method: v ? text(v.VoteMethodDesc) : null,
        item_id: v ? ((v.ItemID as number | null) ?? null) : null,
        result: RESULT_BY_CODE.get(r.ResultCode) ?? "present",
      };
    });
    return {
      person_id: personId,
      name: names.get(personId) ?? null,
      from_date: opts.from_date ?? null,
      to_date: opts.to_date ?? null,
      summary,
      total_matches: page.count ?? results.length,
      returned: results.length,
      results,
      source: SOURCE,
    };
  }

  /**
   * Voting-behaviour statistics of a member over a date range: votes cast, participation in the
   * votes that have per-member records, and loyalty to their faction's majority, vote by vote.
   */
  async getMemberVoteStats(personId: number, opts: { from_date?: string; to_date?: string; knesset_num?: number; max_votes?: number } = {}) {
    validateRange(opts.from_date, opts.to_date);
    const maxVotes = Math.min(Math.max(1, Math.trunc(opts.max_votes ?? DEFAULT_STATS_VOTES)), MAX_STATS_VOTES);
    const names = await this.personNames([personId]);
    if (!names.has(personId)) throw new KnessetApiError(`No Knesset person with id ${personId} (find ids with search_members)`);

    // 1. The member's faction stints, and the Israeli date range to analyse.
    const own = (
      await this.queryAll("KNS_PersonToPosition", {
        filter: and(`PersonID eq ${personId}`, `PositionID eq ${POSITION_FACTION_MEMBER}`, opts.knesset_num !== undefined ? `KnessetNum eq ${opts.knesset_num}` : undefined),
        select: ["PersonID", "FactionID", "FactionName", "KnessetNum", "StartDate", "FinishDate"],
        orderby: "StartDate",
      })
    )
      .map(stintFrom)
      .filter((s): s is FactionStint => s !== null);
    if (opts.knesset_num !== undefined && own.length === 0) throw new KnessetApiError(`Person ${personId} was not a faction member in Knesset ${opts.knesset_num}`);
    const today = israelToday(this.now());
    const from =
      opts.from_date ?? (opts.knesset_num !== undefined ? own[0]!.start : ((await this.currentKnesset()).started ?? today));
    const lastFinish = own.some((s) => s.finish === null) ? today : own.map((s) => s.finish!).sort().at(-1);
    const to = opts.to_date ?? (opts.knesset_num !== undefined && lastFinish ? lastFinish : today);
    if (to < from) throw new KnessetApiError("to_date must not be before from_date");
    const stints = own.filter((s) => s.start <= to && (s.finish === null || s.finish >= from));

    // 2. Everyone who sat in those factions during those periods.
    const factionIds = [...new Set(stints.map((s) => s.faction_id))];
    const mateRows = factionIds.length
      ? await this.queryAll(
          "KNS_PersonToPosition",
          { filter: and(idsFilter("FactionID", factionIds), `PositionID eq ${POSITION_FACTION_MEMBER}`), select: ["PersonID", "FactionID", "FactionName", "KnessetNum", "StartDate", "FinishDate"], orderby: "Id" },
          2000,
        )
      : [];
    const mates = mateRows.map(stintFrom).filter((s): s is FactionStint => s !== null && s.start <= to && (s.finish === null || s.finish >= from));
    const mateIds = [...new Set([personId, ...mates.map((s) => s.person_id)])];
    if (mateIds.length > MAX_FACTION_MATES) throw new KnessetApiError(`The range spans too many factions (${mateIds.length} members); use a narrower date range or knesset_num`);

    // 3. Votes in the range, newest first: the faction's results and, separately, whether the vote has any per-member records.
    const filter = and(...dateRange("VoteDateTime", from, to));
    const orderby = "VoteDateTime desc,Id desc";
    type Analysed = { id: number; date: string; title: string | null; records: number; results: Map<number, VoteResult> };
    const analysed: Analysed[] = [];
    let votesInRange: number | null = null;
    for (let skip = 0; analysed.length < maxVotes; skip += PAGE_SIZE) {
      const [withResults, withCounts] = await Promise.all([
        this.query("KNS_PlenumVote", {
          filter,
          select: ["Id", "VoteDateTime", "VoteTitle"],
          orderby,
          top: PAGE_SIZE,
          skip,
          expand: `VoteResults($filter=${idsFilter("MkId", mateIds)};$select=MkId,ResultCode)`,
        }),
        this.query("KNS_PlenumVote", { filter, select: ["Id"], orderby, top: PAGE_SIZE, skip, count: skip === 0, expand: "VoteResults($count=true;$top=0)" }),
      ]);
      if (skip === 0) votesInRange = withCounts.count ?? null;
      const recordCounts = new Map(withCounts.rows.map((v) => [v.Id as number, Number(v["VoteResults@odata.count"] ?? 0)]));
      for (const v of withResults.rows) {
        const date = date10(v.VoteDateTime);
        if (!date) continue;
        const results = new Map<number, VoteResult>();
        for (const r of (v.VoteResults ?? []) as Row[]) results.set(r.MkId, RESULT_BY_CODE.get(r.ResultCode) ?? "present");
        analysed.push({ id: v.Id, date, title: text(v.VoteTitle), records: recordCounts.get(v.Id) ?? 0, results });
      }
      if (withResults.rows.length < PAGE_SIZE) break;
    }
    const votes = analysed.slice(0, maxVotes);
    const truncated = votesInRange !== null ? votesInRange > votes.length : analysed.length > maxVotes;

    // 4. Per-vote statistics.
    const counts = { for: 0, against: 0, abstain: 0, present: 0, did_not_vote: 0 };
    let recordedMembers = 0;
    let notServing = 0;
    let noRecords = 0;
    let withLine = 0;
    let loyal = 0;
    let noLine = 0;
    const departures: { vote_id: number; date: string; title: string | null; voted: CastVote; faction_line: CastVote; faction: string | null; faction_votes: Record<CastVote, number> }[] = [];
    let departureCount = 0;
    const perFaction = new Map<string, { faction: string | null; votes_cast: number; with_line: number; loyal: number }>();
    for (const v of votes) {
      const stint = stintOn(stints, v.date);
      if (!stint) {
        notServing++;
        continue;
      }
      if (v.records === 0) {
        noRecords++;
        continue;
      }
      recordedMembers += v.records;
      const mine = v.results.get(personId);
      if (mine === undefined || mine === "absent") counts.did_not_vote++;
      else if (isCast(mine)) counts[mine]++;
      else counts.present++;
      if (!isCast(mine)) continue;
      const fkey = `${stint.faction_id}`;
      const f = perFaction.get(fkey) ?? { faction: stint.faction, votes_cast: 0, with_line: 0, loyal: 0 };
      f.votes_cast++;
      perFaction.set(fkey, f);
      const tally = factionTally(mates, stint, v.date, v.results, personId);
      const line = factionLine(tally);
      if (line === null) {
        noLine++;
        continue;
      }
      withLine++;
      f.with_line++;
      if (mine === line) {
        loyal++;
        f.loyal++;
      } else {
        departureCount++;
        if (departures.length < MAX_DEPARTURES) departures.push({ vote_id: v.id, date: v.date, title: v.title, voted: mine, faction_line: line, faction: stint.faction, faction_votes: tally });
      }
    }
    const eligible = counts.for + counts.against + counts.abstain + counts.present + counts.did_not_vote;
    const cast = counts.for + counts.against + counts.abstain;
    return {
      person_id: personId,
      name: names.get(personId) ?? null,
      from_date: from,
      to_date: to,
      factions: stints.map((s) => ({ faction: s.faction, faction_id: s.faction_id, knesset_num: s.knesset_num, start_date: s.start, finish_date: s.finish })),
      votes_in_range: votesInRange,
      votes_analysed: votes.length,
      truncated,
      analysed_since: truncated ? (votes.at(-1)?.date ?? null) : from,
      votes_while_not_a_faction_member: notServing,
      votes_without_member_records: noRecords,
      participation: {
        votes_with_member_records: eligible,
        ...counts,
        votes_cast: cast,
        participation_pct: pct(cast, eligible),
        non_participation_pct: pct(counts.did_not_vote, eligible),
        /** Context: how many of the 120 members have a record in an average vote of the same set. */
        average_members_recorded_per_vote: eligible ? Math.round((10 * recordedMembers) / eligible) / 10 : null,
      },
      faction_loyalty: {
        votes_cast: cast,
        votes_with_faction_line: withLine,
        with_faction: loyal,
        against_faction_line: withLine - loyal,
        no_clear_faction_line: noLine,
        loyalty_pct: pct(loyal, withLine),
        by_faction: [...perFaction.values()].map((f) => ({ ...f, loyalty_pct: pct(f.loyal, f.with_line) })),
      },
      departures_from_faction_line: departures,
      departures_total: departureCount,
      caveats: [
        "Only electronic and roll-call votes have per-member records; show-of-hands and secret votes (votes_without_member_records) are left out of every rate.",
        "The API records no 'absent' entries for current votes: did_not_vote counts votes with member records where this member has no record while sitting in a faction. Ministers, the Speaker and members on leave or abroad are often recorded this way, and many plenum votes are held with few members present, so a high non-participation rate is common and is not by itself a sign of neglect.",
        `The faction line is the most common vote (for / against / abstain) among the member's other faction colleagues on that day who voted, needing at least ${FACTION_LINE_MIN_VOTERS} of them and no tie; it is not the faction's official whip instruction, and coalition-wide agreements, free votes and pairing (קיזוז) are not recorded.`,
        "Faction membership comes from the Knesset's 'faction member' records; members who switched or split from a faction count with their faction of that day.",
        ...(truncated ? [`Only the newest ${votes.length} of ${votesInRange ?? "the"} votes in the range were analysed (max_votes); narrow the range or raise max_votes (up to ${MAX_STATS_VOTES}) for full coverage.`] : []),
      ],
      source: SOURCE,
    };
  }
}
