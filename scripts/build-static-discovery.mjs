import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const astro = createRequire(require.resolve("astro/package.json"));
const { build } = astro("esbuild");
const client = resolve("dist/client");
const configPath = resolve("dist/server/wrangler.json");
const entry = resolve("dist/.discovery.mjs");
await build({
  entryPoints: ["scripts/static-discovery-entry.ts"],
  outfile: entry,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "warning",
});

const {
  publicReadability,
  publicRoutes,
  robots,
  sitemap,
  createChunkSitemapHandler,
  createPublicationReader,
  phPublication,
  PUBLIC_ORIGIN,
} = await import(pathToFileURL(entry));
const publication = createPublicationReader(async (path) => new Response(await readFile(resolve(client, `.${path}`))));
const chunk = createChunkSitemapHandler({
  ph: publication.sitemap,
  podcasts: () => {
    throw new Error("This build does not capture the live podcast sitemap");
  },
});
const headers = [];
const paths = new Set();
async function emit(path, response) {
  assert.equal(response?.status, 200, `Cannot publish static discovery asset ${path}`);
  assert.ok(
    /^\/[a-z0-9._/-]+$/.test(path) && !paths.has(path) && !path.includes(".."),
    `Invalid discovery path ${path}`,
  );
  const body = await response.text();
  assert.ok(body.length, `Empty discovery asset ${path}`);
  const file = resolve(client, `.${path}`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, body, { flag: "wx" });
  headers.push(path, ...Array.from(response.headers, ([name, value]) => `  ${name}: ${value}`), "");
  paths.add(path);
}

const read = (path) => publicReadability(new Request(new URL(path, PUBLIC_ORIGIN)), PUBLIC_ORIGIN);
await emit("/robots.txt", await robots({}));
await emit("/sitemap.xml", await sitemap({}));
for (const name of ["pages", ...phPublication.sitemapChunks]) {
  await emit(`/sitemaps/${name}.xml`, await chunk({ params: { chunk: name } }));
}
for (const path of ["/llms.txt", "/llms-full.txt", "/ai.txt"]) await emit(path, await read(path));
for (const route of publicRoutes(PUBLIC_ORIGIN)) {
  // Reddit enforces expiry and withdrawal. Food keeps its live source during the archive cutover.
  if (!route.full || route.path.startsWith("/food/")) continue;
  const path = new URL(route.md).pathname;
  await emit(path, await read(path));
}

const headerPath = resolve(client, "_headers");
const existing = await readFile(headerPath, "utf8").catch((error) => {
  if (error.code !== "ENOENT") throw error;
  return "";
});
const headerRules = [existing.trimEnd(), ...headers].filter((line, index) => index || line);
assert.ok(
  headerRules.flatMap((entry) => entry.split("\n")).filter((line) => /^\/|^https:\/\//.test(line)).length <= 100,
);
await writeFile(headerPath, headerRules.join("\n"));

const config = JSON.parse(await readFile(configPath, "utf8"));
assert.ok(Array.isArray(config.assets?.run_worker_first), "Expected TechData's existing path-based asset routing");
config.assets.run_worker_first = config.assets.run_worker_first.filter((path) => path !== "/*.md" && !paths.has(path));
await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
console.log(`Published ${paths.size} discovery assets through Cloudflare's asset router.`);
