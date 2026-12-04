// Public reader from Significant-Hobbies/food@0305f118, shared/api.ts. See ../../SOURCE-LICENSE.
import type {
  AllergenDeclaration,
  EvidenceStatus,
  NormalizedIngredient,
  ProductCategory,
  ProductMetrics,
} from "./types";

export type NutritionEvidenceStatus = EvidenceStatus | "machine_verified";

type ConsumerMetrics = Pick<
  ProductMetrics,
  | "proteinPer100Calories"
  | "proteinCaloriePercentage"
  | "caloriesFor25gProtein"
  | "sugarPer25gProtein"
  | "saturatedFatPer25gProtein"
  | "fibrePer100Calories"
>;

export interface CatalogProduct {
  id: string;
  gtin: string | null;
  imageUrl: string | null;
  nutritionImageUrl: string | null;
  brand: string;
  name: string;
  flavour: string | null;
  category: ProductCategory;
  netQuantityGrams: number | null;
  servingSizeGrams: number | null;
  marketedProtein: boolean | null;
  marketedReasons: string[];
  nutritionallyProteinDense: boolean | null;
  nutritionReasons: string[];
  nutritionStatus: NutritionEvidenceStatus;
  nutritionEvidenceAuthority:
    | "human_reviewed_label"
    | "authoritative_source"
    | "machine_verified_label"
    | "first_party_structured_source"
    | "community"
    | null;
  nutritionEvidenceUrl: string | null;
  nutritionEvidenceKind: "label" | "source" | null;
  ingredientStatus: EvidenceStatus;
  ingredientEvidenceUrl: string | null;
  ingredientEvidenceKind: "label" | "source" | null;
  ingredientTerminalOutcome: TerminalUnavailableOutcome | null;
  completeness: number;
  nutrition: {
    calories: number | null;
    proteinGrams: number | null;
    carbohydrateGrams: number | null;
    sugarGrams: number | null;
    fatGrams: number | null;
    saturatedFatGrams: number | null;
    fibreGrams: number | null;
    sodiumMg: number | null;
    basis: "per_100g" | "per_100ml" | "per_serving" | "unknown";
    observedAt: string | null;
    labelVerifiedAt: string | null;
  };
  metrics: ConsumerMetrics;
}

export interface CatalogResponse {
  products: CatalogProduct[];
  pagination: { page: number; pageSize: number; total: number; pages: number };
  trustedDefault: boolean;
  filters: Record<string, string | number | null>;
}

export interface ProductDetailResponse extends CatalogProduct {
  sourceRecords: Array<{
    id: string;
    source: string;
    sourceRecordId: string;
    sourceUrl: string | null;
    observedAt: string;
    resolutionRule: string | null;
  }>;
  ingredientStatement: string | null;
  ingredients: NormalizedIngredient[];
  allergens: AllergenDeclaration[];
  additives: string[];
  nutrients: Array<{ code: string; quantity: number; unit: string; basis: string; status: string; observedAt: string }>;
  ratings: Array<{
    retailer: string;
    listingId: string;
    stars: number;
    ratingCount: number;
    reviewCount: number | null;
    observedAt: string;
  }>;
  provenance: Array<{
    field: string;
    raw: unknown;
    normalized: unknown;
    source: string;
    confidence: string;
    authority: number;
    observedAt: string;
    evidenceUrl: string | null;
    selected: boolean;
  }>;
  completenessMissing: string[];
  openReviewCount: number;
}
export type TerminalUnavailableOutcome = "not_applicable" | "not_declared";
