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
      "get_committee_sessions",
      "get_knesset_overview",
      "get_member",
      "get_plenum_sessions",
      "list_bill_statuses",
      "list_committees",
      "list_factions",
      "search_bills",
      "search_laws",
      "search_members",
      "search_queries",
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

  it("get_bill returns initiators", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "get_bill", arguments: { bill_id: 2247079 } });
    expect((res.structuredContent as { initiators: unknown[] }).initiators).toHaveLength(4);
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
    expect(resourceTemplates.map((r) => r.uriTemplate).sort()).toEqual(["knesset://bill/{id}", "knesset://member/{id}"]);

    const factions = await client.readResource({ uri: "knesset://factions" });
    expect(JSON.parse((factions.contents[0] as { text: string }).text)).toMatchObject({ knesset_num: 26, total_members: 120 });

    const member = await client.readResource({ uri: "knesset://member/965" });
    expect(JSON.parse((member.contents[0] as { text: string }).text).name).toBe("בנימין נתניהו");

    const bill = await client.readResource({ uri: "knesset://bill/2247079" });
    expect(JSON.parse((bill.contents[0] as { text: string }).text).bill_id).toBe(2247079);

    await expect(client.readResource({ uri: "knesset://bill/abc" })).rejects.toThrow(/Invalid bill id/);
  });
});
