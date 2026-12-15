import { describe, expect, it } from "vitest";
import { createFoodAdapter, FoodUpstreamError } from "../src/adapters/food";
import { createD1FoodAdapter } from "../src/adapters/food/d1";
import type { Dataset } from "../src/adapters/nomad/places";
import { createApp } from "../src/server/app";

function recorder(body: unknown = {}, status = 200) {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    return Response.json(body, { status });
  };
  return { calls, fetch };
}

describe("Food public adapter", () => {
  it("forwards supported filter keys and bounds product pagination", async () => {
    const r = recorder({ products: [], pagination: { page: 1, pageSize: 50, total: 0, pages: 0 } });
    const adapter = createFoodAdapter({ base: "https://food.example/api", fetch: r.fetch });
    await adapter.products(
      new URLSearchParams("q=tofu&category=ready_to_drink&scope=protein&page=999999&pageSize=999&sort=carbs&admin=1"),
    );
    expect(r.calls[0]).toBe(
      "https://food.example/api/products?q=tofu&category=ready_to_drink&scope=protein&minCompleteness=0&sort=carbs&page=100000&pageSize=50",
    );
  });

  it("preserves recipe serving basis, provenance and valid search text", async () => {
    const r = recorder({
      collectedAt: "2026-08-15T00:00:00.000Z",
      recipes: [
        {
          id: "tofu",
          title: "Tofu bowl",
          url: "https://example.com/recipe",
          nutrition: { protein: 20, calories: null, servingBasis: "1 bowl", sourceNote: "estimate" },
        },
        { id: "blocked-link", title: "Unsafe source fixture", url: "data:text/plain,fixture" },
      ],
    });
    const adapter = createFoodAdapter({
      base: "https://food.example/api",
      fetch: r.fetch,
      now: () => new Date("2026-11-26T00:00:00Z"),
    });
    const result = await adapter.recipes(
      new URLSearchParams(
        `q=${"x".repeat(140)}&dietary=vegan&format=meal&proteinSource=seitan-gluten&indiaFit=easy&sort=title&exclude=dairy&exclude=soy&secret=1`,
      ),
    );
    const url = new URL(r.calls[0]);
    expect(url.pathname).toBe("/api/recipes");
    expect(url.searchParams.get("q")).toHaveLength(140);
    expect(url.searchParams.get("dietary")).toBe("vegan");
    expect(
      Object.fromEntries(["format", "proteinSource", "indiaFit", "sort"].map((k) => [k, url.searchParams.get(k)])),
    ).toEqual({ format: "meal", proteinSource: "seitan-gluten", indiaFit: "easy", sort: "title" });
    expect(url.searchParams.getAll("exclude")).toEqual(["dairy", "soy"]);
    expect(url.searchParams.has("secret")).toBe(false);
    expect(result.data.recipes[0]?.nutrition?.servingBasis).toBe("1 bowl");
    expect(result.data.recipes[1]?.url).toBeNull();
    expect(result.provenance).toMatchObject({
      source: "Significant Hobbies Food",
      collectedAt: "2026-08-15T00:00:00.000Z",
      fetchedAt: "2026-11-26T00:00:00.000Z",
    });
  });

  it("keeps operator queue state out of public detail on the compatibility source", async () => {
    const sourceRecords = [{ id: "r1", evidenceUrl: "https://example.org/evidence" }];
    const adapter = createFoodAdapter({ fetch: recorder({ id: "p1", sourceRecords, openReviewCount: 13 }).fetch });
    const { data } = await adapter.product("p1");
    expect(data).toMatchObject({ id: "p1", sourceRecords });
    expect(data).not.toHaveProperty("openReviewCount");
  });

  it("reports upstream failures without turning them into empty results", async () => {
    const adapter = createFoodAdapter({ fetch: recorder({}, 503).fetch });
    await expect(adapter.products(new URLSearchParams())).rejects.toBeInstanceOf(FoodUpstreamError);
  });

  it("exposes only Food read routes and marks failed public reads no-store", async () => {
    const dataset = { cities: [] } as unknown as Dataset;
    const empty = { products: [], pagination: { page: 1, pageSize: 24, total: 0, pages: 0 } };
    const app = createApp({
      nomad: async () => dataset,
      food: () => createFoodAdapter({ fetch: recorder(empty, 503).fetch }),
    });
    const response = await app.request("/api/food/products?page=1&pageSize=24", {}, {});
    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const writeResponse = await Promise.resolve(app.request("/api/food/write", { method: "POST" }, {}));
    expect(writeResponse.status).toBe(404);
  });

  it("preserves deterministic input errors and normalizes failed network reads", async () => {
    const nomad = async () => ({ cities: [] }) as unknown as Dataset;
    const badInput = createApp({
      nomad,
      food: () => createFoodAdapter({ fetch: recorder({}, 400).fetch }),
    });
    const invalid = await badInput.request("/api/food/products?category=unknown", {}, {});
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: "invalid_food_query" });
    const offline = createApp({
      nomad,
      food: () => createFoodAdapter({ fetch: async () => Promise.reject(new TypeError("network")) }),
    });
    const response = await offline.request("/api/food/recipes", {}, {});
    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects oversize recipe search and invalid product IDs before fetching", async () => {
    const r = recorder();
    const adapter = createFoodAdapter({ fetch: r.fetch });
    await expect(adapter.recipes(new URLSearchParams({ q: "x".repeat(201) }))).rejects.toMatchObject({ status: 400 });
    await expect(adapter.product("..")).rejects.toMatchObject({ status: 404 });
    expect(r.calls).toEqual([]);
  });
});

