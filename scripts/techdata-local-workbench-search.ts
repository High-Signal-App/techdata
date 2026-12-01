import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { COLLECTION_CAP, mergeResults } from "../src/search/index.ts";
import type { LocalProductHunt } from "./techdata-local-product-hunt.ts";

export const workbenchSearchTool = "search_techdata";
export const workbenchSearchLimit = 20;
const productHuntOption = "Include the pinned local Product Hunt snapshot in a search across collections.";
export const workbenchSearchInput = z.strictObject({
  q: z.string().trim().min(1).max(120),
  limit: z.number().int().min(1).max(workbenchSearchLimit).default(10),
});

export function withLocalProductHuntSearch(tool: Tool): Tool {
  return {
    ...tool,
    description: `${tool.description ?? ""} ${productHuntOption} Set includeProductHunt to true without a collection filter.`,
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...tool.inputSchema.properties,
        includeProductHunt: { type: "boolean", description: productHuntOption },
      },
    },
  };
}

const hostedSearch = z.object({
  hits: z.array(
    z.object({
      collection: z.string(),
      kind: z.string(),
      id: z.string(),
      title: z.string(),
      subtitle: z.string().optional(),
      meta: z.string().optional(),
      href: z.string(),
    }),
  ),
  collections: z.array(
    z.object({ id: z.string(), ok: z.boolean(), ms: z.number(), count: z.number(), error: z.string().optional() }),
  ),
  provenance: z.record(z.string(), z.unknown()),
});

export async function mergeLocalProductHuntSearch(
  { q, limit }: z.output<typeof workbenchSearchInput>,
  searchHosted: () => Promise<CallToolResult>,
  getCatalog: () => Promise<LocalProductHunt>,
  signal: AbortSignal,
): Promise<CallToolResult> {
  signal.throwIfAborted();
  const started = performance.now();
  const [hosted, productHunt] = await Promise.all([
    searchHosted(),
    getCatalog()
      .then((catalog) => catalog.searchPreview(q, COLLECTION_CAP))
      .catch(() => null)
      .then((result) => ({ result, ms: Math.round(performance.now() - started) })),
  ]);
  signal.throwIfAborted();
  const envelope = hosted.structuredContent;
  if (hosted.isError || envelope?.ok !== true) return hosted;
  const parsed = hostedSearch.safeParse(envelope.item);
  if (!parsed.success) {
    return { isError: true, content: [{ type: "text", text: "The hosted TechData search response was incomplete." }] };
  }
  const published = parsed.data;
  const local = productHunt.result;
  const hits = mergeResults(published.hits, local?.hits ?? [], q, { limit });
  const ph = local
    ? { id: "ph", ok: true, ms: productHunt.ms }
    : { id: "ph", ok: false, ms: productHunt.ms, error: "pinned_snapshot_unavailable" };
  const collections = [...published.collections, ph].map((entry) => ({
    ...entry,
    count: hits.filter(({ collection }) => collection === entry.id).length,
  }));
  const provenance = local ? { ...published.provenance, ph: local.provenance } : published.provenance;
  const structuredContent = { ...envelope, item: { hits, collections, provenance } };
  return { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] };
}
