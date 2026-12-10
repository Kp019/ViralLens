import { test, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { randomUUID } from "node:crypto";
import { testDatabaseURL } from "../../scripts/test-config.js";
process.env.DATABASE_URL = testDatabaseURL;
process.env.AI_MODE = "extractive";
const { app } = await import("../../apps/api/src/app.js");
const { pool, tenant } = await import("../../apps/api/src/db.js");
const { runOne } = await import("../../apps/worker/src/worker.js");
const origin = "http://localhost:3000";
const accounts: string[] = [];
after(async () => {
  for (const owner of accounts) {
    await pool.query("DELETE FROM documents WHERE owner_id=$1", [owner]);
    await pool.query("DELETE FROM messages WHERE owner_id=$1", [owner]);
    await pool.query("DELETE FROM account_state WHERE owner_id=$1", [owner]);
    await pool.query("DELETE FROM users WHERE id=$1", [owner]);
  }
  await pool.end();
});
async function pdf(text: string) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage().drawText(text, { x: 40, y: 700, size: 12, font });
  return Buffer.from(await doc.save());
}
async function user() {
  const agent = request.agent(app);
  const email = `test-${randomUUID()}@example.test`;
  await agent
    .post("/api/auth/signup")
    .set("Origin", origin)
    .send({ email, password: "test password 12345" })
    .expect(201);
  const me = await agent.get("/api/me").expect(200);
  accounts.push(me.body.id);
  return { agent, id: me.body.id };
}
test("full lifecycle: private signup/upload/ask/cite/replace/delete/logout", async () => {
  const a = await user(),
    b = await user();
  await a.agent
    .post("/api/documents")
    .attach(
      "file",
      await pdf("Cancellation requires 30 days written notice."),
      "policy.pdf",
    )
    .expect(403);
  const upload = await a.agent
    .post("/api/documents")
    .set("Origin", origin)
    .attach(
      "file",
      await pdf("Cancellation requires 30 days written notice."),
      "policy.pdf",
    )
    .expect(202);
  const id = upload.body.id;
  assert.equal((await b.agent.get("/api/documents")).body.documents.length, 0);
  await b.agent.get(`/api/documents/${id}/file`).expect(404);
  await b.agent
    .delete(`/api/documents/${id}`)
    .set("Origin", origin)
    .expect(404);
  await b.agent
    .post(`/api/documents/${id}/versions`)
    .set("Origin", origin)
    .attach("file", await pdf("Unauthorized replacement content."), "bad.pdf")
    .expect(404);
  assert.equal(
    await tenant(
      b.id,
      async (db) =>
        (await db.query("SELECT * FROM documents WHERE id=$1", [id])).rowCount,
    ),
    0,
  );
  await runOne();
  let listing = await a.agent.get("/api/documents").expect(200);
  assert.equal(listing.body.documents[0].status, "ready");
  const answer = await a.agent
    .post("/api/chat")
    .set("Origin", origin)
    .send({ question: "What is the cancellation notice?", mode: "extractive" })
    .expect(200);
  assert.equal(answer.body.answer.abstained, false);
  const citation = answer.body.answer.citations[0];
  assert.match(citation.quote, /30 days/);
  await a.agent.get(`/api/citations/${citation.id}`).expect(200);
  await b.agent.get(`/api/citations/${citation.id}`).expect(404);
  const foreign = await b.agent
    .post("/api/chat")
    .set("Origin", origin)
    .send({
      question: "cancellation notice",
      documentId: id,
      mode: "extractive",
    })
    .expect(200);
  assert.equal(foreign.body.answer.abstained, true);
  await a.agent
    .post(`/api/documents/${id}/versions`)
    .set("Origin", origin)
    .attach(
      "file",
      await pdf("Cancellation requires 60 days written notice."),
      "policy.pdf",
    )
    .expect(202);
  await a.agent.get(`/api/citations/${citation.id}`).expect(404);
  assert.equal((await a.agent.get("/api/messages")).body.length, 0);
  const during = await a.agent
    .post("/api/chat")
    .set("Origin", origin)
    .send({ question: "cancellation notice", mode: "extractive" })
    .expect(200);
  assert.equal(during.body.answer.abstained, true);
  await runOne();
  const updated = await a.agent
    .post("/api/chat")
    .set("Origin", origin)
    .send({ question: "cancellation notice", mode: "extractive" })
    .expect(200);
  assert.match(updated.body.answer.citations[0].quote, /60 days/);
  assert.equal(updated.body.answer.citations[0].version, 2);
  await a.agent
    .delete(`/api/documents/${id}`)
    .set("Origin", origin)
    .expect(200);
  await a.agent.get(`/api/documents/${id}/file`).expect(404);
  assert.equal((await a.agent.get("/api/messages")).body.length, 0);
  for (const table of ["versions", "chunks"])
    assert.equal(
      (
        await pool.query(
          `SELECT count(*)::int n FROM ${table} WHERE document_id=$1`,
          [id],
        )
      ).rows[0].n,
      0,
    );
  assert.equal(await runOne(), false);
  listing = await a.agent.get("/api/documents");
  assert.equal(listing.body.documents.length, 0);
  await a.agent.post("/api/auth/logout").set("Origin", origin).expect(200);
  await a.agent.get("/api/documents").expect(401);
});
test("malformed upload and failed extraction surface actionable errors", async () => {
  const a = await user();
  await a.agent
    .post("/api/documents")
    .set("Origin", origin)
    .attach("file", Buffer.from("not pdf"), "bad.pdf")
    .expect(415);
  const upload = await a.agent
    .post("/api/documents")
    .set("Origin", origin)
    .attach("file", Buffer.from("%PDF-1.7 invalid content"), "bad.pdf")
    .expect(202);
  await runOne();
  const list = await a.agent.get("/api/documents");
  assert.equal(
    list.body.documents.find((d: { id: string }) => d.id === upload.body.id)
      .status,
    "failed",
  );
});
test("RLS denies reads without tenant context under application role", async () => {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SET LOCAL ROLE virallens_app");
    await db.query("SELECT set_config('app.owner_id','',true)");
    assert.equal((await db.query("SELECT * FROM documents")).rowCount, 0);
    await db.query("ROLLBACK");
  } finally {
    db.release();
  }
});

