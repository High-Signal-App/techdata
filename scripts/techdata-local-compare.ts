import { type CallToolResult, CallToolResultSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { speakerLabel } from "../src/adapters/podcasts/attribution.ts";
import { type PinnedItem, safeSourceUrl, validatePin } from "../src/lib/compare.ts";
import type { LocalProductHunt } from "./techdata-local-product-hunt.ts";

const definitions = {
  "/nomad/": {
    tool: "get_nomad_place",
    id: "slug",
    link: "place",
    title: "name",
    fields: [
      "country",
      "region",
      "cost_for_nomad_usd_per_month",
      "rent_1br_center_usd_per_month",
      "internet_mbps",
      "overall_score",
      "safety_score_0_to_5",
      "has_remote_work_visa",
    ],
  },
  "/ph/": {
    tool: null,
    id: "slug",
    link: "product",
    title: "name",
    fields: ["tagline", "categories", "website_url", "producthunt_url"],
  },
  "/food/products/": {
    tool: "get_food_product",
    id: "id",
    link: "product",
    title: "name",
    fields: [
      "brand",
      "flavour",
      "category",
      "netQuantityGrams",
      "servingSizeGrams",
      "nutritionStatus",
      "nutritionEvidenceAuthority",
    ],
  },
  "/food/recipes/": {
    tool: "get_vegetarian_recipe",
    id: "id",
    link: "recipe",
    title: "title",
    fields: ["publisher", "format", "dietary", "proteinSources", "indiaFit"],
  },
  "/papers/": {
    tool: "get_public_paper",
    id: "id",
    link: "paper",
    title: "title",
    nested: "paper",
    fields: ["authors", "primary_category", "submitted_date", "year", "citation_count", "cites_per_year"],
  },
  "/papers/paths/": {
    tool: "get_paper_reading_path",
    id: "id",
    link: "record",
    title: "title",
    fields: ["difficulty", "status", "estimate", "tracks", "outcome"],
  },
  "/papers/cited/": {
    tool: "get_top_cited_work",
    id: "id",
    link: "record",
    title: "title",
    fields: ["publication_year", "primary_topic", "global_citations", "in_corpus_citations", "doi", "arxiv_id"],
  },
  "/papers/authors/": {
    tool: "get_top_research_author",
    id: "id",
    link: "record",
    title: "author",
    fields: ["n_papers", "sum_citations", "sum_pr", "top_arxiv_ids"],
  },
  "/podcasts/": {
    tool: "get_podcast_episode",
    id: "id",
    link: "episode",
    title: "title",
    nested: "source",
    fields: ["showName", "publishedAt", "durationS", "claimCount", "peopleCount", "transcriptKind"],
  },
  "/podcasts/claims/": {
    tool: "get_podcast_claim",
    id: "id",
    link: "claim",
    title: "assertion",
    nested: "claim",
    fields: ["claimType", "showName", "episodeTitle", "saidOn", "timestampS", "attributionStatus", "reviewStatus"],
  },
  "/podcasts/people/": {
    tool: "get_podcast_person",
    id: "slug",
    link: "person",
    title: "name",
    nested: "person",
    fields: ["title", "org", "status", "claimCount", "sourceCount"],
  },
} as const;

const paths = Object.keys(definitions) as (keyof typeof definitions)[];
export const workbenchRecordRef = z.strictObject({
  collection: z.enum(paths).describe("TechData collection path, as in a Workbench search result."),
  id: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .describe(
      "Exact record ID from discovery. Use DOI, arXiv ID, or exact title for cited works; exact name for authors.",
    ),
});
const input = z.strictObject({ records: z.array(workbenchRecordRef).min(2).max(8) });
type Ref = z.infer<typeof workbenchRecordRef>;

export const workbenchCompareTool: Tool = {
  name: "compare_techdata_records",
  description:
    "Compare two to eight exact public TechData records, grouped by collection. Returns collection-specific facts, source links and dates. Search first if you need record IDs. A missing record is reported individually. Product Hunt uses the pinned local full snapshot.",
  inputSchema: z.toJSONSchema(input, { io: "input" }) as Tool["inputSchema"],
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
};

type JsonObject = Record<string, unknown>;
type SourceLink = { label: string; url: string };
type Fact = string | number | boolean | string[];
type Resolved = {
  item: JsonObject;
  provenance: SourceLink[];
  sourceEvidence?: JsonObject;
  date?: string;
  freshness?: string;
};
type Lookup = (name: string, args: Record<string, string | boolean>, signal: AbortSignal) => Promise<unknown>;

class UnavailableRecord extends Error {
  readonly code: "not_found" | "unavailable" | "invalid_source_response";

  constructor(code: UnavailableRecord["code"]) {
    super(code);
    this.code = code;
  }
}

function object(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : undefined;
}

function shortText(value: unknown, max = 512): string | undefined {
  return typeof value === "string" && value.trim() && value.length <= max ? value : undefined;
}

function sourceDate(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 80 && Number.isFinite(Date.parse(value)) ? value : undefined;
}

function facts(row: JsonObject, keys: readonly string[]): Record<string, Fact> {
  const selected: Record<string, Fact> = {};
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) selected[key] = value;
    else if (shortText(value)) selected[key] = value as string;
    else if (Array.isArray(value)) {
      const labels = value.filter((entry): entry is string => !!shortText(entry));
      if (labels.length > 0) selected[key] = labels.slice(0, 8);
    }
  }
  return selected;
}

