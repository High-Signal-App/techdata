import { afterEach, describe, expect, it, vi } from "vitest";
import { createFoodUsageRequest, trackFoodUsage } from "../src/lib/food-usage";

function browser(href = "https://data.highsignal.app/food/products/") {
  const track = vi.fn();
  vi.stubGlobal("window", { location: { href }, appHealth: { track } });
  return track;
}

afterEach(() => vi.unstubAllGlobals());

describe("Food usage", () => {
  it("records only matching deliberate successes once and sends the fixed name alone", () => {
    const track = browser();
    const usage = createFoodUsageRequest("food.products_search_succeeded");
    const older = "/api/food/products?q=private-old-query";
    const latest = "/api/food/products?q=private-new-query";
    usage.complete("/api/food/products");
    usage.expect(older);
    usage.expect(latest);
    usage.complete(older);
    expect(track).not.toHaveBeenCalled();
    usage.complete(latest);
    usage.complete(latest);
    expect(track.mock.calls).toEqual([["food.products_search_succeeded"]]);
  });

  it.each([
    ["food.recipes_search_succeeded", "food.recipes_search_empty"],
    ["food.products_search_succeeded", "food.products_search_empty"],
  ] as const)("separates empty results from %s without extra events or query text", (success, empty) => {
    const track = browser();
    const usage = createFoodUsageRequest(success);
    const first = "/search?q=private-first";
    const second = "/search?q=private-second";
    usage.expect(first);
    usage.complete(second, 0);
    usage.complete(first, 0);
    usage.complete(first, 0);
    usage.expect(second);
    usage.complete(second, 2);
    usage.complete(second, 0);
    expect(track.mock.calls).toEqual([[empty], [success]]);
  });

  it("cancels a pending action when it is superseded", () => {
    const track = browser();
    const usage = createFoodUsageRequest("food.product_lookup_succeeded");
    const lookup = "/api/food/products/private-product-id";
    usage.expect(lookup);
    usage.expect(null);
    usage.complete(lookup);
    expect(track).not.toHaveBeenCalled();
  });

  it("cannot arm a superseded draft after a newer keystroke", () => {
    const track = browser();
    const usage = createFoodUsageRequest("food.products_search_succeeded");
    usage.noteInput("first draft", "");
    usage.noteInput("newer draft", "first draft");
    usage.expectForInput("first draft", "/products?q=first");
    usage.complete("/products?q=first");
    expect(track).not.toHaveBeenCalled();
    usage.expectForInput("newer draft", "/products?q=newer");
    usage.complete("/products?q=newer");
    expect(track.mock.calls).toEqual([["food.products_search_succeeded"]]);
  });

  it("does not cancel a matching pending request for a whitespace-only edit", () => {
    const track = browser();
    const usage = createFoodUsageRequest("food.recipes_search_succeeded");
    usage.noteInput("lentil", "");
    usage.expectForInput("lentil", "/recipes?q=lentil");
    usage.noteInput("lentil ", "lentil");
    usage.complete("/recipes?q=lentil");
    expect(track.mock.calls).toEqual([["food.recipes_search_succeeded"]]);
  });

  it.each([
    "https://data.highsignal.app/food/recipes/?fleet_qa=1",
    "https://preview.highsignal.app/food/recipes/",
    "http://localhost:4321/food/recipes/",
  ])("excludes synthetic and preview visits on %s", (href) => {
    const track = browser(href);
    trackFoodUsage("food.recipe_lookup_succeeded");
    expect(track).not.toHaveBeenCalled();
  });

  it("keeps Food usable when an optional tracker throws", () => {
    const track = browser();
    track.mockImplementation(() => {
      throw new Error("tracker unavailable");
    });
    expect(() => trackFoodUsage("food.recipes_search_succeeded")).not.toThrow();
  });
});
