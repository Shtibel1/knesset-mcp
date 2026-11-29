import { describe, expect, it } from "vitest";
import { KnessetClient } from "../src/lib/knesset.js";
import { TtlCache } from "../src/lib/cache.js";
import { fixtureFetch, type Recorded } from "./helpers.js";

describe("TtlCache", () => {
  it("returns the cached value until the TTL expires", async () => {
    let now = 0;
    const cache = new TtlCache<number>(1000, 10, () => now);
    let calls = 0;
    const load = () => Promise.resolve(++calls);
    expect(await cache.getOrCreate("k", load)).toBe(1);
    now = 999;
    expect(await cache.getOrCreate("k", load)).toBe(1);
    now = 1000;
    expect(await cache.getOrCreate("k", load)).toBe(2);
  });

  it("shares one in-flight promise between concurrent callers", async () => {
    const cache = new TtlCache<string>(1000);
    let calls = 0;
    const load = () => new Promise<string>((resolve) => setTimeout(() => resolve(`v${++calls}`), 5));
    const [a, b] = await Promise.all([cache.getOrCreate("k", load), cache.getOrCreate("k", load)]);
    expect([a, b, calls]).toEqual(["v1", "v1", 1]);
  });

  it("never caches failures", async () => {
    const cache = new TtlCache<string>(1000);
    await expect(cache.getOrCreate("k", () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(cache.size).toBe(0);
    expect(await cache.getOrCreate("k", () => Promise.resolve("ok"))).toBe("ok");
  });

  it("evicts the oldest entry when full and is a no-op when the TTL is 0", async () => {
    const cache = new TtlCache<number>(1000, 2);
    for (const key of ["a", "b", "c"]) await cache.getOrCreate(key, () => Promise.resolve(1));
    expect(cache.size).toBe(2);
    let calls = 0;
    const off = new TtlCache<number>(0);
    await off.getOrCreate("k", () => Promise.resolve(++calls));
    await off.getOrCreate("k", () => Promise.resolve(++calls));
    expect([calls, off.size]).toEqual([2, 0]);
  });
});

describe("KnessetClient cache TTLs", () => {
  it("keeps reference tables for 12 hours but refreshes query data after 5 minutes", async () => {
    const clock = { t: Date.parse("2026-11-29T07:30:00Z") };
    const recorded: Recorded = { urls: [] };
    const client = new KnessetClient({ fetch: fixtureFetch(recorded), now: () => new Date(clock.t) });
    const count = (entity: string) => recorded.urls.filter((u) => u.pathname.endsWith(`/${entity}`)).length;
    const run = () => client.searchBills({ limit: 5 });

    await run();
    expect([count("KNS_Bill"), count("KNS_Status"), count("KNS_KnessetDates")]).toEqual([1, 1, 1]);

    clock.t += 4 * 60_000;
    await run();
    expect([count("KNS_Bill"), count("KNS_Status")]).toEqual([1, 1]);

    clock.t += 2 * 60_000; // 6 minutes: bills expired, reference tables still fresh
    await run();
    expect([count("KNS_Bill"), count("KNS_Status"), count("KNS_KnessetDates")]).toEqual([2, 1, 1]);

    clock.t += 12 * 60 * 60_000;
    await run();
    expect([count("KNS_Bill"), count("KNS_Status"), count("KNS_KnessetDates")]).toEqual([3, 2, 2]);
  });

  it("caches nothing when the TTL is 0", async () => {
    const recorded: Recorded = { urls: [] };
    const client = new KnessetClient({ fetch: fixtureFetch(recorded), cacheTtlMs: 0, now: () => new Date("2026-11-29T07:30:00Z") });
    await client.listBillStatuses();
    await client.listBillStatuses();
    expect(recorded.urls.filter((u) => u.pathname.endsWith("/KNS_Status"))).toHaveLength(2);
    expect(client.cacheSize).toBe(0);
  });
});
