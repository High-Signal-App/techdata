/**
 * techdata API (Hono), mounted at /api/* by src/pages/api/[...path].ts. Every
 * route is read-only and wraps data with its provenance.
 */
import { createAppHealthClient } from "@saas-maker/app-health";
import { honoMiddleware } from "@saas-maker/app-health/hono";
import { toCSV, toJSON } from "@saas-maker/ui/lib/export";
import { Hono } from "hono";
import {
  createFoodAdapter,
  FOOD_API_BASE,
  FOOD_DIRECT_VIA,
  FOOD_SITE,
  type FoodAdapter,
  FoodUpstreamError,
} from "../adapters/food";
import { createD1FoodAdapter, FOOD_DIRECT_BASE } from "../adapters/food/d1";
import { nomadProvenance, nomadSummary } from "../adapters/nomad/meta";
import {
  COMPARE_METRICS,
  comparisonCell,
  type Dataset,
  explorable,
  exportColumns,
  type Place,
  queryPlaces,
  readPlacesQuery,
  sourceUrl,
} from "../adapters/nomad/places";
import { createPapersAdapter, type PapersAdapter } from "../adapters/papers";
import { phAdapter } from "../adapters/ph";
import { createIndexedPhReader, readIndexedPhSearch } from "../adapters/ph/indexed";
import { phProvenance } from "../adapters/ph/meta";
import { createPodcastsAdapter, type PodcastsAdapter, UpstreamError } from "../adapters/podcasts";
import { createRedditAdapter, type RedditAdapter, UpstreamError as RedditUpstreamError } from "../adapters/reddit";
import type { CollectionAdapter, CollectionSummary, Provenance, SearchHit } from "../adapters/types";
import { searchPlaces } from "../lib/nomad-search";
import { type CatalogProduct, type PublishedProduct, phPublication } from "../lib/ph-publication";
import { communityExportColumns } from "../lib/public-reddit-view";
import { PUBLIC_ORIGIN } from "../lib/site";
import { compareResolvedRecords, hasDistinctRecords, workbenchComparisonInput } from "../lib/workbench-comparison";
import { COLLECTION_CAP, GLOBAL_CAP, mergeResults, SEARCH_TIMEOUT_MS } from "../search";
import { publicComparisonLookup } from "./comparison";
import { queryRedditCommunities, redditCommunityRow } from "./reddit-communities";
import { createRedditThreadRoutes } from "./reddit-threads";

export type Env = {
  APP_HEALTH_INGEST_KEY?: string;
  APP_HEALTH_ENVIRONMENT?: string;
  APP_HEALTH_RELEASE?: string;
  PODCASTS_API_BASE?: string;
  REDDIT_INSIGHTS_API_BASE?: string;
  RESEARCH_PAPERS_BASE?: string;
  FOOD_API_BASE?: string;
  FOOD_CATALOG_DB?: D1Database;
  FOOD_READ_SOURCE?: "http" | "d1";
  DATA?: R2Bucket;
  PH_SEARCH_INDEX?: D1Database;
};

export type AppDeps = {
  /** Loads the Nomad Atlas snapshot (bundled JSON in the Worker; injectable in tests). */
  nomad: () => Promise<Dataset>;
  podcasts?: (env: Env) => PodcastsAdapter;
  reddit?: (env: Env) => RedditAdapter;
  papers?: (env: Env) => PapersAdapter;
  food?: (env: Env) => FoodAdapter;
  phIndex?: (env: Env) => ReturnType<typeof createIndexedPhReader> | null;
  phCatalog?: (page: string) => Promise<CatalogProduct[] | null>;
  phPublishedProduct?: (slug: string) => Promise<PublishedProduct | null>;
  /** Per-adapter search deadline; does not change adapter fetch behaviour. */
  searchTimeoutMs?: number;
};

const clamp = (raw: string | undefined, def: number, min: number, max: number) => {
  const n = Number(raw ?? def);
  return Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), min), max) : def;
};

