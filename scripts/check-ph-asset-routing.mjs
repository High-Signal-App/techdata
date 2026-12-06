import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { unstable_dev } from "wrangler";

const { assets, compatibility_date, compatibility_flags } = JSON.parse(
  await readFile("dist/server/wrangler.json", "utf8"),
);
const directory = resolve("dist/server", assets.directory);
const [slug] = await readdir(join(directory, "ph/products"));
assert.ok(slug, "A published product is required to check static serving");
const routes = new Map([
  [`/ph/products/${slug}/`, 200],
  ["/ph/catalog/1/", 200],
  ["/ph/", 418],
]);
routes.set("/food/products/", 200);
routes.set("/food/recipes/", 200);
routes.set("/", 200);
const discovery = [
  "/index.md",
  "/food/products.md",
  "/food/recipes.md",
  "/robots.txt",
  "/llms.txt",
  "/nomad.md",
  "/sitemaps/ph-1.xml",
];

// Use the built asset rules and a marker Worker so 200 can only come from a real static asset.
// Copy three pages to avoid indexing the entire publication a second time during this test.
const fixture = await mkdtemp(join(tmpdir(), "techdata-ph-routing-"));
try {
  for (const path of routes.keys()) {
    const dir = join(fixture, "assets", path);
    await mkdir(dir, { recursive: true });
    await copyFile(join(directory, path, "index.html"), join(dir, "index.html"));
  }
  for (const path of discovery) {
    const destination = join(fixture, "assets", path);
    await mkdir(resolve(destination, ".."), { recursive: true });
    await copyFile(join(directory, path), destination);
  }
  await copyFile(join(directory, "_headers"), join(fixture, "assets", "_headers"));
  const config = join(fixture, "wrangler.json");
  const marker = join(fixture, "marker.mjs");
  await writeFile(
    config,
    JSON.stringify({
      name: "techdata-routing-check",
      compatibility_date,
      compatibility_flags,
      assets: { ...assets, directory: "./assets" },
    }),
  );
  await writeFile(marker, "export default { fetch() { return new Response(null, { status: 418 }); } };");
  const worker = await unstable_dev(marker, {
    config,
    local: true,
    port: 0,
    inspectorPort: 0,
    envFiles: [],
    persist: false,
    logLevel: "error",
    experimental: {
      disableExperimentalWarning: true,
      forceLocal: true,
      watch: false,
      liveReload: false,
      showInteractiveDevSession: false,
      fileBasedRegistry: false,
    },
  });
  try {
    for (const [path, expected] of routes) {
      const response = await worker.fetch(path, { method: "HEAD", redirect: "manual" });
      assert.equal(response.status, expected, `Unexpected asset or Worker routing for ${path}`);
    }
    for (const path of discovery) {
      for (const method of ["GET", "HEAD"]) {
        const response = await worker.fetch(path, {
          method,
          redirect: "manual",
          headers: { "user-agent": "Googlebot" },
        });
        assert.equal(response.status, 200, `Discovery request reached the Worker: ${method} ${path}`);
        if (method === "GET") assert.equal(await response.text(), await readFile(join(directory, path), "utf8"));
        else assert.equal(await response.text(), "");
      }
    }
    const liveReddit = await worker.fetch("/reddit.md");
    assert.equal(liveReddit.status, 418, "The live Reddit withdrawal check must still run");
  } finally {
    await worker.stop();
  }
} finally {
  await rm(fixture, { recursive: true, force: true });
}
console.log("Verified static Product Hunt and discovery assets, plus Worker routing for live content.");
