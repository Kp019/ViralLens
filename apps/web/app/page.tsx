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
  ChatSession,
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
  if (!res.ok || (data && typeof data === "object" && "error" in data))
    throw new Error(data.error || "Request failed. Please try again.");
  return data;
}
async function streamChatMessage(
  payload: { question: string; documentId?: string; sessionId: string; mode: "ollama" },
  onDelta: (text: string) => void,
): Promise<Message> {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || "Request failed. Please try again.");
  }
  if (!response.body) throw new Error("The response stream was unavailable.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let complete: Message | null = null;
  let streamError: string | null = null;
  const dispatch = (frame: string) => {
    let event = "message";
    const data: string[] = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) event = line.slice(6).trim();
      if (line.startsWith("data:")) data.push(line.slice(5).trim());
    }
    if (!data.length) return;
    const value = JSON.parse(data.join("\n"));
    if (event === "delta") onDelta(value.text);
    else if (event === "complete") complete = value as Message;
    else if (event === "error") streamError = value.error;
  };
  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() ?? "";
    frames.forEach(dispatch);
    if (done) break;
  }
  if (buffer.trim()) dispatch(buffer);
  if (streamError) throw new Error(streamError);
  if (!complete) throw new Error("The answer stream ended before completion.");
  return complete;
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
    [activeDocument, setActiveDocument] = useState<DocumentRecord | null>(null),
    [docs, setDocs] = useState<DocumentRecord[]>([]),
    [messages, setMessages] = useState<Message[]>([]),
    [chatSessions, setChatSessions] = useState<ChatSession[]>([]),
    [sessionId, setSessionId] = useState<string | null>(null),
    [filter, setFilter] = useState(""),
    [scope, setScope] = useState(""),
    [question, setQuestion] = useState("");
  const [streamingQuestion, setStreamingQuestion] = useState(""),
    [streamingAnswer, setStreamingAnswer] = useState("");
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [sessionLoading, setSessionLoading] = useState(false),
    [asking, setAsking] = useState(false),
    [uploading, setUploading] = useState(false),
    [replace, setReplace] = useState<DocumentRecord | null>(null),
    [deleteDoc, setDeleteDoc] = useState<DocumentRecord | null>(null),
    [source, setSource] = useState<Source | null>(null);
  const fileRef = useRef<HTMLInputElement>(null),
    sourceDialog = useRef<HTMLDialogElement>(null),
    deleteDialog = useRef<HTMLDialogElement>(null),
    revisionRef = useRef<number | null>(null),
    conversation = useRef<HTMLElement>(null),
    composer = useRef<HTMLTextAreaElement>(null);
  const refresh = useCallback(async () => {
    const data = await api<{ documents: DocumentRecord[]; revision: number }>(
      "/documents",
    );
    setDocs(data.documents);
    if (revisionRef.current !== null && revisionRef.current !== data.revision) {
      setMessages([]);
      setChatSessions([]);
      setSessionId(null);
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
        await refresh();
        setMessages(await api<Message[]>("/messages"));
        setChatSessions(await api<ChatSession[]>("/sessions"));
      })
      .catch(() => {})
      .finally(() => setBoot(false));
  }, [refresh]);
  useEffect(() => {
    if (!me || !docs.some((doc) => ["queued", "processing"].includes(doc.status)))
      return;
    const timer = setInterval(() => void refresh().catch(() => {}), 3000);
    return () => clearInterval(timer);
  }, [me, docs, refresh]);
  useEffect(() => {
    if (view !== "chat" || !conversation.current) return;
    conversation.current.scrollTo({
      top: conversation.current.scrollHeight,
      behavior: "auto",
    });
  }, [messages, asking, streamingAnswer, view, scope]);
  useEffect(() => {
    if (source) sourceDialog.current?.showModal();
  }, [source]);
  useEffect(() => {
    if (deleteDoc) deleteDialog.current?.showModal();
  }, [deleteDoc]);
  const ready = docs.filter((d) => ["ready", "partial"].includes(d.status));
  const documentMessages = messages;
  async function openDocumentChat(document: DocumentRecord) {
    setActiveDocument(document);
    setScope(document.id);
    setView("chat");
    setError("");
    setMessages([]);
    setChatSessions([]);
    setSessionId(null);
    setQuestion("");
    setSessionLoading(true);
    try {
      const sessions = await api<ChatSession[]>("/sessions");
      const documentSessions = sessions.filter(
        (session) => session.document_id === document.id,
      );
      const active =
        documentSessions[0] ??
        (await api<ChatSession>("/sessions", {
          method: "POST",
          body: JSON.stringify({ documentId: document.id }),
        }));
      setChatSessions(
        documentSessions.length
          ? sessions
          : [active, ...sessions].slice(0, 100),
      );
      setSessionId(active.id);
      setMessages(
        await api<Message[]>(`/sessions/${active.id}/messages`),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSessionLoading(false);
    }
  }
  async function startNewChat() {
    if (!activeDocument) return;
    setScope(activeDocument.id);
    setView("chat");
    setSessionLoading(true);
    setError("");
    try {
      const session = await api<ChatSession>("/sessions", {
        method: "POST",
        body: JSON.stringify({ documentId: activeDocument.id }),
      });
      setChatSessions((previous) => [session, ...previous]);
      setSessionId(session.id);
      setMessages([]);
      setQuestion("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSessionLoading(false);
    }
  }
  async function selectChatSession(session: ChatSession) {
    const document = docs.find((item) => item.id === session.document_id);
    if (!document) {
      setError("The document for this chat is no longer available.");
      return;
    }
    setSessionLoading(true);
    setError("");
    setActiveDocument(document);
    setScope(document.id);
    setView("chat");
    setMessages([]);
    setSessionId(session.id);
    setQuestion("");
    try {
      const history = await api<Message[]>(
        `/sessions/${session.id}/messages`,
      );
      setSessionId(session.id);
      setMessages(history);
      setQuestion("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSessionLoading(false);
    }
  }
  async function deleteChatSession(session: ChatSession) {
    if (!window.confirm(`Delete “${session.title}”? This chat history will be removed.`))
      return;
    setSessionLoading(true);
    setError("");
    try {
      await api(`/sessions/${session.id}`, { method: "DELETE" });
      const remaining = chatSessions.filter((item) => item.id !== session.id);
      setChatSessions(remaining);
      if (sessionId === session.id) {
        setMessages([]);
        setSessionId(null);
        const next = remaining.find(
          (item) => item.document_id === activeDocument?.id,
        );
        if (next) {
          setSessionId(next.id);
          setMessages(await api<Message[]>(`/sessions/${next.id}/messages`));
        } else if (activeDocument) {
          const created = await api<ChatSession>("/sessions", {
            method: "POST",
            body: JSON.stringify({ documentId: activeDocument.id }),
          });
          setChatSessions((items) => [created, ...items]);
          setSessionId(created.id);
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSessionLoading(false);
    }
  }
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
      await refresh();
      setMessages(await api<Message[]>("/messages"));
      setChatSessions(await api<ChatSession[]>("/sessions"));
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
    setStreamingQuestion(text);
    setStreamingAnswer("");
    try {
      const message = await streamChatMessage(
        {
          question: text,
          documentId: scope || undefined,
          sessionId: sessionId!,
          mode: "ollama",
        },
        (delta) => setStreamingAnswer((previous) => previous + delta),
      );
      if (revisionRef.current !== message.answer.revision) {
        await refresh();
        setNotice("Documents changed. Ask your question again.");
        return;
      }
      setMessages((prev) => [...prev, message]);
      setChatSessions((previous) =>
        previous
          .map((session) =>
            session.id === message.sessionId
              ? {
                  ...session,
                  title:
                    session.title === "New chat"
                      ? text.trim().slice(0, 64)
                      : session.title,
                  updated_at: message.created_at,
                }
              : session,
          )
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
      );
      setQuestion("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStreamingQuestion("");
      setStreamingAnswer("");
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
      if (scope === deleteDoc.id) {
        setScope("");
        setActiveDocument(null);
        setView("documents");
      }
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
        setNotice("Local models are ready. You can generate answers.");
      } else
        setNotice(
          "The local AI model is not ready yet. Wait for the model download, then check again.",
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
    <div className={`workspace ${view === "chat" ? "chat-workspace" : ""}`}>
      <a className="skip" href="#main-content">
        Skip to content
      </a>
      {view === "chat" ? (
      <aside className="sidebar" aria-label="Workspace sidebar">
        <a className="sidebar-brand" href="/">
          <span className="logo"><BookOpen size={20} /></span>
          ViralLens
        </a>
        <button
          className="sidebar-documents"
          onClick={() => setView("documents")}
        >
          <FolderOpen size={17} /> Documents
          <span>{docs.length}</span>
        </button>
        <section className="sidebar-history" aria-label="Chat history">
          <div className="sidebar-history-heading">
            <div>
              <MessageSquare size={15} />
              <strong>Chat history</strong>
            </div>
            <button
              className="sidebar-new-chat"
              aria-label="Start a new chat for the open document"
              title={activeDocument ? "New chat" : "Open a document first"}
              disabled={!activeDocument || sessionLoading || asking}
              onClick={() => void startNewChat()}
            >
              <Plus size={16} />
            </button>
          </div>
          <div className="sidebar-session-list">
            {chatSessions.length ? (
              chatSessions.map((session) => (
                <div className="sidebar-session-row" key={session.id}>
                  <button
                    className={`sidebar-session ${session.id === sessionId ? "selected" : ""}`}
                    onClick={() => void selectChatSession(session)}
                    disabled={sessionLoading || asking}
                    aria-current={session.id === sessionId ? "page" : undefined}
                  >
                    <strong>{session.title || "New chat"}</strong>
                    <small>{session.document_name ?? "Document chat"}</small>
                  </button>
                  <button
                    className="sidebar-delete-session"
                    title="Delete chat"
                    aria-label={`Delete chat: ${session.title}`}
                    disabled={sessionLoading || asking}
                    onClick={() => void deleteChatSession(session)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))
            ) : (
              <p className="sidebar-history-empty">Your document chats will appear here.</p>
            )}
          </div>
        </section>
        <div className="sidebar-bottom">
          <span><ShieldCheck size={15} /> Private, by design</span>
        </div>
      </aside>
      ) : null}
      <main id="main-content" className="main">
        <header className="topbar">
          <div className="topbar-context" aria-label="Current location">
            <span>Workspace</span>
            <ChevronRight size={14} />
            <strong>
              {view === "documents"
                ? "Documents"
                : (activeDocument?.name ?? "Document chat")}
            </strong>
          </div>
          <div className="topbar-actions">
            <span className="local-badge"><span /> Local workspace</span>
            <div className="topbar-account">
              <span className="avatar">{me.email[0].toUpperCase()}</span>
              <span className="topbar-email" title={me.email}>{me.email}</span>
              <button
                aria-label="Sign out"
                title="Sign out"
                onClick={async () => {
                  try {
                    await api("/auth/logout", { method: "POST" });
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
                        <button
                          className="document-open"
                          disabled={!["ready", "partial"].includes(d.status)}
                          onClick={() => void openDocumentChat(d)}
                          aria-label={`Open chat with ${d.name}`}
                        >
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
                        </button>
                        <div className="card-actions">
                          {["ready", "partial"].includes(d.status) ? (
                            <button
                              className="ask-link"
                              onClick={() => void openDocumentChat(d)}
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
            </>
          ) : (
            <>
              <div className="page-heading">
                <div>
                  <button
                    className="back-link"
                    onClick={() => setView("documents")}
                  >
                    <ChevronRight size={15} className="back-chevron" />{" "}
                    Documents
                  </button>
                  <h1>{activeDocument?.name ?? "Document chat"}</h1>
                  <p>
                    {activeDocument?.pages
                      ? `${activeDocument.pages} pages · `
                      : ""}
                    Ask anything about this document.
                  </p>
                </div>
              </div>
              <div className="chat-controls">
                <span className="answer-mode-label">Local AI answer</span>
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
                  The local AI model is not ready yet. Answers will be available
                  when the model download is complete.
                </div>
              ) : null}
              <section
                className="conversation"
                aria-label="Conversation"
                ref={conversation}
              >
                {sessionLoading ? (
                  <div className="session-loading">Loading chat history…</div>
                ) : !documentMessages.length && !asking ? (
                  <div className="chat-empty">
                    <span className="empty-icon">
                      <Sparkles size={29} />
                    </span>
                    <h2>What would you like to understand?</h2>
                    <p>
                      {activeDocument
                        ? `Ask a question and get an answer grounded in ${activeDocument.name}.`
                        : "Open a ready document to start a conversation."}
                    </p>
                    {activeDocument ? (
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
                  <>
                    {documentMessages.map((m) => (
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
                            <details className="citations">
                              <summary>
                                <FileText size={14} />
                                Sources ({m.answer.citations.length})
                              </summary>
                              <div className="citation-list">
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
                            </details>
                          ) : null}
                          {m.answer.mode === "extractive"
                            ? m.answer.citations.map((c) => (
                                <blockquote key={c.id}>{c.quote}</blockquote>
                              ))
                            : null}
                        </div>
                      </div>
                    </article>
                    ))}
                    {asking ? (
                      <article className="exchange streaming-exchange">
                        <div className="user-question">
                          <span className="avatar">
                            {me.email[0].toUpperCase()}
                          </span>
                          <p>{streamingQuestion}</p>
                        </div>
                        <div className="answer-block">
                          <span className="answer-icon">
                            <BookOpen size={20} />
                          </span>
                          <div>
                            <div className="answer-label">
                              ViralLens <span>LOCAL AI</span>
                            </div>
                            <p className="answer-text" aria-live="polite">
                              {streamingAnswer || "Finding relevant passages…"}
                              <span className="streaming-caret" aria-hidden="true" />
                            </p>
                          </div>
                        </div>
                      </article>
                    ) : null}
                  </>
                )}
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
                    activeDocument
                      ? `Ask about ${activeDocument.name}…`
                      : "Open a ready document to start asking questions"
                  }
                  rows={2}
                  minLength={3}
                  maxLength={2000}
                  required
                  disabled={
                    asking ||
                    sessionLoading ||
                    !sessionId ||
                    !me.ai.ready ||
                    !activeDocument ||
                    !ready.some((d) => d.id === activeDocument.id)
                  }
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
                      asking ||
                      sessionLoading ||
                      !sessionId ||
                      !me.ai.ready ||
                      !activeDocument ||
                      !ready.some((d) => d.id === activeDocument.id) ||
                      question.trim().length < 3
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
