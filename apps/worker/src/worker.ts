import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { pool, transaction } from "../../api/src/db.js";
import { config } from "../../api/src/config.js";
import { embed } from "../../api/src/ai.js";
import { chunkPages, type PageText } from "./extract.js";
let stopping = false;
process.on("SIGTERM", () => {
  stopping = true;
});
process.on("SIGINT", () => {
  stopping = true;
});
export function parseIsolated(
  bytes: Buffer,
): Promise<{ pages: PageText[]; excluded: number[]; total: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--max-old-space-size=384",
        "--import",
        "tsx",
        fileURLToPath(new URL("./parse-child.ts", import.meta.url)),
      ],
      { env: { PATH: process.env.PATH }, stdio: ["pipe", "pipe", "pipe"] },
    );
    let out = "",
      err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(
        new Error("PDF processing exceeded 60 seconds. Try a smaller PDF."),
      );
    }, 60000);
    child.stdout.on("data", (data) => {
      out += String(data);
      if (out.length > 8_000_000) {
        child.kill("SIGKILL");
        reject(new Error("PDF text exceeds extraction limit."));
      }
    });
    child.stderr.on("data", (data) => {
      err = (err + String(data)).slice(-1000);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0)
        reject(
          new Error(
            err.includes("OCR")
              ? "No readable text found. Scanned PDFs need OCR."
              : err.includes("200-page")
                ? "This PDF exceeds the 200-page limit."
                : "Unable to read this PDF. It may be encrypted, malformed, or too complex.",
          ),
        );
      else {
        try {
          resolve(JSON.parse(out.slice(out.indexOf("{"))));
        } catch {
          reject(new Error("Could not extract text from this PDF."));
        }
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(bytes);
  });
}
export async function runOne() {
  const job = await transaction(async (db) => {
    const { rows } = await db.query(
      `SELECT v.* FROM versions v JOIN documents d ON d.id=v.document_id AND d.current_version=v.version WHERE (v.status='queued' OR (v.status='processing' AND v.lease_until<now())) AND v.attempts<3 ORDER BY v.created_at FOR UPDATE OF v SKIP LOCKED LIMIT 1`,
    );
    if (!rows[0]) return null;
    await db.query(
      "UPDATE versions SET status='processing',attempts=attempts+1,lease_until=now()+interval '15 minutes' WHERE id=$1",
      [rows[0].id],
    );
    return rows[0];
  });
  if (!job) return false;
  try {
    const parsed = await parseIsolated(job.bytes);
    const chunks = chunkPages(parsed.pages);
    const indexingStarted = Date.now();
    let vectors: number[][] = [];
    if (config.AI_MODE === "ollama") {
      try {
        for (let i = 0; i < chunks.length; i += 8) {
          if (Date.now() - indexingStarted > 8 * 60_000)
            throw new Error("Indexing budget exceeded");
          vectors.push(
            ...(await embed(
              chunks
                .slice(i, i + 8)
                .map((c) => `search_document: ${c.content}`),
            )),
          );
        }
      } catch {
        vectors = [];
      }
    }
    await transaction(async (db) => {
      // Serialize against replacement/deletion using the same account lock order as APIs.
      await db.query(
        "SELECT revision FROM account_state WHERE owner_id=$1 FOR UPDATE",
        [job.owner_id],
      );
      const current = await db.query(
        "SELECT d.id FROM documents d JOIN versions v ON v.document_id=d.id WHERE v.id=$1 AND d.current_version=v.version FOR UPDATE OF d",
        [job.id],
      );
      if (!current.rowCount) return;
      await db.query("DELETE FROM chunks WHERE version_id=$1", [job.id]);
      for (let i = 0; i < chunks.length; i++)
        await db.query(
          "INSERT INTO chunks(id,owner_id,document_id,version_id,page,ordinal,content,embedding,embedding_model) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          [
            randomUUID(),
            job.owner_id,
            job.document_id,
            job.id,
            chunks[i].page,
            i,
            chunks[i].content,
            vectors[i] ? JSON.stringify(vectors[i]) : null,
            vectors[i] ? config.EMBEDDING_MODEL : null,
          ],
        );
      await db.query(
        "UPDATE versions SET status=$2,pages=$3,excluded_pages=$4,lease_until=NULL,error=$5 WHERE id=$1",
        [
          job.id,
          parsed.excluded.length ? "partial" : "ready",
          parsed.total,
          parsed.excluded,
          vectors.length || config.AI_MODE === "extractive"
            ? null
            : "Semantic indexing unavailable. Keyword retrieval remains available; retry indexing after local models are ready.",
        ],
      );
      await db.query("DELETE FROM versions WHERE document_id=$1 AND id<>$2", [
        job.document_id,
        job.id,
      ]);
      await db.query(
        "UPDATE account_state SET revision=revision+1 WHERE owner_id=$1",
        [job.owner_id],
      );
      await db.query("DELETE FROM messages WHERE owner_id=$1", [job.owner_id]);
    });
    console.log(
      JSON.stringify({
        event: "ingestion_complete",
        jobId: job.id,
        chunks: chunks.length,
      }),
    );
  } catch (e) {
    await pool.query(
      "UPDATE versions SET status='failed',error=$2,lease_until=NULL WHERE id=$1",
      [job.id, e instanceof Error ? e.message : "Processing failed."],
    );
    console.log(JSON.stringify({ event: "ingestion_failed", jobId: job.id }));
  }
  return true;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log("Local document worker started.");
  while (!stopping) {
    try {
      if (!(await runOne())) await new Promise((r) => setTimeout(r, 1500));
      await pool.query(
        "UPDATE versions SET status='failed',error='Processing stopped repeatedly. Please retry.',lease_until=NULL WHERE status='processing' AND lease_until<now() AND attempts>=3",
      );
    } catch {
      console.error("Worker database operation failed; retrying.");
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  await pool.end();
}
