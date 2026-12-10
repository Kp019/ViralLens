"use client";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronRight,
  FileText,
  FolderOpen,
  LoaderCircle,
  LogOut,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type {
  DocumentRecord,
  Message,
  Citation,
} from "../../../packages/contracts";
type Me = {
  email: string;
  revision: number;
  ai: { ready: boolean; mode: string; model: string };
};
type Source = Citation & { content: string };
async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...options,
    headers: {
      ...(options.body instanceof FormData
        ? {}
        : { "Content-Type": "application/json" }),
      ...options.headers,
    },
  });
  const data = await res.json();
  if (!res.ok)
    throw new Error(data.error || "Request failed. Please try again.");
  return data;
}
const date = (value: string) =>
  new Date(value).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
const size = (bytes: number) =>
  bytes < 1_000_000
    ? `${Math.round(bytes / 1000)} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;
export default function Home() {
  const [me, setMe] = useState<Me | null>(null),
    [boot, setBoot] = useState(true),
    [signup, setSignup] = useState(true),
    [email, setEmail] = useState(""),
    [password, setPassword] = useState("");
  const [view, setView] = useState<"documents" | "chat">("documents"),
    [docs, setDocs] = useState<DocumentRecord[]>([]),
    [messages, setMessages] = useState<Message[]>([]),
    [filter, setFilter] = useState(""),
    [scope, setScope] = useState(""),
    [question, setQuestion] = useState(""),
    [mode, setMode] = useState<"ollama" | "extractive">("ollama");
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [asking, setAsking] = useState(false),
    [uploading, setUploading] = useState(false),
    [replace, setReplace] = useState<DocumentRecord | null>(null),
    [deleteDoc, setDeleteDoc] = useState<DocumentRecord | null>(null),
    [source, setSource] = useState<Source | null>(null);
  const fileRef = useRef<HTMLInputElement>(null),
    sourceDialog = useRef<HTMLDialogElement>(null),
    deleteDialog = useRef<HTMLDialogElement>(null),
    revisionRef = useRef<number | null>(null),
    lastMessage = useRef<HTMLDivElement>(null),
    composer = useRef<HTMLTextAreaElement>(null);
  const refresh = useCallback(async () => {
    const data = await api<{ documents: DocumentRecord[]; revision: number }>(
      "/documents",
    );
    setDocs(data.documents);
    if (revisionRef.current !== null && revisionRef.current !== data.revision) {
      setMessages([]);
      setSource(null);
      sourceDialog.current?.close();
    }
    revisionRef.current = data.revision;
  }, []);
  useEffect(() => {
    api<Me>("/me")
      .then(async (user) => {
        setMe(user);
        revisionRef.current = user.revision;
        setMode(user.ai.ready ? "ollama" : "extractive");
        await refresh();
        setMessages(await api<Message[]>("/messages"));
      })
      .catch(() => {})
      .finally(() => setBoot(false));
  }, [refresh]);
  useEffect(() => {
    if (!me) return;
    const timer = setInterval(() => {
      void refresh().catch(() => {});
    }, 2500);
    return () => clearInterval(timer);
  }, [me, refresh]);
  useEffect(() => {
    lastMessage.current?.scrollIntoView({ behavior: "instant", block: "end" });
  }, [messages, asking]);
  useEffect(() => {
    if (source) sourceDialog.current?.showModal();
  }, [source]);
  useEffect(() => {
    if (deleteDoc) deleteDialog.current?.showModal();
  }, [deleteDoc]);
  const ready = docs.filter((d) => ["ready", "partial"].includes(d.status));
  async function auth(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(`/auth/${signup ? "signup" : "login"}`, {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      const user = await api<Me>("/me");
      setMe(user);
      setPassword("");
      revisionRef.current = user.revision;
      setMode(user.ai.ready ? "ollama" : "extractive");
      await refresh();
      setMessages(await api<Message[]>("/messages"));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function upload(file?: File) {
    if (!file) return;
    setError("");
    if (file.size > 20 * 1024 * 1024) {
      setError("Choose a PDF smaller than 20 MB.");
      return;
    }
    setUploading(true);
    const form = new FormData();
    form.append("file", file);
    try {
      await api(replace ? `/documents/${replace.id}/versions` : "/documents", {
        method: "POST",
        body: form,
      });
      setNotice(
        replace
          ? "New version queued. Old evidence has been removed."
          : "Upload received. Processing status appears in your library.",
      );
      setReplace(null);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }
  async function ask(e: FormEvent) {
    e.preventDefault();
    if (asking || !question.trim()) return;
    const text = question;
    setError("");
    setAsking(true);
    try {
      const message = await api<Message>("/chat", {
        method: "POST",
        body: JSON.stringify({
          question: text,
          documentId: scope || undefined,
          mode,
        }),
      });
      if (revisionRef.current !== message.answer.revision) {
        await refresh();
        setNotice("Documents changed. Ask your question again.");
        return;
      }
      setMessages((prev) => [...prev, message]);
      setQuestion("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAsking(false);
      composer.current?.focus();
    }
  }
  async function openSource(c: Citation) {
    setError("");
    try {
      const data = await api<Source>(`/citations/${c.id}`);
      setSource({ ...data, quote: c.quote });
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function remove() {
    if (!deleteDoc) return;
    setBusy(true);
    try {
      await api(`/documents/${deleteDoc.id}`, { method: "DELETE" });
      deleteDialog.current?.close();
      setDeleteDoc(null);
      setNotice("Document, evidence and conversation history deleted.");
      if (scope === deleteDoc.id) setScope("");
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function retry(d: DocumentRecord) {
    try {
      await api(`/documents/${d.id}/retry`, { method: "POST" });
      await refresh();
      setNotice("Document queued for indexing again.");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function checkModels() {
    try {
      const user = await api<Me>("/me");
      setMe(user);
      if (user.ai.ready) {
        setMode("ollama");
        setNotice("Local models are ready. You can generate answers.");
      } else
        setNotice(
          "Models are still unavailable. Use matching passages or wait for the Docker model download.",
        );
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const alert = error ? (
    <div className="alert error" role="alert">
      <span>{error}</span>
      <button aria-label="Dismiss error" onClick={() => setError("")}>
        <X size={18} />
      </button>
    </div>
  ) : null;
  if (boot)
    return (
      <div className="boot">
        <div className="logo">
          <BookOpen size={24} />
        </div>
        <p>Opening your workspace…</p>
      </div>
    );
  if (!me)
    return (
      <main className="auth-shell">
        <section className="auth-story">
          <a className="brand" href="/">
            <span className="logo">
              <BookOpen size={23} />
            </span>
            ViralLens
          </a>
          <div>
            <span className="eyebrow">YOUR KNOWLEDGE. A CLEARER VIEW.</span>
            <h1>
              Good answers
              <br />
              start with
              <br />
              <em>your documents.</em>
            </h1>
            <p>
              Bring your policies, reports and manuals.
              <br />
              Find what matters. See exactly where it came from.
            </p>
            <div className="sample-card">
              <div className="sample-label">
                <FileText size={17} /> Employee handbook.pdf{" "}
                <span>24 pages</span>
              </div>
              <p>“How many days can I work remotely?”</p>
              <div className="sample-answer">
                Find answers grounded in your files.
                <br />
                <span>With a source for every claim.</span>
              </div>
            </div>
          </div>
          <div className="privacy">
            <ShieldCheck size={18} /> Your documents stay on this machine.
          </div>
        </section>
        <section className="auth-form">
          <div className="form-inner">
            <span className="eyebrow">A LITTLE LESS SEARCHING</span>
            <h2>{signup ? "Make room for clarity." : "Welcome back."}</h2>
            <p>
              {signup
                ? "Create your private document workspace."
                : "Your documents are right where you left them."}
            </p>
            {alert}
            <form onSubmit={auth}>
              <label htmlFor="email">Email address</label>
              <input
                id="email"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                maxLength={254}
              />
              <label htmlFor="password">Password</label>
              <input
                id="password"
                type="password"
                autoComplete={signup ? "new-password" : "current-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={12}
                maxLength={128}
                aria-describedby="password-hint"
                placeholder="At least 12 characters"
              />
              <p id="password-hint" className="hint">
                Use at least 12 characters. Password managers welcome.
              </p>
              <button className="primary auth-submit" disabled={busy}>
                {busy ? <LoaderCircle className="spin" size={18} /> : null}
                {signup ? "Create account" : "Sign in"}
              </button>
            </form>
            <p className="auth-switch">
              {signup ? "Already have an account?" : "New to ViralLens?"}{" "}
              <button
                onClick={() => {
                  setSignup(!signup);
                  setError("");
                }}
              >
                {signup ? "Sign in" : "Create an account"}
              </button>
            </p>
            <div className="auth-note">
              <ShieldCheck size={20} />
              <p>
                Local by design. PDFs and AI processing stay on your machine. No
                cloud model provider.
              </p>
            </div>
          </div>
        </section>
      </main>
    );
  return (
    <div className="workspace">
      <a className="skip" href="#main-content">
        Skip to content
      </a>
      <aside className="sidebar">
        <a className="brand" href="/">
          <span className="logo">
            <BookOpen size={21} />
          </span>
          ViralLens
        </a>
        <div className="workspace-label">YOUR WORKSPACE</div>
        <nav aria-label="Main navigation">
          <button
            className={view === "documents" ? "active" : ""}
            onClick={() => setView("documents")}
          >
            <FolderOpen size={19} />
            Documents<span>{docs.length}</span>
          </button>
          <button
            className={view === "chat" ? "active" : ""}
            onClick={() => setView("chat")}
          >
            <MessageSquare size={19} />
            Ask your documents
          </button>
        </nav>
        <div className="sidebar-bottom">
          <div className="local-card">
            <ShieldCheck size={19} />
            <strong>Private. By design.</strong>
            <p>
              Stored here. Processed here.
              <br />
              Your knowledge stays yours.
            </p>
          </div>
          <div className="account">
            <span className="avatar">{me.email[0].toUpperCase()}</span>
            <div>
              <strong>Your workspace</strong>
              <span title={me.email}>{me.email}</span>
            </div>
            <button
              aria-label="Sign out"
              title="Sign out"
              onClick={async () => {
                try {
                  await api("/auth/logout", { method: "POST" });
                  // Drop the entire page context so pending requests from this
                  // account cannot populate a subsequently signed-in workspace.
                  window.location.assign("/");
                } catch (e) {
                  setError((e as Error).message);
                }
              }}
            >
              <LogOut size={17} />
            </button>
          </div>
        </div>
      </aside>
      <main id="main-content" className="main">
        <header className="topbar">
          <span>
            Workspace <ChevronRight size={14} />{" "}
            <strong>
              {view === "documents" ? "Documents" : "Ask your documents"}
            </strong>
          </span>
          <span className="local-badge">
            <span /> Local workspace
          </span>
        </header>
        <div className={`content ${view === "chat" ? "chat-content" : ""}`}>
          {alert}
          {notice ? (
            <div className="alert success" role="status">
              <Check size={18} />
              <span>{notice}</span>
              <button
                aria-label="Dismiss notification"
                onClick={() => setNotice("")}
              >
                <X size={18} />
              </button>
            </div>
          ) : null}
          {view === "documents" ? (
            <>
              <div className="page-heading">
                <div>
                  <span className="eyebrow">A HOME FOR YOUR KNOWLEDGE</span>
                  <h1>Your documents</h1>
                  <p>Everything you need to know, a question away.</p>
                </div>
                <button
                  className="primary"
                  onClick={() => {
                    setReplace(null);
                    fileRef.current?.click();
                  }}
                  disabled={uploading || docs.length >= 20}
                >
                  {uploading ? (
                    <LoaderCircle className="spin" size={18} />
                  ) : (
                    <Plus size={19} />
                  )}
                  Upload document
                </button>
              </div>
              <section className="overview" aria-label="Library summary">
                <div>
                  <span className="stat-icon">
                    <FolderOpen size={21} />
                  </span>
                  <div>
                    <strong>{docs.length.toString().padStart(2, "0")}</strong>
                    <span>Documents in your library</span>
                  </div>
                </div>
                <div>
                  <span className="stat-icon">
                    <Check size={21} />
                  </span>
                  <div>
                    <strong>{ready.length.toString().padStart(2, "0")}</strong>
                    <span>Ready for your questions</span>
                  </div>
                </div>
                <div>
                  <span className="stat-icon">
                    <ShieldCheck size={21} />
                  </span>
                  <div>
                    <strong>100% local</strong>
                    <span>No cloud document processing</span>
                  </div>
                </div>
              </section>
              <div className="section-toolbar">
                <div className="tabs">
                  <span>
                    All documents <b>{docs.length}</b>
                  </span>
                </div>
                <label className="search">
                  <Search size={17} />
                  <input
                    aria-label="Search documents by name"
                    placeholder="Search documents…"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  />
                </label>
              </div>
              {!docs.length ? (
                <section
                  className="empty-library"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    setReplace(null);
                    void upload(e.dataTransfer.files[0]);
                  }}
                >
                  <div className="empty-icon">
                    <FileText size={32} />
                  </div>
                  <h2>Your next answer starts here.</h2>
                  <p>
                    Add your first PDF and turn a pile of pages
                    <br />
                    into knowledge you can actually use.
                  </p>
                  <button
                    className="primary"
                    onClick={() => {
                      setReplace(null);
                      fileRef.current?.click();
                    }}
                    disabled={uploading}
                  >
                    <Upload size={18} />
                    {uploading ? "Uploading…" : "Upload your first PDF"}
                  </button>
                  <span>or drop a PDF here · Up to 20 MB and 200 pages</span>
                </section>
              ) : (
                <div className="document-grid">
                  {docs
                    .filter((d) =>
                      d.name.toLowerCase().includes(filter.toLowerCase()),
                    )
                    .map((d) => (
                      <article className="document-card" key={d.id}>
                        <div className="card-top">
                          <span className="pdf-icon">
                            <FileText size={25} />
                            <small>PDF</small>
                          </span>
                          <span className={`status ${d.status}`}>
                            {["queued", "processing"].includes(d.status) ? (
                              <LoaderCircle size={12} className="spin" />
                            ) : null}
                            {
                              {
                                ready: "Ready to ask",
                                partial: "Partially readable",
                                queued: "Queued",
                                processing: "Processing",
                                failed: "Needs attention",
                              }[d.status]
                            }
                          </span>
                        </div>
                        <h2 title={d.name}>{d.name}</h2>
                        <p className="doc-meta">
                          {d.pages ? `${d.pages} pages · ` : ""}
                          {size(d.size)}{" "}
                          <span>Version {d.current_version}</span>
                        </p>
                        <div className="doc-description">
                          {d.status === "ready"
                            ? "Your document is indexed and ready for questions."
                            : d.status === "partial"
                              ? `Pages ${d.excluded_pages.join(", ")} could not be read and are excluded from answers.`
                              : d.status === "failed"
                                ? d.error
                                : "Reading pages and preparing searchable evidence. You can leave this screen."}
                        </div>
                        {d.error && d.status !== "failed" ? (
                          <p className="index-warning">{d.error}</p>
                        ) : null}
                        <div className="doc-date">
                          Added {date(d.created_at)}
                        </div>
                        <div className="card-actions">
                          {["ready", "partial"].includes(d.status) ? (
                            <button
                              className="ask-link"
                              onClick={() => {
                                setScope(d.id);
                                setView("chat");
                              }}
                            >
                              <MessageSquare size={16} />
                              Ask document
                            </button>
                          ) : (
                            <button
                              className="ask-link"
                              disabled={d.status !== "failed"}
                              onClick={() => void retry(d)}
                            >
                              <RefreshCw size={15} />
                              {d.status === "failed"
                                ? "Try again"
                                : "Preparing…"}
                            </button>
                          )}
                          <div>
                            <button
                              title="Replace with a new version"
                              aria-label={`Replace ${d.name}`}
                              onClick={() => {
                                setReplace(d);
                                fileRef.current?.click();
                              }}
                            >
                              <RefreshCw size={16} />
                            </button>
                            {d.error && d.status !== "failed" ? (
                              <button
                                title="Retry semantic indexing"
                                aria-label={`Reindex ${d.name}`}
                                onClick={() => void retry(d)}
                              >
                                <Sparkles size={16} />
                              </button>
                            ) : null}
                            <button
                              title="Delete document"
                              aria-label={`Delete ${d.name}`}
                              onClick={() => setDeleteDoc(d)}
                            >
                              <Trash2 size={16} />
                            </button>
                          </div>
                        </div>
                      </article>
                    ))}
                </div>
              )}
              {docs.length > 0 &&
              !docs.some((d) =>
                d.name.toLowerCase().includes(filter.toLowerCase()),
              ) ? (
                <div className="no-results">No documents match “{filter}”.</div>
              ) : null}
              <div className="library-footer">
                <ShieldCheck size={16} />
                <span>
                  Only you can access your library. Replacing or deleting a file
                  clears conversation history to remove stale evidence.
                </span>
                <span>{docs.length} / 20 documents</span>
              </div>
              <section className="how-it-works">
                <span className="eyebrow">FROM PAGES TO PERSPECTIVE</span>
                <div>
                  <article>
                    <span>01</span>
                    <h3>Bring your documents</h3>
                    <p>
                      Policies, reports, manuals. Upload a digital PDF to get
                      started.
                    </p>
                  </article>
                  <article>
                    <span>02</span>
                    <h3>Ask in your own words</h3>
                    <p>Find the detail you need without reading every page.</p>
                  </article>
                  <article>
                    <span>03</span>
                    <h3>Go straight to the source</h3>
                    <p>
                      Every answer links back to the evidence. Verify what
                      matters.
                    </p>
                  </article>
                </div>
              </section>
            </>
          ) : (
            <>
              <div className="page-heading">
                <div>
                  <span className="eyebrow">
                    LESS SEARCHING. MORE UNDERSTANDING.
                  </span>
                  <h1>Ask your documents</h1>
                  <p>
                    Answers grounded in your files, with the evidence alongside.
                  </p>
                </div>
                <button
                  className="secondary"
                  onClick={async () => {
                    try {
                      await api("/messages", { method: "DELETE" });
                      setMessages([]);
                      await refresh();
                    } catch (e) {
                      setError((e as Error).message);
                    }
                  }}
                  disabled={asking || !messages.length}
                >
                  <Plus size={17} />
                  New conversation
                </button>
              </div>
              <div className="chat-controls">
                <label>
                  Search within
                  <select
                    value={scope}
                    onChange={(e) => setScope(e.target.value)}
                  >
                    <option value="">All ready documents</option>
                    {ready.map((d) => (
                      <option value={d.id} key={d.id}>
                        {d.name} · v{d.current_version}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Answer mode
                  <select
                    value={mode}
                    onChange={(e) =>
                      setMode(e.target.value as "ollama" | "extractive")
                    }
                  >
                    <option value="ollama">Local AI answer</option>
                    <option value="extractive">Matching passages</option>
                  </select>
                </label>
                <button
                  className="model-status"
                  onClick={() => void checkModels()}
                >
                  <span className={me.ai.ready ? "ready-dot" : "pending-dot"} />
                  {me.ai.ready ? "Local model ready" : "Check local models"}
                  <RefreshCw size={13} />
                </button>
              </div>
              {!me.ai.ready ? (
                <div className="model-note">
                  Local models may still be downloading. Matching passages works
                  without a model; it returns source excerpts, not AI-generated
                  answers.
                </div>
              ) : null}
              <section className="conversation" aria-label="Conversation">
                {!messages.length ? (
                  <div className="chat-empty">
                    <span className="empty-icon">
                      <Sparkles size={29} />
                    </span>
                    <h2>What would you like to understand?</h2>
                    <p>
                      {ready.length
                        ? "Start with a specific question. We’ll find the evidence in your documents."
                        : "Upload a digital PDF and wait for it to be ready, then ask your first question."}
                    </p>
                    {ready.length ? (
                      <div className="suggestions">
                        {[
                          "What are the key deadlines?",
                          "What are the main requirements?",
                          "What exceptions are mentioned?",
                        ].map((q) => (
                          <button
                            key={q}
                            onClick={() => {
                              setQuestion(q);
                              composer.current?.focus();
                            }}
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <button
                        className="secondary"
                        onClick={() => setView("documents")}
                      >
                        Go to documents
                      </button>
                    )}
                  </div>
                ) : (
                  messages.map((m) => (
                    <article className="exchange" key={m.id}>
                      <div className="user-question">
                        <span className="avatar">
                          {me.email[0].toUpperCase()}
                        </span>
                        <p>{m.question}</p>
                      </div>
                      <div className="answer-block">
                        <span className="answer-icon">
                          <BookOpen size={20} />
                        </span>
                        <div>
                          <div className="answer-label">
                            ViralLens{" "}
                            <span>
                              {m.answer.mode === "extractive"
                                ? "MATCHING PASSAGES"
                                : "LOCAL AI"}
                            </span>
                          </div>
                          <p className="answer-text">{m.answer.text}</p>
                          {m.answer.citations.length ? (
                            <div className="citations">
                              {m.answer.citations.map((c, i) => (
                                <button
                                  onClick={() => void openSource(c)}
                                  key={c.id}
                                >
                                  <FileText size={15} />
                                  <span>
                                    <strong>
                                      [{i + 1}] {c.name}
                                    </strong>
                                    <small>
                                      Page {c.page} · Version {c.version}
                                    </small>
                                  </span>
                                  <ChevronRight size={15} />
                                </button>
                              ))}
                            </div>
                          ) : null}
                          {m.answer.mode === "extractive"
                            ? m.answer.citations.map((c) => (
                                <blockquote key={c.id}>{c.quote}</blockquote>
                              ))
                            : null}
                        </div>
                      </div>
                    </article>
                  ))
                )}
                {asking ? (
                  <div className="thinking" role="status">
                    <LoaderCircle className="spin" size={18} />
                    Reading your evidence locally…{" "}
                    <span>CPU inference can take a minute or more.</span>
                  </div>
                ) : null}
                <div ref={lastMessage} />
              </section>
              <form className="composer" onSubmit={ask}>
                <label className="sr-only" htmlFor="question">
                  Ask a question about your documents
                </label>
                <textarea
                  id="question"
                  ref={composer}
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder={
                    ready.length
                      ? "Ask a question about your documents…"
                      : "Add a document to start asking questions"
                  }
                  rows={2}
                  minLength={3}
                  maxLength={2000}
                  required
                  disabled={!ready.length}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
                <div>
                  <span>
                    <ShieldCheck size={13} /> Private & local{" "}
                    <span className="keyboard-hint">
                      · Enter to send · Shift + Enter for a new line
                    </span>
                  </span>
                  <button
                    type="submit"
                    className="send"
                    aria-label="Send question"
                    disabled={
                      asking || !ready.length || question.trim().length < 3
                    }
                  >
                    {asking ? (
                      <LoaderCircle size={20} className="spin" />
                    ) : (
                      <ArrowUp size={20} />
                    )}
                  </button>
                </div>
              </form>
              <p className="chat-disclaimer">
                Verify important answers against the original source. If
                evidence is missing, ViralLens will say so.
              </p>
            </>
          )}
        </div>
      </main>
      <input
        className="sr-only"
        tabIndex={-1}
        ref={fileRef}
        type="file"
        accept="application/pdf,.pdf"
        aria-label="Choose PDF"
        onChange={(e) => void upload(e.target.files?.[0])}
      />
      <dialog
        ref={deleteDialog}
        onClose={() => setDeleteDoc(null)}
        className="confirm-dialog"
        aria-labelledby="delete-title"
      >
        <div className="dialog-heading">
          <span className="danger-icon">
            <Trash2 size={24} />
          </span>
          <button
            aria-label="Close delete dialog"
            onClick={() => deleteDialog.current?.close()}
          >
            <X size={20} />
          </button>
        </div>
        <h2 id="delete-title">Delete this document?</h2>
        <p>
          <strong>{deleteDoc?.name}</strong> and all its extracted evidence will
          be removed. Your conversation history will also be cleared so old
          answers cannot linger.
        </p>
        <p className="hint">
          This can’t be undone. Database backups, if you create any, must be
          managed separately.
        </p>
        <div className="dialog-actions">
          <button
            className="secondary"
            autoFocus
            onClick={() => deleteDialog.current?.close()}
          >
            Keep document
          </button>
          <button
            className="danger"
            disabled={busy}
            onClick={() => void remove()}
          >
            {busy ? "Deleting…" : "Delete document"}
          </button>
        </div>
      </dialog>
      <dialog
        ref={sourceDialog}
        onClose={() => setSource(null)}
        className="source-dialog"
        aria-labelledby="source-title"
      >
        <div className="dialog-heading">
          <span className="eyebrow">SOURCE EVIDENCE</span>
          <button
            aria-label="Close source"
            onClick={() => sourceDialog.current?.close()}
            autoFocus
          >
            <X size={21} />
          </button>
        </div>
        <h2 id="source-title">{source?.name}</h2>
        <p className="source-meta">
          Page {source?.page} · Version {source?.version}
        </p>
        <h3>Cited passage</h3>
        <blockquote>{source?.quote}</blockquote>
        <h3>Surrounding evidence</h3>
        <pre>{source?.content}</pre>
        <p className="hint">
          Table extraction preserves text and reading order where possible.
          Check the original layout before relying on numerical comparisons.
        </p>
        <a
          className="primary"
          href={
            source
              ? `/api/documents/${source.documentId}/file?version=${source.version}#page=${source.page}`
              : "#"
          }
          target="_blank"
          rel="noopener noreferrer"
        >
          <FileText size={17} />
          Open original PDF page
        </a>
      </dialog>
    </div>
  );
}
