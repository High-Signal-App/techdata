import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { expect, it, vi } from "vitest";
import { buildTechDataLocalMcp } from "../scripts/techdata-local-mcp";
import { openLocalProductHunt } from "../scripts/techdata-local-product-hunt";

const path = fileURLToPath(new URL("./fixtures/ph/sample.parquet", import.meta.url));
const identity = { name: "techdata-fixture-consumer", version: "1.0.0" };

it("preserves hosted tools and searches the source snapshot locally", async () => {
  const bytes = await readFile(path);
  const open = vi.fn(() =>
    openLocalProductHunt(path, {
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      records: 2_000,
    }),
  );
  const upstream = {
    listTools: vi.fn(async () => ({
      tools: [
        {
          name: "list_techdata_collections",
          inputSchema: { type: "object" as const },
        },
      ],
    })),
    callTool: vi.fn(async () => ({ content: [{ type: "text" as const, text: "hosted fixture" }] })),
    close: vi.fn(async () => {}),
    setNotificationHandler: vi.fn(),
  };
  const server = buildTechDataLocalMcp(open, async () => upstream);
  const client = new Client(identity);
  const changed = vi.fn();
  client.setNotificationHandler(ToolListChangedNotificationSchema, changed);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual([
      "list_techdata_collections",
      "search_full_product_hunt_catalog",
      "get_full_product_hunt_product",
    ]);
    expect(open).not.toHaveBeenCalled();
    expect(client.getServerCapabilities()?.tools?.listChanged).toBe(true);
    const forwardChange = upstream.setNotificationHandler.mock.calls[0]?.[1] as () => Promise<void>;
    await forwardChange();
    await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());

    const hosted = await client.callTool({ name: "list_techdata_collections", arguments: {} });
    expect(hosted.content).toEqual([{ type: "text", text: "hosted fixture" }]);
    expect(upstream.callTool).toHaveBeenCalledOnce();
    const outOfRange = await client.callTool({
      name: "search_full_product_hunt_catalog",
      arguments: { page: 0 },
    });
    expect(outOfRange.isError).toBe(true);
    expect(open).not.toHaveBeenCalled();

    const local = await client.callTool({
      name: "search_full_product_hunt_catalog",
      arguments: { hasWebsite: true },
    });
    const data = local.structuredContent as {
      rows: { slug: string; website_url: string }[];
      total: number;
      hasMore: boolean;
    };
    expect(data.rows).toHaveLength(50);
    expect(data.total).toBeGreaterThan(50);
    expect(data.hasMore).toBe(true);
    expect(data.rows.every((row) => Boolean(row.website_url))).toBe(true);
    expect(local.content).toEqual([{ type: "text", text: JSON.stringify(data) }]);

    const get = await client.callTool({
      name: "get_full_product_hunt_product",
      arguments: { slug: data.rows[0].slug },
    });
    expect(get.structuredContent).toMatchObject({
      product: { slug: data.rows[0].slug },
      provenance: { revision: "catalog-state-2026-10-10" },
    });
    expect(open).toHaveBeenCalledOnce();
    expect(upstream.callTool).toHaveBeenCalledOnce();
  } finally {
    await client.close();
    await server.close();
  }
}, 30_000);

it("rejects a snapshot with the wrong checksum before opening DuckDB", async () => {
  const bytes = await readFile(path);
  await expect(
    openLocalProductHunt(path, {
      bytes: bytes.length,
      sha256: "0".repeat(64),
      records: 2_000,
    }),
  ).rejects.toThrow("checksum mismatch");
});
