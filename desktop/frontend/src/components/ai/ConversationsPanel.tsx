import { useCallback, useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faArrowLeft,
  faCommentDots,
  faDownload,
  faPaperPlane,
  faSpinner,
  faStar,
  faThumbtack,
  faTrash,
  faTriangleExclamation,
} from "@fortawesome/free-solid-svg-icons";
import { callCore, onCoreEvent } from "../../core/client";
import { describeError } from "../../core/describeError";
import { EmptyState } from "../ui/EmptyState";
import { ContextPicker } from "./ContextPicker";
import type { AIConversation, AIProvider, ContextItemRef } from "../../core/aiTypes";

function ConversationList({
  conversations, providers, onOpen, onCreate,
}: {
  conversations: AIConversation[];
  providers: AIProvider[];
  onOpen: (id: string) => void;
  onCreate: () => void;
}) {
  if (conversations.length === 0) {
    return (
      <>
        <EmptyState
          icon={faCommentDots}
          title="No conversations yet"
          description={
            providers.length === 0
              ? "Add an AI provider first, in the Providers tab."
              : "Start a conversation and choose exactly what context to include - nothing is sent automatically."
          }
        />
        {providers.length > 0 && (
          <div className="mx-auto max-w-2xl px-8">
            <button onClick={onCreate} className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base">
              New Conversation
            </button>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-8 py-8">
      <header className="mb-6 flex items-center justify-between">
        <h1 className="text-lg font-semibold text-ink">Conversations</h1>
        <button onClick={onCreate} className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base">
          New Conversation
        </button>
      </header>
      <ul className="space-y-2">
        {conversations.map((c) => (
          <li key={c.id}>
            <button
              onClick={() => onOpen(c.id)}
              className="flex w-full items-center justify-between rounded-lg border border-hairline bg-surface p-4 text-left hover:border-accent/40"
            >
              <div>
                <p className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
                  {c.pinned && <FontAwesomeIcon icon={faThumbtack} className="text-[9px] text-accent" />}
                  {c.favorite && <FontAwesomeIcon icon={faStar} className="text-[9px] text-warning" />}
                  {c.title}
                </p>
                <p className="text-[11px] text-ink-muted">
                  {c.messageCount} message{c.messageCount === 1 ? "" : "s"}
                  {c.tags.length > 0 && ` · ${c.tags.join(", ")}`}
                </p>
              </div>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChatView({ conversationId, providers, onBack, onChanged }: {
  conversationId: string;
  providers: AIProvider[];
  onBack: () => void;
  onChanged: () => void;
}) {
  const [conversation, setConversation] = useState<AIConversation | null>(null);
  const [draft, setDraft] = useState("");
  const [contextItems, setContextItems] = useState<ContextItemRef[]>([]);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const sendingRef = useRef(false); // a ref: two quick Enter presses must not both get past the check
  const bottomRef = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    try {
      const result = await callCore<AIConversation>("conversation.get", { id: conversationId });
      setConversation(result);
    } catch (err) {
      setProblem(describeError(err));
    }
  }, [conversationId]);

  useEffect(() => {
    refresh();
    const unlisten = onCoreEvent("job.completed", () => refresh());
    const unlistenFailed = onCoreEvent("job.failed", () => refresh());
    return () => {
      unlisten.then((f) => f());
      unlistenFailed.then((f) => f());
    };
  }, [refresh]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [conversation?.messages?.length]);

  async function handleSend() {
    if (sendingRef.current || !draft.trim()) return;
    sendingRef.current = true;
    setSending(true);
    setProblem(null);
    try {
      await callCore("conversation.sendMessage", { id: conversationId, content: draft, contextItems });
      setDraft("");
      setContextItems([]);
      await refresh();
    } catch (err) {
      // Nothing was sent, so what you typed stays in the box.
      setProblem(`The message was not sent: ${describeError(err)}`);
    } finally {
      sendingRef.current = false;
      setSending(false);
      onChanged();
    }
  }

  async function handleToggle(field: "favorite" | "pinned") {
    if (!conversation) return;
    try {
      await callCore("conversation.update", { id: conversationId, [field]: !conversation[field] });
      await refresh();
      onChanged();
    } catch (err) {
      setProblem(describeError(err));
    }
  }

  async function handleDelete() {
    if (!confirm("Delete this conversation?")) return;
    try {
      await callCore("conversation.delete", { id: conversationId });
      onChanged();
      onBack();
    } catch (err) {
      setProblem(describeError(err));
    }
  }

  async function handleExport() {
    try {
      const result = await callCore<{ markdown: string }>("conversation.exportMarkdown", { id: conversationId });
      const blob = new Blob([result.markdown], { type: "text/markdown" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${conversation?.title ?? "conversation"}.md`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setProblem(describeError(err));
    }
  }

  if (!conversation) {
    // Still loading - or it could not be opened, in which case there must be a way out (this used to be a blank screen).
    if (!problem) return null;
    return (
      <div className="mx-auto max-w-2xl px-8 py-8">
        <button onClick={onBack} className="mb-4 flex items-center gap-1.5 text-[12px] text-ink-muted hover:text-ink">
          <FontAwesomeIcon icon={faArrowLeft} className="text-[10px]" /> Back
        </button>
        <p role="alert" className="rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
          This conversation could not be opened: {problem}
        </p>
      </div>
    );
  }
  const provider = providers.find((p) => p.id === conversation.providerId);

  return (
    <div className="mx-auto flex h-full max-w-2xl flex-col px-8 py-6">
      <header className="mb-4 flex items-center justify-between">
        <button onClick={onBack} className="flex items-center gap-1.5 text-[12px] text-ink-muted hover:text-ink">
          <FontAwesomeIcon icon={faArrowLeft} className="text-[10px]" /> Back
        </button>
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => handleToggle("pinned")}
            aria-label={conversation.pinned ? "Unpin conversation" : "Pin conversation"}
            aria-pressed={conversation.pinned}
            className={`text-[12px] ${conversation.pinned ? "text-accent" : "text-ink-muted"}`}
          >
            <FontAwesomeIcon icon={faThumbtack} />
          </button>
          <button
            onClick={() => handleToggle("favorite")}
            aria-label={conversation.favorite ? "Remove from favorites" : "Add to favorites"}
            aria-pressed={conversation.favorite}
            className={`text-[12px] ${conversation.favorite ? "text-warning" : "text-ink-muted"}`}
          >
            <FontAwesomeIcon icon={faStar} />
          </button>
          <button onClick={handleExport} aria-label="Export as Markdown" className="text-[12px] text-ink-muted hover:text-ink" title="Export as Markdown">
            <FontAwesomeIcon icon={faDownload} />
          </button>
          <button onClick={handleDelete} aria-label="Delete conversation" className="text-[12px] text-ink-muted hover:text-danger">
            <FontAwesomeIcon icon={faTrash} />
          </button>
        </div>
      </header>

      {problem && (
        <p role="alert" className="mb-3 rounded-md border border-danger/30 bg-danger/10 p-2.5 text-[12px] text-danger">
          {problem}
        </p>
      )}

      <h2 className="mb-1 text-[15px] font-semibold text-ink">{conversation.title}</h2>
      <p className="mb-4 text-[11px] text-ink-muted">{provider ? `${provider.name} · ${provider.model}` : "No provider set"}</p>

      <div className="flex-1 space-y-3 overflow-y-auto">
        {(conversation.messages ?? []).map((message) => (
          <div key={message.id} className={message.role === "user" ? "text-right" : "text-left"}>
            <div
              className={`inline-block max-w-[85%] rounded-lg px-3 py-2 text-left text-[13px] ${
                message.error
                  ? "border border-danger/30 bg-elevated text-danger"
                  : message.role === "user"
                    ? "bg-accent text-base"
                    : "bg-elevated text-ink"
              }`}
            >
              {message.error ? (
                <span className="flex items-center gap-1.5">
                  <FontAwesomeIcon icon={faTriangleExclamation} className="text-[10px]" /> {message.error}
                </span>
              ) : (
                <span className="whitespace-pre-wrap">{message.content}</span>
              )}
              {((message.inputTokens ?? 0) > 0 || (message.outputTokens ?? 0) > 0) && (
                <p className="mt-1 text-[10px] opacity-60">
                  {message.inputTokens ?? 0} in / {message.outputTokens ?? 0} out tokens
                </p>
              )}
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      <div className="mt-4 space-y-2">
        <ContextPicker selected={contextItems} onChange={setContextItems} />
        <div className="flex items-end gap-2">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder="Ask something…"
            rows={2}
            readOnly={sending}
            className="flex-1 resize-none rounded-md border border-hairline bg-elevated px-3 py-2 text-[13px] text-ink placeholder:text-ink-muted"
          />
          <button
            onClick={handleSend}
            disabled={sending || !draft.trim()}
            aria-label="Send message"
            className="flex h-10 w-10 items-center justify-center rounded-md bg-accent text-base disabled:opacity-50"
          >
            <FontAwesomeIcon icon={sending ? faSpinner : faPaperPlane} spin={sending} className="text-[13px]" />
          </button>
        </div>
      </div>
    </div>
  );
}

export function ConversationsPanel() {
  const [conversations, setConversations] = useState<AIConversation[]>([]);
  const [providers, setProviders] = useState<AIProvider[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [convResult, providerResult] = await Promise.all([
        callCore<{ conversations: AIConversation[] }>("conversation.list"),
        callCore<{ providers: AIProvider[] }>("provider.list"),
      ]);
      setConversations(convResult.conversations);
      setProviders(providerResult.providers);
      setError(null);
    } catch (err) {
      setError(describeError(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function handleCreate() {
    const defaultProvider = providers.find((p) => p.enabled);
    if (!defaultProvider) {
      setError("Turn on a provider in the Providers tab first - a conversation needs one to answer.");
      return;
    }
    try {
      const created = await callCore<AIConversation>("conversation.create", {
        title: "New conversation",
        providerId: defaultProvider.id,
      });
      await refresh();
      setOpenId(created.id);
    } catch (err) {
      setError(describeError(err));
    }
  }

  if (openId) {
    return (
      <ChatView
        conversationId={openId}
        providers={providers}
        onBack={() => setOpenId(null)}
        onChanged={refresh}
      />
    );
  }

  return (
    <>
      {error && (
        <p role="alert" className="mx-auto mt-4 max-w-2xl rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
          {error}
        </p>
      )}
      <ConversationList conversations={conversations} providers={providers} onOpen={setOpenId} onCreate={handleCreate} />
    </>
  );
}