const FILE_TYPES: Record<string, string> = {
  wasm: "application/wasm",
  js: "text/javascript",
  parquet: "application/vnd.apache.parquet",
};
const FILE_KEYS = new Set([
  "ph/producthunt-full.parquet",
  "duckdb/1.32.0/duckdb-eh.wasm",
  "duckdb/1.32.0/duckdb-mvp.wasm",
  "duckdb/1.32.0/duckdb-browser-eh.worker.js",
  "duckdb/1.32.0/duckdb-browser-mvp.worker.js",
]);
const fileContentType = (key: string) => FILE_TYPES[key.slice(key.lastIndexOf(".") + 1)];

type AppEnvironment = { Bindings: Env };

export function createApp(deps: AppDeps) {
  const app = new Hono<AppEnvironment>().basePath("/api");
  app.use(
    "*",
    honoMiddleware<AppEnvironment>({
      client: ({ env }) => {
        const key = env?.APP_HEALTH_INGEST_KEY?.trim();
        if (!key) return null;
        return createAppHealthClient({
          key,
          environment: env.APP_HEALTH_ENVIRONMENT ?? "production",
          release: env.APP_HEALTH_RELEASE ?? "techdata",
          endpoint: "https://ingest.sassmaker.com/v1/ingest",
          runtime: "worker",
          disableTimer: true,
          maxRetries: 1,
          requestTimeoutMs: 1_500,
        });
      },
    }),
  );
  const podcastsFor = deps.podcasts ?? ((env: Env) => createPodcastsAdapter({ base: env?.PODCASTS_API_BASE }));
  const redditAdapters = new Map<string, RedditAdapter>();
  const redditFor =
    deps.reddit ??
    ((env: Env) => {
      const base = env?.REDDIT_INSIGHTS_API_BASE ?? "https://reddit-insights.highsignal.app";
      let adapter = redditAdapters.get(base);
      if (!adapter) {
        adapter = createRedditAdapter({ base });
        redditAdapters.set(base, adapter);
      }
      return adapter;
    });
  const paperAdapters = new Map<string, PapersAdapter>();
  const papersFor =
    deps.papers ??
    ((env: Env) => {
      const base = env?.RESEARCH_PAPERS_BASE ?? "https://papers.highsignal.app";
      let adapter = paperAdapters.get(base);
      if (!adapter) {
        adapter = createPapersAdapter({ base });
        paperAdapters.set(base, adapter);
      }
      return adapter;
    });
  const foodAdapters = new Map<string, FoodAdapter>();
  const foodFor =
    deps.food ??
    ((env: Env) => {
      if (env?.FOOD_READ_SOURCE === "d1") {
        return createD1FoodAdapter(env.FOOD_CATALOG_DB);
      }
      const base = env?.FOOD_API_BASE ?? undefined;
      const key = base ?? "default";
      let adapter = foodAdapters.get(key);
      if (!adapter) {
        adapter = createFoodAdapter({ base });
        foodAdapters.set(key, adapter);
      }
      return adapter;
    });
  let placesCache: Promise<Place[]> | null = null;
  const places = () => {
    placesCache ??= deps.nomad().then((d) => explorable(d.cities));
    return placesCache;
  };

  app.use("*", async (c, next) => {
    await next();
    if (c.res.status >= 400) c.header("cache-control", "no-store");
    else if (!c.res.headers.has("cache-control"))
      c.header("cache-control", c.req.method === "GET" ? "public, max-age=60" : "no-store");
  });

  app.onError((err, c) => {
    if (err instanceof RedditUpstreamError) {
      c.header("cache-control", "no-store");
      return c.json(
        { error: err.state, status: err.status, provenance: err.provenance },
        err.status === 404 ? 404 : err.status === 410 ? 410 : err.status === 400 ? 400 : 502,
      );
    }
    if (err instanceof UpstreamError) {
      return c.json({ error: "upstream", status: err.status }, err.status === 404 ? 404 : 502);
    }
    if (err instanceof FoodUpstreamError) {
      c.header("cache-control", "no-store");
      if (err.status === 400) return c.json({ error: "invalid_food_query", status: 400 }, 400);
      const status = err.status === 404 ? 404 : err.status === 504 ? 504 : 502;
      return c.json({ error: "upstream", status: err.status }, status);
    }
    console.error(err);
    return c.json({ error: "internal" }, 500);
  });

  app.on(["GET", "HEAD"], "/files/*", async (c) => {
    let key: string;
    try {
      key = decodeURIComponent(c.req.path.slice("/api/files/".length));
    } catch {
      return c.json({ error: "not_found" }, 404);
    }
    if (!FILE_KEYS.has(key)) {
      return c.json({ error: "not_found" }, 404);
    }
    const bucket = c.env?.DATA;
    if (!bucket) {
      c.header("cache-control", "no-store");
      return c.json({ error: "data_unavailable" }, 503);
    }
    const object = await bucket.head(key);
    if (!object) return c.json({ error: "not_found" }, 404);
    const headers = new Headers({
      "Content-Type": fileContentType(key) ?? object.httpMetadata?.contentType ?? "application/octet-stream",
      "Content-Length": String(object.size),
      ETag: object.httpEtag,
      "Accept-Ranges": "bytes",
      "Cache-Control": /^duckdb\/\d+\.\d+\.\d+\//.test(key)
        ? "public, max-age=31536000, immutable"
        : "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    });
    // If-None-Match uses weak comparison for GET and HEAD and precedes Range.
    const notModified = c.req
      .header("if-none-match")
      ?.split(",")
      .some((tag) => {
        const value = tag.trim();
        return value === "*" || value.replace(/^W\//, "") === object.httpEtag;
      });
    if (notModified) {
      headers.delete("Content-Length");
      return new Response(null, { status: 304, headers });
    }
    // Range applies to GET only; HEAD returns the full object's metadata.
    if (c.req.method === "HEAD") return new Response(null, { headers });
    const range = c.req.header("range");
    let offset = 0;
    let length = object.size;
    if (range !== undefined) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      const start = match?.[1] ? Number(match[1]) : undefined;
      const end = match?.[2] ? Number(match[2]) : undefined;
      if (
        !match ||
        (start === undefined && end === undefined) ||
        (start !== undefined && (!Number.isSafeInteger(start) || start >= object.size)) ||
        (end !== undefined && !Number.isSafeInteger(end)) ||
        (start !== undefined && end !== undefined && end < start) ||
        (start === undefined && end === 0) ||
        object.size === 0
      ) {
        headers.set("Content-Range", `bytes */${object.size}`);
        headers.set("Content-Length", "0");
        return new Response(null, { status: 416, headers });
      }
      offset = start ?? Math.max(0, object.size - (end ?? 0));
      length = (start === undefined ? object.size - 1 : Math.min(end ?? object.size - 1, object.size - 1)) - offset + 1;
      headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
      headers.set("Content-Length", String(length));
    }
    const body = await bucket.get(key, range === undefined ? undefined : { range: { offset, length } });
    if (!body) return c.json({ error: "not_found" }, 404);
    return new Response(body.body, { status: range === undefined ? 200 : 206, headers });
  });

  app.get("/health", (c) => c.json({ ok: true }));

  app.get("/collections", async (c) => {
    const collections: (CollectionSummary | { id: string; error: string })[] = [nomadSummary];
    const foodSummary = foodFor(c.env)
      .summary()
      .catch(() => ({ id: "food", error: "The Food public API did not answer." }) as const);
    try {
      collections.push(await podcastsFor(c.env).summary());
    } catch {
      collections.push({ id: "podcasts", error: "The Podcasts API did not answer." });
    }
    try {
      collections.push(await redditFor(c.env).summary());
    } catch {
      collections.push({ id: "reddit", error: "The Reddit Snapshot API did not answer." });
    }
    collections.push(await phAdapter.summary());
    try {
      collections.push(await papersFor(c.env).summary());
    } catch {
      collections.push({ id: "papers", error: "The Research Papers public exports did not answer." });
    }
    collections.push(await foodSummary);
    return c.json({ collections });
  });

  app.get("/ph/summary", async (c) => c.json(await phAdapter.summary()));

  app.get("/ph/catalog/:page", async (c) => {
    const page = c.req.param("page");
    const rows = await deps.phCatalog?.(page).catch(() => undefined);
    if (rows === null) return c.json({ error: "not_found" }, 404);
    if (!Array.isArray(rows)) return c.json({ error: "ph_catalog_unavailable" }, 503);

    const limit = clamp(c.req.query("limit"), 20, 1, 50);
    const offset = clamp(c.req.query("offset"), 0, 0, rows.length);
    c.header("Cache-Control", "public, max-age=3600");
    return c.json({
      rows: rows.slice(offset, offset + limit).map((row) => ({
        ...row,
        publicUrl: `${PUBLIC_ORIGIN}/ph/products/${encodeURIComponent(row.slug)}/`,
      })),
      limit,
      offset,
      total: rows.length,
      provenance: {
        ...phProvenance(),
        via: "TechData published Product Hunt reading catalog",
        viaUrl: `${PUBLIC_ORIGIN}/ph/catalog/${page}/`,
        exportedAt: phPublication.exportedAt,
        catalogPage: Number(page),
        catalogPages: phPublication.catalogPages,
        catalogProducts: phPublication.products,
      },
    });
  });

  const phIndexFor =
    deps.phIndex ??
    ((env: Env) => {
      const database = env?.PH_SEARCH_INDEX;
      return database
        ? createIndexedPhReader(
            async ({ text, params }) =>
              (
                await database
                  .prepare(text)
                  .bind(...params)
                  .all()
              ).results,
          )
        : null;
    });

  app.get("/ph/search", async (c) => {
    const query = readIndexedPhSearch(new URL(c.req.url).searchParams);
    if (!query) return c.json({ error: "invalid_query" }, 400);
    const index = phIndexFor(c.env);
    if (!index || !(await index.ready())) return c.json({ error: "ph_index_unavailable" }, 503);
    return c.json(await index.search(query));
  });

  app.get("/ph/product", async (c) => {
    const slug = c.req.query("slug");
    if (!slug?.trim() || slug.length > 200 || slug.includes("\u0000")) {
      return c.json({ error: "invalid_slug" }, 400);
    }
    const index = phIndexFor(c.env);
    if (!index || !(await index.ready())) return c.json({ error: "ph_index_unavailable" }, 503);
    const result = await index.record(slug);
    return result ? c.json(result) : c.json({ error: "not_found" }, 404);
  });

  /* Nomad Atlas: the same query string the places view writes. */
  app.get("/nomad/places", async (c) => {
    const url = new URL(c.req.url);
    const rows = queryPlaces(await places(), readPlacesQuery(url.searchParams));
    const limit = clamp(c.req.query("limit"), 50, 1, 2000);
    const offset = clamp(c.req.query("offset"), 0, 0, 100_000);
    return c.json({
      rows: rows.slice(offset, offset + limit),
      total: rows.length,
      limit,
      offset,
      provenance: nomadProvenance,
    });
  });

  app.get("/nomad/export", async (c) => {
    const format = c.req.query("format") ?? "csv";
    if (format !== "csv" && format !== "json") {
      return c.json({ error: "invalid_export_format" }, 400);
    }

    const filters = new URL(c.req.url).searchParams;
    filters.delete("format");
    filters.delete("download");
    const query = readPlacesQuery(filters);
    const rows = queryPlaces(await places(), query);
    if (c.req.query("download") !== "1") {
      const download = new URL("/api/nomad/export", PUBLIC_ORIGIN);
      download.search = filters.toString();
      download.searchParams.set("format", format);
      download.searchParams.set("download", "1");
      return c.json({
        data: { format, rowCount: rows.length, downloadUrl: download.href },
        provenance: nomadProvenance,
      });
    }

    const filename = `nomad-atlas-${rows.length}-places-${new Date().toISOString().slice(0, 10)}.${format}`;
    c.header("Content-Disposition", `attachment; filename="${filename}"`);
    if (format === "json") {
      c.header("Content-Type", "application/json; charset=utf-8");
      return c.body(
        toJSON(rows, exportColumns, {
          collection: "nomad",
          ...nomadProvenance,
          profile: query.profile,
          filters: filters.size ? `?${filters.toString()}` : null,
        }),
      );
    }

    c.header("Content-Type", "text/csv; charset=utf-8");
    return c.body(
      toCSV(rows, [
        ...exportColumns,
        { id: "source", value: () => nomadProvenance.source },
        { id: "collected_at", value: () => nomadProvenance.collectedAt },
        { id: "revision", value: () => nomadProvenance.revision },
      ]),
    );
  });

  app.get("/nomad/places/:slug", async (c) => {
    const place = (await places()).find((p) => p.slug === c.req.param("slug"));
    if (!place) return c.json({ error: "not_found" }, 404);
    return c.json({ data: place, provenance: nomadProvenance });
  });

  app.get("/nomad/compare", async (c) => {
    const raw = c.req.query("places") ?? "";
    const slugs = raw.split(",");
    if (
      slugs.length < 2 ||
      slugs.length > 3 ||
      new Set(slugs).size !== slugs.length ||
      slugs.some((slug) => slug.length > 160 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))
    ) {
      return c.json({ error: "invalid_places", message: "Supply two or three distinct Nomad place slugs." }, 400);
    }
    const available = await places();
    const chosen = slugs.map((slug) => available.find((place) => place.slug === slug));
    const missing = slugs.filter((_, index) => !chosen[index]);
    if (missing.length) return c.json({ error: "not_found", missing }, 404);
    const compared = chosen.filter((place): place is Place => place !== undefined);
    return c.json({
      data: {
        comparisonPath: `/nomad/compare/?${new URLSearchParams({ places: raw })}`,
        places: compared.map((place) => ({
          slug: place.slug,
          name: place.name,
          country: place.country,
          sourceUrl: sourceUrl(place),
        })),
        metrics: COMPARE_METRICS.map(([id, label, type]) => ({
          id,
          label,
          type,
          values: compared.map((place) => comparisonCell(place, id, type)),
        })),
      },
      provenance: nomadProvenance,
    });
  });

  /* Podcasts: read-only pass-through of the public API. */
  app.get("/podcasts/stats", async (c) => c.json(await podcastsFor(c.env).stats()));
  app.get("/podcasts/episodes", async (c) =>
    c.json(await podcastsFor(c.env).episodes(new URL(c.req.url).searchParams)),
  );
  app.get("/podcasts/episodes/:id", async (c) => c.json(await podcastsFor(c.env).episode(c.req.param("id"))));
  app.get("/podcasts/people", async (c) => c.json(await podcastsFor(c.env).people(new URL(c.req.url).searchParams)));
  app.get("/podcasts/people/:slug", async (c) => c.json(await podcastsFor(c.env).person(c.req.param("slug"))));
  app.get("/podcasts/claims", async (c) => c.json(await podcastsFor(c.env).claims(new URL(c.req.url).searchParams)));
  app.get("/podcasts/claims/:id", async (c) =>
    c.json(await podcastsFor(c.env).claim(c.req.param("id"), c.req.query("context") === "1")),
  );

  app.route("/reddit/captures", createRedditThreadRoutes(redditFor));
  app.get("/reddit/catalog", async (c) => {
    c.header("cache-control", "no-store");
    return c.json(await redditFor(c.env).catalog());
  });
  app.get("/reddit/communities", async (c) => {
    c.header("cache-control", "no-store");
    const params = new URL(c.req.url).searchParams;
    const { rows, provenance, availability, generatedAt } = queryRedditCommunities(
      await redditFor(c.env).catalog(),
      params,
    );
    const limit = clamp(c.req.query("limit"), 25, 1, 100);
    const offset = clamp(c.req.query("offset"), 0, 0, 100_000);
    return c.json({
      rows: rows.slice(offset, offset + limit).map(redditCommunityRow),
      total: rows.length,
      limit,
      offset,
      availability,
      generatedAt,
      provenance,
    });
  });
  app.get("/reddit/communities/export", async (c) => {
    c.header("cache-control", "no-store");
    const format = c.req.query("format") ?? "csv";
    if (format !== "csv" && format !== "json") return c.json({ error: "invalid_export_format" }, 400);
    const params = new URLSearchParams(
      [...new URL(c.req.url).searchParams].filter(([key]) => ["q", "coverage", "date", "sort"].includes(key)),
    );
    const { rows, provenance, filters, availability } = queryRedditCommunities(
      await redditFor(c.env).catalog(),
      params,
    );
    if (c.req.query("download") !== "1") {
      const download = new URL("/api/reddit/communities/export", PUBLIC_ORIGIN);
      download.search = params.toString();
      download.searchParams.set("format", format);
      download.searchParams.set("download", "1");
      return c.json({ data: { format, rowCount: rows.length, availability, downloadUrl: download.href }, provenance });
    }
    c.header("Content-Disposition", `attachment; filename="reddit-communities.${format}"`);
    if (format === "json") {
      c.header("Content-Type", "application/json; charset=utf-8");
      return c.body(toJSON(rows, communityExportColumns, { ...provenance, filters, availability }));
    }
    c.header("Content-Type", "text/csv; charset=utf-8");
    return c.body(toCSV(rows, communityExportColumns));
  });
  app.get("/reddit/snapshots/:date/:subreddit", async (c) => {
    c.header("cache-control", "no-store");
    return c.json(await redditFor(c.env).snapshot(c.req.param("subreddit"), c.req.param("date"), c.req.query("v")));
  });

  /* Research Papers: public GET exports only. */
  app.get("/papers/papers", async (c) => c.json(await papersFor(c.env).papers(new URL(c.req.url).searchParams)));
  app.get("/papers/papers/:id", async (c) => {
    const result = await papersFor(c.env).paper(c.req.param("id"));
    return result ? c.json(result) : c.json({ error: "not_found" }, 404);
  });
  app.get("/papers/paths", async (c) => c.json(await papersFor(c.env).paths()));
  app.get("/papers/paths/:id", async (c) => {
    const result = await papersFor(c.env).path(c.req.param("id"));
    return result ? c.json(result) : c.json({ error: "not_found" }, 404);
  });
  app.get("/papers/cited-works", async (c) => c.json(await papersFor(c.env).citedWorks()));
  app.get("/papers/authors", async (c) => c.json(await papersFor(c.env).authors()));

  /* Food: bounded, read-only pass-through of published product and recipe records. */
  app.get("/food/health", async (c) => {
    c.header("cache-control", "no-store");
    return c.json(await foodFor(c.env).health());
  });
  app.get("/food/products", async (c) => c.json(await foodFor(c.env).products(new URL(c.req.url).searchParams)));
  app.get("/food/products/:id", async (c) => c.json(await foodFor(c.env).product(c.req.param("id"))));
  app.get("/food/recipes", async (c) => c.json(await foodFor(c.env).recipes(new URL(c.req.url).searchParams)));

  app.get("/compare", async (c) => {
    const raw = c.req.query("records");
    let records: unknown;
    try {
      if (!raw || raw.length > 8_192) return c.json({ error: "invalid_records" }, 400);
      records = JSON.parse(raw);
    } catch {
      return c.json({ error: "invalid_records" }, 400);
    }
    const parsed = workbenchComparisonInput.safeParse({ records });
    if (!parsed.success || !hasDistinctRecords(parsed.data.records)) return c.json({ error: "invalid_records" }, 400);
    const lookup = publicComparisonLookup({
      places,
      food: () => foodFor(c.env),
      papers: () => papersFor(c.env),
      podcasts: () => podcastsFor(c.env),
      publishedProduct: deps.phPublishedProduct,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("comparison source timed out")), 7_500);
    });
    try {
      const data = await compareResolvedRecords(
        parsed.data.records,
        (ref) => Promise.race([lookup(ref), deadline]),
        c.req.raw.signal,
      );
      return c.json({ data });
    } finally {
      clearTimeout(timer);
    }
  });

  /* ⌘K: parallel bounded reads; PH stays in the browser. */
  app.get("/search", async (c) => {
    const q = (c.req.query("q") ?? "").trim().slice(0, 120);
    const collection = c.req.query("collection");
    const kind = c.req.query("kind");
    const limit = clamp(c.req.query("limit"), GLOBAL_CAP, 1, GLOBAL_CAP);
    if (!q) return c.json({ hits: [], collections: [], provenance: {} });
    const source = (name: string, site: string, via: string, url: string): Provenance => ({
      source: name,
      sourceUrl: site,
      via,
      viaUrl: url,
      collectedAt: null,
      note: "Search source summary; collection dates and pinned revisions are shown in the record view.",
    });
    const runSearch = (adapter: Pick<CollectionAdapter, "search">, onPartial: (hits: readonly SearchHit[]) => void) =>
      adapter.search(q, COLLECTION_CAP, { onPartial });
    const adapters: {
      id: string;
      search: (onPartial: (hits: readonly SearchHit[]) => void) => Promise<SearchHit[]>;
      provenance: Provenance;
    }[] = [
      { id: "nomad", search: async () => searchPlaces(await places(), q, COLLECTION_CAP), provenance: nomadProvenance },
      {
        id: "podcasts",
        search: (onPartial) => runSearch(podcastsFor(c.env), onPartial),
        provenance: source(
          "High Signal Podcasts",
          "https://podcasts.highsignal.app",
          "public API",
          `${c.env?.PODCASTS_API_BASE ?? "https://api.podcasts.highsignal.app/api"}/search`,
        ),
      },
      {
        id: "reddit",
        search: (onPartial) => runSearch(redditFor(c.env), onPartial),
        provenance: source(
          "Reddit, via Reddit Insights capture runs",
          "https://reddit-insights.highsignal.app",
          "public Snapshot API",
          `${c.env?.REDDIT_INSIGHTS_API_BASE ?? "https://reddit-insights.highsignal.app"}/api/snapshots/catalog`,
        ),
      },
      {
        id: "papers",
        search: (onPartial) => runSearch(papersFor(c.env), onPartial),
        provenance: source(
          "Research Papers (High Signal), CC-BY 4.0",
          "https://papers.highsignal.app",
          "public JSON exports",
          c.env?.RESEARCH_PAPERS_BASE ?? "https://papers.highsignal.app",
        ),
      },
      {
        id: "food",
        search: (onPartial) =>
          foodFor(c.env)
            .search(q, COLLECTION_CAP)
            .then((hits) => {
              onPartial(hits);
              return hits;
            }),
        provenance: source(
          "Significant Hobbies Food",
          FOOD_SITE,
          c.env?.FOOD_READ_SOURCE === "d1" ? FOOD_DIRECT_VIA : "public API",
          `${c.env?.FOOD_READ_SOURCE === "d1" ? FOOD_DIRECT_BASE : (c.env?.FOOD_API_BASE ?? FOOD_API_BASE)}/products`,
        ),
      },
    ];
    const results = await Promise.all(
      adapters
        .filter((a) => !collection || a.id === collection)
        .map(async (adapter) => {
          const started = performance.now();
          let timer: ReturnType<typeof setTimeout> | undefined;
          let partial: SearchHit[] = [];
          let accepting = true;
          const onPartial = (hits: readonly SearchHit[]) => {
            if (accepting) partial = hits.filter((h) => h.collection === adapter.id && (!kind || h.kind === kind));
          };
          try {
            const hits = await Promise.race([
              Promise.resolve().then(() => adapter.search(onPartial)),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error("timeout")), deps.searchTimeoutMs ?? SEARCH_TIMEOUT_MS);
              }),
            ]);
            return {
              adapter,
              hits: hits.filter((h) => !kind || h.kind === kind),
              status: { id: adapter.id, ok: true, ms: Math.round(performance.now() - started), count: 0 },
            };
          } catch (error) {
            const timedOut = error instanceof Error && error.message === "timeout";
            return {
              adapter,
              hits: timedOut ? partial : [],
              status: {
                id: adapter.id,
                ok: false,
                ms: Math.round(performance.now() - started),
                count: 0,
                error: timedOut ? "timeout" : "unavailable",
              },
            };
          } finally {
            accepting = false;
            clearTimeout(timer);
          }
        }),
    );
    const hits = mergeResults(
      results.flatMap((r) => r.hits),
      [],
      q,
      { limit },
    );
    if (results.some((r) => !r.status.ok)) c.header("cache-control", "no-store");
    return c.json({
      hits,
      collections: results.map(({ status }) => ({
        ...status,
        count: hits.filter((h) => h.collection === status.id).length,
      })),
      provenance: Object.fromEntries(results.map(({ adapter }) => [adapter.id, adapter.provenance])),
    });
  });

  app.notFound((c) => c.json({ error: "not_found" }, 404));
  return app;
}
