import { createHash } from "node:crypto";
import { readFile, rmdir, stat, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ErrorCode, McpError, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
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
  open.mockRejectedValueOnce(new Error("fixture file unavailable"));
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
      "export_full_product_hunt_catalog",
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

    const unavailable = await client.callTool({ name: "search_full_product_hunt_catalog", arguments: {} });
    expect(unavailable.isError).toBe(true);
    expect(unavailable.content).toEqual([
      {
        type: "text",
        text: "The local Product Hunt catalog is unavailable. Check the pinned Parquet file in the TechData setup.",
      },
    ]);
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
    const missing = await client.callTool({
      name: "get_full_product_hunt_product",
      arguments: { slug: "no-such-techdata-fixture-slug" },
    });
    expect(missing.isError).toBe(true);
    const invalidExport = await client.callTool({
      name: "export_full_product_hunt_catalog",
      arguments: { path: "/arbitrary/output.json" },
    });
    expect(invalidExport.isError).toBe(true);
    await expectCatalogExport(client, { hasWebsite: true }, data.total, data.rows[0].slug);
    await expectCatalogExport(client, { q: "no-such-techdata-fixture-slug" }, 0);
    expect(open).toHaveBeenCalledTimes(2);
    expect(upstream.callTool).toHaveBeenCalledOnce();
  } finally {
    await client.close();
    await server.close();
  }
}, 30_000);

async function expectCatalogExport(client: Client, args: Record<string, unknown>, count: number, firstSlug?: string) {
  const result = await client.callTool({ name: "export_full_product_hunt_catalog", arguments: args });
  expect(result.isError).not.toBe(true);
  const artifact = result.structuredContent as { path: string; count: number; bytes: number };
  try {
    expect(artifact.count).toBe(count);
    const body = await readFile(artifact.path);
    expect(body.byteLength).toBe(artifact.bytes);
    expect((await stat(artifact.path)).mode & 0o777).toBe(0o600);
    expect((await stat(dirname(artifact.path))).mode & 0o777).toBe(0o700);
    const payload = JSON.parse(body.toString("utf8"));
    expect(payload.rows).toHaveLength(count);
    expect(payload.rows[0]?.slug).toBe(firstSlug);
    expect(payload.provenance.revision).toBe("catalog-state-2026-10-10");
    expect(payload.attribution).toContain("Product Hunt");
    if (args.hasWebsite) {
      expect(payload.rows.every((row: { website_url: string }) => Boolean(row.website_url))).toBe(true);
    }
  } finally {
    await unlink(artifact.path);
    await rmdir(dirname(artifact.path));
  }
}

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

it("recovers hosted sessions and forwards protocol errors", async () => {
  const tool = (name: string) => ({ name, inputSchema: { type: "object" as const } });
  const reply = { content: [{ type: "text" as const, text: "hosted result" }] };
  function hostedClient() {
    return {
      listTools: vi.fn(async () => ({
        tools: [tool("list_techdata_collections")],
        nextCursor: undefined as string | undefined,
      })),
      callTool: vi.fn(async () => reply),
      close: vi.fn(async () => {}),
      onclose: undefined as (() => void) | undefined,
      setNotificationHandler: vi.fn(),
    };
  }
  const first = hostedClient();
  first.callTool.mockRejectedValueOnce(new McpError(ErrorCode.ConnectionClosed, "fixture connection closed"));
  const recovered = hostedClient();
  recovered.listTools
    .mockResolvedValueOnce({
      tools: [tool("list_techdata_collections"), tool("search_full_product_hunt_catalog")],
      nextCursor: "page-two",
    })
    .mockResolvedValueOnce({ tools: [tool("search_techdata")], nextCursor: undefined });
  recovered.callTool.mockRejectedValueOnce(new McpError(ErrorCode.InvalidParams, "fixture-specific validation"));
  const malformed = hostedClient();
  malformed.listTools.mockResolvedValue({ tools: [tool("search_techdata")], nextCursor: "repeated" });
  const connect = vi
    .fn(async () => recovered)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(recovered)
    .mockResolvedValueOnce(malformed);
  const open = vi.fn(async () => {
    throw new Error("No local catalog expected");
  });
  const server = buildTechDataLocalMcp(open, connect);
  const client = new Client(identity);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    await client.listTools();
    const interrupted = await client.callTool({ name: "list_techdata_collections", arguments: {} });
    expect(interrupted.isError).toBe(true);
    await vi.waitFor(() => expect(first.close).toHaveBeenCalledOnce());
    const fresh = await client.listTools();
    expect(fresh.tools.map(({ name }) => name)).toEqual([
      "list_techdata_collections",
      "search_techdata",
      "search_full_product_hunt_catalog",
      "get_full_product_hunt_product",
      "export_full_product_hunt_catalog",
    ]);
    expect(recovered.listTools).toHaveBeenNthCalledWith(2, { cursor: "page-two" }, { timeout: 10_000 });
    await expect(client.callTool({ name: "search_techdata", arguments: {} })).rejects.toMatchObject({
      code: ErrorCode.InvalidParams,
      message: expect.stringContaining("fixture-specific validation"),
    });
    expect((await client.callTool({ name: "search_techdata", arguments: {} })).content).toEqual(reply.content);
    expect(connect).toHaveBeenCalledTimes(2);

    recovered.onclose?.();
    const localOnly = await client.listTools();
    expect(localOnly.tools.map(({ name }) => name)).toEqual([
      "search_full_product_hunt_catalog",
      "get_full_product_hunt_product",
      "export_full_product_hunt_catalog",
    ]);
    expect(connect).toHaveBeenCalledTimes(3);
    expect(malformed.listTools).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(malformed.close).toHaveBeenCalledOnce());
    expect(open).not.toHaveBeenCalled();
  } finally {
    await client.close();
    await server.close();
  }
});
