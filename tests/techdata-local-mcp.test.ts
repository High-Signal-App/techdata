import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, rmdir, stat, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  type CallToolRequest,
  ErrorCode,
  McpError,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { expect, it, vi } from "vitest";
import { buildTechDataLocalMcp } from "../scripts/techdata-local-mcp";
import { openLocalProductHunt } from "../scripts/techdata-local-product-hunt";
import { canApplyPinTransfer, exportPinTransfer, parsePinTransfer, pinTransferChanges } from "../src/lib/pin-transfer";
import { canApplySavedViewsFile, exportSavedViews, validateSavedViewsFile } from "../src/lib/saved-views-file";

const path = fileURLToPath(new URL("./fixtures/ph/sample.parquet", import.meta.url));
const identity = { name: "techdata-fixture-consumer", version: "1.0.0" };

it("loads the local MCP launcher in Node's native TypeScript mode", async () => {
  const launcher = new URL("../scripts/techdata-local-mcp.ts", import.meta.url);
  await promisify(execFile)(process.execPath, [
    "--input-type=module",
    "-e",
    `await import(${JSON.stringify(launcher.href)});`,
  ]);
});

it("reopens the same browser view and changes its presentation through local MCP", async () => {
  const unavailable = vi.fn(async () => {
    throw new Error("Local layout links do not need the catalog or a hosted tool.");
  });
  const server = buildTechDataLocalMcp(unavailable, unavailable);
  const client = new Client(identity);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const name = "prepare_techdata_view_layout";
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const old = "https://data.highsignal.app/nomad?profile=nomad&view=cards&q=Lisbon&columns=name%2Ccost";
    const call = (args: NonNullable<CallToolRequest["params"]["arguments"]>) =>
      client.callTool({ name, arguments: args });
    const table = await call({
      baseUrl: old,
      layout: "table",
      columns: ["name", "country", "internet_mbps"],
    });
    const url =
      "https://data.highsignal.app/nomad/?columns=name%2Ccountry%2Cinternet_mbps&profile=nomad&q=Lisbon&view=table";
    expect(table.structuredContent).toEqual({
      url,
      collection: "/nomad/",
      layout: "table",
      availableLayouts: ["auto", "cards", "table"],
      requestedColumns: ["name", "country", "internet_mbps"],
    });
    expect((await call({ baseUrl: url })).structuredContent).toEqual(table.structuredContent);
    expect((await call({ baseUrl: url, layout: "auto", columns: null })).structuredContent).toMatchObject({
      url: "https://data.highsignal.app/nomad/?profile=nomad&q=Lisbon",
      layout: "auto",
      requestedColumns: null,
    });
    expect(
      (await call({ baseUrl: "/podcasts/claims/?type=forecast&view=table", layout: "quotes" })).structuredContent,
    ).toMatchObject({
      url: "https://data.highsignal.app/podcasts/claims/?type=forecast",
      layout: "quotes",
    });
    for (const args of [
      { baseUrl: "https://example.test/nomad/" },
      { baseUrl: "//example.test/nomad/" },
      { baseUrl: "/api/nomad/places" },
      { baseUrl: "/ph/", layout: "cards" },
      { baseUrl: "/food/recipes/", columns: ["title"] },
      { baseUrl: "/nomad/", columns: ["name", "name"] },
      { baseUrl: `/nomad/?q=${"x".repeat(16_300)}`, columns: ["a".repeat(80)] },
    ]) {
      expect((await call(args)).isError).toBe(true);
    }
    expect(unavailable).not.toHaveBeenCalled();
  } finally {
    await client.close();
    await server.close();
  }
});

