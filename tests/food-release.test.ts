import { describe, expect, it } from "vitest";
import {
  currentSource,
  FOOD_DATABASE,
  planConfig,
  validateCandidate,
  validatePublication,
} from "../scripts/food-release.mjs";

describe("Food release source", () => {
  const selection = { name: "FOOD_READ_SOURCE", type: "plain_text", text: "d1" };
  const binding = { name: FOOD_DATABASE.binding, type: "d1", id: FOOD_DATABASE.database_id };
  it("retains a verified mode across later releases and rejects divergent identities", () => {
    expect(currentSource([])).toBe("http");
    expect(currentSource([selection, binding])).toBe("d1");
    expect(() => currentSource([selection])).toThrow();
    expect(() => currentSource([selection, { ...binding, id: "another-database" }])).toThrow();
    expect(() => currentSource([{ ...selection, text: "unknown" }])).toThrow();
  });
  it("holds traffic until the exact candidate source and database have been proved", () => {
    const id = "01234567-1234-1234-1234-123456789abc",
      sha = "b".repeat(40);
    const exact = { id, tag: sha, foodBindings: [selection, binding] };
    expect(() => validateCandidate(exact, id, sha, "d1")).not.toThrow();
    for (const candidate of [
      { ...exact, id: binding.id },
      { ...exact, tag: "a".repeat(40) },
      { ...exact, foodBindings: [] },
      { ...exact, foodBindings: [{ ...selection, text: "http" }, binding] },
      { ...exact, foodBindings: [selection, { ...binding, id: "wrong" }] },
    ])
      expect(() => validateCandidate(candidate, id, sha, "d1")).toThrow();
    expect(() =>
      validateCandidate({ id, tag: sha, foodBindings: [{ ...selection, text: "http" }] }, id, sha, "http"),
    ).not.toThrow();
  });
  it("changes only the Food selection and binding in the completed Astro Worker", () => {
    const other = { binding: "PH_SEARCH_INDEX", database_name: "ph", database_id: "other" };
    const config = {
      name: "techdata",
      main: "entry.mjs",
      assets: { directory: "../client" },
      d1_databases: [other],
      vars: { SOME_VALUE: "existing" },
    };
    const direct = planConfig(config, "d1");
    expect(direct).toEqual({
      ...config,
      d1_databases: [other, FOOD_DATABASE],
      vars: { ...config.vars, FOOD_READ_SOURCE: "d1" },
    });
    expect(planConfig(direct, "d1")).toEqual(direct);
    expect(planConfig(direct, "http")).toEqual({ ...config, vars: { ...config.vars, FOOD_READ_SOURCE: "http" } });
    expect(() => planConfig({ ...config, name: "food" }, "d1")).toThrow();
    expect(() => planConfig({ ...config, d1_databases: [{ ...FOOD_DATABASE, database_id: "wrong" }] }, "d1")).toThrow();
  });
  it("requires a positive completed publication", () => {
    expect(validatePublication({ products: 2, complete: 1, published: "2026-12-04T12:00:00Z" }).products).toBe(2);
    expect(() => validatePublication({ products: 0, complete: 1, published: "2026-12-04T12:00:00Z" })).toThrow();
    expect(() => validatePublication({ products: 2, complete: 0, published: "2026-12-04T12:00:00Z" })).toThrow();
  });
});

describe("Food continuity", () => {
  it("skips disabled schedules but fails closed on missing producer evidence", async () => {
    const restore = require("../scripts/food-publication/restore-continuity.cjs");
    const context = { repo: { owner: "sample", repo: "food" }, payload: { repository: { default_branch: "main" } } };
    const workflow_runs = [4, 3].map((id) => ({
      id,
      head_branch: "main",
      path: ".github/workflows/food-source-sync.yml",
      head_repository: { full_name: "sample/food" },
      event: id === 4 ? "schedule" : "workflow_dispatch",
    }));
    let conclusion = "skipped";
    const scanned: number[] = [];
    const actions = {
      listWorkflowRuns: async ({ page }: { page: number }) => ({
        data: { workflow_runs: workflow_runs.slice(page - 1, page), total_count: 2 },
      }),
      listJobsForWorkflowRun: async () => ({ data: { jobs: [{ conclusion }] } }),
      listWorkflowRunArtifacts: async ({ run_id }: { run_id: number }) => {
        scanned.push(run_id);
        const artifact = { id: 77, name: "open-food-facts-continuity", digest: "sha256:" + "a".repeat(64) };
        return { data: { artifacts: run_id === 3 ? [artifact] : [] } };
      },
      downloadArtifact: async () => {
        throw Error("reached previous retained artifact");
      },
    };
    const input = { context, github: { rest: { actions } } };
    await expect(restore(input)).rejects.toThrow("reached previous retained artifact");
    expect(scanned).toEqual([4, 3]);
    conclusion = "success";
    scanned.length = 0;
    await expect(restore(input)).rejects.toThrow("no unique retained continuity ledger");
    expect(scanned).toEqual([4]);
  });
});
