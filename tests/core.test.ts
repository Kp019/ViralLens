import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { chunkPages, extractPdf } from "../apps/worker/src/extract.js";
import { validateClaims, type Evidence } from "../apps/api/src/retrieval.js";
import { credentials, questionSchema } from "../packages/contracts/index.js";
const source: Evidence = {
  id: "source-1",
  document_id: "doc-1",
  name: "Policy.pdf",
  version: 2,
  page: 3,
  content: "The cancellation notice period is 30 days.",
  score: 1,
  embedding_model: null,
};
test("grounding rejects unknown citations, invented quotes and invalid output", () => {
  for (const value of [
    null,
    {},
    {
      claims: [
        { text: "30 days", sourceId: "other", quote: "cancellation notice" },
      ],
      abstained: false,
    },
    {
      claims: [
        {
          text: "60 days",
          sourceId: "source-1",
          quote: "notice period is 60 days",
        },
      ],
      abstained: false,
    },
  ])
    assert.equal(validateClaims(value, [source]).abstained, true);
});
test("valid evidence produces page citation and an explicit claim marker", () => {
  const result = validateClaims(
    {
      claims: [
        {
          text: "The notice period is 30 days.",
          sourceId: "source-1",
          quote: "notice period is 30 days.",
        },
      ],
      abstained: false,
    },
    [source],
  );
  assert.equal(result.abstained, false);
  assert.match(result.text, /\[1\]/);
  assert.equal(result.citations[0].page, 3);
});
test("chunking never crosses source pages and bounds large lines", () => {
  const chunks = chunkPages(
    [
      { page: 1, text: "a".repeat(4000) },
      { page: 2, text: "second page" },
    ],
    1800,
  );
  assert.equal(chunks.length, 4);
  assert(chunks.every((c) => c.content.length <= 1800));
  assert.equal(chunks[3].page, 2);
});
test("digital PDF preserves table row geometry and page provenance", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage();
  p.drawText("Service       Price       Renewal", {
    x: 50,
    y: 700,
    font,
    size: 12,
  });
  p.drawText("Standard      $20         Monthly", {
    x: 50,
    y: 670,
    font,
    size: 12,
  });
  const parsed = await extractPdf(await doc.save());
  assert.equal(parsed.total, 1);
  assert.match(parsed.pages[0].text, /Standard.*\$20.*Monthly/);
  assert.equal(parsed.pages[0].page, 1);
});
test("empty and encrypted-like malformed PDFs fail explicitly", async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  await assert.rejects(extractPdf(await doc.save()), /OCR/);
  await assert.rejects(extractPdf(new TextEncoder().encode("%PDF-broken")));
});
test("boundary validation rejects weak passwords and overlong questions", () => {
  assert.equal(
    credentials.safeParse({ email: "test@example.com", password: "short" })
      .success,
    false,
  );
  assert.equal(
    questionSchema.safeParse({ question: "a".repeat(2001) }).success,
    false,
  );
});

test("partial PDFs identify unreadable pages and oversized page counts fail", async () => {
  const partial = await PDFDocument.create();
  const font = await partial.embedFont(StandardFonts.Helvetica);
  partial
    .addPage()
    .drawText("Readable policy content with a clear source page.", {
      x: 40,
      y: 700,
      font,
      size: 12,
    });
  partial.addPage();
  const result = await extractPdf(await partial.save());
  assert.deepEqual(result.excluded, [2]);
  assert.equal(result.pages[0].page, 1);
  const long = await PDFDocument.create();
  for (let i = 0; i < 201; i++) long.addPage();
  await assert.rejects(extractPdf(await long.save()), /200-page/);
});

test("model statements about missing evidence become explicit abstentions", () => {
  const result = validateClaims(
    {
      abstained: false,
      claims: [
        {
          text: "No health insurance provider information is provided in the evidence.",
          sourceId: "source-1",
          quote: source.content,
        },
      ],
    },
    [source],
  );
  assert.equal(result.abstained, true);
  assert.equal(result.citations.length, 0);
});
