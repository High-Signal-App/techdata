import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { PH_DATA_URL, PH_META } from "../src/adapters/ph/meta.ts";
import { createPhQuery, type PhFilters, type PhSort, type Product } from "../src/adapters/ph/query.ts";
import { PUBLIC_ORIGIN } from "../src/lib/site.ts";
import { EXPORT_SHA256 } from "./ph-summary.mjs";

type CatalogIdentity = { bytes: number; sha256: string; records: number };

const pinnedCatalog: CatalogIdentity = {
  bytes: 79_066_044,
  sha256: EXPORT_SHA256,
  records: PH_META.fullCount,
};

function preview({ description: _, ...product }: Product) {
  return product;
}

function detail(product: Product) {
  const description = product.description?.slice(0, 3_000) ?? null;
  return {
    ...product,
    description,
    descriptionTruncated: Boolean(product.description && product.description.length > 3_000),
  };
}

export async function openLocalProductHunt(path: string, identity: CatalogIdentity = pinnedCatalog) {
  const info = await stat(path);
  if (!info.isFile() || info.size !== identity.bytes) throw new Error("Unrecognized Product Hunt file size.");
  const bytes = await readFile(path);
  if (bytes.length !== identity.bytes || createHash("sha256").update(bytes).digest("hex") !== identity.sha256) {
    throw new Error("Product Hunt catalog checksum mismatch.");
  }

  const require = createRequire(import.meta.url);
  const duckdb =
    require("@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs") as typeof import("@duckdb/duckdb-wasm/blocking");
  const db = await duckdb.createDuckDB(
    {
      mvp: {
        mainModule: require.resolve("@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm"),
        mainWorker: require.resolve("@duckdb/duckdb-wasm/dist/duckdb-node-mvp.worker.cjs"),
      },
      eh: {
        mainModule: require.resolve("@duckdb/duckdb-wasm/dist/duckdb-eh.wasm"),
        mainWorker: require.resolve("@duckdb/duckdb-wasm/dist/duckdb-node-eh.worker.cjs"),
      },
    },
    new duckdb.VoidLogger(),
    duckdb.NODE_RUNTIME,
  );
  let connection: ReturnType<typeof db.connect> | undefined;
  const close = () => {
    try {
      connection?.close();
    } finally {
      db.reset();
    }
  };
  try {
    await db.instantiate();
    db.registerFileBuffer("ph.parquet", bytes);
    const conn = db.connect();
    connection = conn;
    conn.query("CREATE VIEW ph_products AS SELECT * FROM read_parquet('ph.parquet')");
    const query = createPhQuery(async ({ text, params }) => {
      const statement = conn.prepare(text);
      try {
        return statement
          .query(...params)
          .toArray()
          .map((row) => row.toJSON());
      } finally {
        statement.close();
      }
    }, new Date().toISOString());
    if ((await query.count()) !== identity.records) throw new Error("Product Hunt catalog record count mismatch.");

    const provenance = { ...query.provenance, viaUrl: new URL(PH_DATA_URL, PUBLIC_ORIGIN).href };
    return {
      close,
      async search(filters: PhFilters, sort: PhSort, page: number) {
        const total = await query.count(filters);
        const rows = (await query.rows(filters, sort, page)).map(preview);
        return {
          rows,
          total,
          page: page + 1,
          pageSize: 50,
          hasMore: (page + 1) * 50 < total,
          provenance,
        };
      },
      async get(slug: string) {
        const row = await query.record(slug);
        return { product: row ? detail(row) : null, provenance };
      },
    };
  } catch (error) {
    try {
      close();
    } catch {
      // Keep the initialization failure even if an uninitialized binding cannot reset.
    }
    throw error;
  }
}

export type LocalProductHunt = Awaited<ReturnType<typeof openLocalProductHunt>>;