function sourceLinks(value: unknown): SourceLink[] {
  return Array.isArray(value)
    ? value
        .flatMap((data): SourceLink[] => {
          const item = object(data);
          const label = shortText(item?.label, 120);
          return label && safeSourceUrl(item?.url) ? [{ label, url: item.url }] : [];
        })
        .slice(0, 8)
    : [];
}

function dates(value: unknown) {
  const source = object(value);
  if (!source) return undefined;
  return {
    source: shortText(source.source),
    sourceUrl: safeSourceUrl(source.sourceUrl) ? source.sourceUrl : undefined,
    via: shortText(source.via),
    viaUrl: publicSourceRoute(source.viaUrl),
    collectedAt: sourceDate(source.collectedAt) ?? null,
    fetchedAt: sourceDate(source.fetchedAt),
    revision: shortText(source.revision),
    note: shortText(source.note, 800),
  };
}

function publicSourceRoute(url: unknown): string | undefined {
  if (safeSourceUrl(url)) return url;
  if (typeof url !== "string" || !url.startsWith("/api/files/") || !/^\/[A-Za-z0-9/._-]+$/.test(url)) return undefined;
  const parsed = new URL(url, "https://data.highsignal.app");
  return parsed.pathname.startsWith("/api/files/") ? parsed.href : undefined;
}

function foodEvidence(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  return value
    .flatMap((entry) => {
      const row = object(entry);
      const field = shortText(row?.field, 120);
      const observedAt = sourceDate(row?.observedAt);
      return row?.selected === true && field?.startsWith("nutrition.") && observedAt
        ? [
            {
              field,
              observedAt,
              source: shortText(row.source),
              confidence: shortText(row.confidence, 120),
              url: safeSourceUrl(row.evidenceUrl) ? row.evidenceUrl : undefined,
            },
          ]
        : [];
    })
    .slice(0, 16);
}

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

function recordMatches(ref: Ref, row: JsonObject): boolean {
  switch (ref.collection) {
    case "/papers/authors/":
      return row.author === ref.id;
    case "/papers/cited/":
      return (row.doi ?? row.arxiv_id ?? row.title) === ref.id;
    case "/papers/":
      return row.id === ref.id || (typeof row.arxiv_id === "string" && ref.id === String(row.arxiv_id));
    default:
      return row[definitions[ref.collection].id] === ref.id;
  }
}

function nutritionFacts(collection: Ref["collection"], row: JsonObject) {
  const nutrition = object(row.nutrition);
  if (!nutrition) return undefined;
  if (collection === "/food/products/" && shortText(nutrition.basis, 80)) {
    return facts(nutrition, [
      "basis",
      "calories",
      "proteinGrams",
      "carbohydrateGrams",
      "sugarGrams",
      "fatGrams",
      "sodiumMg",
      "observedAt",
      "labelVerifiedAt",
    ]);
  }
  if (collection === "/food/recipes/" && shortText(nutrition.servingBasis, 250)) {
    return facts(nutrition, ["servingBasis", "protein", "calories", "sourceNote"]);
  }
  return undefined;
}

function comparisonRecord(ref: Ref, result: Resolved) {
  const definition = definitions[ref.collection];
  const row = "nested" in definition ? object(result.item[definition.nested]) : result.item;
  const title = shortText(row?.[definition.title], 16_000);
  if (!row || !title || !recordMatches(ref, row)) throw new UnavailableRecord("invalid_source_response");
  const fields = facts(row, definition.fields);
  if (ref.collection === "/podcasts/claims/") {
    fields.speaker = speakerLabel({
      attributionStatus: shortText(row.attributionStatus) ?? "",
      personName: shortText(row.personName) ?? null,
    });
  }
  return {
    id: ref.id,
    title,
    href: `${ref.collection}?${new URLSearchParams({ [definition.link]: ref.id })}`,
    fields,
    nutrition: nutritionFacts(ref.collection, row),
    fieldEvidence: ref.collection === "/food/products/" ? foodEvidence(row.provenance) : undefined,
    provenance: result.provenance,
    capture: dates(result.sourceEvidence?.provenance),
    responseGeneratedAt: result.date,
    publishedFreshness: result.freshness,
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
  const parsed = input.safeParse(args);
  if (!parsed.success) {
    return {
      isError: true,
      content: [{ type: "text", text: "Supply two to eight exact record IDs with supported collection paths." }],
    };
  }
  const records = parsed.data.records;
  if (new Set(records.map(({ collection, id }) => JSON.stringify([collection, id]))).size !== records.length) {
    return { isError: true, content: [{ type: "text", text: "Select distinct records for the comparison." }] };
  }
  signal.throwIfAborted();
  const results = await Promise.allSettled(
    records.map(async (ref) => comparisonRecord(ref, await resolve(ref, lookup, getLocalCatalog, signal))),
  );
  signal.throwIfAborted();
  const groups = new Map<Ref["collection"], ReturnType<typeof comparisonRecord>[]>();
  const unavailable: Array<Ref & { reason: string }> = [];
  for (const [i, ref] of records.entries()) {
    const response = results[i];
    if (response.status === "rejected") {
      const reason = response.reason instanceof UnavailableRecord ? response.reason.code : "unavailable";
      unavailable.push({ ...ref, reason });
      continue;
    }
    const group = groups.get(ref.collection) ?? [];
    group.push(response.value);
    groups.set(ref.collection, group);
  }
  const data = {
    groups: Array.from(groups, ([collection, records]) => ({ collection, records })),
    unavailable,
    comparable: records.length - unavailable.length >= 2,
  };
  return { structuredContent: data, content: [{ type: "text", text: JSON.stringify(data) }] };
}
