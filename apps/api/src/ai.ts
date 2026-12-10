import { z } from "zod";
import { config } from "./config.js";
export async function ollama(
  path: string,
  body: unknown,
  timeout = 120000,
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
export async function embed(texts: string[]): Promise<number[][]> {
  const data = z
    .object({ embeddings: z.array(z.array(z.number()).length(768)) })
    .parse(
      await ollama("embed", {
        model: config.EMBEDDING_MODEL,
        input: texts,
        truncate: false,
      }),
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
