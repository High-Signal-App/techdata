import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { unstable_startWorker } from "wrangler";
import { prepareFoodArchive } from "../scripts/prepare-food-archive.mjs";

const temporary: string[] = [];
const product = { id: "test-food", name: "Food fixture", nutrition: { basis: "per_100ml", proteinGrams: 0 } };
const json = JSON.stringify(product);
const markdown = "# Food fixture\n";
const html = "<!doctype html><html><title>Food fixture</title><body>Food fixture</body></html>";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "food-static-archive-"));
  temporary.push(root);
  const assets = join(root, "assets");
  const input = join(root, "products.jsonl");
  const config = join(root, "wrangler.json");
  for (const [path, body] of [
    ["archive/index.html", html],
    ["archive/recipes/index.html", html],
    ["products/test-food/index.html", html],
    ["products/test-food.md", markdown],
    ["api/products/test-food.md", markdown],
    ["api/products/test-food", json],
  ]) {
    const output = join(assets, path);
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, body);
  }
  await writeFile(input, `${json}\n`);
  return { assets, input, config };
}

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

it("serves archived product files and missing pages using Cloudflare's asset router alone", async () => {
  const { assets, input, config } = await fixture();
  expect(await prepareFoodArchive(assets, input, config, 1)).toBe(1);
  expect(await prepareFoodArchive(assets, input, config, 1)).toBe(1);
  const worker = await unstable_startWorker({
    config,
    dev: { server: { hostname: "127.0.0.1", port: 0 }, inspector: { port: 0 } },
    build: { watch: false },
    experimental: { disableExperimentalWarning: true },
  });
  try {
    const url = await worker.url;
    for (const method of ["GET", "HEAD"]) {
      for (const agent of ["Mozilla/5.0", "Googlebot"]) {
        for (const [path, type, body] of [
          ["/products/test-food/", "text/html", html],
          ["/products/test-food.md", "text/markdown", markdown],
          ["/api/products/test-food.md", "text/markdown", markdown],
          ["/api/products/test-food", "application/json", json],
        ]) {
          const response = await fetch(new URL(path, url), { method, headers: { "user-agent": agent } });
          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toMatch(new RegExp(`^${type}`));
          expect(await response.text()).toBe(method === "HEAD" ? "" : body);
        }
      }
    }
    const root = await fetch(url, { redirect: "manual" });
    expect(root.status).toBe(301);
    expect(new URL(root.headers.get("location") ?? "", url).pathname).toBe("/archive/");
    expect(await (await fetch(url)).text()).toBe(html);
    expect((await fetch(new URL("/products/absent", url))).status).toBe(404);
    expect((await fetch(new URL("/api/products?q=foo", url))).status).toBe(404);
  } finally {
    await worker.dispose();
  }
});

it("refuses to produce a release configuration if product output or routing differs from the archive", async () => {
  const { assets, input, config } = await fixture();
  await writeFile(join(assets, "api/products/test-food"), "{}");
  await expect(prepareFoodArchive(assets, input, config, 1)).rejects.toThrow("Archived JSON differs");
  await writeFile(join(assets, "api/products/test-food"), json);
  await writeFile(join(assets, "_routes.json"), "{}");
  await expect(prepareFoodArchive(assets, input, config, 1)).rejects.toThrow("Unexpected routing override");
});
