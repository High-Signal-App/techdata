import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PH_META, phProvenance } from "../src/adapters/ph/meta";
import { pinProduct, pinPublishedProduct } from "../src/components/ph/product-pins";
import { dedupePins, pinKey, readPins } from "../src/lib/compare";
import { createPublicationReader } from "../src/lib/ph-publication";

const root = new URL("../public/", import.meta.url);
const fetchedAt = "2026-12-15T10:00:00.000Z";

describe("Product Hunt reading page comparison", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it.each(["turtletrade", "leanos", "cramx"])(
    "pins %s and a related product from their existing snapshots",
    async (slug) => {
      const reader = createPublicationReader(async (path) => {
        return new Response(await readFile(new URL(`.${path}`, root)));
      });
      const product = await reader.product(slug);
      if (!product) throw new Error("Missing product");
      const related = await reader.product(product.related[0].slug);
      if (!related) throw new Error("Missing related product");
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      const original = pinProduct(product, phProvenance(fetchedAt));
      const pin = pinPublishedProduct(product, fetchedAt);
      const second = pinPublishedProduct(related, fetchedAt);
      if (!pin || !original || !second) throw new Error("Expected valid pins");
      expect(fetch).not.toHaveBeenCalled();
      expect(pinKey(pin)).toBe(pinKey(original));
      expect(pin.fields).toEqual(original.fields);
      expect(pin.href).toBe(`/ph/?product=${slug}`);
      expect(pin.provenance).toMatchObject({
        source: "Product Hunt",
        sourceUrl: product.producthunt_url,
        viaUrl: PH_META.releaseUrl,
        collectedAt: null,
        fetchedAt,
        revision: PH_META.revision,
      });
      expect(pin.provenance.note).toContain(PH_META.exportedAt);
      expect(JSON.stringify(pin)).not.toContain(product.description);
      expect(dedupePins([pin, original, second])).toHaveLength(2);
      expect(readPins(JSON.stringify([pin, second]))).toEqual([pin, second]);
      expect(pinPublishedProduct({ ...product, producthunt_url: null }, fetchedAt)).toBeNull();
      expect(pinPublishedProduct(product, "invalid")).toBeNull();
    },
  );
});
