// Public reader from Significant-Hobbies/food@0305f118, shared/types.ts. See ../../SOURCE-LICENSE.
export const PRODUCT_CATEGORIES = [
  "protein_powder",
  "protein_bar",
  "protein_snack",
  "soy_product",
  "dairy",
  "plant_dairy",
  "ready_to_drink",
  "breakfast",
  "spread",
  "other",
] as const;

export type ProductCategory = (typeof PRODUCT_CATEGORIES)[number];
export type EvidenceStatus = "missing" | "unverified" | "verified" | "conflict";

export interface NutritionPer100g {
  calories: number | null;
  proteinGrams: number | null;
  carbohydrateGrams: number | null;
  sugarGrams: number | null;
  fatGrams: number | null;
  saturatedFatGrams: number | null;
  fibreGrams: number | null;
  sodiumMg: number | null;
}

export interface NormalizedIngredient {
  raw: string;
  normalizedName: string | null;
  percentage: number | null;
  position: number;
  children: NormalizedIngredient[];
}

export interface AllergenDeclaration {
  name: string;
  declaration: "contains" | "may_contain" | "source_tag";
}

export interface ValidationIssue {
  code: string;
  message: string;
  severity: "warning" | "error";
  field: string;
  details?: Record<string, unknown>;
}

export interface MetricResult {
  value: number | null;
  reason: string | null;
}

export interface ProductMetrics {
  proteinPer100Calories: MetricResult;
  proteinCaloriePercentage: MetricResult;
  costPer25gProtein: MetricResult;
  proteinPerInr100: MetricResult;
  caloriesFor25gProtein: MetricResult;
  sugarPer25gProtein: MetricResult;
  saturatedFatPer25gProtein: MetricResult;
  fibrePer100Calories: MetricResult;
  pricePerServing: MetricResult;
  totalProteinInPack: MetricResult;
}
