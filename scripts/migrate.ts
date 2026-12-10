import { readFile } from "node:fs/promises";
import { pool } from "../apps/api/src/db.js";
try {
  await pool.query(
    await readFile(new URL("../db/001_initial.sql", import.meta.url), "utf8"),
  );
  console.log("Database ready.");
} finally {
  await pool.end();
}