it("compares exact public records with per-record provenance and isolated lookup failures", async () => {
  const bytes = await readFile(path);
  const open = () =>
    openLocalProductHunt(path, {
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      records: 2_000,
    });
  const when = "2026-09-07T00:00:00.000Z";
  const source = {
    source: "Nomads.com",
    sourceUrl: "https://nomads.com/",
    via: "Nomad Atlas snapshot",
    viaUrl: "https://nomad.significanthobbies.com/",
    collectedAt: when,
    revision: "fixture-revision",
  };
  const callTool = vi.fn(async ({ name, arguments: args }: CallToolRequest["params"]) => {
    if (args?.id === "missing") throw new Error("not a user-facing error");
    let item: Record<string, unknown> = {};
    if (name === "get_nomad_place") {
      item = {
        slug: args?.slug === "wrong" ? "another-record" : args?.slug,
        name: "Rome",
        country: "Italy",
        cost_for_nomad_usd_per_month: 0,
        overall_score: null,
      };
    } else if (name === "get_food_product") {
      item = {
        id: args?.id,
        name: "Fixture Drink",
        brand: "Fixture",
        nutrition: { basis: "per_100ml", proteinGrams: 0, observedAt: when },
        provenance: [
          {
            field: "nutrition.protein_grams_per_100ml",
            selected: true,
            observedAt: when,
            source: "manufacturer",
            evidenceUrl: "https://publisher.example/nutrition",
          },
          { field: "identity.internal", selected: true, observedAt: when },
        ],
      };
    } else if (name === "get_podcast_claim") {
      item = {
        claim: {
          id: args?.id,
          assertion: "A public statement",
          personName: "unverified name",
          personSlug: "unverified slug",
          attributionStatus: "speaker_unverified",
          timestampS: 0,
        },
        evidence: [{ privateDetail: "excluded from comparison" }],
      };
    }
    return {
      structuredContent: {
        ok: true,
        tool: name,
        generatedAt: "2026-12-04T11:00:00.000Z",
        item,
        provenance: [{ label: "TechData", url: "https://data.highsignal.app/" }],
        ...(name === "get_nomad_place" ? { sourceEvidence: { provenance: source } } : {}),
      },
      content: [],
    };
  });
  const server = buildTechDataLocalMcp(open, async () => ({
    listTools: async () => ({ tools: [] }),
    callTool,
    close: async () => {},
    setNotificationHandler: () => {},
  }));
  const client = new Client(identity);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const compare = (records: unknown[]) =>
      client.callTool({ name: "explore_data", arguments: { compare: { records } } });
    const nomad = { collection: "/nomad/", id: "rome-italy" };
    const food = { collection: "/food/products/", id: "prd_8fca52d81e3efe65fc331f06" };
    expect(await compare([nomad, nomad])).toEqual(
      await client.callTool({ name: "compare_techdata_records", arguments: { records: [nomad, nomad] } }),
    );
    expect((await compare([nomad, nomad])).isError).toBe(true);
    expect(callTool).not.toHaveBeenCalled();

    const localCatalog = await client.callTool({ name: "local_product_hunt", arguments: { search: {} } });
    const first = localCatalog.structuredContent as { rows: { slug: string }[] };
    const result = await compare([
      nomad,
      { collection: "/ph/", id: first.rows[0].slug },
      food,
      { collection: "/podcasts/claims/", id: "first-claim" },
      { collection: "/papers/", id: "missing" },
      { collection: "/nomad/", id: "wrong" },
    ]);
    expect(result.structuredContent).toMatchObject({
      comparable: true,
      groups: [
        {
          collection: "/nomad/",
          records: [
            {
              id: "rome-italy",
              href: "/nomad/?place=rome-italy",
              fields: { country: "Italy", cost_for_nomad_usd_per_month: 0 },
              capture: { collectedAt: when, revision: "fixture-revision" },
            },
          ],
        },
        {
          collection: "/ph/",
          records: [{ id: first.rows[0].slug, capture: { revision: "catalog-state-2026-10-10" } }],
        },
        {
          collection: "/food/products/",
          records: [
            {
              nutrition: { basis: "per_100ml", proteinGrams: 0, observedAt: when },
              fieldEvidence: [{ field: "nutrition.protein_grams_per_100ml", observedAt: when }],
            },
          ],
        },
        {
          collection: "/podcasts/claims/",
          records: [{ fields: { speaker: "unverified speaker", timestampS: 0 } }],
        },
      ],
      unavailable: [
        { collection: "/papers/", id: "missing", reason: "unavailable" },
        { collection: "/nomad/", id: "wrong", reason: "invalid_source_response" },
      ],
    });

    const tray = (args: Record<string, unknown>) =>
      client.callTool({ name: "edit_techdata_compare_tray", arguments: args });
    const fresh = JSON.stringify(exportPinTransfer([]));
    const firstCapture = await tray({ action: "pin", tray: fresh, records: [nomad, food] });
    if (firstCapture.isError) throw new Error(JSON.stringify(firstCapture.content));
    const content = firstCapture.structuredContent as { tray: string; pins: { key: string }[] };
    const transfer = parsePinTransfer(content.tray);
    expect(transfer).toMatchObject({
      base: [],
      pins: [
        { group: "/nomad/", recordId: nomad.id, provenance: { collectedAt: when, revision: "fixture-revision" } },
        {
          group: "/food/products/",
          recordId: food.id,
          fields: expect.arrayContaining([
            { label: "basis", value: "per_100ml" },
            { label: "protein grams", value: 0 },
          ]),
        },
      ],
    });
    expect((await tray({ action: "list", tray: content.tray })).structuredContent).toEqual(content);
    const repeat = await tray({ action: "pin", tray: content.tray, records: [nomad] });
    expect(repeat.structuredContent).toEqual(content);
    expect((await tray({ action: "unpin", tray: content.tray, keys: ["missing"] })).isError).toBe(true);
    expect(
      (await tray({ action: "pin", tray: content.tray, records: [nomad, { ...nomad, id: "wrong" }] })).isError,
    ).toBe(true);

    const saved = transfer?.pins ?? [];
    const browserExport = JSON.stringify(exportPinTransfer(saved));
    const removal = await tray({ action: "unpin", tray: browserExport, keys: [content.pins[0].key] });
    if (removal.isError) throw new Error(JSON.stringify(removal.content));
    const removed = parsePinTransfer((removal.structuredContent as { tray: string }).tray);
    expect(removed?.base).toEqual(saved);
    expect(removed?.pins).toEqual([saved[1]]);
    expect(removed && canApplyPinTransfer(removed, saved)).toBe(true);
    expect(removed && canApplyPinTransfer(removed, [...saved].reverse())).toBe(false);
    expect(removed && pinTransferChanges(removed)).toEqual({ added: [], removed: [saved[0]] });
    expect(
      parsePinTransfer(JSON.stringify({ version: 1, base: saved, pins: [{ ...saved[1], title: "rewritten" }] })),
    ).toBeNull();

    const responseText = JSON.stringify(result.structuredContent);
    for (const excluded of [
      "unverified name",
      "unverified slug",
      "overall_score",
      "excluded from comparison",
      "identity.internal",
      "not a user-facing error",
    ]) {
      expect(responseText).not.toContain(excluded);
    }
    expect(callTool).toHaveBeenCalledWith(
      { name: "get_podcast_claim", arguments: { id: "first-claim", context: false } },
      expect.anything(),
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(callTool.mock.calls.map(([request]) => request.name)).not.toContain("get_product_hunt_product");
  } finally {
    await client.close();
    await server.close();
  }
});

