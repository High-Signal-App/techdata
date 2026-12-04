// Public reader from Significant-Hobbies/food@0305f118, worker/catalog.ts. See ../../SOURCE-LICENSE.
import type { CatalogProduct, CatalogResponse, NutritionEvidenceStatus, ProductDetailResponse } from "../shared/api";
import { defaultSortOrder, isCatalogSort, type SortOrder } from "../shared/catalog-sort";
import { normalizeText } from "../shared/gtin";
import { calculateMetrics } from "../shared/metrics";
import { hasNutritionErrors, validateNutrition } from "../shared/nutrition";
import {
  type EvidenceStatus,
  type NormalizedIngredient,
  PRODUCT_CATEGORIES,
  type ProductCategory,
} from "../shared/types";

interface ProductRow {
  id: string;
  gtin: string | null;
  image_url: string | null;
  nutrition_image_url: string | null;
  brand: string;
  name: string;
  flavour: string | null;
  category: ProductCategory;
  net_quantity_grams: number | null;
  serving_size_grams: number | null;
  marketed_protein: number | null;
  marketed_reasons_json: string;
  nutritionally_protein_dense: number | null;
  nutrition_reasons_json: string;
  completeness: number;
  completeness_missing_json: string;
  nutrition_status: NutritionEvidenceStatus | null;
  nutrition_evidence_authority: CatalogProduct["nutritionEvidenceAuthority"];
  nutrition_evidence_url: string | null;
  nutrition_evidence_kind: "label" | "source" | null;
  ingredient_status: EvidenceStatus | null;
  ingredient_evidence_url: string | null;
  ingredient_evidence_kind: "label" | "source" | null;
  ingredient_terminal_outcome: "not_declared" | "not_applicable" | null;
  calories: number | null;
  protein_grams: number | null;
  carbohydrate_grams: number | null;
  sugar_grams: number | null;
  fat_grams: number | null;
  saturated_fat_grams: number | null;
  fibre_grams: number | null;
  sodium_mg: number | null;
  nutrition_basis: "per_100g" | "per_100ml" | "per_serving" | "unknown" | null;
  nutrition_observed_at: string | null;
  label_verified_at: string | null;
}

interface CountRow {
  total: number;
}

