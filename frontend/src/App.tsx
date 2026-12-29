import { useEffect, useState, type FormEvent } from "react";
import {
  API_BASE,
  browseWorkspace,
  createSession,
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

  function handleSelectBrowsedFile(relativePath: string) {
    setSelectedFiles((prev) =>
      prev.includes(relativePath) ? prev : [...prev, relativePath]
    );

    const root = browseData?.rootDisplay ?? "";
    const lastSlash = relativePath.lastIndexOf("/");
    const parentDir = lastSlash >= 0 ? relativePath.slice(0, lastSlash) : "";
    const fullDir = parentDir
      ? `${root}\\${parentDir.replaceAll("/", "\\")}`
      : root;

    setTargetPath(fullDir);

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
    setError("");
    setNotice("");
    setLoading(true);
    try {
      const created = await proposeEdit(activeSessionId, {
        targetRelativePath: targetPath,
        instruction,
      });
      setApprovals((prev) => [created, ...prev]);
      setNotice(`Gemini proposal created for ${created.targetRelativePath} (Pending approval).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to propose edit");
    } finally {
      setLoading(false);
    }
  }

  async function handleDecision(id: string, decision: "Approve" | "Reject") {
    setError("");
    setNotice("");
    try {
      const updated = await submitDecision(id, decision);
      setApprovals((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
      setNotice(
        decision === "Approve"
          ? `Approved & written to ${updated.targetRelativePath}.`
          : `Rejected proposal for ${updated.targetRelativePath}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit decision");
    }
  }

  const visibleApprovals = activeSessionId
    ? approvals.filter((a) => a.sessionId === activeSessionId)
    : approvals;

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <h1 className="app-title">AgentGate</h1>
          <p className="app-subtitle">Human-in-the-loop AI workspace</p>
        </div>
        <span className={`sse-badge sse-${sseStatus}`}>
          SSE: {sseStatus}
        </span>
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
              <span>Target Path</span>
              <input
                type="text"
                value={targetPath}
                onChange={(e) => setTargetPath(e.target.value)}
                required
              />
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
              {visibleApprovals.map((item) => (
                <article key={item.id} className="approval-card">
                  <div className="approval-top">
                    <code className="path-tag">{item.targetRelativePath}</code>
                    <span className={`status-badge status-${item.status.toLowerCase()}`}>
                      {item.status}
                    </span>
                  </div>
                  <p className="approval-reason">{item.reason}</p>
                  <pre className="content-preview">{item.proposedContent}</pre>
                  {item.status === "Pending" && (
                    <div className="action-row">
                      <button
                        className="btn btn-approve"
                        onClick={() => handleDecision(item.id, "Approve")}
                      >
                        Approve
                      </button>
                      <button
                        className="btn btn-reject"
                        onClick={() => handleDecision(item.id, "Reject")}
                      >
                        Reject
                      </button>
                    </div>
                  )}
                </article>
              ))}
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
