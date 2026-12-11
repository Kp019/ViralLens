import { z } from "zod";
import {
  modelNameSchema,
  type ModelProvider,
} from "../../../packages/contracts/index.js";
import { config } from "./config.js";

export type { ModelProvider };
export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

const LOOPBACK_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "::1",
  "ollama",
  "host.docker.internal",
]);

function isPrivateOrLinkLocalHost(hostname: string) {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (LOOPBACK_HOSTS.has(lower)) return false;
  if (
    /^10\./.test(lower) ||
    /^127\./.test(lower) ||
    /^0\./.test(lower) ||
    /^169\.254\./.test(lower) ||
    /^192\.168\./.test(lower) ||
    /^172\.(?:1[6-9]|2\d|3[01])\./.test(lower) ||
    /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(lower)
  ) {
    return true;
  }
  if (/^(?:fe80|fc|fd|::ffff:)/i.test(lower)) return true;
  return false;
}

export function validateCustomBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed)
    throw new Error("Enter a base URL for the OpenAI-compatible provider.");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Enter a valid http:// or https:// base URL.");
  }
  if (parsed.username || parsed.password)
    throw new Error("Base URL must not include embedded credentials.");
  if (parsed.search || parsed.hash)
    throw new Error("Base URL must not include query parameters or fragments.");
  const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  if (parsed.protocol === "http:") {
    if (!isLoopback) {
      throw new Error(
        "HTTP base URLs are only allowed for local servers (localhost, 127.0.0.1, or host.docker.internal). Use HTTPS for remote endpoints.",
      );
    }
  } else if (parsed.protocol === "https:") {
    if (isPrivateOrLinkLocalHost(parsed.hostname)) {
      throw new Error("Private network IP addresses are not allowed.");
    }
  } else {
    throw new Error("Base URL must use https:// (or http:// for localhost).");
  }
  return parsed.toString().replace(/\/+$/, "");
}

export function configuredProviders() {
  return {
    openai: Boolean(config.OPENAI_API_KEY),
    anthropic: Boolean(config.ANTHROPIC_API_KEY),
    gemini: Boolean(config.GEMINI_API_KEY),
    openrouter: Boolean(config.OPENROUTER_API_KEY),
    custom: Boolean(config.CUSTOM_LLM_URL),
    customKey: Boolean(config.CUSTOM_LLM_API_KEY),
    customUrl: config.CUSTOM_LLM_URL ?? "",
  };
}

function resolveApiKey(provider: ModelProvider, requestKey = ""): string {
  const trimmed = requestKey.trim();
  if (trimmed) return trimmed;
  if (provider === "openai") return config.OPENAI_API_KEY ?? "";
  if (provider === "anthropic") return config.ANTHROPIC_API_KEY ?? "";
  if (provider === "gemini") return config.GEMINI_API_KEY ?? "";
  if (provider === "openrouter") return config.OPENROUTER_API_KEY ?? "";
  if (provider === "custom") return config.CUSTOM_LLM_API_KEY ?? "";
  return "";
}

function resolveBaseUrl(provider: ModelProvider, requestBaseUrl = ""): string {
  if (provider === "openai") return "https://api.openai.com/v1";
  if (provider === "anthropic") return "https://api.anthropic.com/v1";
  if (provider === "gemini")
    return "https://generativelanguage.googleapis.com/v1beta/openai";
  if (provider === "openrouter") return "https://openrouter.ai/api/v1";
  if (provider === "custom") {
    return validateCustomBaseUrl(
      requestBaseUrl.trim() || config.CUSTOM_LLM_URL || "",
    );
  }
  return config.OLLAMA_URL;
}

function providerHeaders(
  provider: Exclude<ModelProvider, "ollama">,
  apiKey: string,
): Record<string, string> {
  if (provider === "anthropic") {
    return {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    };
  }
  const headers: Record<string, string> = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (provider === "openrouter") {
    headers["HTTP-Referer"] = config.APP_ORIGIN;
    headers["X-Title"] = "ViralLens";
  }
  return headers;
}

