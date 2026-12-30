import { useEffect, useState, type FormEvent } from "react";
import {
  API_BASE,
  browseWorkspace,
  createSession,
  downloadWorkspaceFile,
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

export default function App() {
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [events, setEvents] = useState<ApprovalSseEvent[]>([]);
  const [sseStatus, setSseStatus] = useState<"disconnected" | "connected" | "error">("disconnected");
  const [error, setError] = useState<string>("");
  const [notice, setNotice] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);

  // Workspace file browser state
  const [targetPath, setTargetPath] = useState("");
  const [isBrowserOpen, setIsBrowserOpen] = useState(false);
  const [browseData, setBrowseData] = useState<WorkspaceBrowseResult | null>(null);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseError, setBrowseError] = useState("");
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);

  const [sessionTitle, setSessionTitle] = useState<string>("");
  const [isCreatingSession, setIsCreatingSession] = useState<boolean>(false);


  // 2 / 6 / 8: 模式、当前操作人、审批前编辑内容与备注
  const [mode, setMode] = useState<"rewrite" | "summarize">("rewrite");
  const [currentUser, setCurrentUser] = useState<string>("Alice");
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});

  // Gemini instruction state
  const [instruction, setInstruction] = useState(
    "Update this note to include a 3-item deployment checklist and a short sign-off line at the end."
  );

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
        setEvents((prev) => [data, ...prev].slice(0, 10));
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

  function parseSourcePaths(json?: string): string[] {
    if (!json) return [];
    try {
      const parsed = JSON.parse(json);
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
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
    setSelectedFiles((prev) =>
      prev.includes(relativePath) ? prev : [...prev, relativePath]
    );

    // 修复：使用相对文件路径，而不是本地 Windows 目录路径
    setTargetPath((prev) => (prev.trim() ? prev : relativePath));

    setIsBrowserOpen(false);
    setError("");
    setNotice(`Added to selection: ${relativePath}`);
  }


  function handleRemoveSelectedFile(filePath: string) {
    setSelectedFiles((prev) => prev.filter((f) => f !== filePath));
    if (targetPath === filePath) {
      setTargetPath("");
    }
  }


  async function handleProposeEdit(e: FormEvent) {
    e.preventDefault();
    if (!activeSessionId) {
      setError("Please create or select a session first.");
      return;
    }
    if (!targetPath.trim()) {
      setError("Please enter a Target Path (existing file to overwrite, or new filename to export).");
      return;
    }
    setError("");
    setNotice("");
    setLoading(true);
    try {
      const created = await proposeEdit(activeSessionId, {
        targetRelativePath: targetPath.trim(),
        instruction,
        sourcePaths: selectedFiles.length > 0 ? selectedFiles : undefined,
        mode,
        requestedBy: currentUser,
      });
      setApprovals((prev) => [created, ...prev]);
      setNotice(
        `Gemini ${mode} proposal created for ${created.targetRelativePath} (Pending approval).`
      );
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
          ? `Approved & written to ${updated.targetRelativePath}.`
          : `Rejected proposal for ${updated.targetRelativePath}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit decision");
    }
  }

  async function handleDownload(relativePath: string) {
    setError("");
    setNotice("");
    try {
      await downloadWorkspaceFile(relativePath);
      setNotice(`Downloaded ${relativePath}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to download file");
    }
  }

  const visibleApprovals = activeSessionId
    ? approvals.filter((a) => a.sessionId === activeSessionId)
    : approvals;

  const deliverables = visibleApprovals.filter((a) => a.status === "Approved");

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

      {error && <div className="error-banner">{error}</div>}
      {notice && (
        <div
          className="error-banner"
          style={{ background: "#ecfdf5", color: "#065f46", borderColor: "#a7f3d0" }}
        >
          {notice}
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
                    <span className="session-id">{s.id.slice(0, 8)}...</span>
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

            <label className="field">
              <span>Target Path (relative)</span>
              <input
                type="text"
                placeholder="e.g. ClientA/note.md (overwrite) or ClientA/summary.md (new file)"
                value={targetPath}
                onChange={(e) => setTargetPath(e.target.value)}
                required
              />
              <small style={{ color: "#64748b", fontSize: "0.8rem" }}>
                Existing file path = overwrite on Approve · New filename = export new file
              </small>
            </label>
          </div>

          <div className="workspace-files-box">
            <div className="workspace-files-header">
              <span>Selected Files ({selectedFiles.length})</span>
            </div>
            {selectedFiles.length === 0 ? (
              <p className="empty-text">No files selected yet. Click &quot;Browse Workspace Files&quot; above.</p>
            ) : (
              <ul className="workspace-files-list">
                {selectedFiles.map((filePath) => {
                  const fileName = filePath.split("/").pop() ?? filePath;
                  return (
                    <li key={filePath} className="workspace-file-row">
                      <button
                        type="button"
                        className={`workspace-file-item ${filePath === targetPath ? "active" : ""}`}
                        onClick={() => setTargetPath(filePath)}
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

          <h2>3. Ask Gemini to Propose Edit</h2>
          <form className="approval-form" onSubmit={handleProposeEdit}>
            <label className="field">
              <span>Mode</span>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as "rewrite" | "summarize")}
                style={{ padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1" }}
              >
                <option value="rewrite">Rewrite / Merge into target file</option>
                <option value="summarize">Summarize selected files into report</option>
              </select>
            </label>

            <label className="field">
              <span>Instruction</span>
              <textarea
                rows={3}
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                required
              />
            </label>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={loading || !activeSessionId}
            >
              {loading ? "Working..." : "Run Gemini & Request Approval"}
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
                const sources = parseSourcePaths(item.sourcePathsJson);
                const currentDraft = draftEdits[item.id] ?? item.proposedContent;

                return (
                  <article key={item.id} className="approval-card">
                    <div className="approval-top">
                      <code className="path-tag">{item.targetRelativePath}</code>
                      <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                        {item.mode && (
                          <span className="status-badge" style={{ background: "#e2e8f0", color: "#334155" }}>
                            {item.mode}
                          </span>
                        )}
                        <span className={`status-badge status-${item.status.toLowerCase()}`}>
                          {item.status}
                        </span>
                      </div>
                    </div>

                    <p className="approval-reason">{item.reason}</p>

                    <div style={{ fontSize: "0.82rem", color: "#475569", marginBottom: "8px" }}>
                      <div>{formatAuditLine(item)}</div>
                      {sources.length > 0 && (
                        <div>Sources ({sources.length}): {sources.join(", ")}</div>
                      )}
                      {item.decisionNote && <div>Note: {item.decisionNote}</div>}
                    </div>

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
                  </article>
                );
              })}
            </div>
          )}

          <div className="divider" />

          <h2>5. Live SSE Events</h2>
          {events.length === 0 ? (
            <p className="empty-text">Waiting for real-time events...</p>
          ) : (
            <ul className="event-log">
              {events.map((evt, idx) => (
                <li key={`${evt.ApprovalId}-${evt.Type}-${idx}`} className="event-item">
                  <span className="event-type">{evt.Type}</span>
                  <span>{evt.TargetRelativePath}</span>
                  <span className="event-status">{evt.Status}</span>
                </li>
              ))}
            </ul>
          )}

          <div className="divider" />

          <div className="card-header">
            <h2>6. Deliverables ({deliverables.length})</h2>
          </div>
          {deliverables.length === 0 ? (
            <p className="empty-text">Approved output files will appear here for download.</p>
          ) : (
            <ul className="workspace-files-list">
              {deliverables.map((item) => (
                <li
                  key={`deliv-${item.id}`}
                  className="workspace-file-row"
                  style={{ justifyContent: "space-between" }}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 }}>
                    <code className="path-tag">{item.targetRelativePath}</code>
                    <small style={{ color: "#64748b", fontSize: "0.78rem" }}>
                      {item.mode ? `${item.mode} · ` : ""}
                      {formatAuditLine(item)}
                      {item.decidedAtUtc
                        ? ` · ${new Date(item.decidedAtUtc).toLocaleString()}`
                        : ""}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => handleDownload(item.targetRelativePath)}
                  >
                    Download
                  </button>
                </li>
              ))}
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
                        {entry.isDirectory ? "📁 " : "📄 "}
                        {entry.name}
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