test("an answer in flight is discarded when the corpus is deleted", async () => {
  const { services } = await import("../../apps/api/src/app.js");
  const a = await user();
  const uploaded = await a.agent
    .post("/api/documents")
    .set("Origin", origin)
    .attach(
      "file",
      await pdf("Private evidence must not outlive its document."),
      "race.pdf",
    )
    .expect(202);
  const rev = (await a.agent.get("/api/documents")).body.revision;
  const original = services.answerQuestion;
  let release!: () => void;
  let started!: () => void;
  const began = new Promise<void>((resolve) => {
    started = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  services.answerQuestion = async () => {
    started();
    await wait;
    return {
      text: "Stale answer",
      citations: [],
      mode: "extractive",
      abstained: false,
      revision: rev,
    };
  };
  try {
    const pending = a.agent
      .post("/api/chat")
      .set("Origin", origin)
      .send({ question: "What does the evidence say?", mode: "extractive" })
      .then((r) => r);
    await began;
    await a.agent
      .delete(`/api/documents/${uploaded.body.id}`)
      .set("Origin", origin)
      .expect(200);
    release();
    assert.equal((await pending).status, 409);
    assert.equal((await a.agent.get("/api/messages")).body.length, 0);
  } finally {
    release();
    services.answerQuestion = original;
  }
});

test("deleting while a worker parses cannot resurrect document evidence", async () => {
  const a = await user();
  const upload = await a.agent
    .post("/api/documents")
    .set("Origin", origin)
    .attach(
      "file",
      await pdf("Pending private material must disappear after deletion."),
      "pending.pdf",
    )
    .expect(202);
  const id = upload.body.id;
  const running = runOne();
  for (let i = 0; i < 100; i++) {
    const row = await pool.query(
      "SELECT status FROM versions WHERE document_id=$1",
      [id],
    );
    if (row.rows[0]?.status === "processing") break;
    await new Promise((r) => setTimeout(r, 10));
  }
  await a.agent
    .delete(`/api/documents/${id}`)
    .set("Origin", origin)
    .expect(200);
  await running;
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int n FROM chunks WHERE document_id=$1",
        [id],
      )
    ).rows[0].n,
    0,
  );
  assert.equal((await a.agent.get("/api/documents")).body.documents.length, 0);
});

test("logout revokes a response that is still being generated", async () => {
  const { services } = await import("../../apps/api/src/app.js");
  const a = await user();
  const rev = (await a.agent.get("/api/documents")).body.revision;
  const original = services.answerQuestion;
  let release!: () => void;
  let started!: () => void;
  const began = new Promise<void>((r) => {
    started = r;
  });
  const wait = new Promise<void>((r) => {
    release = r;
  });
  services.answerQuestion = async () => {
    started();
    await wait;
    return {
      text: "Private response",
      citations: [],
      mode: "extractive",
      abstained: false,
      revision: rev,
    };
  };
  try {
    const pending = a.agent
      .post("/api/chat")
      .set("Origin", origin)
      .send({ question: "Read my private document", mode: "extractive" })
      .then((r) => r);
    await began;
    await a.agent.post("/api/auth/logout").set("Origin", origin).expect(200);
    release();
    assert.equal((await pending).status, 401);
  } finally {
    release();
    services.answerQuestion = original;
  }
});

test("natural-language table questions retrieve matching column and row terms", async () => {
  const a = await user();
  const upload = await a.agent
    .post("/api/documents")
    .set("Origin", origin)
    .attach(
      "file",
      await pdf(
        "Plan Monthly price Storage. Basic 12 dollars 20 GB. Plus 30 dollars 100 GB.",
      ),
      "pricing.pdf",
    )
    .expect(202);
  await runOne();
  const answer = await a.agent
    .post("/api/chat")
    .set("Origin", origin)
    .send({
      question: "How much storage comes with Basic?",
      documentId: upload.body.id,
      mode: "extractive",
    })
    .expect(200);
  assert.equal(answer.body.answer.abstained, false);
  assert.match(answer.body.answer.citations[0].quote, /20 GB/);
});
