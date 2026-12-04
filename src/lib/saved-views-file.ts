import { MAX_VIEWS, type SavedView, validateView, viewUrl } from "./views.ts";

export const SAVED_VIEWS_FORMAT = "techdata-saved-views-v1";
export const MAX_SAVED_VIEWS_FILE_BYTES = 2_000_000;

export type SavedViewsFile = {
  format: typeof SAVED_VIEWS_FORMAT;
  baseViews: SavedView[];
  views: SavedView[];
};

export function exportSavedViews(views: SavedView[]): SavedViewsFile {
  return { format: SAVED_VIEWS_FORMAT, baseViews: views, views };
}

function parseViews(input: unknown): SavedView[] | null {
  if (!Array.isArray(input) || input.length > MAX_VIEWS) return null;
  const views: SavedView[] = [];
  const urls = new Set<string>();
  for (const value of input) {
    const view = validateView(value);
    if (!view) return null;
    const url = viewUrl(view);
    if (urls.has(url)) return null;
    urls.add(url);
    views.push(view);
  }
  return views;
}

export function validateSavedViewsFile(value: unknown): SavedViewsFile | null {
  if (!value || typeof value !== "object") return null;
  const file = value as Record<string, unknown>;
  if (file.format !== SAVED_VIEWS_FORMAT) return null;
  const baseViews = parseViews(file.baseViews);
  const views = parseViews(file.views);
  if (!baseViews || !views) return null;
  return { format: SAVED_VIEWS_FORMAT, baseViews, views };
}

export function canApplySavedViewsFile(file: SavedViewsFile, current: SavedView[]): boolean {
  return JSON.stringify(file.baseViews) === JSON.stringify(current);
}
