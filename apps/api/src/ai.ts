import { z } from "zod";
import { config } from "./config.js";
export async function ollama(
  path: string,
  body: unknown,
  timeout = 330000,
): Promise<unknown> {
  const response = await fetch(`${config.OLLAMA_URL}/api/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok)
    throw new Error(
      "Local model unavailable. Check Ollama and model downloads.",
    );
  return response.json();
}
export async function ollamaStream(
  path: string,
  body: unknown,
  onContent: (content: string) => void,
  timeout = 330000,
): Promise<unknown> {
  const response = await fetch(`${config.OLLAMA_URL}/api/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...(body as Record<string, unknown>), stream: true }),
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok || !response.body)
    throw new Error("Local model unavailable. Check Ollama and model downloads.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let content = "";
  const consume = (line: string) => {
    if (!line.trim()) return;
    const record = JSON.parse(line) as {
      error?: string;
      message?: { content?: string };
    };
    if (record.error) throw new Error(record.error);
    const delta = record.message?.content;
    if (delta) {
      content += delta;
      onContent(delta);
    }
  };
  while (true) {
    const { done, value } = await reader.read();
    pending += decoder.decode(value, { stream: !done });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) consume(line);
    if (done) break;
  }
  consume(pending);
  return { message: { content } };
}
export async function embed(texts: string[]): Promise<number[][]> {
  const data = z
    .object({ embeddings: z.array(z.array(z.number()).length(768)) })
    .parse(
      await ollama("embed", {
        model: config.EMBEDDING_MODEL,
        input: texts,
        truncate: false,
      }, 60000),
    );
  return data.embeddings;
}
export async function modelStatus() {
  if (config.AI_MODE === "extractive")
    return { ready: false, mode: "extractive", model: config.AI_MODEL };
  try {
    const res = await fetch(`${config.OLLAMA_URL}/api/tags`, {
      signal: AbortSignal.timeout(3000),
    });
    const data = z
      .object({ models: z.array(z.object({ name: z.string() })) })
      .parse(await res.json());
    const has = (name: string) =>
      data.models.some((m) => m.name === name || m.name === `${name}:latest`);
    return {
      ready: has(config.AI_MODEL) && has(config.EMBEDDING_MODEL),
      mode: "ollama",
      model: config.AI_MODEL,
    };
  } catch {
    return { ready: false, mode: "ollama", model: config.AI_MODEL };
  }
}
export const groundedOutput = z.object({
  format: z.enum(["prose", "bullets", "numbered"]).optional(),
  claims: z
    .array(
      z.object({
        text: z.string().min(1).max(1500),
        sourceId: z.string(),
        quote: z.string().min(8),
      }),
    )
    .max(6),
  abstained: z.boolean(),
});
