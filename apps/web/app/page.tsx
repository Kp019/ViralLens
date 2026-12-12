"use client";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronRight,
  Download,
  FileText,
  FolderOpen,
  LoaderCircle,
  LogOut,
  Menu,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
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
  ModelProvider,
} from "../../../packages/contracts";
type ConfiguredProviders = {
  openai: boolean;
  anthropic: boolean;
  gemini: boolean;
  openrouter: boolean;
  custom: boolean;
  customKey: boolean;
  customUrl: string;
};
type Me = {
  email: string;
  revision: number;
  ai: {
    ready: boolean;
    mode: string;
    model: string;
    models: string[];
    configured?: ConfiguredProviders;
  };
};
const providerLabel: Record<ModelProvider, string> = {
  ollama: "Local models (Ollama)",
  openai: "OpenAI (ChatGPT)",
  anthropic: "Anthropic (Claude)",
  gemini: "Google Gemini",
  openrouter: "OpenRouter",
  custom: "OpenAI-compatible",
};
const providerBadgeLabel: Record<ModelProvider, string> = {
  ollama: "LOCAL",
  openai: "OPENAI",
  anthropic: "CLAUDE",
  gemini: "GEMINI",
  openrouter: "OPENROUTER",
  custom: "CUSTOM",
};
const suggestedModels: Record<ModelProvider, string[]> = {
  ollama: [
    "llama3.2:3b",
    "qwen2.5:3b",
    "gemma3:4b",
    "mistral:7b",
    "deepseek-r1:7b",
    "phi4-mini",
  ],
  openai: ["gpt-4.1-mini", "gpt-4.1", "gpt-4o-mini", "gpt-4o", "o4-mini"],
  anthropic: [
    "claude-sonnet-4-20250514",
    "claude-3-7-sonnet-latest",
    "claude-3-5-haiku-latest",
  ],
  gemini: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
  openrouter: [
    "openai/gpt-4o-mini",
    "anthropic/claude-sonnet-4",
    "google/gemini-2.5-flash",
    "meta-llama/llama-3.3-70b-instruct",
    "deepseek/deepseek-chat-v3-0324",
  ],
  custom: [],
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
  payload: {
    question: string;
    documentId?: string;
    sessionId: string;
    mode: "ollama";
    provider: ModelProvider;
    model: string;
  },
  credentials: { apiKey?: string; baseUrl?: string },
  onDelta: (text: string) => void,
): Promise<Message> {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      ...(credentials.apiKey
        ? { "X-Provider-Api-Key": credentials.apiKey }
        : {}),
      ...(credentials.baseUrl
        ? { "X-Provider-Base-Url": credentials.baseUrl }
        : {}),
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

function renderInlineContent(
  text: string,
  citations: Citation[],
  onOpenSource?: (citation: Citation) => void,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenPattern = /(\*\*[^*]+\*\*|`[^`]+`|\[\d+\])/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = tokenPattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("[") && token.endsWith("]")) {
      const citationNumber = Number(token.slice(1, -1));
      const citation = citations[citationNumber - 1];
      if (citation && onOpenSource) {
        nodes.push(
          <button
            key={key++}
            type="button"
            className="inline-cite"
            onClick={() => onOpenSource(citation)}
            title={`View source: ${citation.name}, Page ${citation.page}`}
            aria-label={`View source ${citationNumber}: ${citation.name}, page ${citation.page}`}
          >
            {citationNumber}
          </button>,
        );
      } else {
        nodes.push(token);
      }
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function FormattedAnswer({
  text,
  citations = [],
  onOpenSource,
  streaming = false,
}: {
  text: string;
  citations?: Citation[];
  onOpenSource?: (citation: Citation) => void;
  streaming?: boolean;
}) {
  type Block =
    | { type: "p"; lines: string[] }
    | { type: "ul"; items: string[] }
    | { type: "ol"; items: string[] };
  const blocks: Block[] = [];
  const rawLines = text.split(/\r?\n/);

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) {
      if (blocks.length && blocks[blocks.length - 1].type === "p") {
        blocks.push({ type: "p", lines: [] });
      }
      continue;
    }
    const bulletMatch = /^(?:•|-|\*)\s+(.*)$/.exec(line);
    if (bulletMatch) {
      const last = blocks[blocks.length - 1];
      if (last?.type === "ul") last.items.push(bulletMatch[1]);
      else blocks.push({ type: "ul", items: [bulletMatch[1]] });
      continue;
    }
    const numberedMatch = /^\d+[.)]\s+(.*)$/.exec(line);
    if (numberedMatch) {
      const last = blocks[blocks.length - 1];
      if (last?.type === "ol") last.items.push(numberedMatch[1]);
      else blocks.push({ type: "ol", items: [numberedMatch[1]] });
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (last?.type === "p") last.lines.push(line);
    else blocks.push({ type: "p", lines: [line] });
  }

  const nonEmptyBlocks = blocks.filter((block) =>
    block.type === "p" ? block.lines.length > 0 : block.items.length > 0,
  );
  const caret = streaming ? (
    <span className="streaming-caret" aria-hidden="true" />
  ) : null;

  return (
    <div className="answer-text" aria-live={streaming ? "polite" : undefined}>
      {nonEmptyBlocks.map((block, blockIndex) => {
        const isLastBlock = blockIndex === nonEmptyBlocks.length - 1;
        if (block.type === "ul") {
          return (
            <ul className="answer-list" key={blockIndex}>
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>
                  {renderInlineContent(item, citations, onOpenSource)}
                  {isLastBlock && itemIndex === block.items.length - 1
                    ? caret
                    : null}
                </li>
              ))}
            </ul>
          );
        }
        if (block.type === "ol") {
          return (
            <ol className="answer-list" key={blockIndex}>
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>
                  {renderInlineContent(item, citations, onOpenSource)}
                  {isLastBlock && itemIndex === block.items.length - 1
                    ? caret
                    : null}
                </li>
              ))}
            </ol>
          );
        }
        return (
          <p key={blockIndex}>
            {renderInlineContent(
              block.lines.join(" "),
              citations,
              onOpenSource,
            )}
            {isLastBlock ? caret : null}
          </p>
        );
      })}
    </div>
  );
}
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
  const [modelProvider, setModelProvider] = useState<ModelProvider>("ollama"),
    [selectedModels, setSelectedModels] = useState<
      Partial<Record<ModelProvider, string>>
    >({
      openai: suggestedModels.openai[0],
      anthropic: suggestedModels.anthropic[0],
      gemini: suggestedModels.gemini[0],
      openrouter: suggestedModels.openrouter[0],
    }),
    [providerKeys, setProviderKeys] = useState<
      Partial<Record<ModelProvider, string>>
    >({}),
    [customBaseUrl, setCustomBaseUrl] = useState(""),
    [modelCatalogs, setModelCatalogs] = useState<
      Partial<Record<ModelProvider, string[]>>
    >({}),
    [loadingModels, setLoadingModels] = useState(false),
    [pullModelName, setPullModelName] = useState(""),
    [pullingModel, setPullingModel] = useState(false),
    [rememberKeys, setRememberKeys] = useState(false),
    [modelError, setModelError] = useState(""),
    [modelNotice, setModelNotice] = useState(""),
    [settingsLoaded, setSettingsLoaded] = useState(false);
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [sessionLoading, setSessionLoading] = useState(false),
    [asking, setAsking] = useState(false),
    [uploading, setUploading] = useState(false),
    [replace, setReplace] = useState<DocumentRecord | null>(null),
    [deleteDoc, setDeleteDoc] = useState<DocumentRecord | null>(null),
    [source, setSource] = useState<Source | null>(null),
    [drawerOpen, setDrawerOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null),
    sourceDialog = useRef<HTMLDialogElement>(null),
    deleteDialog = useRef<HTMLDialogElement>(null),
    modelDialog = useRef<HTMLDialogElement>(null),
    mobileDrawerDialog = useRef<HTMLDialogElement>(null),
    mobileDrawerScroller = useRef<HTMLDivElement>(null),
    mobileDrawerSheet = useRef<HTMLElement>(null),
    revisionRef = useRef<number | null>(null),
    conversation = useRef<HTMLElement>(null),
    composer = useRef<HTMLTextAreaElement>(null);

  const openMobileDrawer = useCallback(async () => {
    const dialog = mobileDrawerDialog.current;
    const scroller = mobileDrawerScroller.current;
    if (!dialog || !scroller || dialog.open) return;
    dialog.showModal();
    if (
      typeof CSS === "undefined" ||
      !CSS.supports("scroll-initial-target", "nearest")
    ) {
      scroller.scrollTo({ left: scroller.offsetWidth, behavior: "instant" });
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    }
    scroller.scrollTo({ left: 0, behavior: "auto" });
  }, []);

  const closeMobileDrawer = useCallback(() => {
    const dialog = mobileDrawerDialog.current;
    const scroller = mobileDrawerScroller.current;
    if (!dialog?.open) return;
    if (!scroller || scroller.offsetWidth === 0) {
      dialog.close();
      setDrawerOpen(false);
      return;
    }
    scroller.scrollTo({ left: scroller.offsetWidth, behavior: "auto" });
  }, []);

  useEffect(() => {
    const dialog = mobileDrawerDialog.current;
    const scroller = mobileDrawerScroller.current;
    const sheet = mobileDrawerSheet.current;
    if (!dialog || !scroller || !sheet || view !== "chat") return;

    const visibleThreshold = Math.max(
      0.001,
      1 / Math.max(window.innerWidth, 320),
    );
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        if (!entry) return;
        if (entry.intersectionRatio < visibleThreshold && dialog.open) {
          dialog.close();
          setDrawerOpen(false);
        } else if (entry.intersectionRatio >= 0.99 && dialog.open) {
          setDrawerOpen(true);
        }
      },
      { root: dialog, threshold: [visibleThreshold, 0.99] },
    );
    observer.observe(sheet);

    const handleScroll = () => {
      if (!sheet.offsetWidth) return;
      const ratio = Math.max(
        0,
        Math.min(1, 1 - scroller.scrollLeft / sheet.offsetWidth),
      );
      dialog.style.setProperty("--drawer-backdrop", String(ratio));
    };
    const needsBackdropFallback =
      typeof CSS === "undefined" ||
      !CSS.supports("animation-timeline: scroll()");
    if (needsBackdropFallback) {
      scroller.addEventListener("scroll", handleScroll, { passive: true });
    }

    const handleCancel = (event: Event) => {
      if (event.cancelable) {
        event.preventDefault();
        closeMobileDrawer();
      } else {
        setDrawerOpen(false);
      }
    };
    const handleClose = () => {
      setDrawerOpen(false);
    };
    dialog.addEventListener("cancel", handleCancel);
    dialog.addEventListener("close", handleClose);

    return () => {
      observer.disconnect();
      if (needsBackdropFallback) {
        scroller.removeEventListener("scroll", handleScroll);
      }
      dialog.removeEventListener("cancel", handleCancel);
      dialog.removeEventListener("close", handleClose);
    };
  }, [view, closeMobileDrawer]);
  useEffect(() => {
    const loadSavedSettings = () => {
      try {
        const rawPrefs =
          localStorage.getItem("virallens-model-prefs") ??
          sessionStorage.getItem("virallens-model-settings");
        let savedRememberKeys = false;
        if (rawPrefs) {
          const value = JSON.parse(rawPrefs) as {
            provider?: ModelProvider;
            models?: Partial<Record<ModelProvider, string>>;
            keys?: Partial<Record<ModelProvider, string>>;
            customBaseUrl?: string;
            rememberKeys?: boolean;
          };
          if (value.provider && value.provider in providerLabel)
            setModelProvider(value.provider);
          if (value.models)
            setSelectedModels((current) => ({ ...current, ...value.models }));
          if (typeof value.customBaseUrl === "string")
            setCustomBaseUrl(value.customBaseUrl);
          if (typeof value.rememberKeys === "boolean") {
            savedRememberKeys = value.rememberKeys;
            setRememberKeys(value.rememberKeys);
          }
          if (value.keys) setProviderKeys(value.keys);
        }
        const rawKeys = savedRememberKeys
          ? (localStorage.getItem("virallens-model-keys") ??
            sessionStorage.getItem("virallens-model-keys"))
          : sessionStorage.getItem("virallens-model-keys");
        if (rawKeys) {
          const parsedKeys = JSON.parse(rawKeys) as Partial<
            Record<ModelProvider, string>
          >;
          setProviderKeys(parsedKeys);
        }
      } catch {
        localStorage.removeItem("virallens-model-prefs");
        localStorage.removeItem("virallens-model-keys");
        sessionStorage.removeItem("virallens-model-keys");
        sessionStorage.removeItem("virallens-model-settings");
      }
    };
    loadSavedSettings();
    setSettingsLoaded(true);
    const onStorage = (event: StorageEvent) => {
      if (
        event.key === "virallens-model-prefs" ||
        event.key === "virallens-model-keys"
      ) {
        loadSavedSettings();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  useEffect(() => {
    if (!settingsLoaded) return;
    localStorage.setItem(
      "virallens-model-prefs",
      JSON.stringify({
        provider: modelProvider,
        models: selectedModels,
        customBaseUrl,
        rememberKeys,
      }),
    );
    const serializedKeys = JSON.stringify(providerKeys);
    sessionStorage.setItem("virallens-model-keys", serializedKeys);
    if (rememberKeys) {
      localStorage.setItem("virallens-model-keys", serializedKeys);
    } else {
      localStorage.removeItem("virallens-model-keys");
    }
    sessionStorage.removeItem("virallens-model-settings");
  }, [
    modelProvider,
    selectedModels,
    providerKeys,
    customBaseUrl,
    rememberKeys,
    settingsLoaded,
  ]);
  useEffect(() => {
    if (!me) return;
    setModelCatalogs((current) => ({ ...current, ollama: me.ai.models }));
    setSelectedModels((current) => ({
      ...current,
      ollama:
        current.ollama ||
        (me.ai.models.includes(me.ai.model)
          ? me.ai.model
          : (me.ai.models[0] ?? me.ai.model)),
    }));
    if (me.ai.configured?.customUrl) {
      setCustomBaseUrl((current) => current || me.ai.configured!.customUrl);
    }
  }, [me]);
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
      const documentSessions = await api<ChatSession[]>(
        `/sessions?documentId=${document.id}`,
      );
      const active =
        documentSessions[0] ??
        (await api<ChatSession>("/sessions", {
          method: "POST",
          body: JSON.stringify({ documentId: document.id }),
        }));
      setChatSessions(
        documentSessions.length
          ? documentSessions
          : [active],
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
  function hasServerKey(provider: ModelProvider) {
    if (!me?.ai.configured) return false;
    if (provider === "openai") return me.ai.configured.openai;
    if (provider === "anthropic") return me.ai.configured.anthropic;
    if (provider === "gemini") return me.ai.configured.gemini;
    if (provider === "openrouter") return me.ai.configured.openrouter;
    if (provider === "custom") return me.ai.configured.customKey;
    return false;
  }
  function openModelDialog() {
    setModelError("");
    setModelNotice("");
    if (modelDialog.current && !modelDialog.current.open) {
      modelDialog.current.showModal();
    }
  }
  async function ask(e: FormEvent) {
    e.preventDefault();
    if (asking || !question.trim()) return;
    const chosenModel = (selectedModels[modelProvider] ?? "").trim();
    if (!chosenModel) {
      setError("Choose or enter a model in AI settings before sending your question.");
      openModelDialog();
      return;
    }
    if (
      modelProvider === "custom" &&
      !customBaseUrl.trim() &&
      !me?.ai.configured?.custom
    ) {
      setError("Enter a base URL for the OpenAI-compatible server first.");
      openModelDialog();
      return;
    }
    if (
      modelProvider !== "ollama" &&
      modelProvider !== "custom" &&
      !providerKeys[modelProvider]?.trim() &&
      !hasServerKey(modelProvider)
    ) {
      setError(
        `Add your ${providerLabel[modelProvider]} API key before sending a question.`,
      );
      openModelDialog();
      return;
    }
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
          provider: modelProvider,
          model: chosenModel,
        },
        {
          apiKey:
            modelProvider === "ollama"
              ? ""
              : (providerKeys[modelProvider] ?? "").trim(),
          baseUrl:
            modelProvider === "custom" ? customBaseUrl.trim() : "",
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
    setModelError("");
    setModelNotice("");
    try {
      const user = await api<Me>("/me");
      setMe(user);
      if (user.ai.ready) {
        setModelNotice("Local Ollama is ready. You can generate answers.");
      } else {
        setModelNotice(
          "Local Ollama is not ready yet. Wait for downloads to finish or switch to another provider.",
        );
      }
    } catch (e) {
      setModelError((e as Error).message);
    }
  }
  async function loadProviderModels() {
    setModelError("");
    setModelNotice("");
    setLoadingModels(true);
    try {
      const apiKey =
        modelProvider === "ollama"
          ? ""
          : (providerKeys[modelProvider] ?? "").trim();
      const baseUrl =
        modelProvider === "custom" ? customBaseUrl.trim() : "";
      const headers: Record<string, string> = {};
      if (apiKey) headers["X-Provider-Api-Key"] = apiKey;
      if (baseUrl) headers["X-Provider-Base-Url"] = baseUrl;
      const data = await api<{ models: string[] }>(
        `/models?provider=${modelProvider}`,
        { headers },
      );
      setModelCatalogs((current) => ({
        ...current,
        [modelProvider]: data.models,
      }));
      setSelectedModels((current) => ({
        ...current,
        [modelProvider]: data.models.includes(current[modelProvider] ?? "")
          ? current[modelProvider]
          : (data.models[0] ?? current[modelProvider] ?? ""),
      }));
      if (!data.models.length) {
        setModelError(
          modelProvider === "ollama"
            ? "No local chat models are installed yet. Pull an open-source model below."
            : "No compatible chat models were returned. You can still type a model name if supported.",
        );
      } else {
        setModelNotice(
          `Loaded ${data.models.length} ${data.models.length === 1 ? "model" : "models"} from ${providerLabel[modelProvider]}.`,
        );
      }
    } catch (e) {
      setModelError((e as Error).message);
    } finally {
      setLoadingModels(false);
    }
  }
  async function pullLocalModel() {
    const target = pullModelName.trim();
    if (!target || pullingModel) return;
    setModelError("");
    setPullingModel(true);
    setModelNotice(
      `Downloading ${target} into local Ollama. This can take a few minutes…`,
    );
    try {
      const data = await api<{ model: string; models: string[] }>(
        "/models/pull",
        {
          method: "POST",
          body: JSON.stringify({ model: target }),
        },
      );
      setModelCatalogs((current) => ({ ...current, ollama: data.models }));
      const matched =
        data.models.find(
          (name) => name === data.model || name === `${data.model}:latest`,
        ) ?? data.model;
      setSelectedModels((current) => ({ ...current, ollama: matched }));
      setPullModelName("");
      setModelNotice(`Installed ${matched} and selected it for all chats.`);
      const user = await api<Me>("/me");
      setMe(user);
    } catch (e) {
      setModelError((e as Error).message);
      setModelNotice("");
    } finally {
      setPullingModel(false);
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
  const renderSidebarContent = (isMobileDrawer: boolean) => {
    const documentChatSessions = activeDocument
      ? chatSessions.filter(
          (session) => session.document_id === activeDocument.id,
        )
      : [];
    return (
      <>
        <div className="sidebar-header-row">
          <a className="sidebar-brand" href="/">
            <span className="logo"><BookOpen size={20} aria-hidden="true" /></span>
            ViralLens
          </a>
          {isMobileDrawer ? (
            <button
              type="button"
              className="mobile-drawer-close"
              aria-label="Close chat history menu"
              autoFocus
              onClick={closeMobileDrawer}
            >
              <X size={20} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <button
          type="button"
          className="sidebar-documents"
          onClick={() => {
            if (isMobileDrawer) closeMobileDrawer();
            setView("documents");
          }}
        >
          <FolderOpen size={17} aria-hidden="true" /> Documents
          <span>{docs.length}</span>
        </button>
        <section className="sidebar-history" aria-label="Chat history">
          <div className="sidebar-history-heading">
            <div>
              <MessageSquare size={15} aria-hidden="true" />
              <strong>Chat history</strong>
            </div>
            <button
              type="button"
              className="sidebar-new-chat"
              aria-label="Start a new chat for the open document"
              title={activeDocument ? "New chat" : "Open a document first"}
              disabled={!activeDocument || sessionLoading || asking}
              onClick={() => {
                if (isMobileDrawer) closeMobileDrawer();
                void startNewChat();
              }}
            >
              <Plus size={16} aria-hidden="true" />
            </button>
          </div>
          <div className="sidebar-session-list">
            {documentChatSessions.length ? (
              documentChatSessions.map((session) => (
                <div className="sidebar-session-row" key={session.id}>
                  <button
                    type="button"
                    className={`sidebar-session ${session.id === sessionId ? "selected" : ""}`}
                    onClick={() => {
                      if (isMobileDrawer) closeMobileDrawer();
                      void selectChatSession(session);
                    }}
                    disabled={sessionLoading || asking}
                    aria-current={
                      session.id === sessionId ? "page" : undefined
                    }
                  >
                    <strong>{session.title || "New chat"}</strong>
                    <small>{date(session.updated_at)}</small>
                  </button>
                  <button
                    type="button"
                    className="sidebar-delete-session"
                    title="Delete chat"
                    aria-label={`Delete chat: ${session.title}`}
                    disabled={sessionLoading || asking}
                    onClick={() => void deleteChatSession(session)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              ))
            ) : (
              <p className="sidebar-history-empty">
                Chats for this document will appear here.
              </p>
            )}
          </div>
        </section>
        <div className="sidebar-bottom">
          <span><ShieldCheck size={15} aria-hidden="true" /> Private, by design</span>
        </div>
      </>
    );
  };
  return (
    <div className={`workspace ${view === "chat" ? "chat-workspace" : ""}`}>
      <a className="skip" href="#main-content">
        Skip to content
      </a>
      {view === "chat" ? (
        <>
          <aside className="sidebar" aria-label="Workspace sidebar">
            {renderSidebarContent(false)}
          </aside>
          <dialog
            ref={mobileDrawerDialog}
            id="mobile-chat-drawer"
            className="mobile-drawer"
            aria-label="Workspace navigation and chat history"
            onClick={(event) => {
              if (
                mobileDrawerSheet.current &&
                !mobileDrawerSheet.current.contains(event.target as Node)
              ) {
                closeMobileDrawer();
              }
            }}
          >
            <div ref={mobileDrawerScroller} className="mobile-drawer-scroller">
              <nav
                ref={mobileDrawerSheet}
                className="mobile-drawer-sheet"
                aria-label="Mobile chat navigation"
              >
                {renderSidebarContent(true)}
              </nav>
            </div>
          </dialog>
        </>
      ) : null}
      <main id="main-content" className="main">
        <header className="topbar">
          <div className="topbar-left">
            {view === "chat" ? (
              <button
                type="button"
                className="mobile-menu-trigger"
                aria-label="Open chat history and menu"
                aria-expanded={drawerOpen}
                aria-controls="mobile-chat-drawer"
                onClick={() => void openMobileDrawer()}
              >
                <Menu size={20} aria-hidden="true" />
              </button>
            ) : (
              <a className="brand topbar-brand mobile-only-brand" href="/">
                <span className="logo"><BookOpen size={18} aria-hidden="true" /></span>
                ViralLens
              </a>
            )}
            <div className="topbar-context" aria-label="Current location">
              <span>Workspace</span>
              <ChevronRight size={14} aria-hidden="true" />
              <strong>
                {view === "documents"
                  ? "Documents"
                  : (activeDocument?.name ?? "Document chat")}
              </strong>
            </div>
          </div>
          <div className="topbar-actions">
            {(() => {
              const activeModelName = (
                selectedModels[modelProvider] ??
                (modelProvider === "ollama" ? me.ai.model : "")
              ).trim();
              const activeProviderReady =
                modelProvider === "ollama"
                  ? me.ai.ready || (modelCatalogs.ollama?.length ?? 0) > 0
                  : modelProvider === "custom"
                    ? Boolean(
                        (customBaseUrl.trim() || me.ai.configured?.custom) &&
                          activeModelName,
                      )
                    : Boolean(
                        (providerKeys[modelProvider]?.trim() ||
                          hasServerKey(modelProvider)) &&
                          activeModelName,
                      );
              return (
                <button
                  type="button"
                  className="global-model-trigger"
                  onClick={() => openModelDialog()}
                  title="Change global AI provider and model (applies to all chats)"
                >
                  <span
                    className={
                      activeProviderReady ? "ready-dot" : "pending-dot"
                    }
                  />
                  <span className="global-model-name">
                    {providerBadgeLabel[modelProvider]}
                    {activeModelName ? ` · ${activeModelName}` : " · Select model"}
                  </span>
                  <SlidersHorizontal size={13} aria-hidden="true" />
                </button>
              );
            })()}
            <div className="topbar-account">
              <span className="avatar">{me.email[0].toUpperCase()}</span>
              <span className="topbar-email" title={me.email}>{me.email}</span>
              <button
                aria-label="Sign out"
                title="Sign out"
                onClick={async () => {
                  try {
                    await api("/auth/logout", { method: "POST" });
                    sessionStorage.removeItem("virallens-model-settings");
                    sessionStorage.removeItem("virallens-model-keys");
                    localStorage.removeItem("virallens-model-keys");
                    localStorage.removeItem("virallens-model-prefs");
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
                                : `${providerBadgeLabel[m.answer.provider ?? "ollama"] ?? "AI"}${m.answer.model ? ` · ${m.answer.model}` : ""}`}
                            </span>
                          </div>
                          <FormattedAnswer
                            text={m.answer.text}
                            citations={m.answer.citations}
                            onOpenSource={(citation) => void openSource(citation)}
                          />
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
                              ViralLens{" "}
                              <span>
                                {providerBadgeLabel[modelProvider]}
                                {selectedModels[modelProvider]
                                  ? ` · ${selectedModels[modelProvider]}`
                                  : ""}
                              </span>
                            </div>
                            <FormattedAnswer
                              text={
                                streamingAnswer || "Finding relevant passages…"
                              }
                              streaming
                            />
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
                  minLength={2}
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
                    <ShieldCheck size={13} />{" "}
                    {modelProvider === "ollama"
                      ? `Local · ${selectedModels.ollama || me.ai.model}`
                      : `${providerBadgeLabel[modelProvider]}${selectedModels[modelProvider] ? ` · ${selectedModels[modelProvider]}` : ""}`}
                    <button
                      type="button"
                      className="composer-model-link"
                      onClick={() => openModelDialog()}
                    >
                      Change model
                    </button>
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
                      (modelProvider === "ollama" &&
                        !me.ai.ready &&
                        !(modelCatalogs.ollama?.length)) ||
                      !activeDocument ||
                      !ready.some((d) => d.id === activeDocument.id) ||
                      question.trim().length < 2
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
      <dialog
        ref={modelDialog}
        className="model-dialog"
        aria-labelledby="model-settings-title"
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            modelDialog.current?.close();
          }
        }}
      >
        <div className="dialog-heading">
          <span className="eyebrow">GLOBAL AI SETTINGS</span>
          <button
            type="button"
            aria-label="Close AI settings"
            onClick={() => modelDialog.current?.close()}
          >
            <X size={21} />
          </button>
        </div>
        <h2 id="model-settings-title">AI provider &amp; model</h2>
        <p className="model-dialog-subtitle">
          Applies globally across all documents and chats in your workspace.
        </p>
        <div className="model-dialog-body">
          <label className="model-field">
            Provider
            <select
              value={modelProvider}
              onChange={(event) => {
                setModelProvider(event.target.value as ModelProvider);
                setModelError("");
                setModelNotice("");
              }}
            >
              {Object.entries(providerLabel).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {modelProvider === "custom" ? (
            <label className="model-field">
              Base URL
              <input
                type="url"
                maxLength={500}
                autoComplete="off"
                spellCheck={false}
                value={customBaseUrl}
                onChange={(event) => {
                  setCustomBaseUrl(event.target.value);
                  setModelCatalogs((current) => ({ ...current, custom: [] }));
                }}
                placeholder="http://127.0.0.1:1234/v1 or https://api.groq.com/openai/v1"
              />
            </label>
          ) : null}
          {modelProvider !== "ollama" ? (
            <div className="model-field-row">
              <label className="model-field">
                {modelProvider === "custom" ? "API key (optional)" : "API key"}
                <input
                  type="password"
                  maxLength={1000}
                  autoComplete="off"
                  spellCheck={false}
                  value={providerKeys[modelProvider] ?? ""}
                  onChange={(event) => {
                    setProviderKeys((current) => ({
                      ...current,
                      [modelProvider]: event.target.value,
                    }));
                    setModelCatalogs((current) => ({
                      ...current,
                      [modelProvider]: [],
                    }));
                  }}
                  placeholder={
                    hasServerKey(modelProvider)
                      ? "Server key configured (paste to override)"
                      : modelProvider === "custom"
                        ? "Optional for local servers (LM Studio, vLLM, llama.cpp)"
                        : `Paste ${providerLabel[modelProvider]} API key`
                  }
                />
              </label>
              {providerKeys[modelProvider] ? (
                <button
                  type="button"
                  className="load-models"
                  onClick={() => {
                    setProviderKeys((current) => ({
                      ...current,
                      [modelProvider]: "",
                    }));
                    setModelCatalogs((current) => ({
                      ...current,
                      [modelProvider]: [],
                    }));
                  }}
                >
                  Clear
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="model-field-row">
            <label className="model-field">
              Model
              {(() => {
                const loaded = modelCatalogs[modelProvider] ?? [];
                const options = loaded.length
                  ? loaded
                  : suggestedModels[modelProvider];
                const useInput =
                  modelProvider === "openrouter" ||
                  modelProvider === "custom" ||
                  options.length > 50;
                if (useInput) {
                  return (
                    <>
                      <input
                        type="text"
                        list={`global-models-${modelProvider}`}
                        maxLength={128}
                        autoComplete="off"
                        spellCheck={false}
                        value={selectedModels[modelProvider] ?? ""}
                        onChange={(event) =>
                          setSelectedModels((current) => ({
                            ...current,
                            [modelProvider]: event.target.value,
                          }))
                        }
                        placeholder={
                          modelProvider === "custom"
                            ? "Load or type model ID"
                            : "Search or type model ID"
                        }
                      />
                      <datalist id={`global-models-${modelProvider}`}>
                        {options.map((name) => (
                          <option key={name} value={name} />
                        ))}
                      </datalist>
                    </>
                  );
                }
                const currentValue = selectedModels[modelProvider] ?? "";
                const selectOptions =
                  currentValue && !options.includes(currentValue)
                    ? [currentValue, ...options]
                    : options;
                return (
                  <select
                    value={currentValue}
                    onChange={(event) =>
                      setSelectedModels((current) => ({
                        ...current,
                        [modelProvider]: event.target.value,
                      }))
                    }
                    disabled={!selectOptions.length}
                  >
                    {!selectOptions.length ? (
                      <option value="" disabled>
                        Load or download a model
                      </option>
                    ) : null}
                    {selectOptions.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                );
              })()}
            </label>
            <button
              type="button"
              className="load-models"
              onClick={() => void loadProviderModels()}
              disabled={loadingModels || pullingModel}
            >
              <RefreshCw
                size={13}
                className={loadingModels ? "spin" : ""}
              />
              {loadingModels ? "Loading" : "Load models"}
            </button>
          </div>
          {modelProvider !== "ollama" ? (
            <label className="model-checkbox">
              <input
                type="checkbox"
                checked={rememberKeys}
                onChange={(event) => setRememberKeys(event.target.checked)}
              />
              <span>
                Remember API keys across tabs in this browser (cleared on sign
                out)
              </span>
            </label>
          ) : (
            <div className="model-ollama-section">
              <div className="model-ollama-header">
                <span>
                  <span
                    className={me.ai.ready ? "ready-dot" : "pending-dot"}
                  />{" "}
                  {me.ai.ready
                    ? "Local Ollama ready"
                    : "Local Ollama not ready yet"}
                </span>
                <button
                  type="button"
                  className="load-models"
                  onClick={() => void checkModels()}
                >
                  Check local
                </button>
              </div>
              <div className="model-field-row">
                <label className="model-field">
                  Download open-source model into Ollama
                  <input
                    type="text"
                    list="global-ollama-suggested"
                    maxLength={128}
                    autoComplete="off"
                    spellCheck={false}
                    value={pullModelName}
                    onChange={(event) => setPullModelName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void pullLocalModel();
                      }
                    }}
                    placeholder="e.g. qwen2.5:3b, mistral:7b, gemma3:4b"
                    disabled={pullingModel}
                  />
                  <datalist id="global-ollama-suggested">
                    {suggestedModels.ollama.map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                </label>
                <button
                  type="button"
                  className="load-models"
                  onClick={() => void pullLocalModel()}
                  disabled={pullingModel || !pullModelName.trim()}
                >
                  <Download
                    size={13}
                    className={pullingModel ? "spin" : ""}
                  />
                  {pullingModel ? "Downloading…" : "Download"}
                </button>
              </div>
            </div>
          )}
          {modelError ? (
            <p className="model-error" role="alert">
              {modelError}
            </p>
          ) : null}
          {modelNotice ? (
            <p className="model-success" role="status">
              {modelNotice}
            </p>
          ) : null}
          <p className="model-privacy-note">
            {modelProvider === "ollama"
              ? "Local Ollama runs open-source models completely on your machine. You can switch models anytime."
              : modelProvider === "custom"
                ? "Connect LM Studio, vLLM, llama.cpp, Groq, DeepSeek, or any OpenAI-compatible server. API keys are never saved to the database."
                : `${hasServerKey(modelProvider) && !providerKeys[modelProvider]?.trim() ? "Using the API key configured on this server. " : "API keys stay in your browser and are never saved to the database. "}The provider receives your question, recent chat, and retrieved passages; API usage may be billed.`}
          </p>
        </div>
        <div className="dialog-actions">
          <button
            type="button"
            className="primary"
            onClick={() => modelDialog.current?.close()}
          >
            Done
          </button>
        </div>
      </dialog>
    </div>
  );
}
