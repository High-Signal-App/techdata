import type { FoodAdapter } from "../adapters/food";
import { FoodUpstreamError } from "../adapters/food";
import { nomadProvenance } from "../adapters/nomad/meta";
import type { Place } from "../adapters/nomad/places";
import type { PapersAdapter } from "../adapters/papers";
import { phProvenance } from "../adapters/ph/meta";
import { type PodcastsAdapter, UpstreamError } from "../adapters/podcasts";
import type { Provenance } from "../adapters/types";
import { type PublishedProduct, phPublication } from "../lib/ph-publication";
import { PUBLIC_ORIGIN } from "../lib/site";
import { object, type Ref, type Resolved, sourceLinks, UnavailableRecord } from "../lib/workbench-comparison";

type Source = {
  places: () => Promise<Place[]>;
  food: () => FoodAdapter;
  papers: () => PapersAdapter;
  podcasts: () => PodcastsAdapter;
  publishedProduct?: (slug: string) => Promise<PublishedProduct | null>;
};

type Envelope = { data: unknown; provenance: Provenance; freshness?: Record<string, string>; missing?: string[] };

function publicRecord(envelope: Envelope | null): Resolved {
  if (!envelope) throw new UnavailableRecord("not_found");
  const item = object(envelope.data);
  if (!item) throw new UnavailableRecord("invalid_source_response");
  const source = envelope.provenance;
  const provenance = sourceLinks([{ label: source.source, url: source.sourceUrl }]);
  if (!provenance.length) throw new UnavailableRecord("invalid_source_response");
  return {
    item,
    provenance,
    sourceEvidence: { provenance: source },
  };
}

export function publicComparisonLookup(source: Source) {
  // Several records can come from the same published ranking in one comparison.
  let cited: ReturnType<PapersAdapter["citedWorks"]> | undefined;
  let authors: ReturnType<PapersAdapter["authors"]> | undefined;

  return async ({ collection, id }: Ref): Promise<Resolved> => {
    try {
      switch (collection) {
        case "/nomad/": {
          const place = (await source.places()).find((row) => row.slug === id);
          return publicRecord(place ? { data: place, provenance: nomadProvenance } : null);
        }
        case "/ph/": {
          if (!source.publishedProduct) throw new UnavailableRecord("unavailable");
          const product = await source.publishedProduct(id);
          const page = `${PUBLIC_ORIGIN}/ph/products/${encodeURIComponent(id)}/`;
          return publicRecord(
            product
              ? {
                  data: product,
                  provenance: {
                    ...phProvenance(),
                    via: "TechData published Product Hunt reading catalog",
                    viaUrl: page,
                    revision: phPublication.exportedAt,
                  },
                }
              : null,
          );
        }
        case "/food/products/":
          return publicRecord(await source.food().product(id));
        case "/food/recipes/":
          return publicRecord(await source.food().recipe(id));
        case "/papers/":
          return publicRecord(await source.papers().paper(id));
        case "/papers/paths/":
          return publicRecord(await source.papers().path(id));
        case "/papers/cited/": {
          cited ??= source.papers().citedWorks();
          const snapshot = await cited;
          const row = snapshot.data.rows.find(
            (candidate) => (candidate.doi ?? candidate.arxiv_id ?? candidate.title) === id,
          );
          if (!row && snapshot.missing.length > 0) throw new UnavailableRecord("unavailable");
          return publicRecord(row ? { ...snapshot, data: row } : null);
        }
        case "/papers/authors/": {
          authors ??= source.papers().authors();
          const snapshot = await authors;
          const row = snapshot.data.rows.find((candidate) => candidate.author === id);
          if (!row && snapshot.missing.length > 0) throw new UnavailableRecord("unavailable");
          return publicRecord(row ? { ...snapshot, data: row } : null);
        }
        case "/podcasts/":
          return publicRecord(await source.podcasts().episode(id));
        case "/podcasts/claims/":
          return publicRecord(await source.podcasts().claim(id, false));
        case "/podcasts/people/":
          return publicRecord(await source.podcasts().person(id));
      }
    } catch (error) {
      if ((error instanceof FoodUpstreamError || error instanceof UpstreamError) && error.status === 404)
        throw new UnavailableRecord("not_found");
      throw error;
    }
  };
}
