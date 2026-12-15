import type { DataColumn } from "@saas-maker/ui/components/data-table";
import { PH_META } from "../../adapters/ph/meta";
import type { Product } from "../../adapters/ph/query";
import type { Provenance } from "../../adapters/types";
import { pinFromColumns } from "../../lib/compare";

export function host(url: string | null) {
  try {
    return url ? new URL(url).host : "not recorded";
  } catch {
    return "not recorded";
  }
}

export const columns: DataColumn<Product>[] = [
  { id: "name", header: "name", value: (p) => p.name, hideable: false, minWidth: "12rem" },
  {
    id: "tagline",
    header: "tagline",
    value: (p) => p.tagline,
    cell: (p) => <span className="block max-w-96 truncate text-muted-foreground">{p.tagline ?? "not recorded"}</span>,
  },
  {
    id: "categories",
    header: "categories",
    value: (p) => p.categories.join(", "),
    cell: (p) => <span className="block max-w-64 truncate">{p.categories.join(", ") || "not recorded"}</span>,
  },
  { id: "website_url", header: "website host", value: (p) => host(p.website_url) },
];

export function pinProduct(p: Product, provenance: Provenance) {
  return pinFromColumns("/ph/", p.slug, p.name, p, columns, provenance, "product", {}, p.producthunt_url ?? undefined);
}

// The reading page already has a public snapshot. Never start a DuckDB query to pin it.
export function pinPublishedProduct(product: Omit<Product, "description">, fetchedAt: string) {
  if (!product.producthunt_url) return null;
  return pinProduct(
    { ...product, description: null },
    {
      source: "Product Hunt",
      sourceUrl: product.producthunt_url,
      via: "Product Hunt reading catalog",
      viaUrl: PH_META.releaseUrl,
      collectedAt: null,
      fetchedAt,
      revision: PH_META.revision,
      note: `Exported ${PH_META.exportedAt}. Per-record collection dates are not recorded.`,
    },
  );
}
