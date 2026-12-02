import { describe, expect, it, vi } from "vitest";
import { createRedditAdapter, type RedditAdapter } from "../src/adapters/reddit";
import { createApp } from "../src/server/app";
import fixture from "./fixtures/reddit/snapshot-AI_Agents-2026-10-09.json";

const [firstPost] = fixture.posts;
const [firstComment] = fixture.comments;
if (!firstPost || !firstComment) throw new Error("Reddit fixture requires a post and comment");
const posts = [
  { ...firstPost, id: "low", title: "Needle first", body: "list body", score: 4, flair: "Tooling" },
  {
    ...firstPost,
    id: "high",
    title: "Needle second",
    body: "exact body",
    score: 21,
    flair: "Tooling",
    author: "private-author",
  },
  { ...firstPost, id: "other", title: "Different entry", body: "", score: 30, flair: "Help" },
];
const comments = [
  {
    ...firstComment,
    id: "first",
    postId: "high",
    parentId: "t3_high",
    body: "retained comment",
    author: "private-author",
  },
  { ...firstComment, id: "reply", postId: "high", parentId: "t1_first", body: "retained reply", depth: 1 },
  { ...firstComment, id: "othercomment", postId: "low", parentId: "t3_low", body: "different thread" },
];
const capture = { ...fixture, posts, comments };
const v = capture.source.revision.slice(0, 12);
const path = ["/api/reddit/captures", capture.date, capture.subreddit].join("/");

function setup(options: { rawSnapshot?: boolean; fetchedAt?: string } = {}) {
  let removed = false;
  let now = new Date(capture.capturedAt);
  const upstream = vi.fn(async () =>
    removed ? Response.json({ error: "removed" }, { status: 410 }) : Response.json(capture),
  );
  const reddit = createRedditAdapter({ fetch: upstream, now: () => now });
  const adapter: RedditAdapter = {
    ...reddit,
    async snapshot(...args) {
      const projected = await reddit.snapshot(...args);
      return {
        data: options.rawSnapshot ? { ...projected.data, posts, comments } : projected.data,
        provenance: { ...projected.provenance, fetchedAt: options.fetchedAt ?? projected.provenance.fetchedAt },
      };
    },
  };
  return {
    app: createApp({ nomad: async () => ({ count: 0, cities: [] }), reddit: () => adapter }),
    upstream,
    revoke: () => {
      removed = true;
    },
    expire: () => {
      now = new Date(capture.expiresAt);
    },
  };
}

