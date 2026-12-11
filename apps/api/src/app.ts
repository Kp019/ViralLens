import express, {
  type Request,
  type Response,
  type NextFunction,
} from "express";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import multer from "multer";
import argon2 from "argon2";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { pool, tenant, revision, invalidate, transaction } from "./db.js";
import { config } from "./config.js";
import {
  credentials,
  modelNameSchema,
  modelProviders,
  questionSchema,
} from "../../../packages/contracts/index.js";
import { answerQuestion } from "./retrieval.js";
import {
  listProviderModels,
  modelStatus,
  pullOllamaModel,
  type ModelProvider,
} from "./ai.js";
class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 0 },
});
const cookie = {
  httpOnly: true,
  sameSite: "strict" as const,
  secure: new URL(config.APP_ORIGIN).protocol === "https:",
  path: "/api",
  maxAge: 7 * 86400000,
};
const activeChats = new Set<string>();
const activePulls = new Set<string>();
export const services = { answerQuestion };
export const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "16kb" }));
app.use(cookieParser());
app.use("/api", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
app.use("/api", (req, res, next) => {
  res.set("X-Request-Id", randomUUID());
  if (
    !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
    req.get("origin") !== config.APP_ORIGIN
  )
    return next(new HttpError(403, "Request origin is not allowed."));
  next();
});
app.get("/api/health", async (_req, res) => {
  await pool.query("SELECT 1");
  res.json({ ok: true });
});
const authLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Too many sign-in attempts. Please try again in 15 minutes.",
  },
});
async function newSession(userId: string, res: Response) {
  await pool.query("DELETE FROM sessions WHERE expires_at < now()");
  const token = randomBytes(32).toString("hex");
  await pool.query(
    "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '7 days')",
    [hash(token), userId],
  );
  res.cookie("session", token, cookie);
}
app.post("/api/auth/signup", authLimit, async (req, res) => {
  const data = credentials.parse(req.body);
  const id = randomUUID();
  const password = await argon2.hash(data.password, { type: argon2.argon2id });
  try {
    await transaction(async (db) => {
      await db.query(
        "INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)",
        [id, data.email, password],
      );
      await db.query("INSERT INTO account_state(owner_id) VALUES($1)", [id]);
    });
  } catch (e) {
    if ((e as { code?: string }).code === "23505")
      throw new HttpError(
        409,
        "Unable to create account with these details. Try signing in.",
      );
    throw e;
  }
  await newSession(id, res);
  res.status(201).json({ email: data.email });
});
app.post("/api/auth/login", authLimit, async (req, res) => {
  const data = credentials.parse(req.body);
  const { rows } = await pool.query("SELECT * FROM users WHERE email=$1", [
    data.email,
  ]);
  const valid = rows[0]
    ? await argon2.verify(rows[0].password_hash, data.password)
    : await argon2.verify(await dummyHash, data.password);
  if (!rows[0] || !valid)
    throw new HttpError(401, "Email or password is incorrect.");
  await newSession(rows[0].id, res);
  res.json({ email: rows[0].email });
});
const dummyHash = argon2.hash(randomBytes(32), { type: argon2.argon2id });
app.use("/api", async (req, res, next) => {
  const token = req.cookies.session;
  if (typeof token !== "string")
    throw new HttpError(401, "Please sign in to continue.");
  const { rows } = await pool.query(
    "SELECT u.id,u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()",
    [hash(token)],
  );
  if (!rows[0])
    throw new HttpError(401, "Your session expired. Please sign in.");
  res.locals.user = rows[0];
  next();
});
app.get("/api/me", async (_req, res) => {
  const state = await tenant(
    res.locals.user.id,
    async (db) =>
      (await db.query("SELECT revision FROM account_state")).rows[0],
  );
  res.json({ ...res.locals.user, ...state, ai: await modelStatus() });
});
app.get(
  "/api/models",
  rateLimit({ windowMs: 60000, limit: 30 }),
  async (req, res) => {
    const provider = z
      .enum(modelProviders)
      .parse(req.query.provider) as ModelProvider;
    const apiKey = req.get("x-provider-api-key") ?? "";
    const baseUrl = req.get("x-provider-base-url") ?? "";
    if (apiKey.length > 1000)
      throw new HttpError(400, "That API key is too long.");
    if (baseUrl.length > 500)
      throw new HttpError(400, "That base URL is too long.");
    try {
      res.json({ models: await listProviderModels(provider, apiKey, baseUrl) });
    } catch (error) {
      if (error instanceof Error) throw new HttpError(400, error.message);
      throw new HttpError(503, "Could not load models from this provider.");
    }
  },
);
app.post(
  "/api/models/pull",
  rateLimit({
    windowMs: 60000,
    limit: 5,
    message: { error: "Please wait a minute before pulling another model." },
  }),
  async (req, res) => {
    const { model } = z.object({ model: modelNameSchema }).parse(req.body);
    const owner = res.locals.user.id as string;
    if (activePulls.size >= 1)
      throw new HttpError(429, "A local model download is already in progress.");
    activePulls.add(owner);
    try {
      const models = await pullOllamaModel(model);
      res.json({ model, models });
    } catch (error) {
      if (error instanceof Error) throw new HttpError(400, error.message);
      throw new HttpError(503, "Could not pull the requested Ollama model.");
    } finally {
      activePulls.delete(owner);
    }
  },
);
app.post("/api/auth/logout", async (req, res) => {
  await pool.query("DELETE FROM sessions WHERE token_hash=$1", [
    hash(req.cookies.session),
  ]);
  res.clearCookie("session", { ...cookie, maxAge: undefined });
  res.json({ ok: true });
});
app.get("/api/documents", async (_req, res) => {
  res.json(
    await tenant(res.locals.user.id, async (db) => {
      const rev = await revision(db);
      const { rows } = await db.query(
        `SELECT d.*,v.status,v.size,v.pages,v.excluded_pages,v.error FROM documents d JOIN versions v ON v.document_id=d.id AND v.version=d.current_version ORDER BY d.created_at DESC`,
      );
      return { documents: rows, revision: rev };
    }),
  );
});
app.use(
  "/api/documents",
  rateLimit({
    windowMs: 60000,
    limit: 30,
    skip: (req) => req.method === "GET",
    message: { error: "Too many document changes. Please wait a minute." },
  }),
);
function validFile(req: Request) {
  if (!req.file) throw new HttpError(400, "Choose a PDF to upload.");
  if (!req.file.buffer.subarray(0, 1024).includes(Buffer.from("%PDF-")))
    throw new HttpError(415, "Only PDF files are supported.");
  const name = req.file.originalname
    .split("")
    .map((c) => (c.charCodeAt(0) < 32 || c === "/" || c === "\\" ? "_" : c))
    .join("")
    .slice(0, 180);
  return { ...req.file, name };
}
app.post(
  "/api/documents",
  rateLimit({
    windowMs: 60000,
    limit: 10,
    message: { error: "Please wait a minute before uploading more documents." },
  }),
  upload.single("file"),
  async (req, res) => {
    const file = validFile(req);
    const id = randomUUID();
    const owner = res.locals.user.id;
    await tenant(owner, async (db) => {
      await revision(db, "UPDATE");
      const count = await db.query(
        "SELECT count(*)::int AS count FROM documents",
      );
      if (count.rows[0].count >= 20)
        throw new HttpError(
          409,
          "Your library is limited to 20 documents. Delete a document before uploading another.",
        );
      await db.query(
        "INSERT INTO documents(id,owner_id,name) VALUES($1,$2,$3)",
        [id, owner, file.name],
      );
      await db.query(
        "INSERT INTO versions(id,owner_id,document_id,version,status,bytes,size) VALUES($1,$2,$3,1,'queued',$4,$5)",
        [randomUUID(), owner, id, file.buffer, file.size],
      );
      await invalidate(db);
    });
    res.status(202).json({ id });
  },
);
app.post(
  "/api/documents/:id/versions",
  upload.single("file"),
  async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const file = validFile(req);
    const owner = res.locals.user.id;
    await tenant(owner, async (db) => {
      await revision(db, "UPDATE");
      const { rows } = await db.query(
        "UPDATE documents SET current_version=current_version+1,updated_at=now(),name=$2 WHERE id=$1 RETURNING current_version",
        [id, file.name],
      );
      if (!rows[0]) throw new HttpError(404, "Document not found.");
      await db.query(
        "INSERT INTO versions(id,owner_id,document_id,version,status,bytes,size) VALUES($1,$2,$3,$4,'queued',$5,$6)",
        [
          randomUUID(),
          owner,
          id,
          rows[0].current_version,
          file.buffer,
          file.size,
        ],
      );
      await db.query(
        "DELETE FROM versions WHERE document_id=$1 AND version<>$2",
        [id, rows[0].current_version],
      );
      await invalidate(db);
    });
    res.status(202).json({ id });
  },
);
app.post("/api/documents/:id/retry", async (req, res) => {
  const id = z.uuid().parse(req.params.id);
  await tenant(res.locals.user.id, async (db) => {
    await revision(db, "UPDATE");
    const result = await db.query(
      "UPDATE versions v SET status='queued',attempts=0,error=NULL,lease_until=NULL FROM documents d WHERE d.id=$1 AND v.document_id=d.id AND v.version=d.current_version AND v.status IN ('failed','ready','partial')",
      [id],
    );
    if (!result.rowCount)
      throw new HttpError(409, "Document is missing or already processing.");
    await invalidate(db);
  });
  res.status(202).json({ ok: true });
});
app.delete("/api/documents/:id", async (req, res) => {
  const id = z.uuid().parse(req.params.id);
  await tenant(res.locals.user.id, async (db) => {
    await revision(db, "UPDATE");
    const result = await db.query("DELETE FROM documents WHERE id=$1", [id]);
    if (!result.rowCount) throw new HttpError(404, "Document not found.");
    await invalidate(db);
  });
  res.json({ ok: true });
});
app.get("/api/documents/:id/file", async (req, res) => {
  const id = z.uuid().parse(req.params.id);
  const doc = await tenant(
    res.locals.user.id,
    async (db) =>
      (
        await db.query(
          `SELECT v.bytes FROM documents d JOIN versions v ON v.document_id=d.id AND v.version=d.current_version WHERE d.id=$1 AND v.status IN ('ready','partial') AND ($2::integer IS NULL OR v.version=$2)`,
          [
            id,
            req.query.version
              ? z.coerce.number().int().positive().parse(req.query.version)
              : null,
          ],
        )
      ).rows[0],
  );
  if (!doc) throw new HttpError(404, "Document is unavailable.");
  res
    .set("Content-Type", "application/pdf")
    .set("Content-Disposition", 'inline; filename="document.pdf"')
    .set("Content-Security-Policy", "sandbox; default-src 'none'")
    .send(doc.bytes);
});
app.get("/api/citations/:id", async (req, res) => {
  const id = z.uuid().parse(req.params.id);
  const source = await tenant(
    res.locals.user.id,
    async (db) =>
      (
        await db.query(
          `SELECT c.id,c.content,c.page,d.id AS "documentId",d.name,v.version FROM chunks c JOIN documents d ON d.id=c.document_id JOIN versions v ON v.id=c.version_id WHERE c.id=$1 AND v.version=d.current_version AND v.status IN ('ready','partial')`,
          [id],
        )
      ).rows[0],
  );
  if (!source)
    throw new HttpError(
      404,
      "This source is no longer available. The document may have changed.",
    );
  res.json(source);
});
app.get("/api/messages", async (_req, res) =>
  res.json(
    await tenant(
      res.locals.user.id,
      async (db) =>
        (
          await db.query(
            "SELECT * FROM (SELECT id,question,answer,created_at FROM messages ORDER BY created_at DESC LIMIT 100) recent ORDER BY created_at ASC",
          )
        ).rows,
    ),
  ),
);
app.get("/api/sessions", async (req, res) => {
  const documentId = req.query.documentId
    ? z.uuid().parse(req.query.documentId)
    : null;
  res.json(
    await tenant(res.locals.user.id, async (db) =>
      (
        await db.query(
          'SELECT s.id,s.document_id,d.name AS document_name,s.title,s.created_at,s.updated_at FROM chat_sessions s LEFT JOIN documents d ON d.id=s.document_id WHERE ($1::uuid IS NULL OR s.document_id=$1) ORDER BY s.updated_at DESC LIMIT 100',
          [documentId],
        )
      ).rows,
    ),
  );
});
app.post("/api/sessions", async (req, res) => {
  const data = z.object({ documentId: z.uuid() }).parse(req.body);
  const session = await tenant(res.locals.user.id, async (db) => {
    const document = await db.query<{ id: string; name: string }>(
      "SELECT d.id,d.name FROM documents d JOIN versions v ON v.document_id=d.id AND v.version=d.current_version WHERE d.id=$1 AND v.status IN ('ready','partial')",
      [data.documentId],
    );
    if (!document.rowCount)
      throw new HttpError(404, "This document is not ready for chat.");
    const id = randomUUID();
    const current = await revision(db);
    const created = (
      await db.query(
        "INSERT INTO chat_sessions(id,owner_id,document_id,title,revision) VALUES($1,$2,$3,'New chat',$4) RETURNING id,document_id,title,created_at,updated_at",
        [id, res.locals.user.id, data.documentId, current],
      )
    ).rows[0];
    return { ...created, document_name: document.rows[0].name };
  });
  res.status(201).json(session);
});
app.delete("/api/sessions/:id", async (req, res) => {
  const id = z.uuid().parse(req.params.id);
  const deleted = await tenant(res.locals.user.id, async (db) =>
    db.query("DELETE FROM chat_sessions WHERE id=$1 RETURNING id", [id]),
  );
  if (!deleted.rowCount) throw new HttpError(404, "Chat session not found.");
  res.json({ ok: true });
});
app.get("/api/sessions/:id/messages", async (req, res) => {
  const id = z.uuid().parse(req.params.id);
  res.json(
    await tenant(res.locals.user.id, async (db) =>
      (
        await db.query(
          'SELECT id,session_id AS "sessionId",question,answer,created_at FROM messages WHERE session_id=$1 ORDER BY created_at ASC',
          [id],
        )
      ).rows,
    ),
  );
});
app.delete("/api/messages", async (_req, res) => {
  await tenant(res.locals.user.id, async (db) => {
    await revision(db, "UPDATE");
    await invalidate(db);
  });
  res.json({ ok: true });
});
app.post(
  "/api/chat",
  rateLimit({
    windowMs: 60000,
    limit: 8,
    message: { error: "Please wait before asking another question." },
  }),
  async (req, res) => {
    const data = questionSchema.parse(req.body);
    const providerApiKey = req.get("x-provider-api-key") ?? "";
    const providerBaseUrl = req.get("x-provider-base-url") ?? "";
    if (providerApiKey.length > 1000)
      throw new HttpError(400, "That API key is too long.");
    if (providerBaseUrl.length > 500)
      throw new HttpError(400, "That base URL is too long.");
    if (data.provider && data.provider !== "ollama" && !data.model)
      throw new HttpError(400, "Choose a model before sending your question.");
    if ((!data.provider || data.provider === "ollama") && data.model && /cloud/i.test(data.model))
      throw new HttpError(400, "Cloud-backed Ollama model names are disabled.");
    const owner = res.locals.user.id as string;
    if (activeChats.has(owner) || activeChats.size >= 2)
      throw new HttpError(429, "One answer is already being prepared.");
    activeChats.add(owner);
    const chat = await tenant(owner, async (db) => {
      const current = await revision(db);
      let sessionId = data.sessionId;
      if (sessionId) {
        const session = await db.query(
          "SELECT id,document_id,revision FROM chat_sessions WHERE id=$1",
          [sessionId],
        );
        if (!session.rowCount || session.rows[0].document_id !== (data.documentId ?? null))
          throw new HttpError(404, "This chat session is unavailable.");
        if (session.rows[0].revision !== current)
          throw new HttpError(409, "Your document changed. Start a new chat.");
      } else {
        const prior = await db.query(
          "SELECT id FROM chat_sessions WHERE document_id IS NOT DISTINCT FROM $1 AND revision=$2 ORDER BY updated_at DESC LIMIT 1",
          [data.documentId ?? null, current],
        );
        sessionId = prior.rows[0]?.id;
        if (!sessionId) {
          sessionId = randomUUID();
          await db.query(
            "INSERT INTO chat_sessions(id,owner_id,document_id,title,revision) VALUES($1,$2,$3,'Previous conversation',$4)",
            [sessionId, owner, data.documentId ?? null, current],
          );
        }
      }
      const turns = await db.query<{ question: string; answer: { text?: string } }>(
        "SELECT question,answer FROM messages WHERE session_id=$1 ORDER BY created_at DESC LIMIT 4",
        [sessionId],
      );
      return {
        sessionId,
        history: turns.rows.reverse().map((turn) => ({
          question: turn.question.slice(0, 500),
          answer: (turn.answer.text ?? "").slice(0, 800),
        })),
      };
    }).catch((error: unknown) => {
      activeChats.delete(owner);
      throw error;
    });
    const streaming = req.get("accept")?.includes("text/event-stream") ?? false;
    const sendEvent = (event: string, value: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);
    };
    if (streaming) {
      res.status(200).set({
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.flushHeaders();
      sendEvent("start", { question: data.question, sessionId: chat.sessionId });
    } else res.status(200).type("application/json");
    const keepAlive = setInterval(() => {
      if (res.destroyed || res.writableEnded) return;
      if (streaming) res.write(": keep-alive\n\n");
      else res.write(" \n");
    }, 15000);
    try {
      const answer = await services.answerQuestion(
        owner,
        data.question,
        data.documentId,
        data.mode,
        streaming
          ? (text) => sendEvent("delta", { text })
          : undefined,
        chat.history,
        {
          provider: data.provider,
          model: data.model,
          apiKey: providerApiKey,
          baseUrl: providerBaseUrl,
        },
      );
      await tenant(owner, async (db) => {
        const current = await revision(db);
        const liveSession = await pool.query(
          "SELECT 1 FROM sessions WHERE token_hash=$1 AND user_id=$2 AND expires_at>now()",
          [hash(req.cookies.session), owner],
        );
        if (!liveSession.rowCount)
          throw new HttpError(401, "Your session ended. Please sign in again.");
        if (current !== answer.revision)
          throw new HttpError(
            409,
            "Your documents changed while answering. Please ask again.",
          );
        const sessionCheck = await db.query(
          "SELECT 1 FROM chat_sessions WHERE id=$1 AND revision=$2",
          [chat.sessionId, current],
        );
        if (!sessionCheck.rowCount)
          throw new HttpError(409, "This chat session has expired. Start a new chat.");
        const id = randomUUID();
        await db.query(
          "INSERT INTO messages(id,owner_id,session_id,question,answer,revision) VALUES($1,$2,$3,$4,$5,$6)",
          [id, owner, chat.sessionId, data.question, JSON.stringify(answer), current],
        );
        await db.query(
          "UPDATE chat_sessions SET title=CASE WHEN title='New chat' THEN left($2,64) ELSE title END,updated_at=now() WHERE id=$1",
          [chat.sessionId, data.question],
        );
        await db.query(
          "DELETE FROM messages WHERE id IN (SELECT id FROM messages WHERE session_id=$1 ORDER BY created_at DESC OFFSET 100)",
          [chat.sessionId],
        );
        const result = {
          id,
          sessionId: chat.sessionId,
          question: data.question,
          answer,
          created_at: new Date().toISOString(),
        };
        if (streaming) sendEvent("complete", result);
        else res.end(JSON.stringify(result));
        if (streaming) res.end();
      });
    } catch (e) {
      let failure: HttpError;
      if (e instanceof HttpError) failure = e;
      else if (e instanceof Error && e.name === "TimeoutError")
        failure = new HttpError(
          504,
          "The selected AI model did not finish in time. Please try again.",
        );
      else if (e instanceof Error && data.provider && data.provider !== "ollama")
        failure = new HttpError(503, e.message);
      else
        failure = new HttpError(
          503,
          "The local AI model could not generate an answer. Check the model status and try again.",
        );
      if (streaming && !res.destroyed) {
        sendEvent("error", { error: failure.message });
        res.end();
      } else if (res.headersSent) res.end(JSON.stringify({ error: failure.message }));
      else throw failure;
    } finally {
      clearInterval(keepAlive);
      activeChats.delete(owner);
    }
  },
);
app.use((_req, _res, next) => next(new HttpError(404, "Not found.")));
app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof z.ZodError) {
    res
      .status(400)
      .json({ error: error.issues[0]?.message ?? "Invalid input." });
    return;
  }
  if (error instanceof multer.MulterError) {
    res.status(400).json({
      error:
        error.code === "LIMIT_FILE_SIZE"
          ? "PDFs must be 20 MB or smaller."
          : "Upload one PDF at a time.",
    });
    return;
  }
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  console.error(
    JSON.stringify({
      event: "request_failed",
      type: error instanceof Error ? error.name : "unknown",
    }),
  );
  res.status(500).json({ error: "Something went wrong. Please try again." });
});
