import "dotenv/config";
const base = new URL(
  process.env.DATABASE_URL ||
    "postgres://virallens:local-development@localhost:5432/virallens",
);
base.pathname = base.pathname + "_test";
export const testDatabaseURL = process.env.TEST_DATABASE_URL || base.toString();
if (!new URL(testDatabaseURL).pathname.endsWith("_test"))
  throw new Error("Integration tests require a database name ending in _test.");
