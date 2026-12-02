import { filterRows, readFilters } from "@saas-maker/ui/lib/filters";
import type { Catalog, Envelope } from "../adapters/reddit";
import {
  type Community,
  communityColumns,
  communityFilters,
  communitySearch,
  publicCommunities,
} from "../lib/public-reddit-view";

export function redditCommunityRow(entry: Community) {
  return {
    subreddit: entry.subreddit,
    date: entry.date,
    dates: entry.dates,
    capturedAt: entry.capturedAt,
    expiresAt: entry.expiresAt,
    revision: entry.source.revision,
    coverage: entry.coverage.status,
    posts: entry.coverage.posts,
    comments: entry.coverage.comments,
  };
}

export function queryRedditCommunities({ data, provenance }: Envelope<Catalog>, params: URLSearchParams) {
  const now = Date.parse(provenance.fetchedAt ?? new Date().toISOString());
  const communities = publicCommunities(data.entries, now);
  const filters = readFilters(communityFilters, params);
  const [column, direction] = (params.get("sort") ?? "subreddit:desc").split(":");
  const value = communityColumns.find(({ id }) => id === column)?.value ?? communitySearch;
  const sign = direction === "asc" ? 1 : -1;
  const rows = filterRows(communities, communityFilters, filters, { search: communitySearch });
  rows.sort((a, b) => {
    const left = value(a);
    const right = value(b);
    const order =
      typeof left === "number" && typeof right === "number"
        ? left - right
        : String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: "base" });
    return order * sign;
  });
  const availability = communities.length > 0 ? "current" : data.entries.length > 0 ? "expired" : "empty";
  return { rows, provenance, filters, availability, generatedAt: data.generatedAt };
}
