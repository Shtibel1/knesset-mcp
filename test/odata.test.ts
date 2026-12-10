import { describe, expect, it } from "vitest";
import { and, buildQueryString, containsAll, idsFilter, odataString } from "../src/lib/odata.js";
import { addDays, dayStart, isIsoDate, israelOffset, israelToday } from "../src/lib/dates.js";

describe("OData helpers", () => {
  it("escapes single quotes in string literals", () => {
    expect(odataString("ג'ורג'")).toBe("'ג''ורג'''");
  });

  it("builds `in` lists, dropping duplicates and placeholder ids", () => {
    expect(idsFilter("Id", [3, 1, 3, -1, 0])).toBe("Id in (3,1)");
    expect(idsFilter("Id", [])).toBe("false");
    expect(idsFilter("Id", [-1])).toBe("false");
  });

  it("splits free text into one contains() per word", () => {
    expect(containsAll("Name", "  חוק   החינוך ")).toEqual(["contains(Name,'חוק')", "contains(Name,'החינוך')"]);
    expect(containsAll("Name", "   ")).toEqual([]);
  });

  it("joins clauses with and, parenthesising only `or` expressions", () => {
    expect(and("A eq 1", undefined, false, "contains(B,'x')")).toBe("A eq 1 and contains(B,'x')");
    expect(and("A eq 1 or A eq 2", "B eq 3")).toBe("(A eq 1 or A eq 2) and B eq 3");
    expect(and()).toBeUndefined();
    // The Knesset server answers HTTP 473 to a parenthesised contains(), so single clauses stay bare.
    expect(and("contains(Name,'x')", "IsCurrent eq true")).not.toContain("(contains");
  });

  it("encodes spaces as %20, keeps commas literal and encodes the + of UTC offsets", () => {
    const qs = buildQueryString({ filter: "StartDate ge 2026-11-29T00:00:00+02:00 and Id in (1,2)", select: ["Id", "Name"], top: 5, skip: 10, count: true });
    expect(qs).toContain("%24filter=StartDate%20ge%202026-11-29T00%3A00%3A00%2B02%3A00%20and%20Id%20in%20%281,2%29");
    expect(qs).toContain("%24select=Id,Name");
    expect(qs).toContain("%24top=5");
    expect(qs).toContain("%24skip=10");
    expect(qs).toContain("%24count=true");
    expect(qs).not.toContain("+");
    expect(buildQueryString({ top: 3 })).toBe("%24top=3");
  });

  it("adds $expand with nested options, keeping commas literal", () => {
    const qs = buildQueryString({ filter: "Id eq 1", expand: "VoteResults($filter=MkId in (965,532);$select=MkId,ResultCode)" });
    expect(new URLSearchParams(qs).get("$expand")).toBe("VoteResults($filter=MkId in (965,532);$select=MkId,ResultCode)");
    expect(qs).toContain("965,532");
    expect(qs).not.toContain("+");
  });
});

describe("Israel dates", () => {
  it("computes today in Israel, not UTC", () => {
    expect(israelToday(new Date("2026-11-28T22:30:00Z"))).toBe("2026-11-29");
    expect(israelToday(new Date("2026-07-01T20:59:00Z"))).toBe("2026-07-01");
    expect(israelToday(new Date("2026-07-01T21:00:00Z"))).toBe("2026-07-02");
  });

  it("uses the right UTC offset on both sides of the DST switch", () => {
    expect(israelOffset("2026-01-15")).toBe("+02:00");
    expect(israelOffset("2026-07-15")).toBe("+03:00");
    expect(dayStart("2026-11-29")).toBe("2026-11-29T00:00:00+02:00");
    expect(dayStart("2026-08-01")).toBe("2026-08-01T00:00:00+03:00");
  });

  it("validates and shifts ISO dates", () => {
    expect(isIsoDate("2026-02-28")).toBe(true);
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("2026-2-3")).toBe(false);
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});
