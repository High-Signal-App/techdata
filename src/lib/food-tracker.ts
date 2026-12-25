import { shouldCollectBrowserAnalytics } from "./app-health-config";

export type FoodUsageEvent =
  | "food.products_search_empty"
  | "food.products_search_succeeded"
  | "food.product_lookup_succeeded"
  | "food.recipes_search_empty"
  | "food.recipes_search_succeeded"
  | "food.recipe_lookup_succeeded";

// Hold only fixed action names while the asynchronous browser script is loading.
const pending = new WeakMap<Window, FoodUsageEvent[]>();

export function watchFoodTracker(script: EventTarget) {
  const queue: FoodUsageEvent[] = [];
  pending.set(window, queue);
  const finish = (event: Event) => {
    script.removeEventListener("load", finish);
    script.removeEventListener("error", finish);
    if (pending.get(window) !== queue) return;
    pending.delete(window);
    if (event.type === "load") {
      for (const action of queue) trackFoodUsage(action);
    }
  };
  script.addEventListener("load", finish);
  script.addEventListener("error", finish);
}

export function trackFoodUsage(event: FoodUsageEvent) {
  if (typeof window === "undefined" || !shouldCollectBrowserAnalytics(new URL(window.location.href))) return;
  const queue = pending.get(window);
  if (queue) {
    if (queue.length < 8) queue.push(event);
    return;
  }
  try {
    const { appHealth } = window as Window & { appHealth?: { track(name: FoodUsageEvent): void } };
    appHealth?.track(event);
  } catch {
    // Optional analytics must never interfere with the user's action.
  }
}