function sanitizeProviderDetail(rawText: string): string {
  const scrubbed = rawText
    .replace(
      /\b(?:sk-[a-zA-Z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,})\b/g,
      "[redacted]",
    )
    .replace(/\s+/g, " ")
    .trim();
  return scrubbed.slice(0, 180);
}

async function providerErrorFromResponse(
  response: Response,
  provider: ModelProvider,
): Promise<Error> {
  const status = response.status;
  let detail = "";
  try {
    const raw = (await response.text()).slice(0, 2000);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as
          | { error?: { message?: string } | string; message?: string }
          | Array<{ error?: { message?: string } }>;
        const candidate = Array.isArray(parsed)
          ? parsed[0]?.error?.message
          : typeof parsed.error === "string"
            ? parsed.error
            : (parsed.error?.message ?? parsed.message);
        if (typeof candidate === "string") {
          detail = sanitizeProviderDetail(candidate);
        }
      } catch {
        detail = sanitizeProviderDetail(raw);
      }
    }
  } catch {
    // Ignore unreadable error body.
  }
  console.error(
    JSON.stringify({
      event: "provider_http_error",
      provider,
      status,
      detail: detail.slice(0, 120),
    }),
  );
  if (status === 401 || status === 403)
    return new Error(
      "The provider rejected this API key. Check the key and provider.",
    );
  if (status === 402)
    return new Error(
      "The provider reports insufficient credits or billing is required for this account.",
    );
  if (status === 404)
    return new Error(
      "That model or endpoint is unavailable. Check the model name and provider.",
    );
  if (status === 429)
    return new Error(
      "The provider rate limit or account quota was reached. Try again later.",
    );
  if (status === 502 || status === 503 || status === 504 || status === 529)
    return new Error(
      `The ${provider} provider is temporarily overloaded or timed out (HTTP ${status}). Try again or switch to another model.`,
    );
  if (status === 400)
    return new Error(
      detail
        ? `The ${provider} provider rejected this request: ${detail}`
        : `The ${provider} provider rejected this request. Try another compatible chat model.`,
    );
  return new Error(
    detail
      ? `The ${provider} provider failed (HTTP ${status}): ${detail}`
      : `The ${provider} provider could not complete the request (HTTP ${status}). Try again.`,
  );
}

const TRANSIENT_STATUSES = new Set([502, 503, 504, 529]);

async function fetchWithRetry(
  url: string,
  init: Omit<RequestInit, "signal">,
  timeoutMs: number,
  retries = 1,
): Promise<Response> {
  let attempt = 0;
  while (true) {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!TRANSIENT_STATUSES.has(response.status) || attempt >= retries) {
      return response;
    }
    await response.body?.cancel().catch(() => {});
    attempt++;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

export function isOllamaChatModel(name: string): boolean {
  const lower = name.toLowerCase();
  const embedLower = config.EMBEDDING_MODEL.toLowerCase();
  if (lower === embedLower || lower === `${embedLower}:latest`) return false;
  if (
    /(?:^|[:/_-])embed(?:ding)?s?(?:[:/_-]|$)|bge-|e5-|mxbai-embed|snowflake-arctic-embed|all-minilm/i.test(
      lower,
    )
  ) {
    return false;
  }
  return true;
}

const STRICT_UNSUPPORTED_KEYWORDS = new Set([
  "$schema",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "pattern",
  "format",
]);

export function sanitizeSchemaForProvider(
  schema: Record<string, unknown>,
  strictOpenAI: boolean,
): Record<string, unknown> {
  const visit = (node: unknown, isPropertiesMap = false): unknown => {
    if (Array.isArray(node)) return node.map((item) => visit(item, false));
    if (!node || typeof node !== "object") return node;
    const input = node as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (!isPropertiesMap) {
        if (key === "$schema") continue;
        if (strictOpenAI && STRICT_UNSUPPORTED_KEYWORDS.has(key)) continue;
      }
      output[key] = visit(value, !isPropertiesMap && key === "properties");
    }
    if (
      !isPropertiesMap &&
      strictOpenAI &&
      output.type === "object" &&
      output.properties &&
      typeof output.properties === "object"
    ) {
      output.additionalProperties = false;
      output.required = Object.keys(
        output.properties as Record<string, unknown>,
      );
    }
    return output;
  };
  return visit(schema) as Record<string, unknown>;
}

