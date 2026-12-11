import { z } from "zod";
export const credentials = z.object({
  email: z
    .email()
    .max(254)
    .transform((s) => s.trim().toLowerCase()),
  password: z.string().min(12, "Use at least 12 characters.").max(128),
});
export const modelProviders = [
  "ollama",
  "openai",
  "anthropic",
  "gemini",
  "openrouter",
  "custom",
] as const;
export type ModelProvider = (typeof modelProviders)[number];
export const modelNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[\w.:/@+-]+$/, "Model name contains unsupported characters.");
export const questionSchema = z.object({
  question: z.string().trim().min(2).max(2000),
  documentId: z.uuid().optional(),
  sessionId: z.uuid().optional(),
  mode: z.enum(["ollama", "extractive"]).optional(),
  provider: z.enum(modelProviders).optional(),
  model: modelNameSchema.optional(),
});
export type DocumentRecord = {
  id: string;
  name: string;
  current_version: number;
  status: "queued" | "processing" | "ready" | "partial" | "failed";
  size: number;
  pages: number | null;
  excluded_pages: number[];
  error: string | null;
  created_at: string;
};
export type Citation = {
  id: string;
  documentId: string;
  name: string;
  version: number;
  page: number;
  quote: string;
};
export type Answer = {
  text: string;
  citations: Citation[];
  mode: "ollama" | "extractive";
  provider?: ModelProvider;
  model?: string;
  abstained: boolean;
  revision: number;
};
export type Message = {
  id: string;
  sessionId: string;
  question: string;
  answer: Answer;
  created_at: string;
};
export type ChatSession = {
  id: string;
  document_id: string | null;
  document_name: string | null;
  title: string;
  created_at: string;
  updated_at: string;
};
