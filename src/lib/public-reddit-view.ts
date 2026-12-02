import type { DataColumn } from "@saas-maker/ui/components/data-table";
import type { ExportColumn } from "@saas-maker/ui/lib/export";
import type { FilterDef } from "@saas-maker/ui/lib/filters";
import type { CatalogEntry, Comment, Post, Snapshot } from "../adapters/reddit";
export type Community = CatalogEntry & { dates: string[] };
export const communityFilters: FilterDef<Community>[] = [
  { kind: "facet", id: "coverage", label: "coverage", value: (entry) => entry.coverage.status },
  { kind: "facet", id: "date", label: "date available", value: (entry) => entry.dates },
];
export const communitySearch = (entry: Community) => entry.subreddit;
export const communityColumns: DataColumn<Community>[] = [
  { id: "subreddit", header: "subreddit", value: (e) => e.subreddit, hideable: false },
  { id: "posts", header: "latest posts", value: (e) => e.coverage.posts, align: "right" },
  { id: "comments", header: "retained comments", value: (e) => e.coverage.comments, align: "right" },
  { id: "coverage", header: "latest coverage", value: (e) => e.coverage.status },
  { id: "date", header: "latest date", value: (e) => e.date },
  { id: "dates", header: "dates available", value: (e) => e.dates.join(", ") },
];
export const communityExportColumns: ExportColumn<Community>[] = [
  ...communityColumns.map(({ id, value }) => ({ id, value })),
  { id: "capturedAt", value: (entry) => entry.capturedAt },
  { id: "revision", value: (entry) => entry.source.revision },
  { id: "source", value: () => "Reddit, via Reddit Insights capture runs" },
];

export function publicCommunities(entries: CatalogEntry[], now = Date.now()) {
  const map = new Map<string, Community>();
  for (const entry of entries
    .filter((entry) => Date.parse(entry.expiresAt) > now)
    .sort((a, b) => b.date.localeCompare(a.date) || b.capturedAt.localeCompare(a.capturedAt))) {
    const existing = map.get(entry.subreddit);
    if (existing) {
      if (!existing.dates.includes(entry.date)) existing.dates.push(entry.date);
    } else map.set(entry.subreddit, { ...entry, dates: [entry.date] });
  }
  return [...map.values()];
}
export const publicPostColumns: DataColumn<Post>[] = [
  { id: "title", header: "thread", value: (post) => post.title },
  { id: "score", header: "recorded score", value: (post) => post.score },
  { id: "commentCount", header: "reported replies", value: (post) => post.commentCount },
  { id: "flair", header: "post label", value: (post) => post.flair ?? "not recorded" },
  {
    id: "createdUtc",
    header: "created (UTC)",
    value: (post) => post.createdUtc,
    cell: (post) => new Date(post.createdUtc * 1000).toISOString(),
  },
];

export const publicPostFilters: FilterDef<Post>[] = [
  { kind: "facet", id: "label", label: "post label", value: (p) => p.flair || "not recorded" },
  { kind: "range", id: "score", label: "recorded score", value: (p) => p.score },
];
export const publicPostSearch = (post: Post) => `${post.title} ${post.body}`;

export const redditPostExportFields: (keyof Post)[] = [
  "id",
  "title",
  "body",
  "permalink",
  "createdUtc",
  "retrievedAt",
  "score",
  "upvoteRatio",
  "commentCount",
  "flair",
  "nsfw",
  "spoiler",
  "removalState",
];
export const redditCommentExportFields: (keyof Comment)[] = [
  "id",
  "postId",
  "parentId",
  "body",
  "createdUtc",
  "retrievedAt",
  "score",
  "depth",
  "isSubmitter",
  "removalState",
];
export function redditExportColumns<T extends Post | Comment>(fields: (keyof T)[], s: Snapshot): ExportColumn<T>[] {
  return [
    ...fields.map((id) => ({ id: String(id), value: (row: T) => row[id] })),
    ...Object.entries({
      subreddit: s.subreddit,
      date: s.date,
      revision: s.source.revision,
      capturedAt: s.capturedAt,
      source: "Reddit, via Reddit Insights capture runs",
      windowStart: s.window.start,
      windowEnd: s.window.end,
      coverageStatus: s.coverage.status,
    }).map(([id, value]) => ({ id, value: () => value })),
  ];
}
