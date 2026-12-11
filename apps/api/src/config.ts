import "dotenv/config";
import { z } from "zod";
const optionalEnv = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  });

export const config = z
  .object({
    DATABASE_URL: z
      .string()
      .default(
        "postgres://virallens:local-development@localhost:5432/virallens",
      ),
    APP_ORIGIN: z.string().url().default("http://localhost:3000"),
    PORT: z.coerce.number().default(4000),
    AI_MODE: z.enum(["ollama", "extractive"]).default("ollama"),
    OLLAMA_URL: z.string().url().default("http://127.0.0.1:11434"),
    AI_MODEL: z.string().default("llama3.2:3b"),
    EMBEDDING_MODEL: z.string().default("nomic-embed-text"),
    OPENAI_API_KEY: optionalEnv,
    ANTHROPIC_API_KEY: optionalEnv,
    GEMINI_API_KEY: optionalEnv,
    OPENROUTER_API_KEY: optionalEnv,
    CUSTOM_LLM_URL: optionalEnv,
    CUSTOM_LLM_API_KEY: optionalEnv,
    NODE_ENV: z.string().default("development"),
  })
  .parse(process.env);
const hostname = new URL(config.OLLAMA_URL).hostname;
if (/cloud/i.test(config.AI_MODEL) || /cloud/i.test(config.EMBEDDING_MODEL)) {
  throw new Error(
    "Cloud-backed model names are disabled. Configure a downloaded local model.",
  );
}
if (!["localhost", "127.0.0.1", "[::1]", "ollama"].includes(hostname))
  throw new Error(
    "OLLAMA_URL must point to the local Ollama service. Remote processors are disabled.",
  );
