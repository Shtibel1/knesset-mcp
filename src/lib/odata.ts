/** Escape a string for use inside an OData v4 single-quoted literal. */
export function odataString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export interface ODataQuery {
  filter?: string;
  select?: string[];
  orderby?: string;
  top?: number;
  skip?: number;
  count?: boolean;
  /** Raw `$expand` clause, e.g. `VoteResults($filter=MkId in (1,2);$select=MkId)`. */
  expand?: string;
}

/**
 * `Id in (1,2,3)` for a list of numeric ids (empty list matches nothing). The `in` operator keeps the
 * expression under the server's 100-node limit, which a chain of `or`s would exceed after ~30 ids.
 */
export function idsFilter(field: string, ids: readonly number[]): string {
  // Placeholder ids such as -1 (a bill with no committee) make the server answer HTTP 473.
  const unique = [...new Set(ids)].filter((id) => Number.isFinite(id) && id > 0);
  if (unique.length === 0) return "false";
  return `${field} in (${unique.map((id) => Math.trunc(id)).join(",")})`;
}

/** `contains(...)` over the concatenation of fields, one clause per whitespace-separated token (AND). */
export function containsAll(expr: string, text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => `contains(${expr},${odataString(token)})`);
}

/**
 * Wrap a clause in parentheses so it can be AND-ed with others, but only when it contains an `or`:
 * the Knesset server answers HTTP 473 to a parenthesised `(contains(...))`.
 */
export const paren = (clause: string): string => (/\bor\b/.test(clause) ? `(${clause})` : clause);

export function and(...clauses: (string | undefined | false)[]): string | undefined {
  const parts = clauses.filter((c): c is string => typeof c === "string" && c.length > 0);
  return parts.length ? parts.map((c) => (parts.length > 1 ? paren(c) : c)).join(" and ") : undefined;
}

/**
 * Build the query string. Spaces become %20 (the Knesset server rejects '+') and commas stay literal
 * to keep `in (...)` lists short: the server answers 404 to query strings over ~2 KB.
 */
export function buildQueryString(q: ODataQuery): string {
  const params = new URLSearchParams();
  if (q.filter) params.set("$filter", q.filter);
  if (q.select?.length) params.set("$select", q.select.join(","));
  if (q.orderby) params.set("$orderby", q.orderby);
  if (q.top !== undefined) params.set("$top", String(q.top));
  if (q.skip) params.set("$skip", String(q.skip));
  if (q.count) params.set("$count", "true");
  if (q.expand) params.set("$expand", q.expand);
  return params.toString().replace(/\+/g, "%20").replace(/%2C/g, ",");
}
