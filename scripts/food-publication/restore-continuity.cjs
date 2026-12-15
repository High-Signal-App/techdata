// Resume from the last successful default-branch producer, including across the repository move.
const { createHash } = require("node:crypto");
const { mkdir, readFile, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const workflow = "food-source-sync.yml";
const path = ".github/workflows/" + workflow;
const seedDigest = "6047bf378e29e95f567e9f59f8226c1df81e4f9857aa5596fbf9f14c9b361b6a";

module.exports = async function restoreContinuity({ github, context }) {
  const { owner, repo } = context.repo;
  const branch =
    context.payload?.repository?.default_branch ?? (await github.rest.repos.get({ owner, repo })).data.default_branch;
  if (!branch) throw Error("Cannot verify the default branch for Food continuity.");
  async function* successfulRuns() {
    let seen = 0;
    for (let page = 1; ; page++) {
      const { data } = await github.rest.actions.listWorkflowRuns({
        owner,
        repo,
        workflow_id: workflow,
        branch,
        status: "success",
        per_page: 100,
        page,
      });
      for (const run of data.workflow_runs) {
        if (
          run.id !== context.runId &&
          run.head_branch === branch &&
          run.path === path &&
          run.head_repository?.full_name === owner + "/" + repo &&
          ["schedule", "workflow_dispatch"].includes(run.event)
        )
          yield run;
      }
      seen += data.workflow_runs.length;
      if (seen >= data.total_count) return;
      if (!data.workflow_runs.length) throw Error("Incomplete Food run history.");
    }
  }
  let bytes;
  let expected;
  let source;
  for await (const run of successfulRuns()) {
    const response = await github.rest.actions.listWorkflowRunArtifacts({ owner, repo, run_id: run.id, per_page: 100 });
    const matches = response.data.artifacts.filter((a) => a.name === "open-food-facts-continuity" && !a.expired);
    // A disabled schedule can finish successfully without running the producer.
    // Never silently replace an expired or missing real publication with an older ledger.
    if (!matches.length && run.event === "schedule") {
      const { data } = await github.rest.actions.listJobsForWorkflowRun({ owner, repo, run_id: run.id });
      if (data.jobs.length === 1 && data.jobs[0].conclusion === "skipped") continue;
    }
    if (matches.length !== 1) throw Error("The previous successful Food run has no unique retained continuity ledger.");
    const artifact = matches[0];
    if (!/^sha256:[0-9a-f]{64}$/.test(artifact.digest)) throw Error("Missing continuity digest.");
    const download = await github.rest.actions.downloadArtifact({
      owner,
      repo,
      artifact_id: artifact.id,
      archive_format: "zip",
    });
    bytes = Buffer.from(download.data);
    if (bytes.length !== artifact.size_in_bytes) throw Error("Continuity archive size differs.");
    expected = artifact.digest.slice(7);
    source = "TechData run " + run.id;
    break;
  }
  if (!bytes) {
    // Immutable original Nov 30 Food run 46413427863, Actions artifact 15374499741.
    bytes = await readFile(join(__dirname, "continuity-46413427863.zip"));
    expected = seedDigest;
    source = "original Food run 46413427863";
  }
  if (createHash("sha256").update(bytes).digest("hex") !== expected)
    throw Error("Continuity archive checksum differs.");
  await mkdir(".data", { recursive: true });
  await writeFile(".data/previous.zip", bytes);
  console.log("Verified continuity from " + source + " at SHA-256 " + expected);
};
