import { PUBLIC_ORIGIN } from "../../lib/site";
import type { FoodEnvelope, FoodProductPage, FoodRecipePage } from "./index";
import products from "./source/data/first-products.json";
import recipeSource from "./source/data/recipes.json";

// The pinned first page is the public Food publication in its original D1 default order.
export const publishedProducts: FoodEnvelope<FoodProductPage> = {
  data: products.data,
  provenance: {
    source: "Open Food Facts via Significant Hobbies Food",
    sourceUrl: "https://world.openfoodfacts.org/data",
    via: "Published TechData snapshot",
    viaUrl: `${PUBLIC_ORIGIN}/food/products.md`,
    revision: products.sourceDigest,
    collectedAt: null,
    note: "Food catalog published " + products.publishedAt + ".",
  },
};
export const publishedRecipes: FoodEnvelope<FoodRecipePage> = {
  data: {
    recipes: [...recipeSource.recipes].sort((a, b) => a.defaultRank - b.defaultRank),
    total: recipeSource.recipes.length,
    collectionTotal: recipeSource.recipes.length,
    collectedAt: recipeSource.collectedAt,
    nutritionAuthority: "publisher_stated_estimate",
    nutritionBasis: "per_stated_recipe_serving",
  },
  provenance: {
    source: "Original recipe publishers via Significant Hobbies Food",
    sourceUrl: `${PUBLIC_ORIGIN}/food/recipes/`,
    via: "Published TechData snapshot",
    viaUrl: `${PUBLIC_ORIGIN}/food/recipes.md`,
    collectedAt: recipeSource.collectedAt,
  },
};
export const productPublicationDate = products.publishedAt.slice(0, 10);
