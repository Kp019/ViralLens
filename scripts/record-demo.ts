import { chromium, expect } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { mkdir } from "node:fs/promises";
async function pdf(days: number) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc
    .addPage()
    .drawText(
      `Cancellation policy. Customers must provide ${days} days of written notice.`,
      { x: 40, y: 700, font, size: 12 },
    );
  return Buffer.from(await doc.save());
}
await mkdir("output/demo", { recursive: true });
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
  args: ["--no-sandbox"],
  slowMo: 250,
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  recordVideo: {
    dir: "/tmp/virallens-demo-recording",
    size: { width: 1280, height: 800 },
  },
});
const page = await context.newPage();
const video = page.video();
try {
  await page.goto("http://localhost:3000");
  await page
    .getByLabel("Email address")
    .fill(`demo-${Date.now()}@example.test`);
  await page
    .getByLabel("Password", { exact: true })
    .fill("local demonstration 12345");
  await page
    .getByRole("button", { name: "Create account", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Your documents", exact: true }),
  ).toBeVisible();
  await page
    .locator("input[type=file]")
    .setInputFiles({
      name: "Cancellation policy.pdf",
      mimeType: "application/pdf",
      buffer: await pdf(30),
    });
  await expect(page.getByText("Ready to ask", { exact: true })).toBeVisible({
    timeout: 120000,
  });
  await page.waitForTimeout(1200);
  await page.getByRole("button", { name: "Ask document", exact: true }).click();
  await page.getByLabel("Answer mode").selectOption("ollama");
  await page
    .getByLabel("Ask a question about your documents")
    .fill("How many days of cancellation notice are required?");
  await page.getByRole("button", { name: "Send question" }).click();
  await expect(page.locator(".answer-text").last()).toContainText("30", {
    timeout: 180000,
  });
  await expect(page.locator(".citations button")).toHaveCount(1);
  await page.waitForTimeout(1500);
  await page.locator(".citations button").click();
  await page.waitForTimeout(1800);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Documents/ }).click();
  await page
    .getByRole("button", { name: "Replace Cancellation policy.pdf" })
    .click();
  await page
    .locator("input[type=file]")
    .setInputFiles({
      name: "Cancellation policy.pdf",
      mimeType: "application/pdf",
      buffer: await pdf(60),
    });
  await expect(page.getByText("Version 2", { exact: true })).toBeVisible();
  await expect(page.getByText("Ready to ask", { exact: true })).toBeVisible({
    timeout: 120000,
  });
  await page.getByRole("button", { name: "Ask document", exact: true }).click();
  await expect(page.locator(".exchange")).toHaveCount(0);
  await page
    .getByLabel("Ask a question about your documents")
    .fill("How many days of cancellation notice are required?");
  await page.getByRole("button", { name: "Send question" }).click();
  await expect(page.locator(".answer-text").last()).toContainText("60", {
    timeout: 180000,
  });
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: /^Documents/ }).click();
  await page
    .getByRole("button", { name: "Delete Cancellation policy.pdf" })
    .click();
  await page.waitForTimeout(1200);
  await page
    .getByRole("button", { name: "Delete document", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Your next answer starts here." }),
  ).toBeVisible();
  await page.waitForTimeout(1000);
  await page.goto("about:blank");
  await page.setContent(
    `<main style="font:22px/1.7 Arial;color:#20392e;background:#edf3eb;padding:90px;height:800px;box-sizing:border-box"><p style="font-size:14px;letter-spacing:3px">VIRALLENS · THE DECISION TO DEFEND</p><h1 style="font:50px/1.15 Georgia;max-width:850px">Current evidence matters more than retained conversation history.</h1><p style="max-width:850px">Replacing or deleting a document invalidates its evidence and clears history. A corpus revision check rejects answers generated from an older state.</p><p style="max-width:850px">Raw PDFs and derived evidence live in one local database, so removal is transactional. Nothing is sent to a cloud model.</p></main>`,
  );
  await page.waitForTimeout(9000);
} finally {
  await context.close();
  await video?.saveAs("output/demo/virallens-local-ai.webm");
  await browser.close();
}
console.log("Recorded output/demo/virallens-local-ai.webm");
