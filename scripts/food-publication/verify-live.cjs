const { readFileSync } = require("node:fs");
const [health, catalog] = process.argv.slice(2).map((file) => JSON.parse(readFileSync(file, "utf8")));
if (
  health.readSource !== "d1" ||
  health.sourceComplete !== true ||
  !Number.isSafeInteger(health.products) ||
  health.products < 1 ||
  typeof health.latestPublishedAt !== "string" ||
  !health.latestPublishedAt
) {
  throw Error("The TechData health response does not identify a complete direct Food publication.");
}
if (
  catalog.provenance?.via !== "TechData direct Food catalog read" ||
  !Array.isArray(catalog.data?.products) ||
  catalog.data.products.length !== 1 ||
  catalog.data.pagination?.total !== health.products
) {
  throw Error("The TechData catalog and direct-source health counts disagree.");
}
