import { toCSV, toJSON } from "@saas-maker/ui/lib/export";
import { filterRows, readFilters } from "@saas-maker/ui/lib/filters";
import { type Context, Hono } from "hono";
import {
  type Comment,
  type Post,
  projectRedditComment,
  projectRedditPost,
  type RedditAdapter,
  type Snapshot,
  snapshotHref,
  UpstreamError,
} from "../adapters/reddit";
import {
  publicPostColumns,
  publicPostFilters,
  publicPostSearch,
  redditCommentExportFields,
  redditExportColumns,
  redditPostExportFields,
} from "../lib/public-reddit-view";
import { PUBLIC_ORIGIN } from "../lib/site";
import type { Env } from "./app";

type Bindings = { Bindings: Env };
const MAX_OFFSET = 100_000;
const MAX_PAGE_SIZE = 50;

function pageInteger(value: string | undefined, fallback: number, min: number, max: number) {
  const parsed = Number(value?.trim() || fallback);
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, Math.trunc(parsed))) : fallback;
}

function captureMetadata(snapshot: Snapshot) {
  const { subreddit, date, source, capturedAt, expiresAt, coverage, window } = snapshot;
  return {
    subreddit,
    date,
    source,
    capturedAt,
    expiresAt,
    coverage,
    window,
    publicUrl: new URL(snapshotHref(snapshot), PUBLIC_ORIGIN).href,
  };
}

function queryPosts(snapshot: Snapshot, params: URLSearchParams) {
  const filters = readFilters(publicPostFilters, params);
  const rows = filterRows(snapshot.posts, publicPostFilters, filters, { search: publicPostSearch });
  const [column, direction] = (params.get("sort") ?? "score:desc").split(":");
  const value = publicPostColumns.find(({ id }) => id === column)?.value ?? ((post: Post) => post.score);
  const sign = direction === "asc" ? 1 : -1;
  return {
    filters,
    rows: rows.sort((left, right) => {
      const a = value(left);
      const b = value(right);
      const order =
        typeof a === "number" && typeof b === "number"
          ? a - b
          : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
      return order * sign;
    }),
  };
}

function exportRows<T extends Post | Comment>(
  rows: T[],
  fields: (keyof T)[],
  snapshot: Snapshot,
  format: "csv" | "json",
  meta: Record<string, unknown>,
) {
  const columns = redditExportColumns(fields, snapshot);
  return format === "json" ? toJSON(rows, columns, meta) : toCSV(rows, columns);
}

export function createRedditThreadRoutes(redditFor: (env: Env) => RedditAdapter) {
  const routes = new Hono<Bindings>();
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });

  const load = async (c: Context<Bindings>) => {
    const { date, subreddit } = c.req.param();
    // The catalog exposes a revision prefix. An omitted prefix cannot drift to a newer capture.
    const value = await redditFor(c.env).snapshot(subreddit ?? "", date ?? "", c.req.query("v") ?? "");
    const expiresAt = Date.parse(value.data.expiresAt);
    const servedAt = Date.parse(value.provenance.fetchedAt ?? new Date().toISOString());
    if (!Number.isFinite(expiresAt) || !Number.isFinite(servedAt) || expiresAt <= servedAt)
      throw new UpstreamError(410, value.provenance.viaUrl, "expired", value.provenance);
    return value;
  };

  routes.get("/:date/:subreddit/posts", async (c) => {
    const { data: snapshot, provenance } = await load(c);
    const { rows, filters } = queryPosts(snapshot, new URL(c.req.url).searchParams);
    const limit = pageInteger(c.req.query("limit"), 25, 1, MAX_PAGE_SIZE);
    const offset = pageInteger(c.req.query("offset"), 0, 0, MAX_OFFSET);
    return c.json({
      rows: rows.slice(offset, offset + limit).map((row) => {
        const { body: _body, ...post } = projectRedditPost(row);
        return { ...post, publicUrl: new URL(snapshotHref(snapshot, post.id), PUBLIC_ORIGIN).href };
      }),
      total: rows.length,
      limit,
      offset,
      filters,
      capture: captureMetadata(snapshot),
      provenance,
    });
  });

  routes.get("/:date/:subreddit/posts/:post", async (c) => {
    const id = c.req.param("post");
    if (!/^[a-z0-9]{1,16}$/.test(id)) return c.json({ error: "invalid_post_id" }, 400);
    const { data: snapshot, provenance } = await load(c);
    const post = snapshot.posts.find((row) => row.id === id);
    if (!post) return c.json({ error: "post_not_archived", provenance }, 404);
    const comments = snapshot.comments.filter((row) => row.postId === id);
    const limit = pageInteger(c.req.query("limit"), 10, 1, MAX_PAGE_SIZE);
    const offset = pageInteger(c.req.query("offset"), 0, 0, MAX_OFFSET);
    return c.json({
      post: projectRedditPost(post),
      comments: comments.slice(offset, offset + limit).map(projectRedditComment),
      retainedComments: comments.length,
      limit,
      offset,
      capture: captureMetadata(snapshot),
      publicUrl: new URL(snapshotHref(snapshot, id), PUBLIC_ORIGIN).href,
      provenance,
    });
  });

  routes.get("/:date/:subreddit/export/:kind", async (c) => {
    const kind = c.req.param("kind");
    const format = c.req.query("format") ?? "csv";
    if (kind !== "posts" && kind !== "comments") return c.json({ error: "invalid_export_kind" }, 400);
    if (format !== "csv" && format !== "json") return c.json({ error: "invalid_export_format" }, 400);
    const { data: snapshot, provenance } = await load(c);
    const params = new URLSearchParams(
      [...new URL(c.req.url).searchParams].filter(([key]) => ["q", "label", "score", "sort"].includes(key)),
    );
    const query = kind === "posts" ? queryPosts(snapshot, params) : null;
    if (c.req.query("download") !== "1") {
      const download = new URL(c.req.path, PUBLIC_ORIGIN);
      if (query) download.search = params.toString();
      download.searchParams.set("v", snapshot.source.revision.slice(0, 12));
      download.searchParams.set("format", format);
      download.searchParams.set("download", "1");
      const rowCount = query?.rows.length ?? snapshot.comments.length;
      return c.json({
        data: { kind, format, rowCount, downloadUrl: download.href, capture: captureMetadata(snapshot) },
        provenance,
      });
    }
    const filename = `${["reddit", snapshot.subreddit, snapshot.date, kind].join("-")}.${format}`;
    c.header("Content-Disposition", `attachment; filename="${filename}"`);
    c.header("Content-Type", format === "json" ? "application/json; charset=utf-8" : "text/csv; charset=utf-8");
    const meta = { ...provenance, capture: captureMetadata(snapshot), filters: query?.filters };
    return c.body(
      query
        ? exportRows(query.rows, redditPostExportFields, snapshot, format, meta)
        : exportRows(snapshot.comments, redditCommentExportFields, snapshot, format, meta),
    );
  });

  return routes;
}
