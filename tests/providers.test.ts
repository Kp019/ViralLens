import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import {
  isOllamaChatModel,
  listProviderModels,
  parseModelJson,
  providerChat,
  pullOllamaModel,
  sanitizeSchemaForProvider,
  validateCustomBaseUrl,
} from "../apps/api/src/ai.js";
import {
  buildRetrievalQuery,
  conversationalReply,
  isFollowUpQuestion,
  namedTerms,
  partialJsonText,
  validateClaims,
  type Evidence,
} from "../apps/api/src/retrieval.js";
import { modelNameSchema, questionSchema } from "../packages/contracts/index.js";

function sseResponse(chunks: string[], status = 200) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

test("validateCustomBaseUrl allows HTTPS and loopback HTTP, rejects SSRF and unsafe URLs", () => {
  assert.equal(
    validateCustomBaseUrl("https://api.groq.com/openai/v1/"),
    "https://api.groq.com/openai/v1",
  );
  assert.equal(
    validateCustomBaseUrl("http://127.0.0.1:1234/v1"),
    "http://127.0.0.1:1234/v1",
  );
  assert.equal(
    validateCustomBaseUrl("http://localhost:8000/v1/"),
    "http://localhost:8000/v1",
  );
  for (const bad of [
    "",
    "ftp://example.com/v1",
    "http://api.example.com/v1",
    "https://169.254.169.254/latest",
    "https://10.0.0.5/v1",
    "https://192.168.1.10/v1",
    "https://user:pass@api.example.com/v1",
    "https://api.example.com/v1?key=abc",
  ]) {
    assert.throws(() => validateCustomBaseUrl(bad), `Expected reject for ${bad}`);
  }
});

test("isOllamaChatModel excludes embedding models and keeps chat models", () => {
  assert.equal(isOllamaChatModel("llama3.2:3b"), true);
  assert.equal(isOllamaChatModel("qwen2.5:7b"), true);
  assert.equal(isOllamaChatModel("gemma3:4b"), true);
  assert.equal(isOllamaChatModel("nomic-embed-text:latest"), false);
  assert.equal(isOllamaChatModel("mxbai-embed-large:latest"), false);
  assert.equal(isOllamaChatModel("bge-m3:latest"), false);
});

test("sanitizeSchemaForProvider strips OpenAI strict-incompatible keywords", () => {
  const schema = z.toJSONSchema(
    z.object({
      format: z.enum(["prose", "bullets", "numbered"]),
      claims: z
        .array(
          z.object({
            text: z.string().min(1).max(1500),
            sourceId: z.enum(["S1"]),
            quote: z.string().min(8).max(500),
          }),
        )
        .max(4),
      abstained: z.boolean(),
    }),
  ) as Record<string, unknown>;

  const strict = sanitizeSchemaForProvider(schema, true);
  const serialized = JSON.stringify(strict);
  assert.equal(serialized.includes("$schema"), false);
  assert.equal(serialized.includes("minLength"), false);
  assert.equal(serialized.includes("maxLength"), false);
  assert.equal(serialized.includes("maxItems"), false);
  assert.equal(strict.additionalProperties, false);
  assert.deepEqual(strict.required, ["format", "claims", "abstained"]);

  const anthropic = sanitizeSchemaForProvider(schema, false);
  assert.equal(JSON.stringify(anthropic).includes("$schema"), false);
});

test("parseModelJson extracts JSON from raw strings, markdown fences, and prose", () => {
  assert.deepEqual(parseModelJson('{"abstained":true,"claims":[]}'), {
    abstained: true,
    claims: [],
  });
  assert.deepEqual(
    parseModelJson('```json\n{"format":"prose","claims":[],"abstained":true}\n```'),
    { format: "prose", claims: [], abstained: true },
  );
  assert.deepEqual(
    parseModelJson('Here is the JSON:\n{"abstained":false,"claims":[]}\nThanks.'),
    { abstained: false, claims: [] },
  );
  assert.equal(parseModelJson("not json at all"), null);
});

test("contracts accept all supported providers and model identifiers", () => {
  for (const provider of [
    "ollama",
    "openai",
    "anthropic",
    "gemini",
    "openrouter",
    "custom",
  ] as const) {
    assert.equal(
      questionSchema.safeParse({
        question: "What is the policy?",
        provider,
        model: "openai/gpt-4.1-mini",
      }).success,
      true,
    );
  }
  assert.equal(modelNameSchema.safeParse("llama3.2:3b").success, true);
  assert.equal(modelNameSchema.safeParse("claude-sonnet-4-20250514").success, true);
  assert.equal(modelNameSchema.safeParse("bad model name!").success, false);
});