describe("direct Food source", () => {
  // Recipe reads and rejected inputs must succeed without any D1 or network dependency.
  const db = {} as D1Database;
  const food = () => createD1FoodAdapter(db, () => new Date("2026-12-05T00:00:00Z"));
  const app = createApp({ nomad: async () => ({ cities: [] }) as unknown as Dataset, food });
  it("serves the HTTP envelope with recipe filters, source dates and publisher qualifiers intact", async () => {
    const response = await app.request(
      "/api/food/recipes?format=breakfast&proteinSource=soy-tofu-tvp&dietary=vegan&sort=title",
      {},
      {},
    );
    expect(response.status).toBe(200);
    const result = await food().recipes(
      new URLSearchParams("format=breakfast&proteinSource=soy-tofu-tvp&dietary=vegan&sort=title"),
    );
    expect(await response.json()).toEqual(result);
    expect(result.data.collectionTotal).toBe(50);
    expect(result.data.total).toBe(result.data.recipes.length);
    expect(result.data.recipes.map((row) => row.id)).toContain("easy-tofu-scramble");
    expect(
      result.data.recipes.every(
        (row) => row.dietary === "vegan" && row.format === "breakfast" && row.proteinSources.includes("soy-tofu-tvp"),
      ),
    ).toBe(true);
    const titles = result.data.recipes.map((row) => row.title);
    expect(titles).toEqual([...titles].sort((a, b) => a.localeCompare(b)));
    expect(result.provenance).toMatchObject({
      source: "Significant Hobbies Food",
      collectedAt: "2026-08-15T00:00:00.000Z",
      fetchedAt: "2026-12-05T00:00:00.000Z",
      via: "TechData direct Food catalog read",
    });
    const full = await food().recipes(new URLSearchParams());
    expect(full.data.recipes.some((row) => row.nutrition?.calorieQualifier === "<")).toBe(true);
    expect(await food().recipe("unknown")).toBeNull();
  });
  it("reads product details without a per-request review queue count", async () => {
    const queries: string[] = [];
    const database = {
      prepare(sql: string) {
        queries.push(sql);
        return { bind: () => ({}) };
      },
      batch: async () => queries.map(() => ({ results: [] })),
    } as unknown as D1Database;
    await expect(createD1FoodAdapter(database).product("missing")).rejects.toMatchObject({ status: 404 });
    expect(queries).toHaveLength(9);
    expect(queries[0]).toMatch(/WHERE p\.id = \? AND p\.is_active = 1/);
    expect(queries.some((sql) => /count\s*\(\*\)\s+as count from review_items/i.test(sql))).toBe(false);
  });
  it("requires explicit source selection and the publication binding", async () => {
    const directApp = createApp({ nomad: async () => ({ cities: [] }) as unknown as Dataset });
    const url = "/api/food/recipes?format=bar";
    const response = await directApp.request(url, {}, { FOOD_READ_SOURCE: "d1", FOOD_CATALOG_DB: db });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { collectionTotal: 50 },
      provenance: { via: "TechData direct Food catalog read" },
    });
    const missing = await directApp.request(url, {}, { FOOD_READ_SOURCE: "d1" });
    expect(missing.status).toBe(502);
  });
  it("rejects unsupported values before querying D1 and keeps zero-hit filters distinct", async () => {
    for (const query of [
      "indiaFit=bogus",
      "format=bogus",
      "proteinSource=bogus",
      "dietary=bogus",
      "sort=bogus",
      "exclude=bogus",
    ]) {
      await expect(food().recipes(new URLSearchParams(query))).rejects.toMatchObject({ status: 400 });
    }
    expect((await food().recipes(new URLSearchParams("q=no_such_recipe"))).data).toMatchObject({
      recipes: [],
      total: 0,
      collectionTotal: 50,
    });
    await expect(food().products(new URLSearchParams("verification=bogus"))).rejects.toMatchObject({ status: 400 });
    await expect(food().product("../other")).rejects.toMatchObject({ status: 404 });
  });
});