it.each(["raw", "grouped"])("adds Product Hunt to the %s workbench search only when requested", async (catalog) => {
  const bytes = await readFile(path);
  const open = vi.fn(() =>
    openLocalProductHunt(path, {
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      records: 2_000,
    }),
  );
  open.mockRejectedValueOnce(new Error("missing snapshot"));
  const published = {
    ok: true,
    item: {
      hits: [{ collection: "nomad", kind: "places", id: "a", title: "A", href: "/nomad/?place=a" }],
      collections: [
        { id: "nomad", ok: true, ms: 2, count: 1 },
        { id: "reddit", ok: false, ms: 3, count: 0, error: "unavailable" },
      ],
      provenance: { nomad: { source: "Nomad Atlas" } },
    },
  };
  const callTool = vi.fn(async (_request: CallToolRequest["params"]) => ({
    structuredContent: published,
    content: [{ type: "text" as const, text: JSON.stringify(published) }],
  }));
  const server = buildTechDataLocalMcp(open, async () => ({
    listTools: async () => ({
      tools: [
        catalog === "raw"
          ? { name: "search_techdata", inputSchema: { type: "object", required: ["q"], additionalProperties: false } }
          : {
              name: "explore_data",
              inputSchema: {
                type: "object",
                properties: {
                  search: { type: "object", required: ["q"], additionalProperties: false },
                  compare: { type: "object", description: "hosted comparison" },
                  collections: { type: "object" },
                },
              },
              outputSchema: { type: "object", required: ["hostedOnly"] },
            },
      ],
    }),
    callTool,
    close: async () => {},
    setNotificationHandler: () => {},
  }));
  const client = new Client(identity);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    expect(tools.filter(({ name }) => name === "explore_data")).toHaveLength(1);
    expect(tools.some(({ name }) => ["search_techdata", "compare_techdata_records"].includes(name))).toBe(false);
    expect(tools[0].outputSchema).toBeUndefined();
    expect(tools[0].inputSchema.properties).toMatchObject({
      search: {
        required: ["q"],
        additionalProperties: false,
        properties: { includeProductHunt: { type: "boolean" } },
      },
      compare: { description: expect.stringContaining("pinned local full snapshot") },
    });
    const grouped = (args: Record<string, unknown>) => client.callTool({ name: "explore_data", arguments: args });
    for (const args of [
      {},
      { search: {}, compare: {} },
      { compare: {} },
      { search: [] },
      { export: {} },
      { trace: {} },
    ])
      expect((await grouped(args)).isError).toBe(true);
    expect(callTool).not.toHaveBeenCalled();
    const query = (args: Record<string, unknown>) => grouped({ search: args });
    const expected = (args: Record<string, unknown>) =>
      catalog === "raw"
        ? { name: "search_techdata", arguments: args }
        : { name: "explore_data", arguments: { search: args } };
    if (catalog === "grouped") {
      await grouped({ collections: {} });
      await client.callTool({ name: "list_techdata_collections", arguments: {} });
      expect(callTool.mock.calls.map(([request]) => request)).toEqual(
        Array(2).fill({ name: "explore_data", arguments: { collections: {} } }),
      );
    }
    await client.callTool({ name: "search_techdata", arguments: { q: "cached" } });
    expect(callTool.mock.calls.at(-1)?.[0]).toEqual(expected({ q: "cached" }));
    callTool.mockClear();
    expect((await query({ q: "a" })).structuredContent).toEqual(published);
    expect((await query({ q: "a", collection: "nomad", includeProductHunt: false })).structuredContent).toEqual(
      published,
    );
    expect(callTool.mock.calls.at(-1)?.[0]).toEqual(expected({ q: "a", collection: "nomad" }));
    expect((await query({ q: "a", collection: "nomad", includeProductHunt: true })).isError).toBe(true);
    expect(callTool).toHaveBeenCalledTimes(2);
    expect(open).not.toHaveBeenCalled();

    const degraded = await query({ q: "a", includeProductHunt: true });
    expect(degraded.structuredContent).toMatchObject({
      item: {
        hits: published.item.hits,
        collections: expect.arrayContaining([
          { id: "ph", ok: false, ms: expect.any(Number), count: 0, error: "pinned_snapshot_unavailable" },
        ]),
        provenance: published.item.provenance,
      },
    });
    const merged = await query({ q: "  a  ", includeProductHunt: true, limit: 5 });
    expect(callTool.mock.calls.at(-1)?.[0]).toEqual(expected({ q: "a", limit: 20 }));
    const data = (merged.structuredContent as typeof published).item;
    expect(data.hits).toHaveLength(5);
    expect(data.hits[0]).toEqual(published.item.hits[0]);
    expect(
      data.hits.slice(1).every(({ collection, href }) => collection === "ph" && href.startsWith("/ph/?product=")),
    ).toBe(true);
    expect(data.collections).toContainEqual({ id: "ph", ok: true, ms: expect.any(Number), count: 4 });
    expect(data.collections).toContainEqual(published.item.collections[1]);
    expect(data.provenance).toMatchObject({ ph: { revision: "catalog-state-2026-10-10" } });
  } finally {
    await client.close();
    await server.close();
  }
});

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
      "explore_data",
      "edit_techdata_saved_views",
      "local_product_hunt",
      "export_full_product_hunt_catalog",
      "prepare_techdata_view_layout",
      "edit_techdata_compare_tray",
    ]);
    expect(open).not.toHaveBeenCalled();
    const exportTrace = () => client.callTool({ name: "local_product_hunt", arguments: { trace: {} } });
    expect(
      (await client.callTool({ name: "local_product_hunt", arguments: { search: {}, product: {} } })).isError,
    ).toBe(true);
    expect((await client.callTool({ name: "local_product_hunt", arguments: { export: {} } })).isError).toBe(true);
    expect(open).not.toHaveBeenCalled();
    expect((await exportTrace()).structuredContent).toMatchObject({
      schemaVersion: 1,
      workflow: "producthunt_catalog",
      events: [],
      complete: true,
    });
    const rejectedTrace = await client.callTool({
      name: "export_product_hunt_research_trace",
      arguments: { path: "/arbitrary/trace.json" },
    });
    expect(rejectedTrace.isError).toBe(true);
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
    const trace = await exportTrace();
    expect(await client.callTool({ name: "export_product_hunt_research_trace", arguments: {} })).toEqual(trace);
    const snapshot = trace.structuredContent as { events: { type: string; occurredAt: string }[] };
    expect(snapshot.events.map(({ occurredAt: _occurredAt, ...event }) => event)).toEqual([
      { type: "stage_failed", stage: "full_catalog_load" },
      { type: "full_catalog_ready" },
      { type: "search_result", queryPresent: false, filtersActive: true, resultCount: data.total },
      { type: "result_selected" },
      { type: "detail_inspected" },
      { type: "export_prepared", rowCount: data.total },
      { type: "download_requested", format: "json" },
      { type: "export_prepared", rowCount: 0 },
      { type: "download_requested", format: "json" },
    ]);
    expect(trace.content).toEqual([{ type: "text", text: JSON.stringify(snapshot) }]);
    expect(JSON.stringify(snapshot)).not.toContain("no-such-techdata-fixture-slug");
    expect(JSON.stringify(snapshot)).not.toContain("arbitrary/output.json");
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
      "explore_data",
      "edit_techdata_saved_views",
      "local_product_hunt",
      "export_full_product_hunt_catalog",
      "prepare_techdata_view_layout",
      "edit_techdata_compare_tray",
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
      "explore_data",
      "edit_techdata_saved_views",
      "local_product_hunt",
      "export_full_product_hunt_catalog",
      "prepare_techdata_view_layout",
      "edit_techdata_compare_tray",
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

