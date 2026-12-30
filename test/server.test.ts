import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";
import { VERSION } from "../src/version.js";
import { NOW, fixtureFetch, noNetwork } from "./helpers.js";

async function connect(fetchImpl: typeof fetch = fixtureFetch()) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer({ fetch: fetchImpl, now: NOW, retryDelayMs: 0 }).connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

const text = (res: { content?: unknown }) => (res.content as Array<{ text: string }>)[0]!.text;

describe("MCP server", () => {
  it("lists all tools with real descriptions", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_bill",
      "get_bill_history",
      "get_committee",
      "get_committee_sessions",
      "get_knesset_overview",
      "get_member",
      "get_member_vote_stats",
      "get_member_votes",
      "get_plenum_sessions",
      "get_plenum_vote",
      "get_secondary_law",
      "list_bill_statuses",
      "list_committees",
      "list_factions",
      "search_bills",
      "search_laws",
      "search_members",
      "search_plenum_votes",
      "search_queries",
      "search_secondary_laws",
    ]);
    expect(tools.every((t) => (t.description ?? "").length > 80)).toBe(true);
    expect(client.getServerVersion()).toMatchObject({ name: "knesset-mcp", version: VERSION });
  });

  it("get_knesset_overview returns structured content and readable JSON", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "get_knesset_overview", arguments: {} });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ members: 120, knesset: { knesset_num: 26 } });
    expect(text(res)).toContain('"name_he": "העשרים ושש"');
  });

  it("search_members handles Hebrew queries", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "search_members", arguments: { query: "נתניהו" } });
    expect((res.structuredContent as { results: { person_id: number }[] }).results[0]!.person_id).toBe(965);
  });

  it("search_bills validates enums and filters", async () => {
    const client = await connect();
    const ok = await client.callTool({ name: "search_bills", arguments: { kind: "private", status: "קריאה ראשונה", knesset_num: 26, limit: 5 } });
    expect(ok.isError).toBeFalsy();
    expect((ok.structuredContent as { results: unknown[] }).results.length).toBeGreaterThan(0);
    const bad = await client.callTool({ name: "search_bills", arguments: { kind: "royal" } });
    expect(bad.isError).toBe(true);
  });

  it("get_bill_history returns chronological timeline and related bills", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "get_bill_history", arguments: { bill_id: 2240465 } });
    expect(res.isError).toBeFalsy();
    const h = res.structuredContent as { summary: { days_in_process: number; plenum_votes: number }; related_bills: { split_from: { bill_id: number }[] } };
    expect(h.summary.days_in_process).toBe(24);
    expect(h.summary.plenum_votes).toBe(2);
    expect(h.related_bills.split_from[0]!.bill_id).toBe(1046680);
  });

  it("get_bill returns initiators", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "get_bill", arguments: { bill_id: 2247079 } });
    expect((res.structuredContent as { initiators: unknown[] }).initiators).toHaveLength(4);
  });

  it("plenum vote tools chain from a bill to its vote and a member's record", async () => {
    const client = await connect();
    const search = await client.callTool({ name: "search_plenum_votes", arguments: { bill_id: 2247079 } });
    expect(search.isError).toBeFalsy();
    const voteId = (search.structuredContent as { votes: { vote_id: number }[] }).votes[0]!.vote_id;
    const vote = await client.callTool({ name: "get_plenum_vote", arguments: { vote_id: voteId } });
    expect((vote.structuredContent as { tally: { for: number } }).tally.for).toBe(65);
    const record = await client.callTool({ name: "get_member_votes", arguments: { person_id: 30121, from_date: "2026-11-01", to_date: "2026-11-30", result: "against", limit: 5 } });
    expect((record.structuredContent as { total_matches: number }).total_matches).toBe(3);
    const bad = await client.callTool({ name: "get_member_votes", arguments: { person_id: 965, result: "maybe" } });
    expect(bad.isError).toBe(true);
  });

  it("get_member_vote_stats returns loyalty and caveats, and validates max_votes", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "get_member_vote_stats", arguments: { person_id: 30993, from_date: "2026-11-10", to_date: "2026-11-30" } });
    expect(res.isError).toBeFalsy();
    const s = res.structuredContent as { faction_loyalty: { loyalty_pct: number }; caveats: string[] };
    expect(s.faction_loyalty.loyalty_pct).toBe(95.7);
    expect(s.caveats.length).toBeGreaterThanOrEqual(4);
    const bad = await client.callTool({ name: "get_member_vote_stats", arguments: { person_id: 965, max_votes: 5000 } });
    expect(bad.isError).toBe(true);
  });

  it("get_committee returns members with as_of and former members", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "get_committee", arguments: { committee_id: 4186, as_of: "2024-01-01", include_former: true } });
    expect(res.isError).toBeFalsy();
    const c = res.structuredContent as { as_of: string; chairs: { name: string }[]; former_members: unknown[] };
    expect(c.as_of).toBe("2024-01-01");
    expect(c.chairs[0]!.name).toBe("משה גפני");
    expect(c.former_members).toHaveLength(11);
    expect(text(res)).toContain('"role": "substitute"');
  });

  it("get_committee_sessions accepts dates and agenda flag", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "get_committee_sessions", arguments: { from_date: "2026-11-29", to_date: "2026-11-29", include_items: true, limit: 3 } });
    expect(res.isError).toBeFalsy();
    expect((res.structuredContent as { sessions: { agenda: unknown[] }[] }).sessions[0]!.agenda.length).toBeGreaterThan(0);
  });

  it("turns API and validation failures into isError results", async () => {
    const client = await connect();
    const missing = await client.callTool({ name: "get_member", arguments: { person_id: 999999999 } });
    expect(missing.isError).toBe(true);
    expect(text(missing)).toContain("No Knesset person with id 999999999");

    const badAsOf = await client.callTool({ name: "get_committee", arguments: { committee_id: 4288, as_of: "29/11/2026" } });
    expect(badAsOf.isError).toBe(true);

    const badDate = await client.callTool({ name: "get_committee_sessions", arguments: { from_date: "29/11/2026" } });
    expect(badDate.isError).toBe(true);

    const offline = await connect(noNetwork);
    const res = await offline.callTool({ name: "list_factions", arguments: {} });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("Could not reach the Knesset API");
  });

  it("exposes resources and templates", async () => {
    const client = await connect();
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual(["knesset://bill-statuses", "knesset://committees", "knesset://factions", "knesset://overview"]);
    const { resourceTemplates } = await client.listResourceTemplates();
    expect(resourceTemplates.map((r) => r.uriTemplate).sort()).toEqual(["knesset://bill/{id}", "knesset://bill/{id}/history", "knesset://committee/{id}", "knesset://member/{id}", "knesset://secondary-law/{id}", "knesset://vote/{id}"]);

    const factions = await client.readResource({ uri: "knesset://factions" });
    expect(JSON.parse((factions.contents[0] as { text: string }).text)).toMatchObject({ knesset_num: 26, total_members: 120 });

    const member = await client.readResource({ uri: "knesset://member/965" });
    expect(JSON.parse((member.contents[0] as { text: string }).text).name).toBe("בנימין נתניהו");

    const bill = await client.readResource({ uri: "knesset://bill/2247079" });
    const billHistory = await client.readResource({ uri: "knesset://bill/2240465/history" });
    expect(JSON.parse((billHistory.contents[0] as { text: string }).text)).toMatchObject({ bill_id: 2240465, passed: true });
    expect(JSON.parse((bill.contents[0] as { text: string }).text).bill_id).toBe(2247079);

    const vote = await client.readResource({ uri: "knesset://vote/46750" });
    expect(JSON.parse((vote.contents[0] as { text: string }).text)).toMatchObject({ vote_id: 46750, outcome_by_count: "for" });

    const committee = await client.readResource({ uri: "knesset://committee/4288" });
    expect(JSON.parse((committee.contents[0] as { text: string }).text)).toMatchObject({ committee_id: 4288, counts: { members: 22 } });

    await expect(client.readResource({ uri: "knesset://bill/abc" })).rejects.toThrow(/Invalid bill id/);
  });
  it("chains secondary legislation search to details and the resource", async () => {
    const client = await connect();
    const search = await client.callTool({ name: "search_secondary_laws", arguments: { authorizing_law_id: 2000985, regulator: "חקלאות", limit: 3 } });
    expect(search.isError).toBeFalsy();
    const id = (search.structuredContent as { results: { secondary_law_id: number }[] }).results[0]!.secondary_law_id;
    expect(id).toBe(2233763);
    const detail = await client.callTool({ name: "get_secondary_law", arguments: { secondary_law_id: id } });
    expect(detail.isError).toBeFalsy();
    expect(detail.structuredContent).toMatchObject({ secondary_law_id: 2233763, published: "2025-12-24" });
    const res = await client.readResource({ uri: "knesset://secondary-law/2233763" });
    expect(JSON.parse((res.contents[0] as { text: string }).text)).toEqual(detail.structuredContent);
    const missing = await client.callTool({ name: "get_secondary_law", arguments: { secondary_law_id: 999999999 } });
    expect(missing.isError).toBe(true);
    expect(text(missing)).toContain("No secondary law with id 999999999");
    const bad = await client.callTool({ name: "search_secondary_laws", arguments: { kind: "treaty" } });
    expect(bad.isError).toBe(true);
  });
});
