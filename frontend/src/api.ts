export const API_BASE = "http://localhost:5034";

export interface AgentSession {
  id: string;
  title: string;
  createdAtUtc: string;
}

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  targetRelativePath: string;
  proposedContent: string;
  reason: string;
  status: "Pending" | "Approved" | "Rejected" | string;
  createdAtUtc: string;
  decidedAtUtc: string | null;
}

// 对应后端 SSE JsonSerializer.Serialize(evt) 的默认 PascalCase 输出
export interface ApprovalSseEvent {
  Type: string;
  SessionId: string;
  ApprovalId: string;
  Status: string;
  TargetRelativePath: string;
  TimestampUtc: string;
}

export interface CreateApprovalPayload {
  targetRelativePath: string;
  proposedContent: string;
  reason: string;
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export async function getSessions(): Promise<AgentSession[]> {
  const res = await fetch(`${API_BASE}/api/sessions`);
  return handleResponse<AgentSession[]>(res);
}

export async function createSession(): Promise<AgentSession> {
  const res = await fetch(`${API_BASE}/api/sessions`, { method: "POST" });
  return handleResponse<AgentSession>(res);
}

export async function getApprovals(status?: string): Promise<ApprovalRequest[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : "";
  const res = await fetch(`${API_BASE}/api/approvals${query}`);
  return handleResponse<ApprovalRequest[]>(res);
}

export async function createApproval(
  sessionId: string,
  payload: CreateApprovalPayload
): Promise<ApprovalRequest> {
  const res = await fetch(`${API_BASE}/api/sessions/${sessionId}/approvals`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<ApprovalRequest>(res);
}

export async function submitDecision(
  approvalId: string,
  decision: "Approve" | "Reject"
): Promise<ApprovalRequest> {
  const res = await fetch(`${API_BASE}/api/approvals/${approvalId}/decision`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ decision }),
  });
  return handleResponse<ApprovalRequest>(res);
}
