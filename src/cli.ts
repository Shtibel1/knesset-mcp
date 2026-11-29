#!/usr/bin/env node
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DEFAULT_HTTP_HOST, DEFAULT_HTTP_PORT, parseAllowedOrigins, startHttpServer } from "./http.js";
import { createServer } from "./server.js";
import { VERSION } from "./version.js";

const { values } = parseArgs({
  options: {
    http: { type: "boolean", default: false },
    port: { type: "string" },
    host: { type: "string" },
    "allowed-origin": { type: "string", multiple: true },
    "cache-ttl": { type: "string" },
    help: { type: "boolean", short: "h", default: false },
    version: { type: "boolean", short: "v", default: false },
  },
});

if (values.version) {
  console.log(VERSION);
  process.exit(0);
}

if (values.help) {
  console.error(`knesset-mcp — Israeli Knesset open data (members, bills, committees, laws, questions) MCP server

Usage:
  knesset-mcp                             speak MCP over stdio (default)
  knesset-mcp --http [--port 3000] [--host 127.0.0.1] [--allowed-origin https://app.example]
                                          serve Streamable HTTP at /mcp (stateless) and GET /healthz

Options:
  --cache-ttl <seconds>                   cache API responses for this long (default 300, 0 disables all caching;
                                          reference tables such as statuses and ministries are cached for 12 hours)

Environment: PORT, HOST, ALLOWED_ORIGINS (comma-separated) and KNESSET_CACHE_TTL (seconds) are used when the flags are omitted.`);
  process.exit(0);
}

const rawTtl = values["cache-ttl"] ?? process.env.KNESSET_CACHE_TTL;
let cacheTtlMs: number | undefined;
if (rawTtl !== undefined && rawTtl !== "") {
  const seconds = Number(rawTtl);
  if (!Number.isFinite(seconds) || seconds < 0) {
    console.error(`Invalid cache TTL: ${rawTtl}`);
    process.exit(1);
  }
  cacheTtlMs = seconds * 1000;
}

if (values.http) {
  const port = Number(values.port ?? process.env.PORT ?? DEFAULT_HTTP_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`Invalid port: ${values.port ?? process.env.PORT}`);
    process.exit(1);
  }
  const host = values.host ?? process.env.HOST ?? DEFAULT_HTTP_HOST;
  let allowedOrigins: string[];
  try {
    allowedOrigins = values["allowed-origin"]?.length
      ? parseAllowedOrigins(values["allowed-origin"].join(","))
      : parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  const running = await startHttpServer({ host, port, allowedOrigins, cacheTtlMs });
  console.error(`knesset-mcp listening on ${running.url}`);
  const shutdown = () => void running.close().finally(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
} else {
  const server = createServer({ cacheTtlMs });
  await server.connect(new StdioServerTransport());
  console.error("knesset-mcp running on stdio");
}
