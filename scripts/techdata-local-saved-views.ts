import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { SAVED_VIEWS_FORMAT, validateSavedViewsFile } from "../src/lib/saved-views-file.ts";
import { dedupeViews, MAX_VIEW_QUERY_LENGTH, MAX_VIEWS, VIEW_PATHS, validateView, viewUrl } from "../src/lib/views.ts";

const location = z.strictObject({
  collection: z.enum(VIEW_PATHS),
  query: z.string().max(MAX_VIEW_QUERY_LENGTH),
});
const name = z.string().trim().min(1).max(80);
const view = location.extend({ name });

const input = z.strictObject({
  workspace: z.strictObject({
    format: z.literal(SAVED_VIEWS_FORMAT),
    baseViews: z.array(view).max(MAX_VIEWS),
    views: z.array(view).max(MAX_VIEWS),
  }),
  operation: z.enum(["list", "open", "save", "rename", "remove"]),
  target: location.optional(),
  view: view.optional(),
  name: name.optional(),
});

export const savedViewsTool: Tool = {
  name: "edit_techdata_saved_views",
  description:
    "List, open, save, rename or remove views in an explicitly supplied TechData saved-views file. Queries preserve collection filters, sorting and visible columns. Save requires view; open and remove require target; rename requires target and name. Import the returned workspace file in TechData to apply changes in the browser.",
  inputSchema: z.toJSONSchema(input, { io: "input" }) as Tool["inputSchema"],
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
};

export function editTechDataSavedViews(value: unknown) {
  const parsed = input.safeParse(value);
  if (!parsed.success) return "Provide a TechData saved-views file and the fields for the requested operation.";
  const { operation, target, view, name } = parsed.data;
  const workspace = validateSavedViewsFile(parsed.data.workspace);
  if (!workspace) return "The saved-views file is invalid. Export a new file from TechData.";

  if (operation === "list") return { views: workspace.views };
  if (operation === "save") {
    const saved = validateView(view);
    if (!saved) return "Provide a valid view to save.";
    const path = viewUrl(saved);
    if (workspace.views.length === MAX_VIEWS && !workspace.views.some((item) => viewUrl(item) === path)) {
      return "The file already contains 50 views. Remove a view before saving another.";
    }
    workspace.views = dedupeViews([...workspace.views, saved]);
    return { workspace };
  }

  if (!target) return "Provide the exact collection and query of a saved view from list.";
  const path = viewUrl(target);
  const index = workspace.views.findIndex((item) => viewUrl(item) === path);
  if (index < 0) return "That view is absent from this file. List the views to get an exact target.";
  if (operation === "open") return { view: { ...workspace.views[index], path } };
  if (operation === "remove") workspace.views.splice(index, 1);
  else {
    if (!name) return "Provide a new name for the selected view.";
    workspace.views[index] = { ...workspace.views[index], name };
  }
  return { workspace };
}
