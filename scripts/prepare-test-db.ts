import pg from "pg";
import { readFile } from "node:fs/promises";
import { testDatabaseURL } from "./test-config.js";
const url = new URL(testDatabaseURL);
const name = url.pathname.slice(1);
if (!/^[a-zA-Z0-9_]+$/.test(name))
  throw new Error("Invalid test database name");
url.pathname = "/postgres";
const admin = new pg.Client({ connectionString: url.toString() });
try {
  await admin.connect();
  if (
    !(await admin.query("SELECT 1 FROM pg_database WHERE datname=$1", [name]))
      .rowCount
  )
    await admin.query(`CREATE DATABASE "${name}"`);
} finally {
  await admin.end();
}
const client = new pg.Client({ connectionString: testDatabaseURL });
try {
  await client.connect();
  await client.query(
    await readFile(new URL("../db/001_initial.sql", import.meta.url), "utf8"),
  );
  console.log("Isolated test database ready.");
} finally {
  await client.end();
}
