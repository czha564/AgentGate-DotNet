import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import {
  API_BASE,
  createSession,
  deleteWorkspaceFile,
  getApprovals,
  getSessions,
  getWorkspaceFiles,
  proposeEdit,
  saveWorkspaceFile,
  submitDecision,
  type AgentSession,
  type ApprovalRequest,
  type ApprovalSseEvent,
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

  // Workspace file upload state
  const [targetPath, setTargetPath] = useState("notes/demo.md");
  const [fileContent, setFileContent] = useState(
    "# AgentGate Test\nThis is a draft note. Please polish the wording and add a short checklist."
  );

  const [sessionTitle, setSessionTitle] = useState<string>("");
  const [isCreatingSession, setIsCreatingSession] = useState<boolean>(false);
  const [pickedFile, setPickedFile] = useState<{ name: string; size: number } | null>(null);
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([]);


  // Gemini instruction state
  const [instruction, setInstruction] = useState(
    "Update this note to include a 3-item deployment checklist and a short sign-off line at the end."
  );

  async function refreshApprovals() {
    const list = await getApprovals();
    setApprovals(list);
  }

  async function refreshWorkspaceFiles() {
    const files = await getWorkspaceFiles();
    setWorkspaceFiles(files);
  }

  useEffect(() => {
    async function loadInitial() {
      try {
        const [sessionList, approvalList, fileList] = await Promise.all([
          getSessions(),
          getApprovals(),
          getWorkspaceFiles(),
        ]);
        setSessions(sessionList);
        setApprovals(approvalList);
        setWorkspaceFiles(fileList);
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

  async function handleFilePick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError("");
    setNotice("");
    try {
      const text = await file.text();
      if (!text.trim()) {
        setPickedFile(null);
        setFileContent("");
        setError(`"${file.name}" is empty (0 characters read). Please check that the file is saved on disk.`);
        return;
      }
      setFileContent(text);
      setPickedFile({ name: file.name, size: file.size });
      setTargetPath(`notes/${file.name}`);
      setNotice(`Ready to upload: ${file.name} (${file.size} bytes).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to read file");
    }
  }

  async function handleSaveFile(e: FormEvent) {
    e.preventDefault();
    if (!fileContent.trim()) {
      setError("Please pick a non-empty file before saving to workspace.");
      return;
    }
    setError("");
    setNotice("");
    setLoading(true);
    try {
      const result = await saveWorkspaceFile({
        relativePath: targetPath,
        content: fileContent,
      });
      await refreshWorkspaceFiles();
      setNotice(`Saved to workspace: ${result.saved}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save workspace file");
    } finally {
      setLoading(false);
    }
  }

  async function handleDeleteWorkspaceFile(filePath: string) {
    setError("");
    setNotice("");
    setLoading(true);
    try {
      const result = await deleteWorkspaceFile(filePath);
      setWorkspaceFiles((prev) => prev.filter((f) => f !== filePath));
      setNotice(`Deleted from workspace: ${result.deleted}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete workspace file");
    } finally {
      setLoading(false);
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
      if (decision === "Approve") {
        refreshWorkspaceFiles().catch(() => { });
      }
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

          <h2>2. Upload / Save Workspace File</h2>
          <form className="approval-form" onSubmit={handleSaveFile}>
            <label className="field">
              <span>Pick a local file (.md / .txt)</span>
              <input type="file" accept=".md,.txt,.json,.csv" onChange={handleFilePick} />
            </label>

            {pickedFile && (
              <div
                style={{
                  padding: "8px 10px",
                  borderRadius: "6px",
                  background: "#f8fafc",
                  border: "1px solid #e2e8f0",
                  fontSize: "13px",
                  color: "#334155",
                }}
              >
                Selected: <strong>{pickedFile.name}</strong> ({pickedFile.size} bytes)
              </div>
            )}

            <label className="field">
              <span>Target Relative Path</span>
              <input
                type="text"
                value={targetPath}
                onChange={(e) => setTargetPath(e.target.value)}
                required
              />
            </label>

            <button type="submit" className="btn btn-secondary" disabled={loading || !pickedFile}>
              Save to Workspace
            </button>
          </form>

          <div className="workspace-files-box">
            <div className="workspace-files-header">
              <span>Uploaded Files ({workspaceFiles.length})</span>
            </div>
            {workspaceFiles.length === 0 ? (
              <p className="empty-text">No files uploaded yet.</p>
            ) : (
              <ul className="workspace-files-list">
                {workspaceFiles.map((filePath) => (
                  <li key={filePath} className="workspace-file-row">
                    <button
                      type="button"
                      className={`workspace-file-item ${filePath === targetPath ? "active" : ""}`}
                      onClick={() => setTargetPath(filePath)}
                      title="Click to select as Target Relative Path"
                    >
                      {filePath}
                    </button>
                    <button
                      type="button"
                      className="btn workspace-file-delete"
                      disabled={loading}
                      onClick={() => handleDeleteWorkspaceFile(filePath)}
                    >
                      Delete
                    </button>
                  </li>
                ))}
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
    </div>
  );
}
