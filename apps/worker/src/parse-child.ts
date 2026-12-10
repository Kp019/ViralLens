import { extractPdf } from "./extract.js";
const chunks: Buffer[] = [];
let size = 0;
for await (const chunk of process.stdin) {
  size += chunk.length;
  if (size > 20 * 1024 * 1024) throw new Error("File too large");
  chunks.push(chunk);
}
try {
  const data = await extractPdf(new Uint8Array(Buffer.concat(chunks)));
  process.stdout.write(JSON.stringify(data));
} catch (e) {
  process.stderr.write(
    e instanceof Error ? e.message : "PDF extraction failed",
  );
  process.exitCode = 1;
}
