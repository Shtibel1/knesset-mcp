/** Today's date (YYYY-MM-DD) in Israel. */
export function israelToday(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * UTC offset of Asia/Jerusalem on a given local date, formatted for OData ("+02:00" / "+03:00"),
 * so day boundaries are exact across the DST switch.
 */
export function israelOffset(date: string): string {
  const probe = new Date(`${date}T12:00:00Z`);
  const part = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", timeZoneName: "longOffset" })
    .formatToParts(probe)
    .find((p) => p.type === "timeZoneName")?.value;
  const m = /GMT([+-]\d{2}):?(\d{2})?/.exec(part ?? "");
  return m ? `${m[1]}:${m[2] ?? "00"}` : "+02:00";
}

/** OData DateTimeOffset literal for the start of an Israeli calendar day. */
export function dayStart(date: string): string {
  return `${date}T00:00:00${israelOffset(date)}`;
}
