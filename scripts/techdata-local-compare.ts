import { type CallToolResult, CallToolResultSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { type PinnedItem, validatePin } from "../src/lib/compare.ts";
import {
  compareResolvedRecords,
  comparisonRecord,
  definitions,
  hasDistinctRecords,
  object,
  type Ref,
  type Resolved,
  sourceDate,
  sourceLinks,
  UnavailableRecord,
  workbenchComparisonInput,
} from "../src/lib/workbench-comparison.ts";
import type { LocalProductHunt } from "./techdata-local-product-hunt.ts";

export const workbenchCompareTool: Tool = {
  name: "compare_techdata_records",
  description:
    "Compare two to eight exact public TechData records, grouped by collection. Returns collection-specific facts, source links and dates. Search first if you need record IDs. A missing record is reported individually. Product Hunt uses the pinned local full snapshot.",
  inputSchema: z.toJSONSchema(workbenchComparisonInput, { io: "input" }) as Tool["inputSchema"],
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
};

type Lookup = (name: string, args: Record<string, string | boolean>, signal: AbortSignal) => Promise<unknown>;

async function resolve(
  ref: Ref,
  lookup: Lookup,
  getLocalCatalog: () => Promise<LocalProductHunt>,
  signal: AbortSignal,
): Promise<Resolved> {
  const definition = definitions[ref.collection];
  if (!definition.tool) {
    const { product, provenance } = await (await getLocalCatalog()).get(ref.id);
    if (!product) throw new UnavailableRecord("not_found");
    return {
      item: product,
      provenance: [{ label: provenance.source, url: provenance.sourceUrl }],
      sourceEvidence: { provenance },
    };
  }
  const args: Record<string, string | boolean> = { [definition.id]: ref.id };
  if (ref.collection === "/podcasts/claims/") args.context = false;
  const parsed = CallToolResultSchema.safeParse(await lookup(definition.tool, args, signal));
  if (!parsed.success) throw new UnavailableRecord("invalid_source_response");
  const result = parsed.data;
  const response = object(result.structuredContent);
  if (!response || response.tool !== definition.tool) throw new UnavailableRecord("invalid_source_response");
  if (result.isError || response.ok !== true) {
    throw new UnavailableRecord(object(response.error)?.code === "not_found" ? "not_found" : "unavailable");
  }
  const item = object(response.item);
  const provenance = sourceLinks(response.provenance);
  if (!item || !provenance.length) throw new UnavailableRecord("invalid_source_response");
  return {
    item,
    provenance,
    sourceEvidence: object(response.sourceEvidence),
    date: sourceDate(response.generatedAt),
    freshness: sourceDate(response.freshness),
  };
}

export async function loadWorkbenchPin(
  ref: Ref,
  lookup: Lookup,
  getLocalCatalog: () => Promise<LocalProductHunt>,
  signal: AbortSignal,
): Promise<PinnedItem> {
  const record = comparisonRecord(ref, await resolve(ref, lookup, getLocalCatalog, signal));
  const {
    capture,
    provenance: [source],
  } = record;
  const pin = validatePin({
    group: ref.collection,
    id: JSON.stringify([ref.id, capture?.revision ?? ""]),
    recordId: ref.id,
    title: record.title,
    href: record.href,
    fields: Object.entries({ ...record.fields, ...record.nutrition }).map(([field, value]) => ({
      label: field
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replaceAll("_", " ")
        .toLowerCase(),
      value: Array.isArray(value) ? value.join(", ") : value,
    })),
    provenance: {
      source: capture?.source ?? source.label,
      sourceUrl: capture?.sourceUrl ?? source.url,
      via: capture?.via ?? "TechData MCP",
      viaUrl: capture?.viaUrl ?? source.url,
      collectedAt: capture?.collectedAt ?? null,
      fetchedAt: capture?.fetchedAt ?? record.responseGeneratedAt,
      revision: capture?.revision,
      note: capture?.note,
    },
  });
  if (!pin) throw new UnavailableRecord("invalid_source_response");
  return pin;
}

export async function compareWorkbenchRecords(
  args: unknown,
  lookup: Lookup,
  getLocalCatalog: () => Promise<LocalProductHunt>,
  signal: AbortSignal,
): Promise<CallToolResult> {
  const parsed = workbenchComparisonInput.safeParse(args);
  if (!parsed.success) {
    return {
      isError: true,
      content: [{ type: "text", text: "Supply two to eight exact record IDs with supported collection paths." }],
    };
  }
  const records = parsed.data.records;
  if (!hasDistinctRecords(records)) {
    return { isError: true, content: [{ type: "text", text: "Select distinct records for the comparison." }] };
  }
  const data = await compareResolvedRecords(records, (ref) => resolve(ref, lookup, getLocalCatalog, signal), signal);
  return { structuredContent: data, content: [{ type: "text", text: JSON.stringify(data) }] };
}
