import pg from "pg";
import { config } from "./config.js";
export const pool = new pg.Pool({
  connectionString: config.DATABASE_URL,
  max: 10,
});
export async function tenant<T>(
  owner: string,
  fn: (db: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SET LOCAL ROLE virallens_app");
    await db.query("SELECT set_config('app.owner_id',$1,true)", [owner]);
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}
export async function transaction<T>(
  fn: (db: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}
export async function revision(
  db: pg.PoolClient,
  lock: "SHARE" | "UPDATE" = "SHARE",
) {
  const { rows } = await db.query(
    `SELECT revision FROM account_state FOR ${lock}`,
  );
  return rows[0]?.revision as number;
}
export async function invalidate(db: pg.PoolClient) {
  await db.query("UPDATE account_state SET revision=revision+1");
  await db.query("DELETE FROM chat_sessions");
}
