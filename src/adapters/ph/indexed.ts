import manifest from "../../generated/ph-publication.json";
import { PH_META, phProvenance } from "./meta";
import type { Execute, Sql } from "./query";

const FILTER_SCAN_SIZE = 4000;
const FTS_FILTER_SCAN_SIZE = 64000;
const MAX_QUERY_CHARS = 300;
const MAX_TERMS = 12;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 50;
const CURSOR_PREFIX = `${manifest.revision}.`;
const productFields = "p.slug, p.name, p.tagline, p.website_url, p.categories, p.producthunt_url";

export const indexedPhProvenance = { ...phProvenance(), via: "ph-catalog Parquet · verified SQLite index" };

type IndexedSearch = {
  terms: string[];
  categories: string[];
  website: "yes" | "no" | null;
  after: number;
  limit: number;
};

// DuckDB strips combining marks and lowercases each Unicode code point.
export function normalizePhTerm(term: string) {
  const unaccented = term.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC");
  return Array.from(unaccented, (char) => char.toLowerCase()).join("");
}

export function readIndexedPhSearch(params: URLSearchParams): IndexedSearch | null {
  const q = params.get("q") ?? "";
  const limit = params.get("limit") ?? String(DEFAULT_LIMIT);
  const cursor = params.get("cursor");
  const after = cursor?.startsWith(CURSOR_PREFIX) ? cursor.slice(CURSOR_PREFIX.length) : "";
  const categories = [...new Set(params.getAll("category"))];
  const website = params.get("website");
  if (
    q.length > MAX_QUERY_CHARS ||
    q.includes("\u0000") ||
    !/^\d{1,2}$/.test(limit) ||
    Number(limit) < 1 ||
    Number(limit) > MAX_LIMIT ||
    (cursor !== null && (!/^\d+$/.test(after) || Number(after) > manifest.sourceRecords)) ||
    categories.length > 12 ||
    categories.some((category) => category.length < 1 || category.length > 120 || category.includes("\u0000")) ||
    (website !== "yes" && website !== "no" && website !== null)
  ) {
    return null;
  }
  const terms = [...new Set(q.trim().split(/\s+/).map(normalizePhTerm).filter(Boolean))];
  if (terms.length > MAX_TERMS) return null;
  return { terms, categories, website, after: Number(after), limit: Number(limit) };
}

function indexedSearchSql(search: IndexedSearch, projection: "summary" | "full"): { sql: Sql; lastScannedId: number } {
  const longTerms = search.terms.filter((term) => [...term].length >= 3);
  const useFts = longTerms.length > 0;
  const useCategoryIndex = !useFts && search.categories.length > 0;
  const rowId = useFts ? "ph_fts.rowid" : "p.id";
  let table = useFts ? "ph_fts JOIN ph p ON p.id = ph_fts.rowid" : "ph p";
  // Sampling trigrams can admit unrelated words. Even when there are no
  // other filters, cap the rowid span checked by the exact literal predicate.
  const hasResidualFilter =
    search.terms.some((term) => [...term].length !== 3) || search.categories.length > 0 || search.website !== null;
  // Indexed lookup can skip nonmatching rowids, so it can use a wider key range.
  const scanSize = useFts || useCategoryIndex ? FTS_FILTER_SCAN_SIZE : FILTER_SCAN_SIZE;
  const lastScannedId = hasResidualFilter
    ? Math.min(manifest.sourceRecords, search.after + scanSize)
    : manifest.sourceRecords;
  const params: Sql["params"] = [search.after, lastScannedId];
  const bounds = [`${rowId} > ?`, `${rowId} <= ?`];
  const where = useCategoryIndex ? [] : bounds;
  if (useCategoryIndex) {
    const site = search.website === null ? "" : " AND has_website = ?";
    table = `(SELECT DISTINCT product_id FROM ph_category WHERE product_id > ? AND product_id <= ?
      AND category IN (SELECT value FROM json_each(?))${site}) categories CROSS JOIN ph p ON p.id = categories.product_id`;
    params.push(JSON.stringify(search.categories));
    if (search.website !== null) params.push(search.website === "yes" ? 1 : 0);
  }
  if (useFts) {
    // The compact index omits positions. Trigrams select candidates and instr checks the full term.
    const trigrams = new Set(
      longTerms.flatMap((term) => {
        const characters = [...term];
        const last = characters.length - 3;
        return [0, Math.floor(last / 2), last].map((start) => characters.slice(start, start + 3).join(""));
      }),
    );
    where.push("ph_fts MATCH ?");
    params.push([...trigrams].map((trigram) => `"${trigram.replaceAll('"', '""')}"`).join(" AND "));
  }
  for (const term of search.terms) {
    where.push("instr(p.searchable, ?) > 0");
    params.push(term);
  }
  if (!useCategoryIndex && search.categories.length) {
    where.push("EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value IN (SELECT value FROM json_each(?)))");
    params.push(JSON.stringify(search.categories));
  }
  if (!useCategoryIndex && search.website) {
    const hasSite = "coalesce(trim(p.website_url), '') <> ''";
    where.push(search.website === "yes" ? hasSite : `NOT (${hasSite})`);
  }
  params.push(search.limit + 1);
  const description = projection === "full" ? "p.description" : "substr(p.description, 1, 320) AS description_excerpt";
  return {
    lastScannedId,
    sql: {
      text: `SELECT p.id, ${productFields}, ${description} FROM ${table}
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ${rowId} LIMIT ?`,
      params,
    },
  };
}

function withCategories(row: Record<string, unknown>) {
  return { ...row, categories: JSON.parse(String(row.categories)) as string[] };
}

export function createIndexedPhReader(execute: Execute) {
  return {
    async ready() {
      const rows = await execute({
        text: `SELECT 1 FROM ph_export WHERE revision = ? AND source_url = ? AND source_sha256 = ? AND source_records = ?
          AND EXISTS (SELECT 1 FROM sqlite_master WHERE name = 'ph_category' AND type = 'table') LIMIT 1`,
        params: [manifest.revision, manifest.sourceUrl, manifest.sourceSha256, PH_META.fullCount],
      });
      return rows.length === 1;
    },
    async search(query: IndexedSearch, projection: "summary" | "full" = "summary") {
      const { sql, lastScannedId } = indexedSearchSql(query, projection);
      const rows = await execute(sql);
      const page = rows.slice(0, query.limit);
      const nextId = rows.length > query.limit ? Number(page[page.length - 1].id) : lastScannedId;
      return {
        rows: page.map(({ id: _id, ...row }) => withCategories(row)),
        cursor: nextId < manifest.sourceRecords ? `${CURSOR_PREFIX}${nextId}` : null,
        provenance: indexedPhProvenance,
      };
    },
    async record(slug: string) {
      const [row] = await execute({
        text: `SELECT ${productFields}, p.description FROM ph p WHERE p.slug = ?`,
        params: [slug],
      });
      return row ? { data: withCategories(row), provenance: indexedPhProvenance } : null;
    },
  };
}