function booleanValue(value: number | null): boolean | null {
  return value === null ? null : value === 1;
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function mapProduct(row: ProductRow): CatalogProduct {
  const nutritionPer100g = {
    calories: row.calories,
    proteinGrams: row.protein_grams,
    carbohydrateGrams: row.carbohydrate_grams,
    sugarGrams: row.sugar_grams,
    fatGrams: row.fat_grams,
    saturatedFatGrams: row.saturated_fat_grams,
    fibreGrams: row.fibre_grams,
    sodiumMg: row.sodium_mg,
  };
  const nutrition = {
    ...nutritionPer100g,
    observedAt: row.nutrition_observed_at,
    labelVerifiedAt: row.label_verified_at,
    basis: row.nutrition_basis ?? "unknown",
  };
  const calculatedMetrics = calculateMetrics({
    nutrition,
    nutritionBasis: nutrition.basis,
    netQuantityGrams: row.net_quantity_grams,
    servingSizeGrams: row.serving_size_grams,
    sellingPrice: null,
  });
  const nutritionPassesValidation = !hasNutritionErrors(
    validateNutrition(nutritionPer100g, row.nutrition_basis ?? "unknown"),
  );
  const metrics =
    (row.nutrition_status === "verified" ||
      row.nutrition_status === "machine_verified" ||
      row.nutrition_status === "unverified") &&
    nutritionPassesValidation
      ? {
          proteinPer100Calories: calculatedMetrics.proteinPer100Calories,
          proteinCaloriePercentage: calculatedMetrics.proteinCaloriePercentage,
          caloriesFor25gProtein: calculatedMetrics.caloriesFor25gProtein,
          sugarPer25gProtein: calculatedMetrics.sugarPer25gProtein,
          saturatedFatPer25gProtein: calculatedMetrics.saturatedFatPer25gProtein,
          fibrePer100Calories: calculatedMetrics.fibrePer100Calories,
        }
      : {
          proteinPer100Calories: {
            value: null,
            reason: nutritionPassesValidation
              ? `nutrition_${row.nutrition_status ?? "missing"}`
              : "nutrition_validation_error",
          },
          proteinCaloriePercentage: {
            value: null,
            reason: nutritionPassesValidation
              ? `nutrition_${row.nutrition_status ?? "missing"}`
              : "nutrition_validation_error",
          },
          caloriesFor25gProtein: {
            value: null,
            reason: nutritionPassesValidation
              ? `nutrition_${row.nutrition_status ?? "missing"}`
              : "nutrition_validation_error",
          },
          sugarPer25gProtein: {
            value: null,
            reason: nutritionPassesValidation
              ? `nutrition_${row.nutrition_status ?? "missing"}`
              : "nutrition_validation_error",
          },
          saturatedFatPer25gProtein: {
            value: null,
            reason: nutritionPassesValidation
              ? `nutrition_${row.nutrition_status ?? "missing"}`
              : "nutrition_validation_error",
          },
          fibrePer100Calories: {
            value: null,
            reason: nutritionPassesValidation
              ? `nutrition_${row.nutrition_status ?? "missing"}`
              : "nutrition_validation_error",
          },
        };
  return {
    id: row.id,
    gtin: row.gtin,
    imageUrl: row.image_url,
    nutritionImageUrl: row.nutrition_image_url,
    brand: row.brand,
    name: row.name,
    flavour: row.flavour,
    category: row.category,
    netQuantityGrams: row.net_quantity_grams,
    servingSizeGrams: row.serving_size_grams,
    marketedProtein: booleanValue(row.marketed_protein),
    marketedReasons: parseJson(row.marketed_reasons_json, []),
    nutritionallyProteinDense: booleanValue(row.nutritionally_protein_dense),
    nutritionReasons: parseJson(row.nutrition_reasons_json, []),
    nutritionStatus: row.nutrition_status ?? "missing",
    nutritionEvidenceAuthority: row.nutrition_evidence_authority,
    nutritionEvidenceUrl: row.nutrition_evidence_url,
    nutritionEvidenceKind: row.nutrition_evidence_kind,
    ingredientStatus: row.ingredient_status ?? "missing",
    ingredientEvidenceUrl: row.ingredient_evidence_url,
    ingredientEvidenceKind: row.ingredient_evidence_kind,
    ingredientTerminalOutcome: row.ingredient_terminal_outcome,
    completeness: row.completeness,
    nutrition,
    metrics,
  };
}

export interface SearchInput {
  q: string;
  category: string;
  trust: string;
  marketed: string;
  dense: string;
  verification: string;
  ingredientVerification: string;
  scope: string;
  minCompleteness: number;
  sort: string;
  order?: SortOrder;
  page: number;
  pageSize: number;
}

export function validateSearch(input: URLSearchParams): { value?: SearchInput; error?: string } {
  const number = (name: string, fallback: number): number => {
    const value = Number(input.get(name) ?? fallback);
    return Number.isFinite(value) ? value : Number.NaN;
  };
  const value: SearchInput = {
    q: input.get("q")?.trim() ?? "",
    category: input.get("category") ?? "all",
    trust: input.get("trust") ?? "all",
    marketed: input.get("marketed") ?? "all",
    dense: input.get("dense") ?? "all",
    verification: input.get("verification") ?? "all",
    ingredientVerification: input.get("ingredientVerification") ?? "all",
    scope: input.get("scope") ?? "all",
    minCompleteness: number("minCompleteness", 0),
    sort: input.get("sort") ?? "protein_density",
    order: (input.get("order") ?? defaultSortOrder(input.get("sort") ?? "protein_density")) as SortOrder,
    page: number("page", 1),
    pageSize: number("pageSize", 25),
  };
  if (value.category !== "all" && !PRODUCT_CATEGORIES.includes(value.category as ProductCategory))
    return { error: "Invalid category" };
  const searchTerms = normalizeText(value.q).split(" ").filter(Boolean);
  if (value.q.length > 200 || searchTerms.length > 12) return { error: "Search query is too long" };
  if (!["all", "true", "false"].includes(value.marketed)) return { error: "Invalid marketed filter" };
  if (!["all", "strict"].includes(value.trust)) return { error: "Invalid trust filter" };
  if (!["all", "true", "false", "unknown"].includes(value.dense)) return { error: "Invalid dense filter" };
  if (!["all", "missing", "unverified", "machine_verified", "verified", "conflict"].includes(value.verification))
    return { error: "Invalid verification filter" };
  if (!["all", "missing", "unverified", "verified", "conflict"].includes(value.ingredientVerification)) {
    return { error: "Invalid ingredient verification filter" };
  }
  if (!["all", "protein", "protein_branded"].includes(value.scope)) return { error: "Invalid scope" };
  if (!isCatalogSort(value.sort)) return { error: "Invalid sort" };
  if (!["asc", "desc"].includes(value.order ?? "")) return { error: "Invalid sort order" };
  if (!Number.isInteger(value.page) || value.page < 1) return { error: "Page must be a positive integer" };
  if (!Number.isInteger(value.pageSize) || value.pageSize < 1 || value.pageSize > 100)
    return { error: "Page size must be between 1 and 100" };
  if (!Number.isInteger(value.minCompleteness) || value.minCompleteness < 0 || value.minCompleteness > 100)
    return { error: "Minimum completeness must be between 0 and 100" };
  return { value };
}

const NUTRITION_STATUS_SQL = `CASE
      WHEN verified_nutrition.product_id IS NOT NULL THEN 'verified'
      WHEN machine_nutrition.product_id IS NOT NULL THEN 'machine_verified'
      WHEN n.product_id IS NULL AND EXISTS (
        SELECT 1 FROM review_items nutrition_error
        WHERE nutrition_error.product_id = p.id AND nutrition_error.status = 'open'
          AND nutrition_error.type = 'nutrition_validation'
          AND CASE WHEN json_valid(nutrition_error.evidence_json)
            THEN json_extract(nutrition_error.evidence_json, '$.severity') END = 'error'
          AND CASE WHEN json_valid(nutrition_error.evidence_json)
            THEN json_extract(nutrition_error.evidence_json, '$.code') END NOT GLOB 'robotoff_*'
      ) THEN 'conflict'
      WHEN n.status = 'verified' THEN 'unverified'
      ELSE n.status
    END`;

// Several agreeing label assets can be current. Choose one complete projection
// deterministically so they cannot duplicate products or consume page slots.
const CURRENT_CATALOG_MACHINE_NUTRITION = `(SELECT * FROM (
  SELECT candidate.*, ROW_NUMBER() OVER (
    PARTITION BY product_id ORDER BY verified_at DESC, id DESC
  ) AS catalog_rank FROM current_machine_verified_nutrition_facts candidate
) WHERE catalog_rank = 1)`;

const NUTRITION_BASIS_SQL = "COALESCE(verified_nutrition.basis, machine_nutrition.basis, n.basis)";

// Optional fields may fall back only to facts with the displayed basis.
// A per-serving or per-ml amount must never inherit another source's per-g label.
function nutritionAmountSql(column: string, excludeConflicts = false): string {
  return `COALESCE(verified_nutrition.${column},
    CASE WHEN machine_nutrition.basis = ${NUTRITION_BASIS_SQL} THEN machine_nutrition.${column} END,
    CASE WHEN n.basis = ${NUTRITION_BASIS_SQL}${excludeConflicts ? " AND n.status IN ('unverified', 'verified')" : ""} THEN n.${column} END)`;
}

const SELECT_PRODUCT = `
  SELECT p.id, p.gtin, p.image_url, p.nutrition_image_url, p.brand, p.name, p.flavour, p.category,
    p.net_quantity_grams, p.serving_size_grams, p.marketed_protein,
    p.marketed_reasons_json, p.nutritionally_protein_dense,
    p.nutrition_reasons_json, p.completeness, p.completeness_missing_json,
    ${NUTRITION_STATUS_SQL} AS nutrition_status,
    CASE
      WHEN verified_nutrition.product_id IS NOT NULL AND verified_nutrition.evidence_kind = 'source' THEN 'authoritative_source'
      WHEN verified_nutrition.product_id IS NOT NULL THEN 'human_reviewed_label'
      WHEN machine_nutrition.product_id IS NOT NULL THEN 'machine_verified_label'
      WHEN n.status IS NOT NULL AND n.status <> 'missing' AND nutrition_source.kind = 'brand' THEN 'first_party_structured_source'
      WHEN n.status IS NOT NULL AND n.status <> 'missing' THEN 'community'
      ELSE NULL
    END AS nutrition_evidence_authority,
    CASE
      WHEN i.status = 'verified' AND verified_ingredients.product_id IS NULL THEN 'unverified'
      ELSE i.status
    END AS ingredient_status,
    COALESCE(verified_nutrition.evidence_url, machine_nutrition.evidence_url) AS nutrition_evidence_url,
    COALESCE(verified_nutrition.evidence_kind, machine_nutrition.evidence_kind) AS nutrition_evidence_kind,
    COALESCE(verified_ingredients.evidence_url, ingredient_terminal.evidence_url) AS ingredient_evidence_url,
    COALESCE(verified_ingredients.evidence_kind, ingredient_terminal_decision.evidence_kind) AS ingredient_evidence_kind,
    ingredient_terminal.outcome AS ingredient_terminal_outcome,
    ${nutritionAmountSql("calories")} AS calories,
    ${nutritionAmountSql("protein_grams")} AS protein_grams,
    ${nutritionAmountSql("carbohydrate_grams")} AS carbohydrate_grams,
    ${nutritionAmountSql("sugar_grams")} AS sugar_grams,
    ${nutritionAmountSql("fat_grams")} AS fat_grams,
    ${nutritionAmountSql("saturated_fat_grams")} AS saturated_fat_grams,
    ${nutritionAmountSql("fibre_grams")} AS fibre_grams,
    ${nutritionAmountSql("sodium_mg")} AS sodium_mg,
    COALESCE(verified_nutrition.basis, machine_nutrition.basis, n.basis) AS nutrition_basis,
    COALESCE(verified_nutrition.observed_at, machine_nutrition.verified_at, n.observed_at) AS nutrition_observed_at,
    COALESCE(verified_nutrition.label_verified_at, machine_nutrition.verified_at, n.label_verified_at) AS label_verified_at
  FROM products p
  LEFT JOIN nutrition_facts n ON n.product_id = p.id
  LEFT JOIN source_records nutrition_record ON nutrition_record.id = n.source_record_id
  LEFT JOIN sources nutrition_source ON nutrition_source.id = nutrition_record.source_id
  LEFT JOIN ingredient_statements i ON i.product_id = p.id
  LEFT JOIN current_verified_nutrition_facts verified_nutrition
    ON verified_nutrition.product_id = p.id
  LEFT JOIN ${CURRENT_CATALOG_MACHINE_NUTRITION} machine_nutrition
    ON machine_nutrition.product_id = p.id
  LEFT JOIN current_verified_ingredient_statements verified_ingredients
    ON verified_ingredients.product_id = p.id
  LEFT JOIN terminal_evidence_projection_candidates ingredient_terminal_decision
    ON ingredient_terminal_decision.product_id = p.id
    AND ingredient_terminal_decision.field_family = 'ingredients'
    AND ingredient_terminal_decision.projection_rank = 1
  LEFT JOIN evidence_outcomes ingredient_terminal
    ON ingredient_terminal.product_id = ingredient_terminal_decision.product_id
    AND ingredient_terminal.field_family = ingredient_terminal_decision.field_family
    AND ingredient_terminal.outcome = ingredient_terminal_decision.outcome
    AND ingredient_terminal.source_record_id = ingredient_terminal_decision.source_record_id
    AND ingredient_terminal.evidence_url = ingredient_terminal_decision.evidence_url
    AND ingredient_terminal.observed_at = ingredient_terminal_decision.source_observed_at
    AND ingredient_terminal.verified_at = ingredient_terminal_decision.decided_at
    AND ingredient_terminal.decided_by = 'terminal_evidence_projection'
    AND ingredient_terminal.notes = 'terminal_evidence_decision:' || ingredient_terminal_decision.id
  `;

function filtersFor(input: SearchInput): { sql: string; bindings: Array<string | number>; filtered: boolean } {
  const clauses: string[] = ["p.is_active = 1"];
  const bindings: Array<string | number> = [];
  if (input.q) {
    for (const term of normalizeText(input.q).split(" ").filter(Boolean)) {
      clauses.push(
        "(p.name_normalized LIKE ? OR p.brand_normalized LIKE ? OR COALESCE(p.flavour_normalized, '') LIKE ? OR p.gtin LIKE ? OR p.category LIKE ? OR COALESCE(p.category_raw, '') LIKE ? OR p.marketed_reasons_json LIKE ?)",
      );
      const like = `%${term}%`;
      bindings.push(like, like, like, like, like, like, like);
    }
  }
  if (input.category !== "all") {
    clauses.push("p.category = ?");
    bindings.push(input.category);
  }
  if (input.trust === "strict") clauses.push("p.id IN (SELECT id FROM strict_trusted_products)");
  if (input.marketed !== "all") {
    clauses.push("p.marketed_protein = ?");
    bindings.push(input.marketed === "true" ? 1 : 0);
  }
  if (input.dense !== "all") {
    clauses.push(
      input.dense === "unknown" ? "p.nutritionally_protein_dense IS NULL" : "p.nutritionally_protein_dense = ?",
    );
    if (input.dense !== "unknown") bindings.push(input.dense === "true" ? 1 : 0);
  }
  if (input.verification !== "all") {
    clauses.push(`COALESCE(${NUTRITION_STATUS_SQL}, 'missing') = ?`);
    bindings.push(input.verification);
  }
  if (input.ingredientVerification !== "all") {
    clauses.push(`COALESCE(CASE
      WHEN i.status = 'verified' AND verified_ingredients.product_id IS NULL THEN 'unverified'
      ELSE i.status
    END, 'missing') = ?`);
    bindings.push(input.ingredientVerification);
  }
  if (input.scope === "protein") clauses.push("(p.marketed_protein = 1 OR p.nutritionally_protein_dense = 1)");
  if (input.scope === "protein_branded") {
    clauses.push(
      "(p.marketed_protein = 1 OR p.brand_normalized LIKE '%protein%' OR p.brand_normalized LIKE '%whey%' OR p.brand_normalized LIKE '%casein%')",
    );
  }
  clauses.push("p.completeness >= ?");
  bindings.push(input.minCompleteness);
  // The two always-present clauses (is_active, completeness floor) plus a
  // vacuous floor mean the request is the unfiltered browse path — its total
  // is served from the trigger-maintained catalog_counters row instead of a
  // 19k-row COUNT.
  const filtered = clauses.length > 2 || input.minCompleteness > 0;
  return { sql: clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "", bindings, filtered };
}

// The full SELECT_PRODUCT join set probes ~7 relations for every one of the
// ~19k products — at ~100k D1 rows read per query that dominated the bill.
// Page selection therefore runs on products alone (plus only the joins the
// active filter or sort actually reads); the wide join then executes against
// at most `pageSize` ids. COUNT likewise joins nothing it does not filter on.
const NUTRITION_JOINS = `
  LEFT JOIN nutrition_facts n ON n.product_id = p.id
  LEFT JOIN current_verified_nutrition_facts verified_nutrition
    ON verified_nutrition.product_id = p.id
  LEFT JOIN ${CURRENT_CATALOG_MACHINE_NUTRITION} machine_nutrition
    ON machine_nutrition.product_id = p.id`;
const INGREDIENT_JOINS = `
  LEFT JOIN ingredient_statements i ON i.product_id = p.id
  LEFT JOIN current_verified_ingredient_statements verified_ingredients
    ON verified_ingredients.product_id = p.id`;

function filterJoins(input: SearchInput, sortingNutrition = false): string {
  return (
    (input.verification !== "all" || sortingNutrition ? NUTRITION_JOINS : "") +
    (input.ingredientVerification !== "all" ? INGREDIENT_JOINS : "")
  );
}

export function catalogPageQuery(input: SearchInput) {
  const filters = filtersFor(input);
  const macroColumns: Record<string, string> = {
    protein: "protein_grams",
    carbs: "carbohydrate_grams",
    fat: "fat_grams",
    fibre: "fibre_grams",
    calories: "calories",
  };
  const column = Object.hasOwn(macroColumns, input.sort) ? macroColumns[input.sort] : undefined;
  // Use the same field precedence as displayed facts, excluding conflicting raw
  // candidates. Amounts retain their declared mass/volume basis; no conversion.
  const key = column
    ? `CASE WHEN ${NUTRITION_BASIS_SQL} IN ('per_100g', 'per_100ml')
    THEN ${nutritionAmountSql(column, true)} END`
    : input.sort === "protein_density"
      ? "p.sort_protein_density"
      : input.sort === "completeness"
        ? "p.completeness"
        : "p.name_normalized";
  const direction = (input.order ?? defaultSortOrder(input.sort)) === "asc" ? "ASC" : "DESC";
  // Keep the default browse orders aligned with their covering indexes. The
  // final id makes page ties stable without introducing a full-catalog sort.
  const order = column
    ? `${key} ${direction} NULLS LAST, p.name_normalized ASC, p.id ASC`
    : input.sort === "protein_density"
      ? `${key} ${direction}${direction === "ASC" ? " NULLS LAST" : ""}, p.name_normalized ASC, p.completeness ASC, p.id ASC`
      : input.sort === "completeness"
        ? `${key} ${direction}, p.name_normalized ASC, p.id ASC`
        : `${key} ${direction}, p.brand_normalized ASC, p.completeness ASC, p.id ASC`;
  const pageJoins = filterJoins(input, Boolean(column));
  const offset = (input.page - 1) * input.pageSize;
  const pageIds = `SELECT p.id FROM products p${pageJoins}${filters.sql} ORDER BY ${order} LIMIT ? OFFSET ?`;
  return { sql: pageIds, order, bindings: [...filters.bindings, input.pageSize, offset], filters };
}

export async function searchProducts(db: D1Database, input: SearchInput): Promise<CatalogResponse> {
  const page = catalogPageQuery(input);
  const { filters } = page;
  const list = db
    .prepare(`${SELECT_PRODUCT} WHERE p.id IN (${page.sql}) ORDER BY ${page.order}`)
    .bind(...page.bindings);
  const count = filters.filtered
    ? db
        .prepare(`SELECT COUNT(*) AS total FROM products p${filterJoins(input)}${filters.sql}`)
        .bind(...filters.bindings)
    : db.prepare("SELECT value AS total FROM catalog_counters WHERE name = 'active_products'");
  const batch = await db.batch<ProductRow | CountRow>([list, count]);
  const listResult = batch[0];
  const countResult = batch[1];
  if (!listResult || !countResult) throw new Error("Catalog query batch returned an incomplete result");
  const rows = listResult.results as ProductRow[];
  const total = (countResult.results[0] as CountRow | undefined)?.total ?? 0;
  return {
    products: rows.map(mapProduct),
    pagination: { page: input.page, pageSize: input.pageSize, total, pages: Math.ceil(total / input.pageSize) },
    trustedDefault: input.trust === "strict",
    filters: { ...input },
  };
}

interface SourceRow {
  id: string;
  source_id: string;
  source_record_id: string;
  source_url: string | null;
  observed_at: string;
  resolution_rule: string | null;
}
interface IngredientRow {
  id: string;
  parent_id: string | null;
  position: number;
  raw_text: string;
  normalized_name: string | null;
  percentage: number | null;
}
interface AllergenRow {
  name: string;
  declaration: "contains" | "may_contain" | "source_tag";
}
interface AdditiveRow {
  identifier: string;
}
interface NutrientRow {
  nutrient_code: string;
  quantity: number;
  unit: string;
  basis: string;
  status: string;
  observed_at: string;
}
interface RatingRow {
  retailer: string;
  retailer_listing_id: string;
  stars: number;
  rating_count: number;
  review_count: number | null;
  observed_at: string;
}
interface ProvenanceRow {
  field_path: string;
  raw_value_json: string;
  normalized_value_json: string;
  source_id: string;
  confidence: string;
  authority: number;
  observed_at: string;
  evidence_url: string | null;
  selected: number;
}
interface IngredientStatementRow {
  raw_text: string | null;
}
interface OpenReviewRow {
  count: number;
}

function ingredientTree(rows: IngredientRow[], parentId: string | null = null): NormalizedIngredient[] {
  return rows
    .filter((row) => row.parent_id === parentId)
    .sort((a, b) => a.position - b.position)
    .map((row) => ({
      raw: row.raw_text,
      normalizedName: row.normalized_name,
      percentage: row.percentage,
      position: row.position,
      children: ingredientTree(rows, row.id),
    }));
}

export async function getProductDetail(db: D1Database, id: string): Promise<ProductDetailResponse | null> {
  const productStatement = db.prepare(`${SELECT_PRODUCT} WHERE p.id = ?`).bind(id);
  const statements = [
    productStatement,
    db
      .prepare(
        "SELECT id, source_id, source_record_id, source_url, observed_at, resolution_rule FROM source_records WHERE product_id = ? ORDER BY observed_at DESC",
      )
      .bind(id),
    db
      .prepare(
        "SELECT pi.id, pi.parent_id, pi.position, pi.raw_text, pi.normalized_name, pi.percentage FROM product_ingredients pi JOIN ingredient_statements s ON s.product_id = pi.product_id AND s.source_record_id = pi.source_record_id WHERE pi.product_id = ? ORDER BY pi.position",
      )
      .bind(id),
    db
      .prepare(
        "SELECT DISTINCT name, declaration FROM product_allergens WHERE product_id = ? ORDER BY declaration, name",
      )
      .bind(id),
    db.prepare("SELECT DISTINCT identifier FROM product_additives WHERE product_id = ? ORDER BY identifier").bind(id),
    db
      .prepare(`SELECT DISTINCT nutrient.nutrient_code, nutrient.quantity, nutrient.unit,
      nutrient.basis,
      CASE
        WHEN nutrient.status = 'verified' AND NOT EXISTS (
          SELECT 1
          FROM current_verified_nutrition_facts verified
          WHERE verified.product_id = nutrient.product_id
            AND verified.source_record_id = nutrient.source_record_id
        ) THEN 'unverified'
        ELSE nutrient.status
      END AS status,
      nutrient.observed_at
      FROM nutrient_values nutrient
      WHERE nutrient.product_id = ?
      ORDER BY nutrient.nutrient_code LIMIT 300`)
      .bind(id),
    db
      .prepare(
        "SELECT retailer, retailer_listing_id, stars, rating_count, review_count, observed_at FROM ratings WHERE product_id = ? ORDER BY observed_at DESC LIMIT 100",
      )
      .bind(id),
    db
      .prepare(
        "SELECT f.field_path, f.raw_value_json, f.normalized_value_json, s.source_id, f.confidence, f.authority, f.observed_at, f.evidence_url, f.selected FROM field_observations f JOIN source_records s ON s.id = f.source_record_id WHERE f.product_id = ? ORDER BY f.field_path, f.authority DESC",
      )
      .bind(id),
    db.prepare("SELECT raw_text FROM ingredient_statements WHERE product_id = ?").bind(id),
    db.prepare("SELECT COUNT(*) AS count FROM review_items WHERE product_id = ? AND status = 'open'").bind(id),
  ];
  const results = await db.batch(statements);
  const productRow = results[0]?.results[0] as ProductRow | undefined;
  if (!productRow) return null;
  const product = mapProduct(productRow);
  const ingredientRows = (results[2]?.results ?? []) as IngredientRow[];
  const statement = results[8]?.results[0] as IngredientStatementRow | undefined;
  const openReview = results[9]?.results[0] as OpenReviewRow | undefined;
  return {
    ...product,
    sourceRecords: ((results[1]?.results ?? []) as SourceRow[]).map((row) => ({
      id: row.id,
      source: row.source_id,
      sourceRecordId: row.source_record_id,
      sourceUrl: row.source_url,
      observedAt: row.observed_at,
      resolutionRule: row.resolution_rule,
    })),
    ingredientStatement: statement?.raw_text ?? null,
    ingredients: ingredientTree(ingredientRows),
    allergens: ((results[3]?.results ?? []) as AllergenRow[]).map((row) => ({
      name: row.name,
      declaration: row.declaration,
    })),
    additives: ((results[4]?.results ?? []) as AdditiveRow[]).map(({ identifier }) => identifier),
    nutrients: ((results[5]?.results ?? []) as NutrientRow[]).map((row) => ({
      code: row.nutrient_code,
      quantity: row.quantity,
      unit: row.unit,
      basis: row.basis,
      status: row.status,
      observedAt: row.observed_at,
    })),
    ratings: ((results[6]?.results ?? []) as RatingRow[]).map((row) => ({
      retailer: row.retailer,
      listingId: row.retailer_listing_id,
      stars: row.stars,
      ratingCount: row.rating_count,
      reviewCount: row.review_count,
      observedAt: row.observed_at,
    })),
    provenance: ((results[7]?.results ?? []) as ProvenanceRow[]).map((row) => ({
      field: row.field_path,
      raw: parseJson(row.raw_value_json, null),
      normalized: parseJson(row.normalized_value_json, null),
      source: row.source_id,
      confidence: row.confidence,
      authority: row.authority,
      observedAt: row.observed_at,
      evidenceUrl: row.evidence_url,
      selected: row.selected === 1,
    })),
    completenessMissing: parseJson(productRow.completeness_missing_json, []),
    openReviewCount: openReview?.count ?? 0,
  };
}
