import { afterEach, describe, expect, it, vi } from "vitest";
import { watchFoodTracker } from "../src/lib/food-tracker";
import { createFoodUsageRequest, trackFoodUsage } from "../src/lib/food-usage";

function browser(href = "https://data.highsignal.app/food/products/") {
  const track = vi.fn();
  vi.stubGlobal("window", { location: { href }, appHealth: { track } });
  return track;
}

afterEach(() => vi.unstubAllGlobals());

describe("Food usage", () => {
  it.each([
    ["", false, "Mozilla/5.0", 1],
    ["?fleet_qa=0&fleet_qa=1", false, "", 0],
    ["?fleet_internal=1", false, "", 0],
    ["", true, "Mozilla/5.0", 0],
    ["", false, "HeadlessChrome/138", 0],
    ["", false, "Chrome-Lighthouse", 0],
  ] as const)("separates marked and automated recipe visits %s %s %s", (marker, webdriver, userAgent, expected) => {
    const url = "https://data.highsignal.app/food/recipes/";
    const track = browser(url + marker);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    Object.assign(window, { navigator: { webdriver, userAgent } });
    const script = new EventTarget();
    watchFoodTracker(script);
    window.location.href = url;
    const usage = createFoodUsageRequest("food.recipe_lookup_succeeded");
    usage.expect("selected");
    usage.complete("selected");
    usage.complete("selected");
    script.dispatchEvent(new Event("load"));
    expect(track).toHaveBeenCalledTimes(expected);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("delivers early actions once, in order, without forwarding query or recipe data", () => {
    const script = new EventTarget();
    const page = { location: { href: "https://data.highsignal.app/food/recipes/?q=private" } };
    vi.stubGlobal("window", page);
    watchFoodTracker(script);
    trackFoodUsage("food.recipes_search_succeeded");
    trackFoodUsage("food.recipe_lookup_succeeded");
    const track = vi.fn();
    Object.assign(page, { appHealth: { track } });
    script.dispatchEvent(new Event("load"));
    script.dispatchEvent(new Event("load"));
    expect(track.mock.calls).toEqual([["food.recipes_search_succeeded"], ["food.recipe_lookup_succeeded"]]);
  });

  it.each(["error", "qa"])("drops pending events on %s and never replays them", (reason) => {
    const script = new EventTarget();
    const page = { location: { href: "https://data.highsignal.app/food/recipes/" } };
    vi.stubGlobal("window", page);
    watchFoodTracker(script);
    trackFoodUsage("food.recipe_lookup_succeeded");
    if (reason === "error") script.dispatchEvent(new Event("error"));
    else page.location.href += "?fleet_qa=1";
    const track = vi.fn();
    Object.assign(page, { appHealth: { track } });
    script.dispatchEvent(new Event("load"));
    page.location.href = "https://data.highsignal.app/food/recipes/";
    script.dispatchEvent(new Event("load"));
    expect(track).not.toHaveBeenCalled();
  });

  it("bounds the backlog and does not retry a failed delivery", () => {
    const track = browser();
    const script = new EventTarget();
    watchFoodTracker(script);
    for (let i = 0; i < 12; i++) trackFoodUsage("food.product_lookup_succeeded");
    expect(track).not.toHaveBeenCalled();
    track.mockImplementationOnce(() => {
      throw new Error("tracker unavailable");
    });
    script.dispatchEvent(new Event("load"));
    expect(track).toHaveBeenCalledTimes(8);
    trackFoodUsage("food.products_search_empty");
    expect(track).toHaveBeenCalledTimes(9);
    expect(track).toHaveBeenLastCalledWith("food.products_search_empty");
  });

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
