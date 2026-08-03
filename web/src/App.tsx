import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  Artifact,
  BootstrapExport,
  DiscussionReply,
  DiscussionTopicDetail,
  Document,
  Inception,
  InceptionDetail,
  PreludeStatus,
  PrimerNote,
  RecommendedDocument,
} from "../../src/types";
import type { PrimerStatus as PrimerServiceStatus } from "../../src/primer";
import type { AuthorSession } from "../../src/author/types";
import type { PreludePrincipal as Principal } from "../../src/auth";
import type { SteeringIntegrationStatus } from "../../src/steering";
import { api, fileToBase64, formatTime } from "./api";

const FALLBACK_PRIMER_URL = "http://127.0.0.1:8317";

type MetaDraft = {
  name: string;
  brief: string;
  primerUrl: string;
  primerUserId: string;
  primerProjectId: string;
};

type AuthSession = {
  schemaVersion: "prelude.session.v1";
  provider: string;
  accountUrl?: string;
  principal: Principal;
};

function useOutsideDismissDetails() {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismiss = (event: MouseEvent) => {
      const menu = ref.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) {
        menu.open = false;
      }
    };
    document.addEventListener("mousedown", dismiss);
    return () => document.removeEventListener("mousedown", dismiss);
  }, []);
  return ref;
}

function fromInception(inception: Inception): MetaDraft {
  return {
    name: inception.name,
    brief: inception.brief,
    primerUrl: inception.primerUrl || FALLBACK_PRIMER_URL,
    primerUserId: inception.primerUserId,
    primerProjectId: inception.primerProjectId,
  };
}