describe("exact public Reddit capture routes", () => {
  it("uses the capture revision and shared UI search, filters, sort and pagination", async () => {
    const { app, upstream } = setup();
    const url = `${path}/posts?v=${v}&q=needle&label=Tooling&score=1..25&sort=score:asc&limit=1`;
    const response = await app.request(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const result = await response.json();
    expect(result).toMatchObject({
      rows: [{ id: "low", score: 4 }],
      filters: { q: "needle", facets: { label: ["Tooling"] }, ranges: { score: { min: 1, max: 25 } } },
      total: 2,
      limit: 1,
      offset: 0,
      capture: { expiresAt: capture.expiresAt, coverage: { status: capture.coverage.status }, window: capture.window },
      provenance: { revision: capture.source.revision, collectedAt: capture.capturedAt },
    });
    expect(JSON.stringify(result)).not.toContain("list body");
    expect(upstream.mock.calls).toHaveLength(1);
    const next = await app.request(`${url}&offset=1`);
    expect(await next.json()).toMatchObject({ rows: [{ id: "high" }], offset: 1 });
    expect((await app.request(`${path}/posts`)).status).toBe(400);
    expect(upstream.mock.calls).toHaveLength(2);
  });

  it("opens a post and pages only its retained comments, without author fields", async () => {
    const { app } = setup({ rawSnapshot: true });
    const response = await app.request(`${path}/posts/high?v=${v}&offset=1&limit=1`);
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({
      post: { id: "high", body: "exact body" },
      comments: [{ id: "reply", postId: "high", parentId: "t1_first", depth: 1 }],
      retainedComments: 2,
      offset: 1,
      provenance: { revision: capture.source.revision },
    });
    expect(JSON.stringify(data)).not.toContain("private-author");
    expect(JSON.stringify(data)).not.toContain("different thread");
    const firstPage = await app.request(`${path}/posts/high?v=${v}&offset=0&limit=1`);
    const firstCommentBody = await firstPage.text();
    expect(JSON.parse(firstCommentBody)).toMatchObject({ comments: [{ id: "first", parentId: "t3_high" }] });
    expect(firstCommentBody).not.toContain("private-author");
    const searchResult = await app.request(`${path}/posts?v=${v}&q=second&limit=`);
    const searchBody = await searchResult.text();
    expect(JSON.parse(searchBody)).toMatchObject({ rows: [{ id: "high" }], limit: 25 });
    expect(searchBody).not.toContain("private-author");
    expect((await app.request(`${path}/posts/missing?v=${v}`)).status).toBe(404);
  });

  it("downloads only matching posts and all retained comments with provenance", async () => {
    const { app } = setup();
    const prepared = await app.request(`${path}/export/posts?v=${v}&format=json&q=Needle&score=20..`);
    expect(prepared.status).toBe(200);
    const postInfo = (await prepared.json()) as { data: { downloadUrl: string } };
    expect(postInfo).toMatchObject({ data: { format: "json", kind: "posts", rowCount: 1 } });
    const target = new URL(postInfo.data.downloadUrl);
    expect(target.origin).toBe("https://data.highsignal.app");
    expect(target.searchParams.get("v")).toBe(v);
    expect(target.searchParams.get("q")).toBe("Needle");
    const response = await app.request(target.pathname + target.search);
    expect(response.headers.get("content-disposition")).toContain("-posts.json");
    const downloaded = await response.json();
    expect(downloaded).toMatchObject({
      rows: [{ id: "high", body: "exact body", revision: capture.source.revision }],
      meta: { revision: capture.source.revision, capture: { expiresAt: capture.expiresAt } },
    });
    expect(JSON.stringify(downloaded)).not.toContain("different thread");
    const commentLink = await app.request(`${path}/export/comments?v=${v}&q=not-retained`);
    const commentInfo = (await commentLink.json()) as { data: { downloadUrl: string } };
    expect(commentInfo).toMatchObject({ data: { format: "csv", kind: "comments", rowCount: 3 } });
    const commentsTarget = new URL(commentInfo.data.downloadUrl);
    expect(commentsTarget.searchParams.has("q")).toBe(false);
    const commentDownload = await app.request(commentsTarget.pathname + commentsTarget.search);
    expect(commentDownload.headers.get("content-type")).toContain("text/csv");
    const csv = await commentDownload.text();
    expect(csv).toContain("t1_first");
    expect(csv).toContain("different thread");
    expect(csv).toContain(capture.source.revision);
    expect(csv).not.toContain("private-author");
  });

  it("refetches at download and fails closed on revocation and elapsed expiry", async () => {
    const revoked = setup();
    const prepared = await revoked.app.request(`${path}/export/comments?v=${v}`);
    expect(prepared.status).toBe(200);
    const exportInfo = (await prepared.json()) as { data: { downloadUrl: string } };
    const file = new URL(exportInfo.data.downloadUrl);
    revoked.revoke();
    const denied = await revoked.app.request(file.pathname + file.search);
    expect(denied.status).toBe(410);
    expect(denied.headers.get("cache-control")).toBe("no-store");
    expect(await denied.json()).toMatchObject({ error: "revision-removed" });
    expect(revoked.upstream.mock.calls).toHaveLength(2);

    const expired = setup();
    expired.expire();
    const response = await expired.app.request(`${path}/posts?v=${v}`);
    expect(response.status).toBe(410);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ error: "expired" });
    const invalidTime = setup({ fetchedAt: "invalid" });
    const invalid = await invalidTime.app.request(`${path}/posts?v=${v}`);
    expect(invalid.status).toBe(410);
    expect(await invalid.json()).toMatchObject({ error: "expired" });
  });
});
