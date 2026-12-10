#!/usr/bin/env node
// Re-record the test fixtures from the live Knesset API and print a live check of
// every tool. Usage: npm run record-fixtures [-- --only <regex>]
// With --only, just the matching scenarios are re-recorded and merged into the
// existing manifest, so the expectations of the other tests stay valid.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { KnessetClient } from "../dist/index.js";
import { SCENARIOS, fixtureKey } from "../test/scenarios.mjs";

const dir = new URL("../test/fixtures/", import.meta.url);
mkdirSync(dir, { recursive: true });
const onlyIdx = process.argv.indexOf("--only");
const only = onlyIdx > 0 ? new RegExp(process.argv[onlyIdx + 1] ?? "") : null;
const manifestUrl = new URL("manifest.json", dir);
const manifest = only && existsSync(manifestUrl) ? JSON.parse(readFileSync(manifestUrl, "utf8")) : {};
const recordedNow = new Set();

const recordingFetch = async (input, init) => {
  const res = await fetch(input, init);
  const body = await res.text();
  const url = new URL(String(input));
  const key = fixtureKey(url);
  const slug = url.pathname.split("/").filter(Boolean).slice(-1).join("-");
  const file = `${slug}-${createHash("sha1").update(key).digest("hex").slice(0, 10)}.json`;
  writeFileSync(new URL(file, dir), body);
  manifest[key] = { file, status: res.status };
  recordedNow.add(key);
  return new Response(body, { status: res.status, headers: { "Content-Type": "application/json" } });
};

const client = new KnessetClient({ fetch: recordingFetch, cacheTtlMs: 60_000, retries: 4, retryDelayMs: 1000, timeoutMs: 60_000, now: () => new Date(SCENARIOS.now) });
let failed = 0;
for (const s of SCENARIOS.cases.filter((c) => !only || only.test(c.name))) {
  try {
    const out = await s.run(client);
    console.log(`\n=== ${s.name}\n${JSON.stringify(out, null, 1).slice(0, 1200)}`);
  } catch (err) {
    console.log(`\n=== ${s.name}\nERROR: ${err.message}`);
    if (!s.expectError) failed++;
  }
}
writeFileSync(manifestUrl, JSON.stringify(manifest, null, 2) + "\n");
console.log(`\nRecorded ${recordedNow.size} responses (${Object.keys(manifest).length} in the manifest); ${failed} unexpected failures.`);
process.exit(failed ? 1 : 0);
