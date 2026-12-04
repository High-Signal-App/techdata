import { z } from "zod";
import { speakerLabel } from "../adapters/podcasts/attribution.ts";

export const definitions = {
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
export const workbenchComparisonInput = z.strictObject({ records: z.array(workbenchRecordRef).min(2).max(8) });
export type Ref = z.infer<typeof workbenchRecordRef>;

type JsonObject = Record<string, unknown>;
type SourceLink = { label: string; url: string };
type Fact = string | number | boolean | string[];
export type Resolved = {
  item: JsonObject;
  provenance: SourceLink[];
  sourceEvidence?: JsonObject;
  date?: string;
  freshness?: string;
};
export class UnavailableRecord extends Error {
  readonly code: "not_found" | "unavailable" | "invalid_source_response";

  constructor(code: UnavailableRecord["code"]) {
    super(code);
    this.code = code;
  }
}

export function object(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : undefined;
}

function shortText(value: unknown, max = 512): string | undefined {
  return typeof value === "string" && value.trim() && value.length <= max ? value : undefined;
}

export function sourceDate(value: unknown): string | undefined {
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

function safeSourceUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function sourceLinks(value: unknown): SourceLink[] {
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

export function comparisonRecord(ref: Ref, result: Resolved) {
  const definition = definitions[ref.collection];
  const row = "nested" in definition ? object(result.item[definition.nested]) : result.item;
  const title = shortText(row?.[definition.title], 16_000);
  if (!row || !title || !recordMatches(ref, row)) throw new UnavailableRecord("invalid_source_response");
  const fields = facts(row, definition.fields);
  if (ref.collection === "/ph/") {
    if (!safeSourceUrl(fields.website_url)) delete fields.website_url;
    if (!safeSourceUrl(fields.producthunt_url)) delete fields.producthunt_url;
  }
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

export function hasDistinctRecords(records: readonly Ref[]): boolean {
  return new Set(records.map(({ collection, id }) => JSON.stringify([collection, id]))).size === records.length;
}

export async function compareResolvedRecords(
  records: readonly Ref[],
  lookup: (ref: Ref) => Promise<Resolved>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const results = await Promise.allSettled(records.map(async (ref) => comparisonRecord(ref, await lookup(ref))));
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
  return {
    groups: Array.from(groups, ([collection, records]) => ({ collection, records })),
    unavailable,
    comparable: records.length - unavailable.length >= 2,
  };
}
