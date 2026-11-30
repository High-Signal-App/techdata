import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/server/app";

const app = createApp({ nomad: async () => ({ count: 0, cities: [] }) });

afterEach(() => vi.unstubAllGlobals());

describe("TechData API App Health reporting", () => {
  it("reports a matched route template and final status using the request context", async () => {
    const ingest = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", ingest);
    const pending: Promise<unknown>[] = [];
    const executionContext = {
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
      passThroughOnException: () => {},
      props: undefined,
    };
    const response = await app.request(
      "/api/nomad/places/private-record?search=private-query",
      { headers: { Cookie: "private-cookie" } },
      { APP_HEALTH_INGEST_KEY: "ahk_test", APP_HEALTH_ENVIRONMENT: "staging" },
      executionContext,
    );
    expect(response.status).toBe(404);
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    expect(ingest).toHaveBeenCalledTimes(1);

    const [url, init] = ingest.mock.calls[0];
    expect(String(url)).toBe("https://ingest.sassmaker.com/v1/ingest");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer ahk_test");
    expect(typeof init?.body).toBe("string");
    const body = String(init?.body);
    expect(JSON.parse(body)).toMatchObject({
      environment: "staging",
      events: [{ method: "GET", route: "/api/nomad/places/:slug", status_code: 404, duration_ms: expect.any(Number) }],
    });
    expect(body).not.toContain("private-record");
    expect(body).not.toContain("private-query");
    expect(body).not.toContain("private-cookie");
  });

  it("stays idle without a key and serves the API during an ingest failure", async () => {
    const ingest = vi.fn(async () => new Response(null, { status: 403 }));
    vi.stubGlobal("fetch", ingest);
    const pending: Promise<unknown>[] = [];
    const executionContext = {
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
      passThroughOnException: () => {},
      props: undefined,
    };
    const unconfigured = await app.request("/api/health", {}, {}, executionContext);
    expect(await unconfigured.json()).toEqual({ ok: true });
    expect(pending).toHaveLength(0);
    expect(ingest).not.toHaveBeenCalled();

    const configured = await app.request("/api/health", {}, { APP_HEALTH_INGEST_KEY: "ahk_test" }, executionContext);
    expect(configured.status).toBe(200);
    expect(await configured.json()).toEqual({ ok: true });
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    expect(ingest).toHaveBeenCalledTimes(1);
  });
});