export function parseModelJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) {
      try {
        return JSON.parse(fenced[1].trim());
      } catch {
        // Fall through to brace extraction.
      }
    }
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function listProviderModels(
  provider: ModelProvider,
  requestApiKey = "",
  requestBaseUrl = "",
): Promise<string[]> {
  if (provider === "ollama") {
    const response = await fetch(`${config.OLLAMA_URL}/api/tags`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error("Could not reach local Ollama.");
    const data = z
      .object({ models: z.array(z.object({ name: z.string() })) })
      .parse(await response.json());
    return data.models
      .map((model) => model.name)
      .filter(isOllamaChatModel)
      .sort();
  }

  const apiKey = resolveApiKey(provider, requestApiKey);
  if (provider !== "custom" && !apiKey)
    throw new Error("Enter an API key for this provider first.");

  if (provider === "gemini") {
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200",
      {
        headers: { "x-goog-api-key": apiKey },
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!response.ok) throw await providerErrorFromResponse(response, provider);
    const data = z
      .object({
        models: z
          .array(
            z.object({
              name: z.string(),
              supportedGenerationMethods: z.array(z.string()).optional(),
            }),
          )
          .default([]),
      })
      .parse(await response.json());
    return data.models
      .filter((model) =>
        (model.supportedGenerationMethods ?? []).includes("generateContent"),
      )
      .map((model) => model.name.replace(/^models\//, ""))
      .filter(
        (id) =>
          id.startsWith("gemini-") &&
          !/(?:embedding|imagen|veo|tts|audio|robotics|computer-use)/i.test(id),
      )
      .sort()
      .reverse();
  }

  const baseUrl = resolveBaseUrl(provider, requestBaseUrl);
  const headers = providerHeaders(provider, apiKey);

  if (provider === "openrouter") {
    const keyCheck = await fetch(`${baseUrl}/key`, {
      headers,
      signal: AbortSignal.timeout(10000),
    });
    if (keyCheck.status === 401 || keyCheck.status === 403) {
      throw await providerErrorFromResponse(keyCheck, provider);
    }
  }

  const modelsUrl =
    provider === "anthropic"
      ? `${baseUrl}/models?limit=1000`
      : `${baseUrl}/models`;
  const response = await fetch(modelsUrl, {
    headers,
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw await providerErrorFromResponse(response, provider);
  const raw = await response.json();
  const parsed = z
    .object({
      data: z.array(z.object({ id: z.string() })).optional(),
      models: z.array(z.object({ name: z.string() })).optional(),
    })
    .parse(raw);

  const ids =
    parsed.data?.map((model) => model.id) ??
    parsed.models?.map((model) => model.name) ??
    [];

  if (provider === "openai") {
    return ids
      .filter(
        (id) =>
          /^(?:gpt-|chatgpt-|o[134](?:-|$))/i.test(id) &&
          !/(?:audio|realtime|transcribe|tts|image|search|instruct|embedding|moderation|whisper|dall-e|sora)/i.test(
            id,
          ),
      )
      .sort()
      .reverse();
  }
  if (provider === "anthropic") {
    return ids.filter((id) => id.startsWith("claude-"));
  }
  return [...new Set(ids)].sort();
}

export async function pullOllamaModel(model: string): Promise<string[]> {
  const cleanModel = modelNameSchema.parse(model);
  if (/cloud/i.test(cleanModel)) {
    throw new Error(
      "Cloud-backed Ollama model names are disabled. Pull a local open-source model or choose a cloud provider.",
    );
  }
  const response = await fetch(`${config.OLLAMA_URL}/api/pull`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: cleanModel, stream: true }),
    signal: AbortSignal.timeout(600000),
  });
  if (!response.ok || !response.body) {
    throw new Error(
      "Could not pull that model from Ollama. Check the model name and that Ollama is running.",
    );
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  const consume = (line: string) => {
    if (!line.trim()) return;
    const record = JSON.parse(line) as { error?: string; status?: string };
    if (record.error) throw new Error(record.error);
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
  return listProviderModels("ollama");
}

async function readSse(
  response: Response,
  onEvent: (event: string, data: string) => void,
) {
  if (!response.body)
    throw new Error("The provider returned no response stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  const consume = (frame: string) => {
    let event = "message";
    const data: string[] = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trim());
    }
    if (data.length) onEvent(event, data.join("\n"));
  };
  while (true) {
    const { done, value } = await reader.read();
    pending += decoder.decode(value, { stream: !done });
    const frames = pending.split(/\r?\n\r?\n/);
    pending = frames.pop() ?? "";
    frames.forEach(consume);
    if (done) break;
  }
  if (pending.trim()) consume(pending);
}

export async function providerChat(
  provider: ModelProvider,
  model: string,
  requestApiKey: string,
  messages: ChatMessage[],
  schema: Record<string, unknown>,
  onContent?: (content: string) => void,
  requestBaseUrl = "",
) {
  if (provider === "ollama") {
    const body = {
      model,
      format: schema,
      options: { temperature: 0, num_ctx: 4096, num_predict: 384 },
      messages,
    };
    return onContent
      ? ollamaStream("chat", body, onContent)
      : ollama("chat", { ...body, stream: false });
  }

  if (!model.trim())
    throw new Error("Choose a model for the selected provider.");

  const apiKey = resolveApiKey(provider, requestApiKey);
  if (provider !== "custom" && !apiKey)
    throw new Error("Enter an API key for the selected provider.");

  const baseUrl = resolveBaseUrl(provider, requestBaseUrl);
  const headers = {
    "Content-Type": "application/json",
    ...providerHeaders(provider, apiKey),
  };
  const streaming = Boolean(onContent);
  const timeoutMs = 90000;

  if (provider === "anthropic") {
    const system =
      messages.find((message) => message.role === "system")?.content ?? "";
    const input = messages
      .filter((message) => message.role !== "system")
      .map((message) => ({
        role: message.role,
        content: message.content.trim() || "(no content)",
      }));
    const toolName = "submit_document_answer";
    const anthropicSchema = sanitizeSchemaForProvider(schema, false);
    const response = await fetchWithRetry(
      `${baseUrl}/messages`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          max_tokens: 1500,
          system,
          messages: input,
          tools: [
            {
              name: toolName,
              description: "Return a grounded answer with source claims.",
              input_schema: anthropicSchema,
            },
          ],
          tool_choice: {
            type: "tool",
            name: toolName,
            disable_parallel_tool_use: true,
          },
          stream: streaming,
        }),
      },
      timeoutMs,
    );
    if (!response.ok) throw await providerErrorFromResponse(response, provider);
    if (!streaming) {
      const data = z
        .object({
          content: z.array(
            z.object({ type: z.string(), input: z.unknown().optional() }),
          ),
        })
        .parse(await response.json());
      const inputBlock = data.content.find(
        (block) => block.type === "tool_use",
      )?.input;
      return { message: { content: JSON.stringify(inputBlock ?? {}) } };
    }
    let content = "";
    await readSse(response, (event, raw) => {
      if (event === "error") {
        throw new Error(
          "Anthropic interrupted the response stream. Please try again.",
        );
      }
      if (event !== "content_block_delta") return;
      const data = JSON.parse(raw) as {
        delta?: { type?: string; partial_json?: string };
      };
      const delta =
        data.delta?.type === "input_json_delta"
          ? data.delta.partial_json
          : undefined;
      if (delta) {
        content += delta;
        onContent?.(delta);
      }
    });
    return { message: { content } };
  }

  const isReasoningOpenAI =
    provider === "openai" && /^(?:o[134](?:-|$)|gpt-5)/i.test(model);
  const isThinkingGemini =
    provider === "gemini" && /^gemini-(?:2\.5|3)/i.test(model);
  const openAiStrictSchema = sanitizeSchemaForProvider(schema, true);

  const buildPayload = (
    formatMode: "json_schema" | "json_object" | "none",
    includeReasoningHint: boolean,
  ) => {
    const tokenLimit =
      provider === "openai"
        ? { max_completion_tokens: isReasoningOpenAI ? 4096 : 1500 }
        : { max_tokens: provider === "gemini" ? 2048 : 1500 };
    const reasoningHint =
      includeReasoningHint && isThinkingGemini
        ? { reasoning_effort: "low" }
        : {};
    const responseFormat =
      formatMode === "json_schema"
        ? {
            response_format: {
              type: "json_schema",
              json_schema: {
                name: "document_answer",
                strict: true,
                schema: openAiStrictSchema,
              },
            },
          }
        : formatMode === "json_object"
          ? { response_format: { type: "json_object" } }
          : {};
    return {
      model,
      messages,
      stream: streaming,
      ...tokenLimit,
      ...reasoningHint,
      ...responseFormat,
    };
  };

  const initialFormat =
    provider === "openai" ? "json_schema" : "json_object";
  let response = await fetchWithRetry(
    `${baseUrl}/chat/completions`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(buildPayload(initialFormat, true)),
    },
    timeoutMs,
  );

  if (response.status === 400) {
    await response.body?.cancel().catch(() => {});
    const fallbackFormat =
      provider === "openai" ? "json_object" : "none";
    response = await fetchWithRetry(
      `${baseUrl}/chat/completions`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(buildPayload(fallbackFormat, false)),
      },
      timeoutMs,
    );
  }

  if (!response.ok) throw await providerErrorFromResponse(response, provider);
  if (!streaming) {
    const data = z
      .object({
        choices: z.array(
          z.object({
            message: z.object({
              content: z.union([
                z.string(),
                z.array(z.object({ text: z.string().optional() })),
                z.null(),
              ]),
            }),
          }),
        ),
      })
      .parse(await response.json());
    const rawContent = data.choices[0]?.message.content;
    const text =
      typeof rawContent === "string"
        ? rawContent
        : Array.isArray(rawContent)
          ? rawContent.map((part) => part.text ?? "").join("")
          : "";
    return { message: { content: text } };
  }

  let content = "";
  await readSse(response, (event, raw) => {
    if (event === "error") {
      throw new Error(
        "The selected AI provider interrupted the response stream. Please try again.",
      );
    }
    if (raw === "[DONE]") return;
    let data: {
      error?: { message?: string };
      choices?: Array<{
        delta?: { content?: string | Array<{ text?: string }> };
      }>;
    };
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    if (data.error) {
      throw new Error(
        "The selected AI provider returned an error while streaming. Please try again.",
      );
    }
    const delta = data.choices?.[0]?.delta?.content;
    const text =
      typeof delta === "string"
        ? delta
        : (delta?.map((part) => part.text ?? "").join("") ?? "");
    if (text) {
      content += text;
      onContent?.(text);
    }
  });
  return { message: { content } };
}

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
    throw new Error(
      "Local model unavailable. Check Ollama and model downloads.",
    );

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

export async function embed(
  texts: string[],
  timeout = 60000,
): Promise<number[][]> {
  const data = z
    .object({ embeddings: z.array(z.array(z.number()).length(768)) })
    .parse(
      await ollama(
        "embed",
        {
          model: config.EMBEDDING_MODEL,
          input: texts,
          truncate: false,
        },
        timeout,
      ),
    );
  return data.embeddings;
}

export async function modelStatus() {
  const configured = configuredProviders();
  if (config.AI_MODE === "extractive")
    return {
      ready: false,
      mode: "extractive",
      model: config.AI_MODEL,
      models: [] as string[],
      configured,
    };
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
      models: data.models
        .map((model) => model.name)
        .filter(isOllamaChatModel)
        .sort(),
      configured,
    };
  } catch {
    return {
      ready: false,
      mode: "ollama",
      model: config.AI_MODEL,
      models: [] as string[],
      configured,
    };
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
