import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export const FOOD_DATABASE = {
  binding: "FOOD_CATALOG_DB",
  database_name: "food",
  database_id: "cdeeb557-a46f-4c4d-91a1-0e1379fd8385",
};
export const FOOD_PREFLIGHT =
  "SELECT (SELECT value FROM catalog_counters WHERE name='active_products') AS products, completed_at AS published, source_complete AS complete FROM ingestion_runs WHERE status='completed' ORDER BY completed_at DESC LIMIT 1";

export function currentSource(bindings) {
  assert.ok(Array.isArray(bindings), "Current Worker bindings unavailable");
  const selector = bindings.filter((b) => b.name === "FOOD_READ_SOURCE");
  const source = bindings.filter((b) => b.name === FOOD_DATABASE.binding);
  assert.ok(selector.length <= 1 && source.length <= 1, "Duplicate Food binding");
  if (source.length)
    assert.ok(source[0].type === "d1" && source[0].id === FOOD_DATABASE.database_id, "Unexpected Food database");
  if (selector.length === 0) return "http";
  assert.ok(selector[0].type === "plain_text" && ["http", "d1"].includes(selector[0].text), "Unexpected Food selector");
  assert.ok(selector[0].text !== "d1" || source.length === 1, "Selected D1 binding is missing");
  return selector[0].text;
}

export function planConfig(config, mode) {
  assert.equal(config.name, "techdata");
  assert.ok(config.main && config.assets?.directory, "Expected the completed Astro Worker build");
  assert.ok(["http", "d1"].includes(mode), "Invalid Food read mode");
  const bindings = config.d1_databases ?? [];
  assert.ok(
    bindings.every((b) => b.binding !== FOOD_DATABASE.binding || b.database_id === FOOD_DATABASE.database_id),
    "Conflicting Food binding",
  );
  const other = bindings.filter((b) => b.binding !== FOOD_DATABASE.binding);
  return {
    ...config,
    vars: { ...config.vars, FOOD_READ_SOURCE: mode },
    d1_databases: mode === "d1" ? [...other, FOOD_DATABASE] : other,
  };
}

export function validatePublication(row) {
  assert.ok(row && Number.isSafeInteger(row.products) && row.products > 0, "Missing active Food publication");
  assert.ok(
    typeof row.published === "string" && Number.isFinite(Date.parse(row.published)) && row.complete === 1,
    "Incomplete Food publication",
  );
  return { products: row.products, published: row.published };
}

export async function verifyReadSurface(origin, mode, read = fetch) {
  assert.ok(["d1", "http"].includes(mode));
  const via = mode === "d1" ? "TechData direct Food catalog read" : "public read-only API";
  async function json(path) {
    const response = await read(new URL(path, origin), {
      redirect: "error",
      cache: "no-store",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(response.status, 200, path);
    return response.json();
  }
  const health = await json("/api/food/health");
  assert.equal(health.readSource, mode);
  validatePublication({
    products: health.products,
    published: health.latestPublishedAt,
    complete: Number(health.sourceComplete === true),
  });
  const page = await json("/api/food/products?pageSize=1");
  assert.equal(page.provenance.via, via);
  assert.equal(page.data.pagination.total, health.products);
  assert.equal(page.data.products.length, 1);
  const { id } = page.data.products[0];
  assert.match(id, /^prd_[a-f0-9]{24}$/);
  const detail = await json("/api/food/products/" + id);
  assert.equal(detail.data.id, id);
  assert.ok(detail.data.sourceRecords.some((s) => s.source === "open_food_facts"));
  assert.equal(detail.provenance.via, via);
  const recipes = await json("/api/food/recipes?dietary=vegan&sort=title");
  assert.equal(recipes.provenance.via, via);
  assert.ok(recipes.data.recipes.length > 0 && recipes.data.recipes.every((r) => r.dietary === "vegan"));
  assert.ok(Date.parse(recipes.data.collectedAt) > 0);
  return {
    mode,
    products: health.products,
    published: health.latestPublishedAt,
    recipes: recipes.data.collectionTotal,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, ...args] = process.argv.slice(2);
  const json = async (path) => JSON.parse(await readFile(path, "utf8"));
  switch (cmd) {
    case "select": {
      assert.ok(["preserve", "http", "d1"].includes(args[0]));
      const prior = currentSource(await json(args[1]));
      console.log(args[0] === "preserve" ? prior : args[0]);
      break;
    }
    case "config":
      await writeFile(args[1], JSON.stringify(planConfig(await json(args[1]), args[0]), null, 2) + "\n");
      break;
    case "database": {
      const info = await json(args[0]);
      assert.equal(info.uuid, FOOD_DATABASE.database_id);
      assert.equal(info.name, FOOD_DATABASE.database_name);
      break;
    }
    case "sql":
      console.log(FOOD_PREFLIGHT);
      break;
    case "publication": {
      const data = await json(args[0]);
      assert.equal(data[0].success, true);
      console.log(JSON.stringify(validatePublication(data[0].results[0])));
      break;
    }
    case "smoke":
      console.log(JSON.stringify(await verifyReadSurface(args[0], args[1])));
      break;
    default:
      throw new Error("Unknown Food release check");
  }
}
