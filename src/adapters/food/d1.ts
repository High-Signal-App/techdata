import { PUBLIC_ORIGIN } from "../../lib/site";
import { createFoodAdapter, FoodUpstreamError } from "./index";
import {
  defaultRecipeFilters,
  filterRecipes,
  ingredientExclusions,
  proteinSources,
  recipeCollectedAt,
  recipes,
} from "./source/shared/recipes";
import { getProductDetail, searchProducts, validateSearch } from "./source/worker/catalog";

export const FOOD_DIRECT_BASE = `${PUBLIC_ORIGIN}/api/food`;

function readRecipes(url: URL) {
  const query = url.searchParams;
  const filters = {
    ...defaultRecipeFilters,
    query: query.get("q") ?? "",
    dietary: query.get("dietary") ?? "all",
    format: query.get("format") ?? "all",
    proteinSource: query.get("proteinSource") ?? "all",
    indiaFit: query.get("indiaFit") ?? "all",
    sort: query.get("sort") ?? "curated",
    excludedIngredients: query.getAll("exclude"),
  };
  if (
    !["all", "vegan", "vegetarian"].includes(filters.dietary) ||
    (filters.format !== "all" && !recipes.some((recipe) => recipe.format === filters.format)) ||
    (filters.proteinSource !== "all" && !Object.hasOwn(proteinSources, filters.proteinSource)) ||
    !["all", "easy", "adaptable", "specialty"].includes(filters.indiaFit) ||
    !["curated", "protein-density", "protein", "calories", "title"].includes(filters.sort) ||
    filters.excludedIngredients.some((value) => !Object.hasOwn(ingredientExclusions, value))
  )
    throw new FoodUpstreamError(400, url.href);
  const found = filterRecipes(recipes, filters);
  return {
    recipes: found,
    total: found.length,
    collectionTotal: recipes.length,
    collectedAt: recipeCollectedAt,
    nutritionAuthority: "publisher_stated_estimate",
    nutritionBasis: "per_stated_recipe_serving",
  };
}

/** Inject into the Food adapter only after the existing publication database is bound and qualified. */
export function createD1FoodAdapter(db: D1Database | undefined, now?: () => Date) {
  return createFoodAdapter({
    base: FOOD_DIRECT_BASE,
    now,
    async read(path, url) {
      if (!db) throw new FoodUpstreamError(503, url.href);
      if (path === "/recipes") return readRecipes(url);
      if (path === "/products") {
        const { value } = validateSearch(url.searchParams);
        if (!value) throw new FoodUpstreamError(400, url.href);
        return searchProducts(db, value);
      }
      if (path === "/health") {
        const [count, runs] = await db.batch<{ value?: number; completed_at?: string; source_complete?: number }>([
          db.prepare("SELECT value FROM catalog_counters WHERE name = 'active_products'"),
          db.prepare(
            "SELECT completed_at, source_complete FROM ingestion_runs WHERE status = 'completed' ORDER BY completed_at DESC LIMIT 1",
          ),
        ]);
        const products = count.results[0]?.value;
        if (typeof products !== "number") throw new Error("Food catalog counter unavailable");
        const run = runs.results[0];
        return {
          products,
          latestPublishedAt: run?.completed_at ?? null,
          sourceComplete: run ? run.source_complete === 1 : null,
        };
      }
      if (path.startsWith("/products/")) {
        const product = await getProductDetail(db, path.slice("/products/".length));
        if (product) return product;
      }
      throw new FoodUpstreamError(404, url.href);
    },
  });
}
