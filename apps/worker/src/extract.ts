import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
export type PageText = { page: number; text: string };
export async function extractPdf(
  bytes: Uint8Array,
): Promise<{ pages: PageText[]; excluded: number[]; total: number }> {
  const task = getDocument({
    data: bytes,
    useSystemFonts: true,
    disableFontFace: true,
  });
  const pdf = await task.promise;
  try {
    if (pdf.numPages > 200)
      throw new Error("This PDF exceeds the 200-page limit.");
    const pages: PageText[] = [];
    const excluded: number[] = [];
    for (let page = 1; page <= pdf.numPages; page++) {
      const data = await (await pdf.getPage(page)).getTextContent();
      const items = data.items.filter(
        (i): i is import("pdfjs-dist/types/src/display/api.js").TextItem =>
          "str" in i,
      );
      // Keep page geometry: group words by baseline then sort columns left-to-right.
      const lines: { y: number; items: typeof items }[] = [];
      for (const item of items) {
        if (!item.str.trim()) continue;
        let line = lines.find((l) => Math.abs(l.y - item.transform[5]) < 3);
        if (!line) {
          line = { y: item.transform[5], items: [] };
          lines.push(line);
        }
        line.items.push(item);
      }
      const text = lines
        .sort((a, b) => b.y - a.y)
        .map((l) =>
          l.items
            .sort((a, b) => a.transform[4] - b.transform[4])
            .map((i) => i.str)
            .join("  "),
        )
        .join("\n")
        .trim();
      if (text.replace(/\s/g, "").length < 25) {
        excluded.push(page);
        continue;
      }
      pages.push({ page, text });
    }
    if (!pages.length)
      throw new Error(
        "No readable text found. Scanned/image-only PDFs need OCR and are not supported in this release.",
      );
    return { pages, excluded, total: pdf.numPages };
  } finally {
    await task.destroy();
  }
}
export function chunkPages(pages: PageText[], limit = 1800) {
  return pages.flatMap((p) => {
    const chunks: { page: number; content: string }[] = [];
    let current = "";
    for (const line of p.text.split("\n")) {
      if (current.length + line.length > limit && current) {
        chunks.push({ page: p.page, content: current });
        current = "";
      }
      for (let i = 0; i < line.length; i += limit) {
        const part = line.slice(i, i + limit);
        if (current.length + part.length > limit) {
          chunks.push({ page: p.page, content: current });
          current = "";
        }
        current += (current ? "\n" : "") + part;
      }
    }
    if (current) chunks.push({ page: p.page, content: current });
    return chunks;
  });
}
