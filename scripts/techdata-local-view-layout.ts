import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { PUBLIC_ORIGIN } from "../src/lib/site.ts";
import { isViewPath, type ViewPath, viewUrl } from "../src/lib/views.ts";

const layouts = ["auto", "cards", "table", "quotes"] as const;
const maxViewUrlLength = 16_384;
type Layout = (typeof layouts)[number];
const switchable: Partial<Record<ViewPath, readonly [Layout, ...Layout[]]>> = {
  "/nomad/": ["auto", "cards", "table"],
  "/podcasts/claims/": ["quotes", "table"],
};
const input = z.strictObject({
  baseUrl: z
    .string()
    .trim()
    .min(1)
    .max(maxViewUrlLength)
    .describe("A public TechData workbench link or collection path."),
  layout: z.enum(layouts).optional().describe("Presentation mode. Omit to keep the current selection."),
  columns: z
    .array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/))
    .min(1)
    .max(64)
    .refine((ids) => new Set(ids).size === ids.length, "Use each column ID once.")
    .nullable()
    .optional()
    .describe("Exact visible column IDs from the workbench's columns parameter. Set null to restore defaults."),
});

export const workbenchViewLayoutTool: Tool = {
  name: "prepare_techdata_view_layout",
  title: "Prepare a TechData workbench layout link",
  description:
    "Create or reopen a shareable TechData workbench view link with its existing filters and sort, and optionally change visible column IDs or the display mode. Nomad supports auto, cards and table. Podcast claims support quotes and table. Column order and required columns follow the browser view. Reopen the returned URL to use the same layout.",
  inputSchema: z.toJSONSchema(input, { io: "input" }) as Tool["inputSchema"],
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
};

function failure(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

export function prepareWorkbenchViewLayout(args: unknown): CallToolResult {
  const parsed = input.safeParse(args);
  if (!parsed.success) return failure("Provide a TechData view link, a valid display mode or distinct column IDs.");
  const { baseUrl, layout, columns } = parsed.data;
  const url = URL.parse(baseUrl, PUBLIC_ORIGIN);
  if (
    !url ||
    url.origin !== PUBLIC_ORIGIN ||
    url.username ||
    url.password ||
    (!baseUrl.startsWith("/") && !baseUrl.startsWith(`${PUBLIC_ORIGIN}/`))
  ) {
    return failure("Use a public TechData workbench link or a path starting with /.");
  }
  const collection = url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`;
  if (!isViewPath(collection)) return failure("Open a supported TechData collection view.");
  const availableLayouts = switchable[collection];
  if (layout !== undefined) {
    if (!availableLayouts?.includes(layout)) {
      return failure(
        availableLayouts
          ? `Use one of the available display modes: ${availableLayouts.join(", ")}.`
          : "This collection has a fixed display mode.",
      );
    }
    if (layout === availableLayouts[0]) url.searchParams.delete("view");
    else url.searchParams.set("view", layout);
  }
  if (columns !== undefined) {
    if (collection === "/food/recipes/" && columns !== null)
      return failure("The recipe cards do not offer table column selection.");
    if (columns === null) url.searchParams.delete("columns");
    else url.searchParams.set("columns", columns.join(","));
  }

  const selectedLayout = url.searchParams.get("view");
  const requestedColumns = url.searchParams.get("columns");
  const href = PUBLIC_ORIGIN + viewUrl({ collection, query: url.search });
  if (href.length > maxViewUrlLength) return failure("Shorten the view URL before adding more layout settings.");
  const structuredContent = {
    url: href,
    collection,
    layout:
      selectedLayout && availableLayouts?.some((value) => value === selectedLayout)
        ? selectedLayout
        : (availableLayouts?.[0] ?? null),
    availableLayouts: availableLayouts ?? [],
    requestedColumns: requestedColumns === null ? null : requestedColumns.split(",").filter(Boolean),
  };
  return { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] };
}
