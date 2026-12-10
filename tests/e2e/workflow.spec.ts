import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { randomUUID } from "node:crypto";
async function pdf(days: number) {
  const d = await PDFDocument.create();
  const font = await d.embedFont(StandardFonts.Helvetica);
  d.addPage().drawText(
    `Cancellation requires ${days} days of written notice.`,
    { x: 40, y: 700, font, size: 12 },
  );
  return Buffer.from(await d.save());
}
async function accessible(page: import("@playwright/test").Page) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(
    result.violations.map((v) => ({
      id: v.id,
      nodes: v.nodes.map((n) => n.target),
    })),
  ).toEqual([]);
}
test("desktop and mobile: signup, upload, evidence, replace, delete, logout", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Make room for clarity." }),
  ).toBeVisible();
  await accessible(page);
  await page.screenshot({ path: "/tmp/virallens-auth.png", fullPage: true });
  await page
    .getByLabel("Email address")
    .fill(`browser-${randomUUID()}@example.test`);
  await page
    .getByLabel("Password", { exact: true })
    .fill("private local test 12345");
  await page
    .getByRole("button", { name: "Create account", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Your documents", exact: true }),
  ).toBeVisible();
  await accessible(page);
  await page.screenshot({
    path: "/tmp/virallens-library-empty.png",
    fullPage: true,
  });
  await page.locator("input[type=file]").setInputFiles({
    name: "Cancellation policy.pdf",
    mimeType: "application/pdf",
    buffer: await pdf(30),
  });
  await expect(page.getByText("Ready to ask", { exact: true })).toBeVisible({
    timeout: 90000,
  });
  await page.screenshot({ path: "/tmp/virallens-library.png", fullPage: true });
  await page.getByRole("button", { name: "Ask document", exact: true }).click();
  await page.getByLabel("Answer mode").selectOption("extractive");
  await page
    .getByLabel("Ask a question about your documents")
    .fill("What is the cancellation notice?");
  await page.getByRole("button", { name: "Send question" }).click();
  await expect(page.locator(".exchange blockquote")).toContainText("30 days");
  await page.locator(".citations button").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await accessible(page);
  await page.screenshot({ path: "/tmp/virallens-source.png" });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(page.locator(".citations button")).toBeFocused();
  await accessible(page);
  await page.screenshot({ path: "/tmp/virallens-chat.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await accessible(page);
  await page.screenshot({ path: "/tmp/virallens-mobile.png", fullPage: true });
  await page.getByRole("button", { name: /^Documents/ }).click();
  await page
    .getByRole("button", { name: "Replace Cancellation policy.pdf" })
    .click();
  await page.locator("input[type=file]").setInputFiles({
    name: "Cancellation policy.pdf",
    mimeType: "application/pdf",
    buffer: await pdf(60),
  });
  await expect(page.getByText("Ready to ask", { exact: true })).toBeVisible({
    timeout: 90000,
  });
  await expect(page.getByText("Version 2", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Ask document", exact: true }).click();
  await expect(page.locator(".exchange")).toHaveCount(0);
  await page
    .getByLabel("Ask a question about your documents")
    .fill("What is the cancellation notice?");
  await page.getByRole("button", { name: "Send question" }).click();
  await expect(page.locator(".exchange blockquote")).toContainText("60 days");
  await page.getByRole("button", { name: /^Documents/ }).click();
  await page
    .getByRole("button", { name: "Delete Cancellation policy.pdf" })
    .click();
  await accessible(page);
  await page
    .getByRole("button", { name: "Delete document", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Your next answer starts here." }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(
    page.getByRole("button", { name: "Create account", exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
  if (process.env.RECORD_DEMO) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.setContent(
      `<main style="font:22px/1.7 Arial;color:#20392e;background:#edf3eb;padding:100px;height:800px;box-sizing:border-box"><p style="font-size:14px;letter-spacing:3px">VIRALLENS · THE DECISION TO DEFEND</p><h1 style="font:52px/1.15 Georgia;max-width:850px">Current evidence matters more than retained conversation history.</h1><p style="max-width:850px">Replacing or deleting a document invalidates its evidence and clears history. A corpus revision check rejects answers generated from an older state.</p><p style="max-width:850px">Raw PDFs and derived evidence live in one local database, so removal is transactional. Nothing is sent to a cloud model.</p></main>`,
    );
    await page.waitForTimeout(8000);
  }
});
