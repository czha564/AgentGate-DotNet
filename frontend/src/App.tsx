import { useEffect, useState, type FormEvent } from "react";
import {
  API_BASE,
  createApproval,
  createSession,
  getApprovals,
  getSessions,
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
  const [loading, setLoading] = useState<boolean>(false);

  const [targetPath, setTargetPath] = useState("notes/demo.txt");
  const [proposedContent, setProposedContent] = useState("Hello from AgentGate MVP!");
  const [reason, setReason] = useState("Test approval workflow from React frontend");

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
        refreshApprovals().catch(() => {});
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

  async function handleCreateSession() {
    setError("");
    setLoading(true);
    try {
      const session = await createSession();
      setSessions((prev) => [session, ...prev]);
      setActiveSessionId(session.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create session");
    } finally {
      setLoading(false);
    }
  }

  async function handleCreateApproval(e: FormEvent) {
    e.preventDefault();
    if (!activeSessionId) {
      setError("Please create or select a session first.");
      return;
    }
    setError("");
    setLoading(true);
    try {
      const created = await createApproval(activeSessionId, {
        targetRelativePath: targetPath,
        proposedContent,
        reason,
      });
      setApprovals((prev) => [created, ...prev]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create approval");
    } finally {
      setLoading(false);
    }
  }

  async function handleDecision(id: string, decision: "Approve" | "Reject") {
    setError("");
    try {
      const updated = await submitDecision(id, decision);
      setApprovals((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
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
          <h1 className="app-title">AgentGate MVP</h1>
          <p className="app-subtitle">Human-in-the-loop approval dashboard</p>
        </div>
        <span className={`sse-badge sse-${sseStatus}`}>
          SSE: {sseStatus}
        </span>
      </header>

      {error && <div className="error-banner">{error}</div>}

      <main className="main-grid">
        <section className="card">
          <div className="card-header">
            <h2>1. Sessions</h2>
            <button
              className="btn btn-primary"
              onClick={handleCreateSession}
              disabled={loading}
            >
              + New Session
            </button>
          </div>

          {sessions.length === 0 ? (
            <p className="empty-text">No sessions yet. Click “+ New Session” to start.</p>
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

          <h2>2. Simulate Approval Request</h2>
          <form className="approval-form" onSubmit={handleCreateApproval}>
            <label className="field">
              <span>Target Relative Path</span>
              <input
                type="text"
                value={targetPath}
                onChange={(e) => setTargetPath(e.target.value)}
                required
              />
            </label>

            <label className="field">
              <span>Proposed Content</span>
              <textarea
                rows={3}
                value={proposedContent}
                onChange={(e) => setProposedContent(e.target.value)}
                required
              />
            </label>

            <label className="field">
              <span>Reason</span>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                required
              />
            </label>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={loading || !activeSessionId}
            >
              Create Approval Request
            </button>
          </form>
        </section>

        <section className="card">
          <div className="card-header">
            <h2>3. Approvals ({visibleApprovals.length})</h2>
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

          <h2>4. Live SSE Events</h2>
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
