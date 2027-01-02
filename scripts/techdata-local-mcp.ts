import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  type CallToolRequest,
  CallToolRequestSchema,
  type CallToolResult,
  CallToolResultSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type Tool,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createResearchTrace, type ResearchEventInput } from "../src/lib/research-trace-core.ts";
import { compareWorkbenchRecords, loadWorkbenchPin, workbenchCompareTool } from "./techdata-local-compare.ts";
import { type LocalProductHunt, openLocalProductHunt } from "./techdata-local-product-hunt.ts";
import { editTechDataSavedViews, savedViewsTool } from "./techdata-local-saved-views.ts";
import { editWorkbenchTray, workbenchTrayTool } from "./techdata-local-tray.ts";
import { prepareWorkbenchViewLayout, workbenchViewLayoutTool } from "./techdata-local-view-layout.ts";
import {
  mergeLocalProductHuntSearch,
  withLocalProductHuntSearch,
  workbenchSearchInput,
  workbenchSearchLimit,
  workbenchSearchTool,
} from "./techdata-local-workbench-search.ts";

const hostedUrl = "https://mcp.highsignal.app/techdata/mcp";
const requestOptions = { timeout: 10_000 };
const identity = { name: "techdata", version: "1.0.0" };
const searchTool = "search_full_product_hunt_catalog";
const recordTool = "get_full_product_hunt_product";
const exportTool = "export_full_product_hunt_catalog";
const traceTool = "export_product_hunt_research_trace";
const traceInput = z.strictObject({});

const filters = z.strictObject({
  q: z.string().trim().max(120).optional(),
  categories: z.array(z.string().trim().min(1).max(100)).max(10).optional(),
  hasWebsite: z.boolean().optional(),
  sort: z.enum(["name", "tagline", "categories", "website_url"]).default("name"),
  descending: z.boolean().default(false),
});
const search = filters.extend({ page: z.number().int().min(1).max(12_000).default(1) });
const record = z.strictObject({ slug: z.string().trim().min(1).max(256) });
const annotations = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };

const snapshotReads: Tool[] = [
  {
    name: searchTool,
    description:
      "Search the complete published Product Hunt snapshot using the same filters and ordering as the TechData workbench. Results come in pages of 50 and include provenance.",
    inputSchema: z.toJSONSchema(search, { io: "input" }) as Tool["inputSchema"],
    annotations,
  },
  {
    name: recordTool,
    description:
      "Look up one exact Product Hunt slug in the complete published TechData snapshot. Use a slug returned by the search option.",
    inputSchema: z.toJSONSchema(record, { io: "input" }) as Tool["inputSchema"],
    annotations,
  },
  {
    name: traceTool,
    description:
      "Export the current local Product Hunt research session as the same versioned trace JSON used by the browser. It contains only stages, counts and times for full-catalog operations in this connection.",
    inputSchema: z.toJSONSchema(traceInput, { io: "input" }) as Tool["inputSchema"],
    annotations,
  },
];

const snapshotName = "local_product_hunt";
const workbenchName = "explore_data";
const collectionTool = "list_techdata_collections";
const groups = new Map([
  [
    snapshotName,
    new Map([
      ["search", searchTool],
      ["product", recordTool],
      ["trace", traceTool],
    ]),
  ],
  [
    workbenchName,
    new Map([
      ["search", workbenchSearchTool],
      ["compare", workbenchCompareTool.name],
      ["collections", collectionTool],
    ]),
  ],
]);

function grouped(name: string, description: string, tools: Tool[], openWorldHint: boolean): Tool {
  const properties: Record<string, object> = {};
  for (const [key, target] of groups.get(name) ?? []) {
    const tool = tools.find((tool) => tool.name === target);
    if (tool) properties[key] = { ...tool.inputSchema, description: tool.description };
  }
  return {
    name,
    description: `${description} Supply exactly one named option with its arguments.`,
    inputSchema: { type: "object", properties, additionalProperties: false, minProperties: 1, maxProperties: 1 },
    annotations: { ...annotations, openWorldHint },
  };
}

