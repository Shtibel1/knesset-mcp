import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { MAX_BODY_BYTES, parseAllowedOrigins, startHttpServer, type RunningHttpServer } from "../src/http.js";
import { VERSION } from "../src/version.js";
import { NOW, fixtureFetch, type Recorded } from "./helpers.js";

let running: RunningHttpServer | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

const mockFetch = fixtureFetch();

async function connect(url: string) {
  const client = new Client({ name: "http-test", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  return client;
}

describe("Streamable HTTP transport", () => {
  it("serves tools to a real MCP client over HTTP", async () => {
    running = await startHttpServer({ port: 0, fetch: mockFetch, now: NOW });
    expect(running.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);

    const client = await connect(running.url);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain("search_bills");

    const res = await client.callTool({ name: "list_factions", arguments: {} });
    expect(res.isError).toBeFalsy();
    expect((res.structuredContent as { total_members: number }).total_members).toBe(120);
    await client.close();
  });

  it("shares one response cache across stateless requests", async () => {
    const recorded: Recorded = { urls: [] };
    running = await startHttpServer({ port: 0, fetch: fixtureFetch(recorded), now: NOW });
    for (let i = 0; i < 2; i++) {
      const client = await connect(running.url);
      const res = await client.callTool({ name: "list_bill_statuses", arguments: {} });
      expect(res.isError).toBeFalsy();
      await client.close();
    }
    // The status table is fetched once for both stateless requests.
    expect(recorded.urls.filter((u) => u.pathname.endsWith("/KNS_Status"))).toHaveLength(1);
    expect(recorded.urls).toHaveLength(1);
  });

  it("is stateless: separate clients work independently", async () => {
    running = await startHttpServer({ port: 0, fetch: mockFetch, now: NOW });
    const [a, b] = await Promise.all([connect(running.url), connect(running.url)]);
    const [ta, tb] = await Promise.all([a.listTools(), b.listTools()]);
    expect(ta.tools.length).toBe(tb.tools.length);
    await Promise.all([a.close(), b.close()]);
  });

  it("exposes a health check", async () => {
    running = await startHttpServer({ port: 0 });
    const res = await fetch(running.url.replace(/\/mcp$/, "/healthz"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", name: "knesset-mcp", version: VERSION });
  });

  it("returns 404 for unknown paths and 405 for GET /mcp", async () => {
    running = await startHttpServer({ port: 0 });
    expect((await fetch(running.url.replace(/\/mcp$/, "/nope"))).status).toBe(404);
    const get = await fetch(running.url);
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
  });

  it("rejects invalid JSON with 400", async () => {
    running = await startHttpServer({ port: 0 });
    const res = await fetch(running.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: "{not json",
    });
    expect(res.status).toBe(400);
  });

  it("rejects bodies over 1 MB with 413", async () => {
    running = await startHttpServer({ port: 0 });
    const res = await fetch(running.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ pad: "x".repeat(MAX_BODY_BYTES + 10) }),
    });
    expect(res.status).toBe(413);
  });

  it("blocks disallowed browser origins and allows listed ones", async () => {
    running = await startHttpServer({ port: 0, allowedOrigins: ["https://ok.example"] });
    const init = (origin: string) => ({
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Origin: origin,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
      }),
    });
    expect((await fetch(running.url, init("https://evil.example"))).status).toBe(403);
    expect((await fetch(running.url, init("https://ok.example"))).status).toBe(200);
  });
});

describe("parseAllowedOrigins", () => {
  it("returns an empty list for unset or blank input", () => {
    expect(parseAllowedOrigins(undefined)).toEqual([]);
    expect(parseAllowedOrigins("  ,  ")).toEqual([]);
  });

  it("splits on commas and whitespace, drops trailing slashes and duplicates", () => {
    expect(parseAllowedOrigins("https://a.example, https://b.example/\nhttps://a.example http://localhost:5173")).toEqual([
      "https://a.example",
      "https://b.example",
      "http://localhost:5173",
    ]);
  });

  it("rejects values that are not bare http(s) origins", () => {
    expect(() => parseAllowedOrigins("not a url")).toThrow(/Invalid origin/);
    expect(() => parseAllowedOrigins("ftp://files.example")).toThrow(/Invalid origin/);
    expect(() => parseAllowedOrigins("https://a.example/path")).toThrow(/expected scheme/);
  });

  it("feeds straight into the origin guard", async () => {
    running = await startHttpServer({ port: 0, fetch: mockFetch, allowedOrigins: parseAllowedOrigins("https://ok.example/") });
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    const denied = await fetch(running.url, { method: "POST", body, headers: { ...headers, Origin: "https://evil.example" } });
    expect(denied.status).toBe(403);
    const allowed = await fetch(running.url, { method: "POST", body, headers: { ...headers, Origin: "https://ok.example" } });
    expect(allowed.status).toBe(200);
  });
});
