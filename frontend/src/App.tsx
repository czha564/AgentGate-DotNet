import { useEffect, useState, type FormEvent } from "react";
import {
  API_BASE,
  browseWorkspace,
  createSession,
  exportApproval,
  getApprovals,
  getSessions,
  proposeEdit,
  submitDecision,
  type AgentSession,
  type ApprovalRequest,
  type ApprovalSseEvent,
  type WorkspaceBrowseResult,
} from "./api";
import "./App.css";

function suggestOutputPath(selectedFile?: string): string {
  if (!selectedFile) return "Outputs/";
  const normalized = selectedFile.replace(/\\/g, "/");
  const lastSlash = normalized.lastIndexOf("/");
  const folder = lastSlash >= 0 ? normalized.slice(0, lastSlash) : "";

  // 把 .../Source 或 .../Sources（含顶层 Source/Sources）替换为 Outputs
  const outputFolder = folder.replace(/(^|\/)sources?$/i, "$1Outputs");
  return outputFolder === folder
    ? `${folder ? `${folder}/` : ""}Outputs/`
    : `${outputFolder}/`;
}

export default function App() {
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [eventsBySession, setEventsBySession] = useState<Record<string, ApprovalSseEvent[]>>({});
  const [sseStatus, setSseStatus] = useState<"disconnected" | "connected" | "error">("disconnected");
  const [error, setError] = useState<string>("");
  const [notice, setNotice] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);

  // Workspace file browser state
  const [targetPathBySession, setTargetPathBySession] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem("agentgate.targetPathBySession");
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    localStorage.setItem(
      "agentgate.targetPathBySession",
      JSON.stringify(targetPathBySession)
    );
  }, [targetPathBySession]);

  const targetPath = activeSessionId ? (targetPathBySession[activeSessionId] ?? "") : "";

  function setTargetPathForActive(value: string) {
    if (!activeSessionId) return;
    setTargetPathBySession((prev) => ({
      ...prev,
      [activeSessionId]: value,
    }));
  }

  const [downloadedIdsBySession, setDownloadedIdsBySession] = useState<
    Record<string, string[]>
  >(() => {
    try {
      const raw = localStorage.getItem("agentgate.downloadedIdsBySession");
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    localStorage.setItem(
      "agentgate.downloadedIdsBySession",
      JSON.stringify(downloadedIdsBySession)
    );
  }, [downloadedIdsBySession]);

  const downloadedIds = activeSessionId
    ? (downloadedIdsBySession[activeSessionId] ?? [])
    : [];

  const [collapsedApprovalIds, setCollapsedApprovalIds] = useState<string[]>([]);

  function toggleApprovalCollapse(id: string) {
    setCollapsedApprovalIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  const [isBrowserOpen, setIsBrowserOpen] = useState(false);
  const [browseData, setBrowseData] = useState<WorkspaceBrowseResult | null>(null);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseError, setBrowseError] = useState("");
  const [selectedFilesBySession, setSelectedFilesBySession] = useState<
    Record<string, string[]>
  >(() => {
    try {
      const raw = localStorage.getItem("agentgate.selectedFilesBySession");
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    localStorage.setItem(
      "agentgate.selectedFilesBySession",
      JSON.stringify(selectedFilesBySession)
    );
  }, [selectedFilesBySession]);

  const selectedFiles = activeSessionId
    ? (selectedFilesBySession[activeSessionId] ?? [])
    : [];

  function setSelectedFilesForActive(updater: (prev: string[]) => string[]) {
    if (!activeSessionId) return;
    setSelectedFilesBySession((prev) => ({
      ...prev,
      [activeSessionId]: updater(prev[activeSessionId] ?? []),
    }));
  }

  useEffect(() => {
    if (!activeSessionId) return;
    if (selectedFilesBySession[activeSessionId] !== undefined) return;

    for (const a of approvals) {
      if (a.sessionId !== activeSessionId || !a.sourcePathsJson) continue;
      try {
        const parsed = JSON.parse(a.sourcePathsJson);
        if (Array.isArray(parsed)) {
          const valid = parsed.filter((x): x is string => typeof x === "string" && x.length > 0);
          if (valid.length > 0) {
            setSelectedFilesBySession((prev) => ({
              ...prev,
              [activeSessionId]: valid,
            }));
            break;
          }
        }
      } catch {
        // ignore invalid json
      }
    }
  }, [activeSessionId, approvals, selectedFilesBySession]);

  const [sessionTitle, setSessionTitle] = useState<string>("");
  const [isCreatingSession, setIsCreatingSession] = useState<boolean>(false);


  // 2 / 8: 当前操作人、审批前编辑内容与备注
  const [currentUser, setCurrentUser] = useState<string>("Alice");
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});

  // Gemini instruction state
  const [instruction, setInstruction] = useState("");

  async function refreshApprovals() {
    const list = await getApprovals();
    setApprovals(list);
  }

  useEffect(() => {
    async function loadInitial() {
      try {
        const [sessionList, approvalList] = await Promise.all([
          getSessions(),
          getApprovals(),
        ]);
        setSessions(sessionList);
        setApprovals(approvalList);
        if (sessionList.length > 0) {
          setActiveSessionId(sessionList[0].id);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load data");
      }
    }
    loadInitial();
  }, []);

  useEffect(() => {
    if (!activeSessionId) {
      setSseStatus("disconnected");
      return;
    }

    const url = `${API_BASE}/api/sessions/${activeSessionId}/events`;
    const source = new EventSource(url);

    source.onopen = () => {
      setSseStatus("connected");
    };

    const handleApprovalEvent = (e: MessageEvent<string>) => {
      try {
        const data = JSON.parse(e.data) as ApprovalSseEvent;
        setEventsBySession((prev) => {
          const list = prev[data.SessionId] ?? [];
          const next = [
            data,
            ...list.filter((x) => !(x.ApprovalId === data.ApprovalId && x.Type === data.Type)),
          ].slice(0, 20);
          return { ...prev, [data.SessionId]: next };
        });
        refreshApprovals().catch(() => { });
      } catch {
        // ignore malformed event payload
      }
    };

    source.addEventListener("approval.created", handleApprovalEvent);
    source.addEventListener("approval.decided", handleApprovalEvent);

    source.onerror = () => {
      setSseStatus("error");
    };

    return () => {
      source.removeEventListener("approval.created", handleApprovalEvent);
      source.removeEventListener("approval.decided", handleApprovalEvent);
      source.close();
    };
  }, [activeSessionId]);

  async function handleCreateSession(e?: FormEvent) {
    e?.preventDefault();
    setError("");
    setNotice("");
    setLoading(true);
    try {
      const session = await createSession(sessionTitle);
      setSessions((prev) => [session, ...prev]);
      setActiveSessionId(session.id);
      setSessionTitle("");
      setIsCreatingSession(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create session");
    } finally {
      setLoading(false);
    }
  }

  function handleCancelCreateSession() {
    setIsCreatingSession(false);
    setSessionTitle("");
  }

  async function loadBrowsePath(subPath = "") {
    setBrowseLoading(true);
    setBrowseError("");
    try {
      const result = await browseWorkspace(subPath);
      setBrowseData(result);
    } catch (err) {
      setBrowseError(err instanceof Error ? err.message : "Failed to browse directory");
    } finally {
      setBrowseLoading(false);
    }
  }

  function handleOpenBrowser() {
    setIsBrowserOpen(true);
    loadBrowsePath("");
  }

  function formatInstructionLabel(text?: string, maxLength = 36): string {
    const clean = (text || "").trim().replace(/\s+/g, " ");
    if (!clean) return "Untitled question";
    return clean.length > maxLength ? `${clean.slice(0, maxLength)}...` : clean;
  }

  function formatAuditLine(item: ApprovalRequest): string {
    const requested = item.requestedBy || "Operator";
    const modified = item.modifiedBy ? ` · Edited by ${item.modifiedBy}` : "";
    if (item.status === "Pending") {
      return `Drafted by ${requested}${modified}`;
    }
    const reviewed = item.reviewedBy || "Reviewer";
    if (requested === reviewed) {
      return `Drafted & ${item.status} by ${reviewed}${modified}`;
    }
    return `Drafted by ${requested} → ${item.status} by ${reviewed}${modified}`;
  }

  function handleSelectBrowsedFile(relativePath: string) {
    setSelectedFilesForActive((prev) =>
      prev.includes(relativePath)
        ? prev.filter((f) => f !== relativePath)
        : [...prev, relativePath]
    );

    if (!targetPath.trim()) {
      setTargetPathForActive(suggestOutputPath(relativePath));
    }
    setError("");
  }


  function handleRemoveSelectedFile(filePath: string) {
    setSelectedFilesForActive((prev) => prev.filter((f) => f !== filePath));
    if (targetPath === filePath) {
      setTargetPathForActive("");
    }
  }


  async function handleProposeEdit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");

    if (!activeSessionId) {
      setError("Please select or create a session first.");
      return;
    }

    const missingFile = selectedFiles.length === 0;
    const missingInstruction = !instruction.trim();

    if (missingFile && missingInstruction) {
      setError("Please select at least one workspace file and enter an instruction for Gemini.");
      return;
    }

    if (missingFile) {
      setError("Please select at least one workspace file.");
      return;
    }

    if (missingInstruction) {
      setError("Please enter an instruction for Gemini.");
      return;
    }

    // 点 Run / Generate 时，不再读取 6. Deliverables 的 targetPath
    const draftTargetPath = selectedFiles[0]
      ? `${suggestOutputPath(selectedFiles[0])}unsaved-draft.md`
      : "Outputs/unsaved-draft.md";

    setLoading(true);
    try {
      const created = await proposeEdit(activeSessionId, {
        targetRelativePath: draftTargetPath,
        instruction,
        sourcePaths: selectedFiles,
        requestedBy: currentUser,
      });
      setApprovals((prev) => [created, ...prev]);
      setNotice("Gemini proposal created (Pending approval).");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to propose edit");
    } finally {
      setLoading(false);
    }
  }

  async function handleDecision(item: ApprovalRequest, decision: "Approve" | "Reject") {
    setError("");
    setNotice("");
    const edited = draftEdits[item.id];
    const hasEdit = edited !== undefined && edited !== item.proposedContent;
    const note = decisionNotes[item.id]?.trim();

    try {
      const updated = await submitDecision(item.id, {
        decision,
        reviewedBy: currentUser,
        decisionNote: note || undefined,
        editedContent: hasEdit ? edited : undefined,
        modifiedBy: hasEdit ? currentUser : undefined,
      });
      setApprovals((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
      setDraftEdits((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      setDecisionNotes((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      setNotice(
        decision === "Approve"
          ? "Approved. Enter File Path in Deliverables and click Download to save."
          : "Rejected proposal."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit decision");
    }
  }

  async function handleDownload(item: ApprovalRequest, exportPath: string) {
    const cleanPath = exportPath.trim();
    if (!cleanPath) {
      setError("Please enter a File Path in Deliverables before downloading.");
      return;
    }

    setError("");
    setNotice("");
    try {
      const updated = await exportApproval(item.id, cleanPath);
      setApprovals((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));

      const fileName = cleanPath.replace(/\\/g, "/").split("/").pop() || "summary.txt";
      const blob = new Blob([updated.proposedContent ?? item.proposedContent ?? ""], {
        type: "text/plain;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      if (activeSessionId) {
        setDownloadedIdsBySession((prev) => {
          const existing = prev[activeSessionId] ?? [];
          return existing.includes(item.id)
            ? prev
            : { ...prev, [activeSessionId]: [item.id, ...existing] };
        });
      }
      setNotice(`Saved & downloaded ${cleanPath}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save and download file");
    }
  }

  const visibleApprovals = activeSessionId
    ? approvals.filter((a) => a.sessionId === activeSessionId)
    : approvals;

  const latestApprovalId = visibleApprovals[0]?.id;

  useEffect(() => {
    if (!latestApprovalId || visibleApprovals.length <= 1) {
      setCollapsedApprovalIds([]);
      return;
    }

    // 默认收起除了最新一条之外的所有已处理记录
    const previousDecidedIds = visibleApprovals
      .slice(1)
      .filter((a) => a.status === "Approved" || a.status === "Rejected")
      .map((a) => a.id);

    setCollapsedApprovalIds(previousDecidedIds);
  }, [activeSessionId, latestApprovalId]);

  const deliverables = visibleApprovals.filter((a) => a.status === "Approved");
  const latestDeliverable = deliverables[0];

  function onClickDownloadLatest() {
    if (!latestDeliverable) return;
    const exportPath = targetPath.trim();
    if (!exportPath) {
      setError("Please enter a File Path in Deliverables before downloading.");
      return;
    }
    handleDownload(latestDeliverable, exportPath);
  }

  const liveSessionEvents = activeSessionId ? (eventsBySession[activeSessionId] ?? []) : [];
  const historicalEvents: ApprovalSseEvent[] = visibleApprovals.flatMap((a) => {
    const items: ApprovalSseEvent[] = [
      {
        Type: "approval.created",
        SessionId: a.sessionId,
        ApprovalId: a.id,
        Status: "Pending",
        TargetRelativePath: a.targetRelativePath,
        TimestampUtc: a.createdAtUtc,
        Actor: a.requestedBy,
      },
    ];
    if (a.decidedAtUtc) {
      items.push({
        Type: "approval.decided",
        SessionId: a.sessionId,
        ApprovalId: a.id,
        Status: a.status,
        TargetRelativePath: a.targetRelativePath,
        TimestampUtc: a.decidedAtUtc,
        Actor: a.reviewedBy ?? undefined,
      });
    }
    return items;
  });

  const eventMap = new Map<string, ApprovalSseEvent>();
  for (const evt of [...liveSessionEvents, ...historicalEvents]) {
    const key = `${evt.ApprovalId}:${evt.Type}`;
    if (!eventMap.has(key)) {
      eventMap.set(key, evt);
    }
  }
  const visibleEvents = Array.from(eventMap.values())
    .sort((a, b) => new Date(b.TimestampUtc).getTime() - new Date(a.TimestampUtc).getTime())
    .slice(0, 20);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <h1 className="app-title">AgentGate</h1>
          <p className="app-subtitle">Human-in-the-loop AI workspace</p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "0.9rem" }}>
            <span>User:</span>
            <select
              value={currentUser}
              onChange={(e) => setCurrentUser(e.target.value)}
              style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid #cbd5e1" }}
            >
              <option value="Alice">Alice</option>
              <option value="Bob">Bob</option>
              <option value="Carol">Carol</option>
            </select>
          </label>
          <span className={`sse-badge sse-${sseStatus}`}>
            SSE: {sseStatus}
          </span>
        </div>
      </header>

      {error && (
        <div className="error-banner dismissible-banner">
          <span>{error}</span>
          <button
            type="button"
            className="banner-close"
            onClick={() => setError("")}
            aria-label="Close error"
          >
            ×
          </button>
        </div>
      )}
      {notice && (
        <div
          className="error-banner dismissible-banner"
          style={{ background: "#ecfdf5", color: "#065f46", borderColor: "#a7f3d0" }}
        >
          <span>{notice}</span>
          <button
            type="button"
            className="banner-close"
            onClick={() => setNotice("")}
            aria-label="Close notice"
          >
            ×
          </button>
        </div>
      )}

      <main className="main-grid">
        <section className="card">
          <div className="card-header">
            <h2>1. Sessions</h2>
            {!isCreatingSession && (
              <button
                className="btn btn-primary"
                type="button"
                disabled={loading}
                onClick={() => setIsCreatingSession(true)}
              >
                + New Session
              </button>
            )}
          </div>

          {isCreatingSession && (
            <form className="session-create-form" onSubmit={handleCreateSession}>
              <input
                className="text-input"
                type="text"
                placeholder="Enter session title..."
                value={sessionTitle}
                onChange={(e) => setSessionTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    handleCancelCreateSession();
                  }
                }}
                autoFocus
              />
              <div className="session-create-actions">
                <button className="btn btn-primary" type="submit" disabled={loading}>
                  {loading ? "Saving..." : "Save"}
                </button>
                <button
                  className="btn btn-secondary"
                  type="button"
                  disabled={loading}
                  onClick={handleCancelCreateSession}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}


          {sessions.length === 0 ? (
            <p className="empty-text">No sessions yet. Click &quot;+ New Session&quot; to start.</p>
          ) : (
            <ul className="session-list">
              {sessions.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    className={`session-item ${s.id === activeSessionId ? "active" : ""}`}
                    onClick={() => setActiveSessionId(s.id)}
                  >
                    <span className="session-title">{s.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="divider" />

          <h2>2. Select Workspace File</h2>
          <div className="approval-form">
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleOpenBrowser}
              disabled={loading}
            >
              Browse Workspace Files
            </button>
          </div>

          <div className="workspace-files-box">
            <div className="workspace-files-header">
              <span>Selected Files ({selectedFiles.length})</span>
            </div>
            {selectedFiles.length > 0 && (
              <ul className="workspace-files-list">
                {selectedFiles.map((filePath) => {
                  const fileName = filePath.split("/").pop() ?? filePath;
                  return (
                    <li key={filePath} className="workspace-file-row">
                      <button
                        type="button"
                        className={`workspace-file-item ${filePath === targetPath ? "active" : ""}`}
                        onClick={() => setTargetPathForActive(filePath)}
                        title={filePath}
                      >
                        {fileName}
                      </button>
                      <button
                        type="button"
                        className="btn workspace-file-delete"
                        onClick={() => handleRemoveSelectedFile(filePath)}
                      >
                        Remove
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="divider" />

          <h2>3. Instruction</h2>

          <form className="approval-form" onSubmit={handleProposeEdit} noValidate>
            <label className="field">
              <textarea
                rows={3}
                placeholder="Enter instructions (e.g. summarize files, extract action items, rewrite)..."
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
              />
            </label>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={!activeSessionId || loading}
            >
              {loading ? "Working..." : "Run / Generate"}
            </button>
          </form>

        </section>

        <section className="card">
          <div className="card-header">
            <h2>4. Approvals ({visibleApprovals.length})</h2>
            <button className="btn btn-secondary" onClick={() => refreshApprovals()}>
              Refresh
            </button>
          </div>

          {visibleApprovals.length === 0 ? (
            <p className="empty-text">No approval requests for this session yet.</p>
          ) : (
            <div className="approval-list">
              {visibleApprovals.map((item) => {
                const currentDraft = draftEdits[item.id] ?? item.proposedContent;
                const isCollapsed = collapsedApprovalIds.includes(item.id);
                const canCollapse = item.status === "Approved" || item.status === "Rejected";

                return (
                  <article key={item.id} className={`approval-card ${isCollapsed ? "is-collapsed" : ""}`}>
                    <div className="approval-top">
                      <code className="path-tag" title={item.reason || ""}>{formatInstructionLabel(item.reason)}</code>
                      <div className="approval-badges">
                        {item.mode && (
                          <span className="status-badge" style={{ background: "#e2e8f0", color: "#334155" }}>
                            {item.mode}
                          </span>
                        )}
                        <span className={`status-badge status-${item.status.toLowerCase()}`}>
                          {item.status}
                        </span>
                        {canCollapse && (
                          <button
                            type="button"
                            className="collapse-btn"
                            title={isCollapsed ? "展开" : "最小化"}
                            aria-label={isCollapsed ? "Expand" : "Minimize"}
                            onClick={() => toggleApprovalCollapse(item.id)}
                          >
                            {isCollapsed ? "+" : "−"}
                          </button>
                        )}
                      </div>
                    </div>

                    {!isCollapsed && (
                      <>
                        {item.status === "Pending" ? (
                          <>
                            <textarea
                              rows={8}
                              className="content-preview"
                              style={{ width: "100%", fontFamily: "monospace", boxSizing: "border-box" }}
                              value={currentDraft}
                              onChange={(e) =>
                                setDraftEdits((prev) => ({ ...prev, [item.id]: e.target.value }))
                              }
                            />
                            <input
                              type="text"
                              className="text-input"
                              style={{ width: "100%", marginTop: "8px", boxSizing: "border-box" }}
                              placeholder="Optional decision note..."
                              value={decisionNotes[item.id] ?? ""}
                              onChange={(e) =>
                                setDecisionNotes((prev) => ({ ...prev, [item.id]: e.target.value }))
                              }
                            />
                            <div className="action-row" style={{ marginTop: "8px" }}>
                              <button
                                className="btn btn-approve"
                                onClick={() => handleDecision(item, "Approve")}
                              >
                                Approve
                              </button>
                              <button
                                className="btn btn-reject"
                                onClick={() => handleDecision(item, "Reject")}
                              >
                                Reject
                              </button>
                            </div>
                          </>
                        ) : (
                          <pre className="content-preview">{item.proposedContent}</pre>
                        )}
                      </>
                    )}
                  </article>
                );
              })}
            </div>
          )}

          <div className="divider" />

          <h2>5. Live SSE Events</h2>
          {visibleEvents.length === 0 ? (
            <p className="empty-text">Waiting for real-time events...</p>
          ) : (
            <ul className="event-log">
              {visibleEvents.map((evt, idx) => (
                <li key={`${evt.ApprovalId}-${evt.Type}-${idx}`} className="event-item">
                  <span className="event-type">{evt.Type}</span>
                  <span>{evt.TargetRelativePath}</span>
                  <span className="event-status">
                    {evt.Actor ? `by ${evt.Actor} · ` : ""}
                    {evt.Status}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <div className="divider" />

          <div className="deliverables-header">
            <h2>6. Deliverables ({deliverables.length})</h2>
            <div className="deliverable-path-field">
              <label htmlFor="deliverable-file-path">File Path:</label>
              <input
                id="deliverable-file-path"
                type="text"
                className="deliverable-path-input"
                placeholder="e.g. LegalClientsB/summary.md"
                value={targetPath}
                onChange={(e) => setTargetPathForActive(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-primary"
                disabled={!latestDeliverable}
                onClick={onClickDownloadLatest}
              >
                Download
              </button>
            </div>
          </div>
          {deliverables.length === 0 ? (
            <p className="empty-text">Approved output files will appear here for download.</p>
          ) : (
            <ul className="deliverables-list">
              {deliverables.map((item) => {
                const isDownloaded = downloadedIds.includes(item.id);
                return (
                  <li key={`deliv-${item.id}`} className="deliverable-row">
                    <div className="deliverable-info" style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                      <code className="path-tag" title={item.reason || ""}>{formatInstructionLabel(item.reason)}</code>
                      <small className="deliverable-meta" style={{ color: "#64748b", fontSize: "0.78rem" }}>
                        {formatAuditLine(item)}
                        {item.decidedAtUtc
                          ? ` · ${new Date(item.decidedAtUtc).toLocaleString()}`
                          : ""}
                        {isDownloaded ? " · Downloaded" : ""}
                      </small>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </main>

      {isBrowserOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setIsBrowserOpen(false)}
        >
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="card-header">
              <h3>Browse Workspace</h3>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setIsBrowserOpen(false)}
              >
                Close
              </button>
            </div>

            {browseData && (
              <div className="browser-path-bar">
                <span className="browser-path-text">
                  {browseData.rootDisplay}
                  {browseData.currentPath ? `\\${browseData.currentPath.replaceAll("/", "\\")}` : ""}
                </span>
                {browseData.parentPath !== null && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => loadBrowsePath(browseData.parentPath ?? "")}
                  >
                    ↑ Up
                  </button>
                )}
              </div>
            )}

            {browseError && <div className="error-banner">{browseError}</div>}

            {browseLoading ? (
              <p className="empty-text">Loading...</p>
            ) : browseData && browseData.entries.length === 0 ? (
              <p className="empty-text">This folder has no subfolders or .md / .txt / .csv files.</p>
            ) : (
              <ul className="browser-list">
                {browseData?.entries.map((entry) => (
                  <li key={entry.relativePath}>
                    <button
                      type="button"
                      className={`browser-item ${entry.isDirectory ? "is-dir" : "is-file"}`}
                      onClick={() => {
                        if (entry.isDirectory) {
                          loadBrowsePath(entry.relativePath);
                        } else {
                          handleSelectBrowsedFile(entry.relativePath);
                        }
                      }}
                    >
                      <span>
                        {entry.isDirectory ? (
                          <>📁 {entry.name}</>
                        ) : (
                          <>
                            <input
                              type="checkbox"
                              readOnly
                              checked={selectedFiles.includes(entry.relativePath)}
                              style={{ marginRight: "8px" }}
                            />
                            📄 {entry.name}
                          </>
                        )}
                      </span>
                      {!entry.isDirectory && entry.sizeBytes != null && (
                        <span className="browser-size">{entry.sizeBytes} B</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