test("listProviderModels filters OpenAI, Gemini, Ollama, and Custom endpoints", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/api/tags")) {
        return Response.json({
          models: [
            { name: "nomic-embed-text:latest" },
            { name: "qwen2.5:3b" },
            { name: "llama3.2:3b" },
          ],
        });
      }
      if (url === "https://api.openai.com/v1/models") {
        return Response.json({
          data: [
            { id: "gpt-4o-mini" },
            { id: "o4-mini" },
            { id: "gpt-image-1" },
            { id: "gpt-4o-realtime-preview" },
            { id: "text-embedding-3-small" },
          ],
        });
      }
      if (url.startsWith("https://generativelanguage.googleapis.com/v1beta/models")) {
        return Response.json({
          models: [
            {
              name: "models/gemini-2.5-flash",
              supportedGenerationMethods: ["generateContent"],
            },
            {
              name: "models/text-embedding-004",
              supportedGenerationMethods: ["embedContent"],
            },
          ],
        });
      }
      if (url === "http://127.0.0.1:1234/v1/models") {
        return Response.json({ data: [{ id: "local-mistral-7b" }] });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    assert.deepEqual(await listProviderModels("ollama"), [
      "llama3.2:3b",
      "qwen2.5:3b",
    ]);
    assert.deepEqual(await listProviderModels("openai", "sk-test"), [
      "o4-mini",
      "gpt-4o-mini",
    ]);
    assert.deepEqual(await listProviderModels("gemini", "AIza-test"), [
      "gemini-2.5-flash",
    ]);
    assert.deepEqual(
      await listProviderModels("custom", "", "http://127.0.0.1:1234/v1"),
      ["local-mistral-7b"],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("providerChat streams OpenAI, Anthropic, and custom providers with schema fallback", async () => {
  const originalFetch = globalThis.fetch;
  const schema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      abstained: { type: "boolean" },
    },
    required: ["abstained"],
  };
  try {
    let openaiAttempts = 0;
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};

      if (url === "https://api.openai.com/v1/chat/completions") {
        openaiAttempts++;
        if (openaiAttempts === 1) {
          assert.equal(body.response_format.type, "json_schema");
          assert.equal(body.response_format.json_schema.strict, true);
          return new Response("schema unsupported", { status: 400 });
        }
        assert.equal(body.response_format.type, "json_object");
        return sseResponse([
          'data: {"choices":[{"delta":{"content":"{\\"abstained\\":"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"true}"}}]}\n\n',
          "data: [DONE]\n\n",
        ]);
      }

      if (url === "https://api.anthropic.com/v1/messages") {
        assert.equal(body.tools[0].input_schema.$schema, undefined);
        return sseResponse([
          'event: content_block_delta\ndata: {"delta":{"type":"input_json_delta","partial_json":"{\\"abstained\\":false}"}}\n\n',
        ]);
      }

      if (url === "http://127.0.0.1:1234/v1/chat/completions") {
        return Response.json({
          choices: [{ message: { content: '{"abstained":true}' } }],
        });
      }

      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const openaiDeltas: string[] = [];
    const openaiResult = (await providerChat(
      "openai",
      "gpt-4o-mini",
      "sk-test",
      [{ role: "user", content: "Hi" }],
      schema,
      (delta) => openaiDeltas.push(delta),
    )) as { message: { content: string } };
    assert.equal(openaiResult.message.content, '{"abstained":true}');
    assert.equal(openaiDeltas.join(""), '{"abstained":true}');

    const claudeDeltas: string[] = [];
    const claudeResult = (await providerChat(
      "anthropic",
      "claude-sonnet-4-20250514",
      "sk-ant-test",
      [
        { role: "system", content: "System" },
        { role: "user", content: "Hi" },
      ],
      schema,
      (delta) => claudeDeltas.push(delta),
    )) as { message: { content: string } };
    assert.equal(claudeResult.message.content, '{"abstained":false}');
    assert.equal(claudeDeltas.join(""), '{"abstained":false}');

    const customResult = (await providerChat(
      "custom",
      "local-model",
      "",
      [{ role: "user", content: "Hi" }],
      schema,
      undefined,
      "http://127.0.0.1:1234/v1",
    )) as { message: { content: string } };
    assert.equal(customResult.message.content, '{"abstained":true}');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("pullOllamaModel rejects cloud model names and refreshes installed models", async () => {
  await assert.rejects(pullOllamaModel("llama3:cloud"), /Cloud-backed/);
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/api/pull")) {
        return sseResponse(['{"status":"pulling"}\n', '{"status":"success"}\n']);
      }
      if (url.endsWith("/api/tags")) {
        return Response.json({
          models: [{ name: "qwen2.5:3b" }, { name: "nomic-embed-text:latest" }],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const models = await pullOllamaModel("qwen2.5:3b");
    assert.deepEqual(models, ["qwen2.5:3b"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("conversationalReply handles greetings without intercepting real document questions", () => {
  assert.ok(conversationalReply("hi how are you?"));
  assert.ok(conversationalReply("Hi"));
  assert.ok(conversationalReply("Hello!"));
  assert.ok(conversationalReply("thanks!"));
  assert.ok(conversationalReply("What can you do?"));
  assert.equal(
    conversationalReply("Hi, is the 256 m2/t figure in Table 4.2 correct?"),
    null,
  );
  assert.equal(conversationalReply("What is the cancellation notice?"), null);
});

test("buildRetrievalQuery only pulls prior turn context for genuine follow-ups", () => {
  const history = [
    {
      question: "Is the 256 m²/t figure in Table 4.2 correct",
      answer: "The area-to-mass ratio quoted in Table 4.2 is 256 m/t [1].",
    },
  ];
  assert.equal(isFollowUpQuestion("What is the total budget?"), false);
  assert.equal(
    buildRetrievalQuery("What is the total budget?", history),
    "What is the total budget?",
  );
  assert.equal(isFollowUpQuestion("Why did they change that?"), true);
  assert.match(
    buildRetrievalQuery("Why did they change that?", history),
    /Why did they change that\?.*256/,
  );
});

test("validateClaims formats prose as flowing paragraphs and strips duplicate list/citation markers", () => {
  const evidence: Evidence[] = [
    {
      id: "c1",
      document_id: "d1",
      name: "Study.pdf",
      version: 1,
      page: 4,
      content:
        "Revisions 2.0 to 2.3 used 2.45 GHz. Revision 3.0 adopted 5.8 GHz for transmission.",
      score: 1,
      embedding_model: null,
    },
  ];
  const prose = validateClaims(
    {
      format: "prose",
      claims: [
        {
          text: "Revisions 2.0 to 2.3 used 2.45 GHz. [1]",
          sourceId: "c1",
          quote: "Revisions 2.0 to 2.3 used 2.45 GHz.",
        },
        {
          text: "Revision 3.0 adopted 5.8 GHz for transmission. [S1]",
          sourceId: "c1",
          quote: "Revision 3.0 adopted 5.8 GHz for transmission.",
        },
      ],
      abstained: false,
    },
    evidence,
  );
  assert.equal(prose.abstained, false);
  assert.equal(prose.text.includes("\n\n"), false);
  assert.equal(prose.text.includes("[1] [1]"), false);
  assert.equal(
    prose.text,
    "Revisions 2.0 to 2.3 used 2.45 GHz. [1] Revision 3.0 adopted 5.8 GHz for transmission. [1]",
  );

  const bullets = validateClaims(
    {
      format: "bullets",
      claims: [
        {
          text: "- Revisions 2.0 to 2.3 used 2.45 GHz.",
          sourceId: "c1",
          quote: "Revisions 2.0 to 2.3 used 2.45 GHz.",
        },
        {
          text: "• Revision 3.0 adopted 5.8 GHz for transmission.",
          sourceId: "c1",
          quote: "Revision 3.0 adopted 5.8 GHz for transmission.",
        },
      ],
      abstained: false,
    },
    evidence,
  );
  assert.equal(
    bullets.text,
    "• Revisions 2.0 to 2.3 used 2.45 GHz. [1]\n• Revision 3.0 adopted 5.8 GHz for transmission. [1]",
  );
});

test("partialJsonText streams multiple claims continuously", () => {
  const s1 = '{"format":"bullets","claims":[{"text":"First point"';
  const s2 =
    '{"format":"bullets","claims":[{"text":"First point","sourceId":"S1","quote":"q"},{"text":"Second point"';
  const t1 = partialJsonText(s1);
  const t2 = partialJsonText(s2);
  assert.equal(t1, "• First point");
  assert.equal(t2, "• First point\n• Second point");
  assert.equal(t2.startsWith(t1), true);
});

test("namedTerms ignores sentence-initial verbs and document headings", () => {
  assert.deepEqual(
    namedTerms(
      "Trace the power from the solar array to the grid, and identify the biggest loss.",
    ),
    [],
  );
  assert.deepEqual(
    namedTerms("Is the 256 m²/t figure in Table 4.2 correct?"),
    [],
  );
  assert.deepEqual(namedTerms("What did she work on at Acme?"), ["acme"]);
});
