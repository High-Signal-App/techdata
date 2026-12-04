import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";
import type { Dataset } from "@/adapters/nomad/places";
import { createApp, type Env } from "@/server/app";
import { publication } from "@/server/publication";

export const prerender = false;

// The snapshot is bundled into the Worker so search and /api/nomad never
// depend on a second request. The browser reads the same file as a static asset.
const app = createApp({
  nomad: async () => (await import("../../../public/data/nomad/cities.json")).default as unknown as Dataset,
  phCatalog: publication.catalog,
  phPublishedProduct: publication.product,
});

export const ALL: APIRoute = ({ request, locals }) => app.fetch(request, env as Env, locals.cfContext);
