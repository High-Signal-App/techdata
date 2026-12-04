import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rename, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { unstable_dev } from "wrangler";

const output = "dist/client";
const stage = await mkdtemp("dist/.ph-reading-");
const manifest = JSON.parse(await readFile("src/generated/ph-publication.json", "utf8"));
const corpus = join(output, "data/ph/publication");
const productDir = join(corpus, "products");
const shards = (await readdir(productDir)).filter((name) => /^[a-f0-9]{2}\.json$/.test(name)).sort();
const styles = new Map();
const paths = new Set();
let bytes = 0;

async function page(path, worker) {
  if (paths.has(path)) throw new Error(`Duplicate publication path ${path}`);
  paths.add(path);
  const response = await worker.fetch(path);
  if (response.status !== 200 || !response.headers.get("Content-Type")?.startsWith("text/html")) {
    throw new Error(`Failed to render published page ${path}: HTTP ${response.status}`);
  }
  const html = await response.text();
  const headEnd = html.indexOf("</head>");
  if (headEnd < 0 || !html.slice(0, headEnd).includes(`href="https://data.highsignal.app${path}"`)) {
    throw new Error(`Missing canonical for ${path}`);
  }
  // The reading pages share the same Console CSS. A content-addressed stylesheet
  // keeps the full corpus small while allowing the browser to reuse that CSS.
  const head = html.slice(0, headEnd).replace(/<style>([\s\S]*?)<\/style>/g, (tag, css) => {
    if (css.length < 1024) return tag;
    if (!styles.has(css)) {
      // Relative URLs resolve against the external file rather than the document.
      const urls = css.matchAll(/\burl\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^'")]*?))\s*\)/gi);
      const relative = [...urls].some(
        ([, doubleQuoted, singleQuoted, unquoted]) =>
          !/^(?:\/|[a-z][a-z0-9+.-]*:)/i.test((doubleQuoted ?? singleQuoted ?? unquoted).trim()),
      );
      styles.set(
        css,
        relative || /@import\s/i.test(css) ? null : `ph-reading-${createHash("sha256").update(css).digest("hex")}.css`,
      );
    }
    if (!styles.get(css)) return tag;
    return `<link rel="stylesheet" href="/_astro/${styles.get(css)}">`;
  });
  const body = head + html.slice(headEnd);
  const dest = join(stage, path);
  await mkdir(dest, { recursive: true });
  await writeFile(join(dest, "index.html"), body);
  bytes += Buffer.byteLength(body);
}

async function renderShard(shard, worker) {
  const products = JSON.parse(await readFile(join(productDir, shard), "utf8"));
  for (let i = 0; i < products.length; i += 12) {
    await Promise.all(
      products.slice(i, i + 12).map(({ slug }) => {
        if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new Error("Invalid published product slug");
        return page(`/ph/products/${slug}/`, worker);
      }),
    );
  }
}

async function render() {
  const worker = await unstable_dev("dist/server/entry.mjs", {
    config: "dist/server/wrangler.json",
    local: true,
    logLevel: "error",
    persist: false,
    ip: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    envFiles: [],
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
    for (let shard = shards.pop(); shard; shard = shards.pop()) await renderShard(shard, worker);
    for (let paths = catalog.splice(0, 12); paths.length; paths = catalog.splice(0, 12)) {
      await Promise.all(paths.map((path) => page(path, worker)));
    }
  } finally {
    await worker.stop();
  }
}

const catalog = Array.from({ length: manifest.catalogPages }, (_, n) => `/ph/catalog/${n + 1}/`);
const existing = (await readdir(output, { recursive: true, withFileTypes: true })).filter((entry) =>
  entry.isFile(),
).length;
if (existing + manifest.products + manifest.catalogPages > 100_000)
  throw new Error("Product Hunt publication exceeds the 100,000 static asset limit");
await Promise.all([render(), render(), render(), render()]);
if (paths.size !== manifest.products + manifest.catalogPages) throw new Error("Incomplete Product Hunt publication");
const shared = [...styles].filter(([, file]) => file);
if (existing + paths.size + shared.length > 100_000) throw new Error("Too many static assets including reading styles");
for (const [css, file] of shared) await writeFile(join(output, "_astro", file), css);
await rename(join(stage, "ph/products"), join(output, "ph/products"));
for (const dir of await readdir(join(stage, "ph/catalog"))) {
  await rename(join(stage, "ph/catalog", dir), join(output, "ph/catalog", dir));
}
await rmdir(join(stage, "ph/catalog"));
await rmdir(join(stage, "ph"));
await rmdir(stage);
console.log(`Published ${paths.size} Product Hunt HTML files (${bytes} bytes, ${shared.length} shared stylesheets).`);
