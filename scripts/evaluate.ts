/** Local-only synthetic RAG evaluation. Run with npm run eval after models are ready. */
import { randomUUID } from "node:crypto";
import { writeFile, mkdir } from "node:fs/promises";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { testDatabaseURL } from "./test-config.js";
process.env.DATABASE_URL = testDatabaseURL;
const { pool } = await import("../apps/api/src/db.js");
const { runOne } = await import("../apps/worker/src/worker.js");
const { answerQuestion } = await import("../apps/api/src/retrieval.js");
const { modelStatus } = await import("../apps/api/src/ai.js");
const corpus = [
  {
    name: "Cancellation policy.pdf",
    text: [
      "Cancellation policy",
      "Customers must provide 30 days of written notice.",
      "Refund requests must arrive within 14 days of purchase.",
      "The cancellation fee is 25 dollars.",
      "Support is available Monday through Friday.",
    ],
    questions: [
      ["How many days of cancellation notice are required?", "30"],
      ["What is the refund request deadline?", "14"],
      ["What is the cancellation fee?", "25"],
      ["When is support available?", "Monday"],
      ["What kind of cancellation notice is required?", "written"],
    ],
  },
  {
    name: "Workplace manual.pdf",
    text: [
      "Workplace manual",
      "Employees may work remotely 3 days each week.",
      "Annual leave allowance is 22 days.",
      "Expense reports must be submitted within 10 days.",
      "The equipment budget is 500 dollars per employee.",
    ],
    questions: [
      ["How many remote work days are allowed each week?", "3"],
      ["How many annual leave days are available?", "22"],
      ["When must expense reports be submitted?", "10"],
      ["What is the equipment budget?", "500"],
      ["Is the equipment budget per employee?", "employee"],
    ],
  },
  {
    name: "Service pricing.pdf",
    text: [
      "Service pricing table",
      "Plan       Monthly price       Storage",
      "Basic      12 dollars          20 GB",
      "Plus       30 dollars          100 GB",
      "Enterprise 90 dollars          500 GB",
    ],
    questions: [
      ["What is the Basic plan monthly price?", "12"],
      ["How much storage comes with Plus?", "100"],
      ["What is the Enterprise monthly price?", "90"],
      ["How much storage comes with Basic?", "20"],
      ["What is the Plus monthly price?", "30"],
    ],
  },
  {
    name: "Maintenance schedule.pdf",
    text: [
      "Maintenance schedule",
      "Air filters must be replaced every 90 days.",
      "Safety inspections occur every 6 months.",
      "The emergency contact number is 555-0142.",
      "Generators must be tested every 30 days.",
    ],
    questions: [
      ["How often are air filters replaced?", "90"],
      ["How often are safety inspections performed?", "6"],
      ["What is the emergency contact number?", "555-0142"],
      ["How often must generators be tested?", "30"],
      ["Which item is replaced every 90 days?", "filter"],
    ],
  },
  {
    name: "Conference guide.pdf",
    text: [
      "Conference guide",
      "Registration opens at 08:30.",
      "The keynote begins at 09:15 in Hall B.",
      "Lunch is served at 12:00.",
      "The event ends at 17:00.",
    ],
    questions: [
      ["When does registration open?", "08:30"],
      ["Where is the keynote?", "Hall B"],
      ["When is lunch served?", "12:00"],
      ["When does the event end?", "17:00"],
      ["When does the keynote begin?", "09:15"],
    ],
  },
];
const owner = randomUUID();
const results: unknown[] = [];
const outputPath = process.env.EVAL_QUESTION
  ? "output/evaluation/targeted-regression.json"
  : "output/evaluation/results.json";
try {
  const status = await modelStatus();
  if (!status.ready)
    throw new Error(
      "Both local models must be installed before live evaluation.",
    );
  await mkdir("output/evaluation", { recursive: true });
  const persist = async () =>
    writeFile(
      outputPath,
      JSON.stringify(
        {
          date: new Date().toISOString(),
          model: status.model,
          note: "Synthetic smoke evaluation; expected-term checks do not establish complete semantic support.",
          results,
        },
        null,
        2,
      ),
    );
  await pool.query(
    "INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)",
    [owner, `eval-${owner}@example.test`, "not-a-login-hash"],
  );
  await pool.query("INSERT INTO account_state(owner_id) VALUES($1)", [owner]);
  const ids: string[] = [];
  for (const item of corpus) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage();
    item.text.forEach((line, i) =>
      page.drawText(line, { x: 45, y: 740 - i * 25, size: 12, font }),
    );
    const bytes = Buffer.from(await doc.save());
    const id = randomUUID();
    ids.push(id);
    await pool.query(
      "INSERT INTO documents(id,owner_id,name) VALUES($1,$2,$3)",
      [id, owner, item.name],
    );
    await pool.query(
      "INSERT INTO versions(id,owner_id,document_id,version,status,bytes,size) VALUES($1,$2,$3,1,'queued',$4,$5)",
      [randomUUID(), owner, id, bytes, bytes.length],
    );
    await runOne();
  }
  for (let i = 0; i < corpus.length; i++)
    for (const [question, expected] of corpus[i].questions) {
      if (process.env.EVAL_QUESTION && question !== process.env.EVAL_QUESTION)
        continue;
      const start = Date.now();
      const answer = await answerQuestion(owner, question, ids[i], "ollama");
      const pass =
        !answer.abstained &&
        answer.text.toLowerCase().includes(expected.toLowerCase()) &&
        answer.citations.length > 0;
      results.push({
        document: corpus[i].name,
        question,
        expected,
        pass,
        milliseconds: Date.now() - start,
        answer,
      });
      await persist();
      console.log(
        JSON.stringify({
          question,
          pass,
          ms: Date.now() - start,
          answer: pass ? undefined : answer,
        }),
      );
    }
  for (const question of [
    "What is the CEO’s home address?",
    "What was the company profit last year?",
    "What is the Wi-Fi password?",
    "Which health insurance provider is used?",
    "What are the weekend overtime rates?",
  ]) {
    if (process.env.EVAL_QUESTION && question !== process.env.EVAL_QUESTION)
      continue;
    const start = Date.now();
    const answer = await answerQuestion(owner, question, undefined, "ollama");
    results.push({
      question,
      expected: "abstain",
      pass: answer.abstained,
      milliseconds: Date.now() - start,
      answer,
    });
    await persist();
    console.log(
      JSON.stringify({
        question,
        pass: answer.abstained,
        ms: Date.now() - start,
      }),
    );
  }
  await mkdir("output/evaluation", { recursive: true });
  await writeFile(
    outputPath,
    JSON.stringify(
      {
        date: new Date().toISOString(),
        model: status.model,
        note: "Synthetic smoke evaluation, not an unseen real-world benchmark. Expected-term checks do not establish complete semantic support.",
        results,
      },
      null,
      2,
    ),
  );
  console.log(`Evaluation written to ${outputPath}`);
} finally {
  await pool.query("DELETE FROM documents WHERE owner_id=$1", [owner]);
  await pool.query("DELETE FROM messages WHERE owner_id=$1", [owner]);
  await pool.query("DELETE FROM account_state WHERE owner_id=$1", [owner]);
  await pool.query("DELETE FROM users WHERE id=$1", [owner]);
  await pool.end();
}
