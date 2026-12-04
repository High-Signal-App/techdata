import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, opendir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const productId = /^[A-Za-z0-9_-]{1,120}$/;
const maxFiles = 100_000;
const maxBytes = 25 * 1024 * 1024;

const headers = [
  "/api/products/*",
  "  Content-Type: application/json; charset=utf-8",
  "/api/products/*.md",
  "  ! Content-Type",
  "  Content-Type: text/markdown; charset=utf-8",
  "/products/*.md",
  "  Content-Type: text/markdown; charset=utf-8",
  "",
].join("\n");
const redirects = ["/ /archive/ 301", "/products /archive/ 301", "/recipes /archive/recipes/ 301", ""].join("\n");

async function checkRule(path, contents = null) {
  const existing = await readFile(path, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  assert.ok(existing === null || existing === contents, `Unexpected routing override: ${basename(path)}`);
  return existing !== null;
}

async function fileCount(directory) {
  let count = 0;
  for await (const entry of await opendir(directory)) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) count += await fileCount(path);
    else {
      assert.ok(entry.isFile(), `Unexpected link or special file in archive: ${entry.name}`);
      assert.ok((await stat(path)).size <= maxBytes, `Archive file exceeds 25 MiB: ${entry.name}`);
      count++;
    }
    assert.ok(count <= maxFiles, "Food archive exceeds the Workers Paid asset count");
  }
  return count;
}

export async function prepareFoodArchive(assetDirectory, productsFile, configPath, expectedProducts) {
  assert.equal(basename(configPath), "wrangler.json", "Output a standalone wrangler.json");
  const directory = relative(resolve(configPath, ".."), assetDirectory);
  assert.ok(
    !isAbsolute(directory) && directory !== "" && !directory.startsWith(`..${sep}`) && directory !== "..",
    "Assets must be in a child directory beside the generated configuration",
  );
  assert.ok(Number.isSafeInteger(expectedProducts) && expectedProducts > 0, "Expected product count is required");
  const products = new Set();
  const lines = createInterface({ input: createReadStream(productsFile), crlfDelay: Infinity });
  for await (const line of lines) {
    const product = JSON.parse(line);
    const { id } = product;
    assert.ok(typeof id === "string" && productId.test(id) && !products.has(id), "Invalid or duplicate Food product");
    products.add(id);
    const htmlPath = resolve(assetDirectory, "products", id, "index.html");
    const markdownPath = resolve(assetDirectory, "products", `${id}.md`);
    const jsonPath = resolve(assetDirectory, "api", "products", id);
    const [html, markdown, json] = await Promise.all(
      [htmlPath, markdownPath, jsonPath].map((path) => readFile(path, "utf8")),
    );
    assert.match(html, /<html\b/i, `Missing HTML for ${id}`);
    assert.ok(
      !/health\.sassmaker\.com|ingest\.sassmaker\.com|sendBeacon\s*\(/i.test(html),
      `Food HTML contains telemetry for ${id}`,
    );
    assert.match(markdown, /^#\s/m, `Missing Markdown for ${id}`);
    assert.deepEqual(JSON.parse(json), product, `Archived JSON differs for ${id}`);
  }
  assert.equal(products.size, expectedProducts, "Food archive count differs from the source inventory");
  // Keep the old entry points inside the static archive so following a redirect
  // cannot trigger live data loading. An unknown path terminates at the asset service.
  for (const entry of ["archive/index.html", "archive/recipes/index.html"]) {
    assert.ok((await stat(resolve(assetDirectory, entry))).isFile(), `Missing archive entry page ${entry}`);
  }
  await checkRule(resolve(assetDirectory, "_worker.js"));
  await checkRule(resolve(assetDirectory, "_routes.json"));
  const hadHeaders = await checkRule(resolve(assetDirectory, "_headers"), headers);
  const hadRedirects = await checkRule(resolve(assetDirectory, "_redirects"), redirects);
  const files = await fileCount(assetDirectory);
  assert.ok(
    files + Number(!hadHeaders) + Number(!hadRedirects) <= maxFiles,
    "No capacity for Food archive routing files",
  );
  await Promise.all([
    writeFile(resolve(assetDirectory, "_redirects"), redirects),
    writeFile(resolve(assetDirectory, "_headers"), headers),
  ]);
  await mkdir(resolve(configPath, ".."), { recursive: true });
  // With no script and no bindings, even an unmatched request cannot run JS.
  const config = {
    name: "food",
    compatibility_date: "2026-09-30",
    assets: { directory, html_handling: "auto-trailing-slash", not_found_handling: "none" },
  };
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
  return products.size;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [assets, products, config, count] = process.argv.slice(2);
  assert.ok(
    assets && products && config && count,
    "Usage: node scripts/prepare-food-archive.mjs <assets-dir> <products.jsonl> <wrangler.json> <expected-count>",
  );
  const qualified = await prepareFoodArchive(resolve(assets), resolve(products), resolve(config), Number(count));
  console.log(`Validated ${qualified} Food records and generated an assets-only deployment package.`);
}