it("round-trips a saved-view file locally and leaves the export baseline intact", async () => {
  const open = vi.fn(async () => {
    throw new Error("No catalog expected");
  });
  const connect = vi.fn(async () => {
    throw new Error("No hosted call expected");
  });
  const server = buildTechDataLocalMcp(open, connect);
  const client = new Client(identity);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const original = { name: "Italy", collection: "/nomad/" as const, query: "q=italy" };
  const workspace = exportSavedViews([original]);
  const view = {
    name: "Plants",
    collection: "/food/products/",
    query: "columns=name,calories&q=plant&sort=calories:asc",
  };
  const run = (operation: string, args = {}) =>
    client.callTool({ name: "edit_techdata_saved_views", arguments: { operation, workspace, ...args } });
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const created = await run("save", { view });
    const edited = validateSavedViewsFile(
      (created.structuredContent as { workspace?: unknown } | undefined)?.workspace,
    );
    expect(edited?.baseViews).toEqual([original]);
    expect(edited?.views).toHaveLength(2);
    if (!edited) throw new Error("Expected a browser-readable saved-views file");
    expect(canApplySavedViewsFile(edited, [original])).toBe(true);
    expect(canApplySavedViewsFile(edited, [{ ...original, name: "My current view" }])).toBe(false);
    expect(canApplySavedViewsFile(edited, edited.views)).toBe(false);
    const target = { collection: view.collection, query: view.query };
    const opened = await run("open", { workspace: edited, target });
    const selected = (opened.structuredContent as { view?: { name: string; path: string } } | undefined)?.view;
    expect(selected).toMatchObject({ name: "Plants" });
    if (!selected) throw new Error("Expected an openable saved view");
    const openedUrl = new URL(selected.path, "https://data.highsignal.app");
    expect(openedUrl.pathname).toBe("/food/products/");
    expect(openedUrl.searchParams.get("columns")).toBe("name,calories");
    expect(openedUrl.searchParams.get("sort")).toBe("calories:asc");
    const renamed = await run("rename", { workspace: edited, target, name: "Plant foods" });
    const renamedFile = validateSavedViewsFile(
      (renamed.structuredContent as { workspace?: unknown } | undefined)?.workspace,
    );
    expect(renamedFile?.views).toEqual(expect.arrayContaining([expect.objectContaining({ name: "Plant foods" })]));
    const removed = await run("remove", {
      workspace: edited,
      target: { collection: original.collection, query: original.query },
    });
    expect(
      validateSavedViewsFile((removed.structuredContent as { workspace?: unknown } | undefined)?.workspace)?.views,
    ).toHaveLength(1);
    expect((await run("save", { view: { ...view, collection: "//other.example/" } })).isError).toBe(true);
    expect((await run("list", { workspace: { ...workspace, views: [original, original] } })).isError).toBe(true);
    expect(open).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  } finally {
    await client.close();
    await server.close();
  }
});