export function App() {
  const queryClient = useQueryClient();
  const accountMenuRef = useOutsideDismissDetails();
  const auth = useQuery({
    queryKey: ["auth-session"],
    queryFn: () => api<AuthSession>("/api/auth/session"),
    retry: false,
  });
  const authenticated = Boolean(auth.data?.principal);
  const status = useQuery({
    queryKey: ["status"],
    queryFn: () => api<PreludeStatus>("/api/status"),
    enabled: authenticated,
  });
  const inceptions = useQuery({
    queryKey: ["inceptions"],
    queryFn: () => api<Inception[]>("/api/inceptions"),
    enabled: authenticated,
  });
  const [selectedId, setSelectedId] = useState<number | null>(() => {
    const saved = Number(localStorage.getItem("prelude-inception-id"));
    return Number.isInteger(saved) && saved > 0 ? saved : null;
  });
  const [creating, setCreating] = useState(false);
  const [view, setView] = useState<"inception" | "connections">("inception");
  const [toast, setToast] = useState("");
  const principal = auth.data?.principal;
  const canWrite = Boolean(principal && hasPermission(principal, "prelude.write"));

  const signOut = useMutation({
    mutationFn: () => api("/api/auth/session", { method: "DELETE" }),
    onSuccess: async () => {
      queryClient.clear();
      await auth.refetch();
    },
  });

  useEffect(() => {
    if (!inceptions.data?.length) {
      setSelectedId(null);
      return;
    }
    if (!inceptions.data.some((item) => item.id === selectedId)) {
      setSelectedId(inceptions.data[0].id);
    }
  }, [inceptions.data, selectedId]);

  useEffect(() => {
    if (selectedId) localStorage.setItem("prelude-inception-id", String(selectedId));
  }, [selectedId]);

  const detail = useQuery({
    queryKey: ["inception", selectedId],
    queryFn: () => api<InceptionDetail>(`/api/inceptions/${selectedId}`),
    enabled: selectedId !== null,
  });

  const primerHref = detailPrimerUrl(
    detail.data?.inception.primerUrl,
    status.data?.defaultPrimerUrl,
  );
  const locationHint = detail.data?.exportsDir
    ?? status.data?.exportsDir
    ?? status.data?.dataDir
    ?? "";

  const showToast = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 2_800);
  };

  const createInception = useMutation({
    mutationFn: (name: string) => api<Inception>("/api/inceptions", {
      method: "POST",
      body: JSON.stringify({ name, primerUrl: FALLBACK_PRIMER_URL }),
    }),
    onSuccess: async (created) => {
      setCreating(false);
      setView("inception");
      setSelectedId(created.id);
      await queryClient.invalidateQueries({ queryKey: ["inceptions"] });
      showToast("Inception created");
    },
  });

  const deleteInception = useMutation({
    mutationFn: (id: number) => api<void>(`/api/inceptions/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      setSelectedId(null);
      await queryClient.invalidateQueries({ queryKey: ["inceptions"] });
      showToast("Inception deleted");
    },
  });

  if (auth.isLoading) return <AuthLoading />;
  if (!principal || !auth.data) {
    return (
      <Login
        error={auth.error?.message === "Authentication required" ? undefined : auth.error?.message}
        onSignedIn={async () => {
          await queryClient.invalidateQueries({ queryKey: ["auth-session"] });
        }}
      />
    );
  }
  const authSession = auth.data;

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <img className="brand-mark" src="/favicon.svg" alt="" />
          <div>
            <strong>Prelude</strong>
            <span>Shape a project before Helix builds it</span>
          </div>
        </div>
        <div className="topbar-actions">
          <a className="primer-link" href={primerHref} target="_blank" rel="noreferrer">
            <span>Open Primer</span>
            <ExternalIcon />
          </a>
          {canWrite && (
            <button className="button primary" type="button" onClick={() => setCreating(true)}>
              <IconPlus />
              New inception
            </button>
          )}
          <details className="account-menu" ref={accountMenuRef}>
            <summary className="account-trigger" aria-label={`Account: ${principal.displayName}`}>
              <span className="account-avatar" aria-hidden="true">{principal.displayName.charAt(0).toUpperCase()}</span>
              <span className="account-trigger-name">{principal.displayName}</span>
            </summary>
            <div className="account-popover">
              <div className="account-heading">
                <strong>{principal.displayName}</strong>
                <span>@{principal.username}</span>
              </div>
              <div className="account-context">
                <span className={`account-status ${authSession.provider === "standalone" ? "standalone" : "connected"}`} />
                <div>
                  <strong>{authSession.provider === "standalone" ? "Standalone access" : "Acme Identity"}</strong>
                  <span>{principal.roles.join(", ") || principal.kind}</span>
                </div>
              </div>
              {authSession.accountUrl && (
                <a className="account-action" href={authSession.accountUrl} target="_blank" rel="noreferrer">
                  My identity account <span aria-hidden="true">↗</span>
                </a>
              )}
              {authSession.provider !== "standalone" && (
                <button className="account-action" type="button" disabled={signOut.isPending} onClick={() => signOut.mutate()}>
                  Sign out
                </button>
              )}
            </div>
          </details>
        </div>
      </header>
      {locationHint && (
        <div className="location-hint" title={locationHint}>
          Local data · <code>{locationHint}</code>
        </div>
      )}

      <div className="layout">
        <aside className="sidebar">
          <div className="sidebar-label">Inceptions</div>
          {(inceptions.data ?? []).map((item) => (
            <button
              key={item.id}
              type="button"
              className={`sidebar-item${item.id === selectedId ? " active" : ""}`}
              onClick={() => {
                setSelectedId(item.id);
                setView("inception");
              }}
            >
              <strong>{item.name}</strong>
              <span>{item.status} · {item.documentCount} docs · {formatTime(item.updatedAt)}</span>
            </button>
          ))}
          {!inceptions.data?.length && !inceptions.isLoading && (
            <p className="sidebar-empty">No inceptions yet. Prompt the author to draft docs for an empty workspace.</p>
          )}
          <div className="sidebar-divider" />
          <button
            type="button"
            className={`sidebar-item sidebar-connection${view === "connections" ? " active" : ""}`}
            onClick={() => setView("connections")}
          >
            <strong>Connections</strong>
            <span>Steering integration</span>
          </button>
        </aside>

        <main className="main">
          {view === "connections" ? (
            <ConnectionsView canWrite={canWrite} onToast={showToast} />
          ) : inceptions.isLoading ? (
            <Empty title="Opening Prelude…" />
          ) : inceptions.isError ? (
            <Empty title="Could not open Prelude" body={inceptions.error.message} />
          ) : !inceptions.data?.length ? (
            <Empty
              title="Prelude"
              body="Describe what you want to build. The author proposes freeform documents; you review, apply, and export bootstrap artifacts for Helix."
              actionLabel={canWrite ? "Create first inception" : undefined}
              onAction={canWrite ? () => setCreating(true) : undefined}
            />
          ) : detail.data ? (
            <InceptionWorkspace
              detail={detail.data}
              principal={principal}
              authProvider={auth.data?.provider ?? "standalone"}
              authorMode={status.data?.authorMode}
              authorModel={status.data?.authorModel}
              onToast={showToast}
              onDelete={() => {
                if (confirm(`Delete “${detail.data.inception.name}”?`)) {
                  deleteInception.mutate(detail.data.inception.id);
                }
              }}
              onChanged={async () => {
                await queryClient.invalidateQueries({ queryKey: ["inceptions"] });
                await queryClient.invalidateQueries({ queryKey: ["inception", selectedId] });
              }}
            />
          ) : detail.isError ? (
            <Empty title="Could not open inception" body={detail.error.message} />
          ) : (
            <Empty title="Loading inception…" />
          )}
        </main>
      </div>

      {creating && (
        <Modal title="New inception" onClose={() => setCreating(false)}>
          <form
            className="stack"
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const name = String(data.get("name") ?? "").trim();
              if (!name) return;
              createInception.mutate(name);
            }}
          >
            <label className="field">
              <span>Name</span>
              <input name="name" placeholder="Harbor Desk" autoFocus required />
            </label>
            <div className="row end">
              <button className="button ghost" type="button" onClick={() => setCreating(false)}>Cancel</button>
              <button className="button primary" type="submit" disabled={createInception.isPending}>Create</button>
            </div>
          </form>
        </Modal>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function InceptionWorkspace({
  detail,
  principal,
  authProvider,
  authorMode,
  authorModel,
  onToast,
  onDelete,
  onChanged,
}: {
  detail: InceptionDetail;
  principal: Principal;
  authProvider: string;
  authorMode?: "openrouter" | "fake";
  authorModel?: string;
  onToast: (message: string) => void;
  onDelete: () => void;
  onChanged: () => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const [meta, setMeta] = useState<MetaDraft>(() => fromInception(detail.inception));
  const [dirty, setDirty] = useState(false);
  const [selectedDocId, setSelectedDocId] = useState<number | null>(detail.documents[0]?.id ?? null);
  const [docDraft, setDocDraft] = useState({ path: "", title: "", body: "" });
  const [authorPrompt, setAuthorPrompt] = useState("");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [primerQuestion, setPrimerQuestion] = useState("");
  const [newDocOpen, setNewDocOpen] = useState(false);
  const [displayName, setDisplayName] = useState(() => localStorage.getItem("prelude-display-name") ?? "");
  const [selectedTopicId, setSelectedTopicId] = useState<number | null>(
    detail.discussions[0]?.id ?? null,
  );
  const [topicDraft, setTopicDraft] = useState({ title: "", body: "", includeInContext: false });
  const [replyDraft, setReplyDraft] = useState({ body: "" });
  const [composingTopic, setComposingTopic] = useState(false);
  const canWrite = hasPermission(principal, "prelude.write");
  const canExport = hasPermission(principal, "prelude.export");
  const canDiscuss = hasPermission(principal, "prelude.discuss");
  const canContext = hasPermission(principal, "prelude.context");
  const canAskPrimer = canWrite && hasPermission(principal, "primer.ask");

  useEffect(() => {
    if (!detail.discussions.some((topic) => topic.id === selectedTopicId)) {
      setSelectedTopicId(detail.discussions[0]?.id ?? null);
    }
  }, [detail.discussions, selectedTopicId]);

  const selectedTopic = detail.discussions.find((topic) => topic.id === selectedTopicId) ?? null;

  const persistDisplayName = (value: string) => {
    setDisplayName(value);
    localStorage.setItem("prelude-display-name", value);
  };

  const createTopic = useMutation({
    mutationFn: () => api<DiscussionTopicDetail>(`/api/inceptions/${detail.inception.id}/discussions`, {
      method: "POST",
      body: JSON.stringify({
        title: topicDraft.title,
        body: topicDraft.body,
        authorName: displayName,
        includeInContext: topicDraft.includeInContext,
      }),
    }),
    onSuccess: async (topic) => {
      setTopicDraft({ title: "", body: "", includeInContext: false });
      setComposingTopic(false);
      setSelectedTopicId(topic.id);
      await onChanged();
      onToast("Topic opened");
    },
  });

  const toggleTopicContext = useMutation({
    mutationFn: (topic: DiscussionTopicDetail) => api(`/api/discussions/${topic.id}`, {
      method: "PATCH",
      body: JSON.stringify({ includeInContext: !topic.includeInContext }),
    }),
    onSuccess: async () => {
      await onChanged();
    },
  });

  const deleteTopic = useMutation({
    mutationFn: (id: number) => api(`/api/discussions/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      await onChanged();
      onToast("Topic deleted");
    },
  });

  const createReply = useMutation({
    mutationFn: (topicId: number) => api<DiscussionReply>(`/api/discussions/${topicId}/replies`, {
      method: "POST",
      body: JSON.stringify({
        body: replyDraft.body,
        authorName: displayName,
      }),
    }),
    onSuccess: async () => {
      setReplyDraft({ body: "" });
      await onChanged();
      onToast("Reply posted");
    },
  });

  const deleteReply = useMutation({
    mutationFn: (id: number) => api(`/api/discussion-replies/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      await onChanged();
      onToast("Reply deleted");
    },
  });

  const primerStatus = useQuery({
    queryKey: ["primer-status", detail.inception.id, meta.primerUrl],
    queryFn: () =>
      api<PrimerServiceStatus>(`/api/inceptions/${detail.inception.id}/primer/health`, {
        method: "POST",
        body: JSON.stringify({ primerUrl: meta.primerUrl }),
      }),
    enabled: Boolean(meta.primerUrl.trim()),
    refetchInterval: 10_000,
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    setMeta(fromInception(detail.inception));
    setDirty(false);
  }, [detail.inception]);

  useEffect(() => {
    if (!detail.documents.some((doc) => doc.id === selectedDocId)) {
      setSelectedDocId(detail.documents[0]?.id ?? null);
    }
  }, [detail.documents, selectedDocId]);

  const selectedDoc = detail.documents.find((doc) => doc.id === selectedDocId) ?? null;
  useEffect(() => {
    if (!selectedDoc) {
      setDocDraft({ path: "", title: "", body: "" });
      return;
    }
    setDocDraft({ path: selectedDoc.path, title: selectedDoc.title, body: selectedDoc.body });
  }, [selectedDoc]);

  const session = useQuery({
    queryKey: ["author-session", sessionId],
    queryFn: () => api<AuthorSession>(`/api/author/sessions/${sessionId}`),
    enabled: sessionId !== null,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data || data.status !== "active") return false;
      return data.turnStatus === "awaiting_model" ? 600 : 2_000;
    },
  });

  useEffect(() => {
    if (!sessionId || session.data?.status !== "active") return;
    const source = new EventSource(`/api/author/sessions/${sessionId}/events?live=1`);
    source.onmessage = (event) => {
      void queryClient.invalidateQueries({ queryKey: ["author-session", sessionId] });
      try {
        const payload = JSON.parse(String(event.data)) as { type?: string; summary?: string };
        if (payload.type === "error" && payload.summary) onToast(payload.summary);
      } catch {
        /* ignore malformed SSE payloads */
      }
    };
    source.onerror = () => {
      // Keep polling; close only this broken stream handle.
      source.close();
    };
    return () => source.close();
  }, [queryClient, sessionId, session.data?.status, onToast]);

  useEffect(() => {
    if (session.data?.status === "error" && session.data.error) {
      onToast(session.data.error);
    }
    // Toast once when the session flips to error, not on every poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: only status transition
  }, [session.data?.status]);

  const saveMeta = useMutation({
    mutationFn: () => api<Inception>(`/api/inceptions/${detail.inception.id}`, {
      method: "PATCH",
      body: JSON.stringify(meta),
    }),
    onSuccess: async () => {
      setDirty(false);
      await onChanged();
      onToast("Saved");
    },
    onError: (error: Error) => onToast(error.message),
  });

  const saveDoc = useMutation({
    mutationFn: () => api<Document>(`/api/documents/${selectedDocId}`, {
      method: "PATCH",
      body: JSON.stringify(docDraft),
    }),
    onSuccess: async () => {
      await onChanged();
      onToast("Document saved");
    },
    onError: (error: Error) => onToast(error.message),
  });

  const createDoc = useMutation({
    mutationFn: (input: { path: string; title: string; body?: string }) =>
      api<Document>(`/api/inceptions/${detail.inception.id}/documents`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: async (doc) => {
      setNewDocOpen(false);
      setSelectedDocId(doc.id);
      await onChanged();
      onToast("Document created");
    },
    onError: (error: Error) => onToast(error.message),
  });

  const removeDoc = useMutation({
    mutationFn: (id: number) => api<void>(`/api/documents/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      await onChanged();
      onToast("Document removed");
    },
  });

  const startAuthor = useMutation({
    mutationFn: (prompt: string) => api<{ id: string }>(
      `/api/inceptions/${detail.inception.id}/author/sessions`,
      { method: "POST", body: JSON.stringify({ prompt }) },
    ),
    onSuccess: ({ id }) => {
      setSessionId(id);
      setAuthorPrompt("");
    },
    onError: (error: Error) => onToast(error.message),
  });

  const followUp = useMutation({
    mutationFn: (content: string) => api<AuthorSession>(
      `/api/author/sessions/${sessionId}/messages`,
      { method: "POST", body: JSON.stringify({ content }) },
    ),
    onSuccess: (data) => {
      setAuthorPrompt("");
      void queryClient.invalidateQueries({ queryKey: ["author-session", sessionId] });
      if (data.status === "error" && data.error) onToast(data.error);
    },
    onError: (error: Error) => onToast(error.message),
  });

  const applyAuthor = useMutation({
    mutationFn: () => api<AuthorSession>(`/api/author/sessions/${sessionId}/apply`, { method: "POST" }),
    onSuccess: async () => {
      await onChanged();
      void queryClient.invalidateQueries({ queryKey: ["author-session", sessionId] });
      onToast("Author drafts applied");
    },
    onError: (error: Error) => onToast(error.message),
  });

  const discardAuthor = useMutation({
    mutationFn: () => api<AuthorSession>(`/api/author/sessions/${sessionId}/discard`, { method: "POST" }),
    onSuccess: () => setSessionId(null),
    onError: (error: Error) => onToast(error.message),
  });

  const accept = useMutation({
    mutationFn: async () => {
      if (dirty) await saveMeta.mutateAsync();
      return api<Inception>(`/api/inceptions/${detail.inception.id}/accept`, { method: "POST" });
    },
    onSuccess: async () => {
      await onChanged();
      onToast("Plan accepted");
    },
    onError: (error: Error) => onToast(error.message),
  });

  const exportBootstrap = useMutation({
    mutationFn: async () => {
      if (dirty) await saveMeta.mutateAsync();
      return api<{ export: BootstrapExport }>(`/api/inceptions/${detail.inception.id}/export`, { method: "POST" });
    },
    onSuccess: async (result) => {
      await onChanged();
      onToast(`Exported bootstrap v${result.export.version}`);
    },
    onError: (error: Error) => onToast(error.message),
  });

  const addArtifact = useMutation({
    mutationFn: async (file: File) => {
      const contentBase64 = await fileToBase64(file);
      return api<Artifact>(`/api/inceptions/${detail.inception.id}/artifacts`, {
        method: "POST",
        body: JSON.stringify({
          filename: file.name,
          mediaType: file.type || "application/octet-stream",
          contentBase64,
        }),
      });
    },
    onSuccess: async () => {
      await onChanged();
      onToast("Artifact added");
    },
    onError: (error: Error) => onToast(error.message),
  });

  const removeArtifact = useMutation({
    mutationFn: (id: number) => api<void>(`/api/artifacts/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      await onChanged();
      onToast("Artifact removed");
    },
  });

  const askPrimer = useMutation({
    mutationFn: () => api<PrimerNote>(`/api/inceptions/${detail.inception.id}/primer/ask`, {
      method: "POST",
      body: JSON.stringify({
        question: primerQuestion,
        primerUrl: meta.primerUrl,
        ...(authProvider === "standalone" ? { userId: meta.primerUserId } : {}),
        projectId: meta.primerProjectId,
      }),
    }),
    onSuccess: async () => {
      setPrimerQuestion("");
      await onChanged();
      onToast("Primer note saved");
    },
    onError: (error: Error) => onToast(error.message),
  });

  const setMetaField = <K extends keyof MetaDraft>(key: K, value: MetaDraft[K]) => {
    setMeta((current) => ({ ...current, [key]: value }));
    setDirty(true);
  };

  const missingRecommendations = detail.recommendations.filter(
    (item) => !detail.documents.some((doc) => doc.path === item.path),
  );

  const current = session.data;
  const turnBusy = current?.status === "active" && current.turnStatus === "awaiting_model";
  const authorBusy = startAuthor.isPending || followUp.isPending || turnBusy;
  const statusLabel = current?.status === "error"
    ? "error"
    : turnBusy
      ? "generating"
      : current?.status ?? (startAuthor.isPending ? "starting" : "idle");
  const latestAssistant = [...(current?.messages ?? [])].reverse().find((message) => message.role === "assistant");
  const replyPreview = turnBusy
    ? (current?.streamingText || "Waiting for the author model…")
    : latestAssistant?.content;

  const submitAuthor = (event: FormEvent) => {
    event.preventDefault();
    if (!authorPrompt.trim() || authorBusy) return;
    if (sessionId && current?.status === "active") followUp.mutate(authorPrompt.trim());
    else startAuthor.mutate(authorPrompt.trim());
  };

  const resetAuthorSession = () => {
    setSessionId(null);
    setAuthorPrompt("");
  };

  return (
    <div className="workspace">
      <div className="workspace-header">
        <div>
          <p className="eyebrow">Inception · {detail.inception.status}</p>
          <h1>{detail.inception.name}</h1>
        </div>
        <div className="row">
          {canWrite && <button className="button ghost" type="button" onClick={onDelete}>Delete</button>}
          {canWrite && (
            <button className="button" type="button" disabled={!dirty || saveMeta.isPending} onClick={() => saveMeta.mutate()}>
              {dirty ? "Save" : "Saved"}
            </button>
          )}
          {canWrite && detail.inception.status === "drafting" && (
            <button className="button" type="button" disabled={accept.isPending} onClick={() => accept.mutate()}>
              {accept.isPending ? "Accepting…" : "Accept"}
            </button>
          )}
          {detail.inception.status !== "drafting" && (
            <span className={`status-pill ${detail.inception.status}`}>{detail.inception.status}</span>
          )}
          {canExport && (
            <button className="button primary" type="button" disabled={exportBootstrap.isPending} onClick={() => exportBootstrap.mutate()}>
              <IconExport />
              {detail.inception.status === "exported" ? "Export new version" : "Export for Helix"}
            </button>
          )}
        </div>
      </div>

      <section className="panel hero-panel">
        <label className="field">
          <span>Name</span>
          <input value={meta.name} readOnly={!canWrite} onChange={(event) => setMetaField("name", event.target.value)} />
        </label>
        <label className="field">
          <span>Brief</span>
          <textarea
            rows={3}
            value={meta.brief}
            readOnly={!canWrite}
            placeholder="One-paragraph opening for this inception…"
            onChange={(event) => setMetaField("brief", event.target.value)}
          />
        </label>
      </section>

      <div className="stack-sections">
        <section className="panel docs-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Freeform structure</p>
              <h2>Documents</h2>
            </div>
            {canWrite && <button className="button small" type="button" onClick={() => setNewDocOpen(true)}>
              <IconPlus />
              New doc
            </button>}
          </div>

          {canWrite && missingRecommendations.length > 0 && (
            <div className="recommendations">
              <p>Recommended starters</p>
              <div className="chip-row">
                {missingRecommendations.map((item) => (
                  <button
                    key={item.path}
                    type="button"
                    className="chip"
                    title={item.description}
                    onClick={() => createDoc.mutate({ path: item.path, title: item.title, body: `# ${item.title}\n\n` })}
                  >
                    {item.path}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="doc-split">
            <ul className="doc-list">
              {detail.documents.map((doc) => (
                <li key={doc.id}>
                  <button
                    type="button"
                    className={doc.id === selectedDocId ? "active" : ""}
                    onClick={() => setSelectedDocId(doc.id)}
                  >
                    <strong>{doc.path}</strong>
                    <span>{doc.title}</span>
                  </button>
                </li>
              ))}
              {!detail.documents.length && <li className="empty-row">No documents yet — prompt the author or add one.</li>}
            </ul>

            {selectedDoc ? (
              <div className="doc-editor stack">
                <label className="field">
                  <span>Path</span>
                  <input value={docDraft.path} readOnly={!canWrite} onChange={(event) => setDocDraft((d) => ({ ...d, path: event.target.value }))} />
                </label>
                <label className="field">
                  <span>Title</span>
                  <input value={docDraft.title} readOnly={!canWrite} onChange={(event) => setDocDraft((d) => ({ ...d, title: event.target.value }))} />
                </label>
                <label className="field">
                  <span>Body</span>
                  <textarea rows={16} value={docDraft.body} readOnly={!canWrite} onChange={(event) => setDocDraft((d) => ({ ...d, body: event.target.value }))} />
                </label>
                <div className="row between">
                  {canWrite && <button className="text-button" type="button" onClick={() => removeDoc.mutate(selectedDoc.id)}>Delete</button>}
                  {canWrite && <button className="button primary" type="button" disabled={saveDoc.isPending} onClick={() => saveDoc.mutate()}>
                    Save document
                  </button>}
                </div>
              </div>
            ) : (
              <p className="hint">Select or create a document to edit.</p>
            )}
          </div>
        </section>

        <section className="panel author-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Document authoring</p>
              <h2>Agent prompt</h2>
              <p className="panel-note">
                The agent proposes markdown documents for review/Apply. Binary files stay under Artifacts (manual upload).
                {" "}
                Mode: {authorMode === "fake"
                  ? "offline FakeAuthor (set OPENROUTER_API_KEY for live)"
                  : `OpenRouter · ${authorModel ?? "default model"}`}
              </p>
            </div>
            <span className={`status-pill ${statusLabel === "idle" ? "" : statusLabel}`}>
              {statusLabel}
            </span>
          </div>
          {current?.status === "error" && (
            <div className="author-error" role="alert">
              <div>
                <strong>Author failed</strong>
                <p>{current.error || "Unknown author error"}</p>
              </div>
              <button className="button ghost" type="button" onClick={resetAuthorSession}>
                New session
              </button>
            </div>
          )}
          {(current?.status === "applied" || current?.status === "discarded") && (
            <div className="author-banner" role="status">
              <span>Session {current.status}. Start a new prompt to continue authoring.</span>
              <button className="button ghost" type="button" onClick={resetAuthorSession}>
                New session
              </button>
            </div>
          )}
          <form onSubmit={submitAuthor}>
            <label className="field">
              <span>
                {sessionId && current?.status === "active" ? "Follow-up instruction" : "Instruction"}
              </span>
              <textarea
                rows={5}
                value={authorPrompt}
                disabled={!canWrite || authorBusy || current?.status === "error"}
                placeholder="Draft intent, goals, and architecture for a marina dispatch console…"
                onChange={(event) => setAuthorPrompt(event.target.value)}
              />
            </label>
            <div className="row end">
              <button
                className="button primary"
                type="submit"
                disabled={
                  !authorPrompt.trim()
                  || authorBusy
                  || current?.status === "error"
                  || current?.status === "applied"
                  || current?.status === "discarded"
                }
              >
                <IconSend />
                {turnBusy
                  ? "Generating…"
                  : authorBusy
                    ? "Sending…"
                    : sessionId && current?.status === "active"
                      ? "Send follow-up"
                      : "Start author session"}
              </button>
            </div>
          </form>
          {(turnBusy || replyPreview) && (
            <div className="author-stream">
              <div className="manage-subheading">
                <h3>{turnBusy ? "Live response" : "Latest reply"}</h3>
                {turnBusy && <span className="pulse-dot" aria-hidden />}
              </div>
              <pre className={`author-stream-body${turnBusy ? " is-live" : ""}`}>
                {replyPreview}
              </pre>
            </div>
          )}
          <div className="manage-activity">
            <div className="manage-subheading">
              <h3>Session activity</h3>
              {current && <span>{current.events.length} events</span>}
            </div>
            <div className="manage-log">
              {current?.events.map((event, index) => (
                <p key={`${event.ts}-${index}`} className={event.type === "error" ? "is-error" : undefined}>
                  <span>{event.type.replaceAll("_", " ")}</span>
                  {event.summary}
                </p>
              )) ?? <p className="log-empty">Ask the author to draft or reshape documents.</p>}
            </div>
          </div>
          {current && (current.drafts.length > 0 || current.deletions.length > 0) && (
            <div className="drafts-panel-inner">
              <div className="row between">
                <h3>Proposed document changes</h3>
                {canWrite && <div className="row">
                  <button className="button ghost" type="button" disabled={discardAuthor.isPending || applyAuthor.isPending || turnBusy} onClick={() => discardAuthor.mutate()}>
                    Discard
                  </button>
                  <button className="button primary" type="button" disabled={discardAuthor.isPending || applyAuthor.isPending || turnBusy} onClick={() => applyAuthor.mutate()}>
                    <IconCheck />
                    {applyAuthor.isPending ? "Applying…" : "Apply"}
                  </button>
                </div>}
              </div>
              {current.drafts.map((draft) => (
                <details open className="draft" key={draft.path}>
                  <summary>{draft.path} <span className="status-pill">{draft.title}</span></summary>
                  <pre>{draft.content}</pre>
                </details>
              ))}
              {current.deletions.map((item) => (
                <p className="deletion" key={item.path}><strong>Delete</strong> <code>{item.path}</code></p>
              ))}
            </div>
          )}
        </section>
      </div>

      {!!detail.steeringDecisions.length && <section className="panel discussion-panel">
        <div className="panel-heading"><div><p className="eyebrow">Workflow direction</p><h2>Steering decisions</h2></div></div>
        <div className="steering-decision-list">{detail.steeringDecisions.map((decision) => (
          <article className="discussion-post" key={decision.decisionId}>
            <div className="discussion-post-meta"><strong>{decision.resolution.replaceAll("_", " ")}</strong><span>{decision.actor.displayName} · {formatTime(Date.parse(decision.decidedAt))} · {decision.receiptStatus}</span></div>
            <p className="discussion-body">{decision.rationale || "No additional rationale."}</p>
            <small>Prelude retains ownership of the next inception transition.</small>
          </article>
        ))}</div>
      </section>}

      <section className="panel discussion-panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Human conversation</p>
            <h2>Discussion</h2>
          </div>
          {canDiscuss && <button className="button" type="button" onClick={() => setComposingTopic((open) => !open)}>
            {composingTopic ? "Cancel" : "New topic"}
          </button>}
        </div>
        <p className="hint">
          People with discussion access can open topics and reply. Context curators can include a thread
          in the author inventory and bootstrap export.
        </p>
        {canDiscuss && <label className="field display-name-field">
          <span>Your name</span>
          <input
            value={displayName}
            placeholder="Anonymous"
            onChange={(event) => persistDisplayName(event.target.value)}
          />
        </label>}

        {canDiscuss && composingTopic && (
          <form
            className="discussion-compose"
            onSubmit={(event) => {
              event.preventDefault();
              if (topicDraft.title.trim()) createTopic.mutate();
            }}
          >
            <label className="field">
              <span>Topic title</span>
              <input
                value={topicDraft.title}
                placeholder="What should we decide?"
                autoFocus
                required
                onChange={(event) => setTopicDraft((draft) => ({ ...draft, title: event.target.value }))}
              />
            </label>
            <label className="field">
              <span>Opening note</span>
              <textarea
                rows={3}
                value={topicDraft.body}
                placeholder="Optional context for the thread…"
                onChange={(event) => setTopicDraft((draft) => ({ ...draft, body: event.target.value }))}
              />
            </label>
            <label className="context-toggle">
              <input
                type="checkbox"
                checked={topicDraft.includeInContext}
                disabled={!canContext}
                onChange={(event) => setTopicDraft((draft) => ({
                  ...draft,
                  includeInContext: event.target.checked,
                }))}
              />
              <span>Add to context</span>
            </label>
            <div className="row end">
              <button className="button primary" type="submit" disabled={!topicDraft.title.trim() || createTopic.isPending}>
                {createTopic.isPending ? "Opening…" : "Open topic"}
              </button>
            </div>
          </form>
        )}

        <div className="discussion-layout">
          <ul className="doc-list discussion-topic-list">
            {detail.discussions.map((topic) => (
              <li key={topic.id}>
                <button
                  type="button"
                  className={topic.id === selectedTopicId ? "active" : undefined}
                  onClick={() => setSelectedTopicId(topic.id)}
                >
                  <strong>{topic.title}</strong>
                  <span>
                    {topic.authorName}
                    {topic.includeInContext ? " · in context" : ""}
                    {` · ${topic.replyCount} ${topic.replyCount === 1 ? "reply" : "replies"}`}
                  </span>
                </button>
              </li>
            ))}
            {!detail.discussions.length && (
              <li className="empty-row">No topics yet — open one to start a thread.</li>
            )}
          </ul>

          <div className="discussion-thread">
            {selectedTopic ? (
              <>
                <div className="discussion-post">
                  <div className="discussion-post-meta">
                    <strong>{selectedTopic.title}</strong>
                    <span>{selectedTopic.authorName} · {formatTime(selectedTopic.createdAt)}</span>
                  </div>
                  {selectedTopic.body.trim() ? (
                    <p className="discussion-body">{selectedTopic.body}</p>
                  ) : (
                    <p className="hint">No opening note.</p>
                  )}
                  <div className="discussion-actions">
                    {canContext && <label className="context-toggle">
                      <input
                        type="checkbox"
                        checked={selectedTopic.includeInContext}
                        onChange={() => toggleTopicContext.mutate(selectedTopic)}
                      />
                      <span>Add to context</span>
                    </label>}
                    {canDiscuss && <button
                      className="text-button"
                      type="button"
                      onClick={() => deleteTopic.mutate(selectedTopic.id)}
                    >
                      Delete topic
                    </button>}
                  </div>
                </div>

                <ul className="discussion-replies">
                  {selectedTopic.replies.map((reply) => (
                    <li key={reply.id} className="discussion-post">
                      <div className="discussion-post-meta">
                        <strong>{reply.authorName}</strong>
                        <span>{formatTime(reply.createdAt)}</span>
                      </div>
                      <p className="discussion-body">{reply.body}</p>
                      {canDiscuss && <div className="discussion-actions">
                        <button
                          className="text-button"
                          type="button"
                          onClick={() => deleteReply.mutate(reply.id)}
                        >
                          Delete
                        </button>
                      </div>}
                    </li>
                  ))}
                  {!selectedTopic.replies.length && (
                    <li className="empty-row">No replies yet.</li>
                  )}
                </ul>

                {canDiscuss && <form
                  className="discussion-compose"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (replyDraft.body.trim()) createReply.mutate(selectedTopic.id);
                  }}
                >
                  <label className="field">
                    <span>Reply</span>
                    <textarea
                      rows={3}
                      value={replyDraft.body}
                      placeholder="Add a reply…"
                      onChange={(event) => setReplyDraft({ body: event.target.value })}
                    />
                  </label>
                  <div className="row end">
                    <button
                      className="button primary"
                      type="submit"
                      disabled={!replyDraft.body.trim() || createReply.isPending}
                    >
                      {createReply.isPending ? "Posting…" : "Post reply"}
                    </button>
                  </div>
                </form>}
              </>
            ) : (
              <Empty title="Select a topic" body="Open or choose a topic to read replies." />
            )}
          </div>
        </div>
      </section>

      <div className="grid-2 lower-grid">
        <section className="panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Context inputs</p>
              <h2>
                Primer & artifacts
                <PrimerStatusBadge
                  status={
                    !meta.primerUrl.trim()
                      ? "unconfigured"
                      : (primerStatus.data?.status
                        ?? (primerStatus.isError ? "offline" : null))
                  }
                  pending={Boolean(meta.primerUrl.trim()) && primerStatus.isFetching && !primerStatus.data}
                />
              </h2>
            </div>
            <a className="primer-link compact" href={meta.primerUrl || FALLBACK_PRIMER_URL} target="_blank" rel="noreferrer">
              <span>Visit Primer</span>
              <ExternalIcon />
            </a>
          </div>
          <p className="hint">
            Prefer Primer for organizational grounding. Attach a file only when something is missing from Primer.
          </p>
          <div className={authProvider === "standalone" ? "grid-2" : ""}>
            <label className="field">
              <span>Primer URL</span>
              <input value={meta.primerUrl} readOnly={!canWrite} onChange={(event) => setMetaField("primerUrl", event.target.value)} />
            </label>
            {authProvider === "standalone" && <label className="field">
              <span>User id</span>
              <input value={meta.primerUserId} readOnly={!canWrite} placeholder="u-maya" onChange={(event) => setMetaField("primerUserId", event.target.value)} />
            </label>}
          </div>
          {authProvider !== "standalone" && <p className="hint">Primer uses your authenticated Identity account and resolves its existing knowledge actor; Prelude does not choose an actor.</p>}
          <label className="field">
            <span>Project id</span>
            <input value={meta.primerProjectId} readOnly={!canWrite} placeholder="clientcore" onChange={(event) => setMetaField("primerProjectId", event.target.value)} />
          </label>
          <textarea
            rows={3}
            placeholder="Ask Primer for organizational context…"
            value={primerQuestion}
            disabled={!canAskPrimer}
            onChange={(event) => setPrimerQuestion(event.target.value)}
          />
          {canAskPrimer && <button className="button" type="button" disabled={!primerQuestion.trim() || askPrimer.isPending} onClick={() => askPrimer.mutate()}>
            <IconSearch />
            {askPrimer.isPending ? "Asking Primer…" : "Ask Primer"}
          </button>}
          <ul className="list">
            {detail.primerNotes.map((note) => (
              <li key={note.id}>
                <div>
                  <strong>{note.question}</strong>
                  <span>{note.answer.slice(0, 180)}</span>
                </div>
              </li>
            ))}
            {!detail.primerNotes.length && (
              <li className="empty-row">No Primer notes yet.</li>
            )}
          </ul>

          <div className="subsection">
            <div className="manage-subheading">
              <h3>Artifacts</h3>
              <span>optional</span>
            </div>
            {canWrite && <label className="file-button">
              <input
                type="file"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) addArtifact.mutate(file);
                  event.currentTarget.value = "";
                }}
              />
              <IconAttach />
              Attach file
            </label>}
            <ul className="list">
              {detail.artifacts.map((artifact) => (
                <li key={artifact.id}>
                  <div>
                    <strong>{artifact.filename}</strong>
                    <span>{artifact.byteSize} bytes</span>
                  </div>
                  {canWrite && <button className="text-button" type="button" onClick={() => removeArtifact.mutate(artifact.id)}>Remove</button>}
                </li>
              ))}
              {!detail.artifacts.length && (
                <li className="empty-row">No uploaded artifacts.</li>
              )}
            </ul>
          </div>
        </section>

        <section className="panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Bootstrap handoff</p>
              <h2>Exports</h2>
            </div>
          </div>
          <p className="hint">
            Versioned packages stay under
            {detail.exportsDir ? <> <code>{detail.exportsDir}</code></> : " the data folder"}.
            Helix (or any consumer) can list <code>/api/exports</code>, download a package, and mark adoption.
          </p>
          <ul className="list">
            {detail.exports.map((item) => (
              <ExportRow
                key={item.id}
                item={item}
                onChanged={onChanged}
                onToast={onToast}
                canManage={canExport}
              />
            ))}
            {!detail.exports.length && (
              <li className="empty-row">No exports yet — use Export for Helix when the plan is ready.</li>
            )}
          </ul>
        </section>
      </div>

      {newDocOpen && (
        <Modal title="New document" onClose={() => setNewDocOpen(false)}>
          <NewDocForm
            recommendations={missingRecommendations}
            onCancel={() => setNewDocOpen(false)}
            onCreate={(input) => createDoc.mutate(input)}
            pending={createDoc.isPending}
          />
        </Modal>
      )}
    </div>
  );
}