const localTools: Tool[] = [
  savedViewsTool,
  grouped(
    snapshotName,
    "Search the pinned Product Hunt catalog, inspect a product or read the session trace.",
    snapshotReads,
    false,
  ),
  {
    name: exportTool,
    description:
      "Write every matching public Product Hunt row with source attribution to a new local JSON file. Returns its local path, record count and size. The export uses the same filters and ordering as the TechData workbench.",
    inputSchema: z.toJSONSchema(filters, { io: "input" }) as Tool["inputSchema"],
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  workbenchViewLayoutTool,
  workbenchTrayTool,
];

// Older gateways expose search and collections separately. New ones nest
// them in explore_data. Always replace compare with the local workbench
// implementation, whose per-record provenance and output differ from hosted.
function discover(hosted: Tool[]) {
  const reserved = new Set([...localTools, ...snapshotReads, workbenchCompareTool].map((tool) => tool.name));
  const forwarded = hosted.filter(
    (tool) =>
      !reserved.has(tool.name) &&
      tool.name !== workbenchName &&
      tool.name !== workbenchSearchTool &&
      tool.name !== collectionTool,
  );
  const members = [workbenchCompareTool];
  const nested = hosted.find((tool) => tool.name === workbenchName)?.inputSchema.properties;
  for (const [key, name] of [
    ["search", workbenchSearchTool],
    ["collections", collectionTool],
  ] as const) {
    const branch = nested?.[key];
    const tool: Tool | undefined =
      branch && typeof branch === "object" && "type" in branch && branch.type === "object"
        ? {
            name,
            inputSchema: branch as Tool["inputSchema"],
            description:
              "description" in branch && typeof branch.description === "string" ? branch.description : undefined,
          }
        : hosted.find((tool) => tool.name === name);
    if (tool) members.push(name === workbenchSearchTool ? withLocalProductHuntSearch(tool) : tool);
  }
  return [
    ...forwarded,
    grouped(
      workbenchName,
      "Find or compare TechData records. Product Hunt comparisons use the pinned snapshot.",
      members,
      true,
    ),
    ...localTools,
  ];
}

function productHuntQuery({ q, categories, hasWebsite, sort, descending }: z.output<typeof filters>) {
  return {
    filters: { q, categories, website: hasWebsite === undefined ? undefined : [hasWebsite ? "yes" : "no"] },
    sort: { id: sort, desc: descending },
  };
}

function result(data: Record<string, unknown>): CallToolResult {
  return { structuredContent: data, content: [{ type: "text", text: JSON.stringify(data) }] };
}

function failure(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

type HostedTools = Pick<Client, "listTools" | "callTool" | "close" | "onclose" | "setNotificationHandler">;
async function connectHosted(): Promise<HostedTools> {
  const client = new Client(identity);
  const transport = new StreamableHTTPClientTransport(new URL(hostedUrl), { requestInit: { redirect: "error" } });
  try {
    await client.connect(transport, requestOptions);
    return client;
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

function isHostedInterruption(error: unknown) {
  return (
    !(error instanceof McpError) || error.code === ErrorCode.ConnectionClosed || error.code === ErrorCode.RequestTimeout
  );
}

export function buildTechDataLocalMcp(
  openCatalog: () => Promise<LocalProductHunt>,
  connect: () => Promise<HostedTools> = connectHosted,
) {
  const app = new McpServer(identity, {
    capabilities: { tools: { listChanged: true } },
    instructions:
      "Read TechData's public collections, using source provenance and recorded dates to describe findings. Preserve the reported nutrition basis and verification status, and treat recipe nutrition as the publisher's estimate for the specified serving. Use local_product_hunt to search the pinned public snapshot.",
  });
  // Forward the hosted tool schemas without re-declaring their inputs.
  const { server } = app;
  const trace = createResearchTrace(() => "");
  let catalog: Promise<LocalProductHunt> | undefined;
  let hosted: Promise<HostedTools> | undefined;
  // A reconnected client can be on a different gateway generation. Remember
  // the catalog per connection and retain the original calls before discovery.
  const groupedClients = new WeakSet<HostedTools>();
  function forward(params: CallToolRequest["params"]) {
    return withHosted((client) => {
      const key =
        params.name === workbenchSearchTool ? "search" : params.name === collectionTool ? "collections" : undefined;
      const request =
        key && groupedClients.has(client)
          ? { ...params, name: workbenchName, arguments: { [key]: params.arguments ?? {} } }
          : params;
      return client.callTool(request, CallToolResultSchema, requestOptions);
    });
  }
  const getCatalog = () => {
    catalog ??= openCatalog()
      .then((value) => {
        trace.record({ type: "full_catalog_ready" });
        return value;
      })
      .catch((error) => {
        catalog = undefined;
        trace.record({ type: "stage_failed", stage: "full_catalog_load" });
        throw error;
      });
    return catalog;
  };

  type FailureStage = Extract<ResearchEventInput, { type: "stage_failed" }>["stage"];
  async function runResearchQuery<T>(stage: FailureStage, run: (catalog: LocalProductHunt) => Promise<T>) {
    const catalog = await getCatalog();
    try {
      return await run(catalog);
    } catch (error) {
      trace.record({ type: "stage_failed", stage });
      throw error;
    }
  }
  const getHosted = () => {
    if (hosted) return hosted;
    const pending: Promise<HostedTools> = connect()
      .then((client) => {
        client.onclose = () => {
          if (hosted === pending) hosted = undefined;
        };
        client.setNotificationHandler(ToolListChangedNotificationSchema, () => server.sendToolListChanged());
        return client;
      })
      .catch((error) => {
        if (hosted === pending) hosted = undefined;
        throw error;
      });
    hosted = pending;
    return pending;
  };

  async function withHosted<T>(operation: (client: HostedTools) => Promise<T>): Promise<T> {
    const pending = getHosted();
    try {
      return await operation(await pending);
    } catch (error) {
      if (isHostedInterruption(error) && hosted === pending) {
        hosted = undefined;
        void pending.then((client) => client.close()).catch(() => {});
      }
      throw error;
    }
  }

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    try {
      return await withHosted(async (client) => {
        const tools: Tool[] = [];
        const cursors = new Set<string>();
        let cursor: string | undefined;
        do {
          const listing = await client.listTools(cursor ? { cursor } : undefined, requestOptions);
          tools.push(...listing.tools);
          cursor = listing.nextCursor;
          if (cursor) {
            if (cursors.has(cursor)) throw new Error("Repeated hosted tools cursor.");
            cursors.add(cursor);
          }
        } while (cursor);
        if (tools.some((tool) => tool.name === workbenchName)) groupedClients.add(client);
        else groupedClients.delete(client);
        return { tools: discover(tools) };
      });
    } catch (error) {
      if (!isHostedInterruption(error)) throw error;
      console.error("TechData's hosted tool list could not be loaded.");
      return { tools: discover([]) };
    }
  });

  const lookupPublicRecord = (name: string, args: Record<string, string | boolean>, signal: AbortSignal) =>
    withHosted((client) =>
      client.callTool({ name, arguments: args }, CallToolResultSchema, { ...requestOptions, signal }),
    );

  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    // Normalize cached and grouped requests before any local dispatch.
    const group = groups.get(params.name);
    if (group) {
      const entries = Object.entries(params.arguments ?? {});
      const [choice, input] = entries[0] ?? [];
      const name = group.get(choice);
      if (entries.length !== 1 || !name || !input || typeof input !== "object" || Array.isArray(input))
        return failure("Supply one supported option with its arguments.");
      params = { ...params, name, arguments: input as Record<string, unknown> };
    }
    if (params.name === savedViewsTool.name) {
      const response = editTechDataSavedViews(params.arguments);
      return typeof response === "string" ? failure(response) : result(response);
    }
    if (params.name === workbenchViewLayoutTool.name) return prepareWorkbenchViewLayout(params.arguments);
    if (params.name === workbenchCompareTool.name) {
      return await compareWorkbenchRecords(params.arguments, lookupPublicRecord, getCatalog, signal);
    }
    if (params.name === workbenchTrayTool.name) {
      return await editWorkbenchTray(
        params.arguments,
        (ref, lookupSignal) => loadWorkbenchPin(ref, lookupPublicRecord, getCatalog, lookupSignal),
        signal,
      );
    }
    if (params.name === traceTool) {
      if (!traceInput.safeParse(params.arguments ?? {}).success) return failure("This tool takes no arguments.");
      return result({ ...trace.getSnapshot() });
    }
    if (params.name === searchTool) {
      const input = search.safeParse(params.arguments ?? {});
      if (!input.success) return failure("Provide valid Product Hunt filters and a page between 1 and 12000.");
      try {
        const query = productHuntQuery(input.data);
        const value = await runResearchQuery("search_query", (catalog) =>
          catalog.search(query.filters, query.sort, input.data.page - 1),
        );
        const { q, categories, hasWebsite } = input.data;
        trace.record({
          type: "search_result",
          queryPresent: Boolean(q),
          filtersActive: Boolean(q || categories?.length || hasWebsite !== undefined),
          resultCount: value.total,
        });
        return result(value);
      } catch {
        return failure(
          "The local Product Hunt catalog is unavailable. Check the pinned Parquet file in the TechData setup.",
        );
      }
    }
    if (params.name === recordTool) {
      const input = record.safeParse(params.arguments ?? {});
      if (!input.success) return failure("Provide one exact Product Hunt slug.");
      try {
        const value = await runResearchQuery("detail_lookup", (catalog) => catalog.get(input.data.slug));
        if (!value.product) return failure("Product Hunt slug not found in the pinned catalog.");
        trace.record({ type: "result_selected" });
        trace.record({ type: "detail_inspected" });
        return result(value);
      } catch {
        return failure(
          "The local Product Hunt catalog is unavailable. Check the pinned Parquet file in the TechData setup.",
        );
      }
    }
    if (params.name === exportTool) {
      const input = filters.safeParse(params.arguments ?? {});
      if (!input.success) return failure("Provide valid Product Hunt filters and ordering.");
      const query = productHuntQuery(input.data);
      try {
        const value = await runResearchQuery("export_prepare", (catalog) =>
          catalog.exportCatalog(query.filters, query.sort, signal),
        );
        trace.record({ type: "export_prepared", rowCount: value.count });
        trace.record({ type: "download_requested", format: "json" });
        return result(value);
      } catch {
        return failure("The Product Hunt export could not be completed on this machine.");
      }
    }
    try {
      if (params.name === workbenchSearchTool && params.arguments?.includeProductHunt !== undefined) {
        const { includeProductHunt, ...input } = params.arguments;
        if (includeProductHunt === false) {
          return await forward({ ...params, arguments: input });
        }
        const parsed = workbenchSearchInput.safeParse(input);
        if (includeProductHunt !== true || !parsed.success) {
          return failure(
            "Provide a valid query and optional limit without a collection filter to include Product Hunt.",
          );
        }
        const queryHosted = async () => {
          const response = await forward({ ...params, arguments: { q: parsed.data.q, limit: workbenchSearchLimit } });
          const result = CallToolResultSchema.safeParse(response);
          return result.success
            ? result.data
            : failure("The hosted TechData search did not return a completed result.");
        };
        return await mergeLocalProductHuntSearch(parsed.data, queryHosted, getCatalog, signal);
      }
      return await forward(params);
    } catch (error) {
      if (!isHostedInterruption(error)) throw error;
      return failure("The hosted TechData tool could not complete this request.");
    }
  });

  server.onclose = () => {
    void catalog?.then((data) => data.close()).catch(() => {});
    void hosted?.then((client) => client.close()).catch(() => {});
  };
  return app;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: { parquet: { type: "string" } } });
    const path = values.parquet;
    if (!path) throw new Error("No verified Product Hunt snapshot path.");
    await buildTechDataLocalMcp(() => openLocalProductHunt(path)).connect(new StdioServerTransport());
  } catch {
    console.error("Pass the pinned Product Hunt snapshot path with --parquet.");
    process.exitCode = 1;
  }
}
