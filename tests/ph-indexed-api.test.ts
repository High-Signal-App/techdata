import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { createIndexedPhReader, normalizePhTerm } from "../src/adapters/ph/indexed";
import manifest from "../src/generated/ph-publication.json";
import { createApp } from "../src/server/app";

const database = new DatabaseSync(":memory:");
database.exec(`
  CREATE TABLE ph_export (revision TEXT, source_url TEXT, source_sha256 TEXT, source_records INTEGER);
  CREATE TABLE ph (id INTEGER PRIMARY KEY, slug TEXT UNIQUE, name TEXT, tagline TEXT, description TEXT,
    website_url TEXT, categories TEXT, producthunt_url TEXT, searchable TEXT);
  CREATE TABLE ph_category (category TEXT, product_id INTEGER, has_website INTEGER);
  CREATE VIRTUAL TABLE ph_fts USING fts5(searchable, content='ph', content_rowid='id', tokenize='trigram', detail=none, columnsize=0);
`);
database
  .prepare("INSERT INTO ph_export VALUES (?, ?, ?, ?)")
  .run(manifest.revision, manifest.sourceUrl, manifest.sourceSha256, manifest.sourceRecords);
const product = database.prepare("INSERT INTO ph VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
for (const [id, slug, name, tagline, description, website, category] of [
  [1, "aa-career", "ÀA Career", "Résumé builder", "Draft a resume", "https://example.com", "Career"],
  [2, "b-reviewer", "B Reviewer", 'Review code "live"', "A".repeat(600), null, "Review"],
  [3, "c-career", "C Career", "Résumé coach", "Improve your biography", " ", "Career"],
  [4, "d-decoy", "D Decoy", "Result volume", "Shared trigrams in different words", null, "Other"],
  [64001, "late-product", "Z Last", "Window sample", "A longword result", null, "Other"],
  [4005, "δύο", "Δύο", "AI catalogue", "A late short-query match", null, "Automation"],
] as const) {
  product.run(
    id,
    slug,
    name,
    tagline,
    description,
    website,
    JSON.stringify([category]),
    `https://www.producthunt.com/products/${slug}`,
    normalizePhTerm(`${name} ${tagline} ${description}`),
  );
}
database.exec("INSERT INTO ph_fts(ph_fts) VALUES ('rebuild')");
database.exec(`INSERT INTO ph_category
  SELECT j.value, p.id, coalesce(trim(p.website_url), '') <> ''
  FROM ph p, json_each(p.categories) j`);

const index = createIndexedPhReader(async ({ text, params }) => database.prepare(text).all(...params));
const unusedNomad = async () => {
  throw new Error("Unexpected Nomad snapshot lookup");
};
const app = createApp({ nomad: unusedNomad, phIndex: () => index });

afterAll(() => database.close());

describe("indexed Product Hunt API", () => {
  it("returns cursor pages in the index's alphabetical order", async () => {
    const initial = await app.request("/api/ph/search?q=résumé&limit=1");
    expect(initial.status).toBe(200);
    const first = await initial.json<{ rows: { slug: string }[]; cursor: string; provenance: { revision: string } }>();
    expect(first.rows.map((row) => row.slug)).toEqual(["aa-career"]);
    expect(first.provenance.revision).toBe(manifest.revision);
    const query = new URLSearchParams({ q: "résumé", limit: "1", cursor: first.cursor });
    const next = await app.request(`/api/ph/search?${query}`);
    expect(await next.json()).toMatchObject({ rows: [{ slug: "c-career" }], cursor: `${manifest.revision}.64001` });
  });

  it("applies category OR and website filters, quoting literal search terms", async () => {
    const filters = await app.request("/api/ph/search?category=Career&category=Review&website=no");
    const filtered = await filters.json<{ rows: { slug: string }[] }>();
    expect(filtered.rows.map((row) => row.slug)).toEqual(["b-reviewer", "c-career"]);
    const literal = await app.request("/api/ph/search?q=review+%22live%22");
    const found = await literal.json<{ rows: { slug: string; description_excerpt: string }[] }>();
    expect(found.rows).toMatchObject([{ slug: "b-reviewer", description_excerpt: "A".repeat(320) }]);
  });

  it("checks the full literal term after a compact index candidate match", async () => {
    const candidates = database
      .prepare("SELECT rowid FROM ph_fts WHERE ph_fts MATCH ? ORDER BY rowid")
      .all('"res" AND "esu" AND "ume"');
    expect(candidates.map((row) => row.rowid)).toEqual([1, 3, 4]);
    const response = await app.request("/api/ph/search?q=résumé");
    const result = await response.json<{ rows: { slug: string }[] }>();
    expect(result.rows.map((row) => row.slug)).toEqual(["aa-career", "c-career"]);
  });

  it("bounds residual long-term scans and continues to later exact matches", async () => {
    const requests: unknown[][] = [];
    const bounded = createIndexedPhReader(async ({ text, params }) => {
      requests.push([...params]);
      return database.prepare(text).all(...params);
    });
    const query = { terms: ["longword"], categories: [], website: null, after: 0, limit: 10 };
    const first = await bounded.search(query);
    expect(requests).toHaveLength(1);
    expect(requests[0].slice(0, 2)).toEqual([0, 64000]);
    expect(first.rows).toEqual([]);
    expect(first.cursor).toBe(`${manifest.revision}.64000`);
    const second = await bounded.search({ ...query, after: 64000 }, "full");
    expect(requests).toHaveLength(2);
    expect(requests[1].slice(0, 2)).toEqual([64000, 128000]);
    expect(second.rows).toMatchObject([{ slug: "late-product", description: "A longword result" }]);
  });

  it("exports unabridged records and keeps cursor semantics for empty or filtered pages", async () => {
    const first = await app.request("/api/ph/export-page?q=review&category=Review&website=no");
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      rows: [{ slug: "b-reviewer", description: "A".repeat(600), categories: ["Review"] }],
      provenance: { revision: manifest.revision },
    });
    const empty = await app.request("/api/ph/export-page?q=ai");
    const page = await empty.json<{ rows: { slug: string }[]; cursor: string }>();
    expect(page.rows).toEqual([]);
    expect(page.cursor).toBe(`${manifest.revision}.4000`);
    const next = await app.request(`/api/ph/export-page?${new URLSearchParams({ q: "ai", cursor: page.cursor })}`);
    expect(await next.json()).toMatchObject({ rows: [{ slug: "δύο" }] });
    expect((await app.request("/api/ph/export-page?limit=21")).status).toBe(400);
    const unavailable = createApp({ nomad: unusedNomad });
    expect((await unavailable.request("/api/ph/export-page")).status).toBe(503);
  });

  it("allows short terms to continue over a bounded window with no matches", async () => {
    const before = await app.request("/api/ph/search?q=ai");
    const first = await before.json<{ rows: { slug: string }[]; cursor: string }>();
    expect(first.rows).toEqual([]);
    expect(first.cursor).toBe(`${manifest.revision}.4000`);
    const query = new URLSearchParams({ q: "ai", cursor: first.cursor });
    const next = await app.request(`/api/ph/search?${query}`);
    expect(await next.json()).toMatchObject({ rows: [{ slug: "δύο" }] });
  });

  it("handles exact Unicode slugs and missing or invalid input", async () => {
    const record = await app.request("/api/ph/product?slug=%CE%B4%CF%8D%CE%BF");
    expect(record.status).toBe(200);
    expect(await record.json()).toMatchObject({
      data: { slug: "δύο", description: "A late short-query match", categories: ["Automation"] },
    });
    expect((await app.request("/api/ph/product?slug=unknown")).status).toBe(404);
    expect((await app.request("/api/ph/product?slug=%00")).status).toBe(400);
    expect((await app.request("/api/ph/search?cursor=older-revision.3")).status).toBe(400);
    expect((await app.request("/api/ph/search?limit=500")).status).toBe(400);
  });

  it("returns a retryable availability error until a matching index is bound", async () => {
    const disabled = createApp({ nomad: unusedNomad });
    const unavailable = await disabled.request("/api/ph/search?q=resume");
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: "ph_index_unavailable" });
    const stale = createApp({ nomad: unusedNomad, phIndex: () => createIndexedPhReader(async () => []) });
    expect((await stale.request("/api/ph/product?slug=aa-career")).status).toBe(503);
  });

  it("normalizes case and accents without changing Hangul syllables", () => {
    expect(normalizePhTerm("ΣΟΣ RéSUMé 가나다")).toBe("σοσ resume 가나다");
  });
});