function ConnectionsView({ canWrite, onToast }: { canWrite: boolean; onToast: (message: string) => void }) {
  const queryClient = useQueryClient();
  const connection = useQuery({
    queryKey: ["steering-integration"],
    queryFn: () => api<SteeringIntegrationStatus>("/api/integrations/steering"),
    refetchInterval: 10_000,
    refetchOnWindowFocus: true,
  });
  const [url, setUrl] = useState("");

  useEffect(() => {
    if (connection.data) setUrl(connection.data.url);
  }, [connection.data?.url]);

  const save = useMutation({
    mutationFn: (nextUrl: string | null) => api<SteeringIntegrationStatus>("/api/integrations/steering", {
      method: "PATCH",
      body: JSON.stringify({ url: nextUrl }),
    }),
    onSuccess: async (result) => {
      queryClient.setQueryData(["steering-integration"], result);
      setUrl(result.url);
      onToast(result.configured ? "Steering connection saved" : "Steering notifications disabled");
    },
    onError: (error: Error) => onToast(error.message),
  });

  const test = useMutation({
    mutationFn: () => api<SteeringIntegrationStatus>("/api/integrations/steering/test", { method: "POST" }),
    onSuccess: (result) => {
      queryClient.setQueryData(["steering-integration"], result);
      onToast(result.status === "online" ? "Steering is online" : result.detail);
    },
    onError: (error: Error) => onToast(error.message),
  });

  const current = connection.data;
  const changed = current !== undefined && url.trim().replace(/\/$/, "") !== current.url.replace(/\/$/, "");

  return (
    <div className="workspace connections-view">
      <div className="workspace-header">
        <div>
          <p className="eyebrow">Local integrations</p>
          <h1>Connections</h1>
        </div>
      </div>
      <section className="panel connection-card">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Workflow steering</p>
            <h2>
              Acme Steering
              <span className={`primer-status-badge ${current?.status ?? "pending"}`}>
                {connection.isLoading ? "checking" : current?.status ?? "unknown"}
              </span>
            </h2>
            <p className="panel-note">
              Prelude publishes inception lifecycle events and receives narrow export decisions through this connection.
            </p>
          </div>
        </div>
        {connection.isError ? (
          <div className="author-error"><div><strong>Could not read connection</strong><p>{connection.error.message}</p></div></div>
        ) : (
          <div className="stack">
            <label className="field">
              <span>Steering URL</span>
              <input
                value={url}
                readOnly={!canWrite}
                placeholder="http://127.0.0.1:8323"
                onChange={(event) => setUrl(event.target.value)}
              />
            </label>
            <p className="connection-detail">{current?.detail ?? "Checking the connection…"}</p>
            {current?.source === "environment" && (
              <p className="hint">Provided by startup configuration. Saving here creates a Prelude-local override.</p>
            )}
            {current?.credentialConfigured && !current.credentialWillBeSent && current.configured && (
              <p className="connection-warning">A service credential exists, but it will not be sent until this origin is trusted by the server configuration.</p>
            )}
            <p className="hint">Credentials remain server-side and cannot be viewed or changed here.</p>
            <div className="row end">
              {canWrite && current?.source === "stored" && current.startupConfigured && (
                <button className="button ghost" type="button" disabled={save.isPending} onClick={() => save.mutate(null)}>Use startup setting</button>
              )}
              {canWrite && current?.configured && (
                <button className="button ghost" type="button" disabled={save.isPending} onClick={() => save.mutate("")}>Disable</button>
              )}
              <button className="button" type="button" disabled={!current?.configured || test.isPending} onClick={() => test.mutate()}>
                {test.isPending ? "Testing…" : "Test connection"}
              </button>
              {canWrite && (
                <button className="button primary" type="button" disabled={!changed || save.isPending} onClick={() => save.mutate(url)}>
                  {save.isPending ? "Saving…" : "Save"}
                </button>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function NewDocForm({
  recommendations,
  onCancel,
  onCreate,
  pending,
}: {
  recommendations: RecommendedDocument[];
  onCancel: () => void;
  onCreate: (input: { path: string; title: string; body?: string }) => void;
  pending: boolean;
}) {
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const path = String(data.get("path") ?? "").trim();
        const title = String(data.get("title") ?? "").trim();
        if (!path || !title) return;
        onCreate({ path, title, body: `# ${title}\n\n` });
      }}
    >
      <label className="field">
        <span>Path</span>
        <input name="path" placeholder="architecture/overview.md" list="recommended-paths" required />
        <datalist id="recommended-paths">
          {recommendations.map((item) => <option key={item.path} value={item.path} />)}
        </datalist>
      </label>
      <label className="field">
        <span>Title</span>
        <input name="title" placeholder="Architecture overview" required />
      </label>
      <div className="row end">
        <button className="button ghost" type="button" onClick={onCancel}>Cancel</button>
        <button className="button primary" type="submit" disabled={pending}>Create</button>
      </div>
    </form>
  );
}

function Empty({
  title,
  body,
  actionLabel,
  onAction,
}: {
  title: string;
  body?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="empty">
      <h1>{title}</h1>
      {body && <p>{body}</p>}
      {actionLabel && onAction && (
        <button className="button primary large" type="button" onClick={onAction}>{actionLabel}</button>
      )}
    </div>
  );
}

function AuthLoading() {
  return (
    <div className="auth-page">
      <div className="auth-card"><p>Resolving authentication…</p></div>
    </div>
  );
}

function Login({ error, onSignedIn }: { error?: string; onSignedIn: () => Promise<void> }) {
  const [message, setMessage] = useState(error ?? "");
  const login = useMutation({
    mutationFn: (credentials: { username: string; password: string }) =>
      api("/api/auth/session", { method: "POST", body: JSON.stringify(credentials) }),
    onSuccess: onSignedIn,
    onError: (loginError: Error) => setMessage(loginError.message),
  });
  return (
    <div className="auth-page">
      <form
        className="auth-card"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          login.mutate({
            username: String(form.get("username") ?? ""),
            password: String(form.get("password") ?? ""),
          });
        }}
      >
        <img className="brand-mark" src="/favicon.svg" alt="" />
        <div><p className="eyebrow">Authentication provider</p><h1>Sign in to Prelude</h1></div>
        <label className="field"><span>Username</span><input name="username" autoComplete="username" autoFocus required /></label>
        <label className="field"><span>Password</span><input name="password" type="password" autoComplete="current-password" required /></label>
        {message && <p className="auth-error" role="alert">{message}</p>}
        <button className="button primary" type="submit" disabled={login.isPending}>
          {login.isPending ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}

function hasPermission(principal: Principal, requested: string): boolean {
  const permission = requested.trim().toLowerCase();
  return principal.permissions.some((granted) =>
    granted === "*"
    || granted === permission
    || (granted.endsWith(".*") && permission.startsWith(granted.slice(0, -1))),
  );
}

function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <div className="row between">
          <h2>{title}</h2>
          <button className="text-button" type="button" onClick={onClose}>Close</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function PrimerStatusBadge({
  status,
  pending,
}: {
  status: PrimerServiceStatus["status"] | null;
  pending?: boolean;
}) {
  const resolved = pending ? null : status;
  const label =
    resolved === "online"
      ? "online"
      : resolved === "offline"
        ? "offline"
        : resolved === "unconfigured"
          ? "unset"
          : "…";
  const tone = resolved ?? "pending";
  return (
    <span className={`primer-status-badge ${tone}`} role="status" aria-live="polite">
      {label}
    </span>
  );
}

function detailPrimerUrl(inceptionUrl?: string, defaultUrl?: string): string {
  const value = (inceptionUrl || defaultUrl || FALLBACK_PRIMER_URL).trim();
  return value.replace(/\/$/, "") || FALLBACK_PRIMER_URL;
}

function ExternalIcon() {
  return (
    <svg className="ui-icon primer-link-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6.5 3.5H3.75A1.25 1.25 0 0 0 2.5 4.75v7.5c0 .69.56 1.25 1.25 1.25h7.5c.69 0 1.25-.56 1.25-1.25V9.5" />
      <path d="M9 2.5h4.5V7" />
      <path d="M7.5 8.5 13.5 2.5" />
    </svg>
  );
}

function ExportRow({
  item,
  onChanged,
  onToast,
  canManage,
}: {
  item: BootstrapExport;
  onChanged: () => Promise<unknown> | void;
  onToast: (message: string) => void;
  canManage: boolean;
}) {
  const adopt = useMutation({
    mutationFn: () =>
      api<BootstrapExport>(`/api/exports/${item.id}/adopt`, {
        method: "POST",
        body: JSON.stringify({ adoptedBy: "manual", adoptionNote: "Marked in Prelude UI" }),
      }),
    onSuccess: async () => {
      await onChanged();
      onToast(`Export v${item.version} marked adopted`);
    },
    onError: (error: Error) => onToast(error.message),
  });
  const clear = useMutation({
    mutationFn: () =>
      api<BootstrapExport>(`/api/exports/${item.id}/clear-adoption`, { method: "POST" }),
    onSuccess: async () => {
      await onChanged();
      onToast(`Export v${item.version} marked available`);
    },
    onError: (error: Error) => onToast(error.message),
  });
  return (
    <li>
      <div>
        <strong>v{item.version}</strong>
        <span className={`export-status ${item.adoptionStatus}`}>{item.adoptionStatus}</span>
        <span>{item.exportPath}</span>
        {item.adoptedBy ? <span className="meta">by {item.adoptedBy}</span> : null}
      </div>
      <div className="export-actions">
        <a className="text-button" href={`/api/exports/${item.id}/package`}>Package</a>
        {canManage && (item.adoptionStatus === "available" ? (
          <button
            className="text-button"
            type="button"
            disabled={adopt.isPending}
            onClick={() => adopt.mutate()}
          >
            Mark adopted
          </button>
        ) : (
          <button
            className="text-button"
            type="button"
            disabled={clear.isPending}
            onClick={() => clear.mutate()}
          >
            Mark available
          </button>
        ))}
        <span className="meta">{formatTime(item.createdAt)}</span>
      </div>
    </li>
  );
}

function IconPlus() {
  return (
    <svg className="ui-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 3.5v9" />
      <path d="M3.5 8h9" />
    </svg>
  );
}

function IconExport() {
  return (
    <svg className="ui-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 2.5v8" />
      <path d="M5 7l3-3 3 3" />
      <path d="M3.5 12.5h9" />
    </svg>
  );
}

function IconSend() {
  return (
    <svg className="ui-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 8h7.5" />
      <path d="M8 4.5 11.5 8 8 11.5" />
    </svg>
  );
}

function IconCheck() {
  return (
    <svg className="ui-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.5 8.2 6.5 11l6-6.5" />
    </svg>
  );
}

function IconSearch() {
  return (
    <svg className="ui-icon" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="7" cy="7" r="3.5" />
      <path d="M10 10.5 13 13.5" />
    </svg>
  );
}

function IconAttach() {
  return (
    <svg className="ui-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M9.5 4.5 5.2 8.8a2.3 2.3 0 1 0 3.25 3.25l5-5a3.3 3.3 0 0 0-4.67-4.67L4 7.2" />
    </svg>
  );
}
