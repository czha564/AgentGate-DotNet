export const API_BASE = import.meta.env.VITE_API_BASE ?? "";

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
  status: string;
  createdAtUtc: string;
  decidedAtUtc: string | null;
  // 新增 2 / 6 / 8 字段
  mode?: string;
  sourcePathsJson?: string;
  requestedBy?: string;
  modifiedBy?: string | null;
  lastEditedAtUtc?: string | null;
  reviewedBy?: string | null;
  decisionNote?: string | null;
}

// 对应后端 SSE JsonSerializer.Serialize(evt) 的默认 PascalCase 输出
export interface ApprovalSseEvent {
  Type: string;
  SessionId: string;
  ApprovalId: string;
  Status: string;
  TargetRelativePath: string;
  TimestampUtc: string;
  Actor?: string;
}

export interface CreateApprovalPayload {
  targetRelativePath: string;
  proposedContent: string;
  reason: string;
}

export interface SaveWorkspaceFilePayload {
  relativePath: string;
  content: string;
}

export interface ProposeEditPayload {
  targetRelativePath: string;
  instruction: string;
  sourcePaths?: string[];
  mode?: "rewrite" | "summarize";
  requestedBy?: string;
}

export interface SubmitDecisionPayload {
  decision: "Approve" | "Reject";
  reviewedBy?: string;
  decisionNote?: string;
  editedContent?: string;
  modifiedBy?: string;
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

export async function createSession(title?: string): Promise<AgentSession> {
  const res = await fetch(`${API_BASE}/api/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: title?.trim() || null }),
  });
  return handleResponse<AgentSession>(res);
}


export async function getApprovals(status?: string): Promise<ApprovalRequest[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : "";
  const res = await fetch(`${API_BASE}/api/approvals${query}`);
  return handleResponse<ApprovalRequest[]>(res);
}

export async function getWorkspaceFiles(): Promise<string[]> {
  const res = await fetch(`${API_BASE}/api/workspace/files`);
  return handleResponse<string[]>(res);
}

export async function deleteWorkspaceFile(relativePath: string): Promise<{ deleted: string }> {
  const res = await fetch(
    `${API_BASE}/api/workspace/files?relativePath=${encodeURIComponent(relativePath)}`,
    { method: "DELETE" }
  );
  return handleResponse<{ deleted: string }>(res);
}

export async function saveWorkspaceFile(
  payload: SaveWorkspaceFilePayload
): Promise<{ saved: string }> {
  const res = await fetch(`${API_BASE}/api/workspace/write`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<{ saved: string }>(res);
}

export async function proposeEdit(
  sessionId: string,
  payload: ProposeEditPayload
): Promise<ApprovalRequest> {
  const res = await fetch(`${API_BASE}/api/sessions/${sessionId}/agent/propose-edit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `Request failed (${res.status})`);
  }
  return res.json();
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
  id: string,
  payload: SubmitDecisionPayload
): Promise<ApprovalRequest> {
  const res = await fetch(`${API_BASE}/api/approvals/${id}/decision`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `Request failed (${res.status})`);
  }
  return res.json();
}

export interface WorkspaceBrowseEntry {
  name: string;
  relativePath: string;
  isDirectory: boolean;
  sizeBytes?: number | null;
}

export interface WorkspaceBrowseResult {
  rootDisplay: string;
  currentPath: string;
  parentPath: string | null;
  entries: WorkspaceBrowseEntry[];
}

export async function browseWorkspace(subPath = ""): Promise<WorkspaceBrowseResult> {
  const query = subPath ? `?subPath=${encodeURIComponent(subPath)}` : "";
  const res = await fetch(`${API_BASE}/api/workspace/browse${query}`);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error ?? "Failed to browse workspace");
  }
  return data as WorkspaceBrowseResult;
}

export async function exportApproval(
  id: string,
  targetRelativePath: string
): Promise<ApprovalRequest> {
  const res = await fetch(`${API_BASE}/api/approvals/${id}/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ targetRelativePath }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `Export failed (${res.status})`);
  }
  return res.json();
}

export async function downloadWorkspaceFile(relativePath: string): Promise<void> {
  const url = `${API_BASE}/api/workspace/download?relativePath=${encodeURIComponent(relativePath)}`;
  const res = await fetch(url);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `Download failed (${res.status})`);
  }

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const normalized = relativePath.replaceAll("\\", "/");
  link.href = objectUrl;
  link.download = normalized.split("/").pop() || "deliverable.txt";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}
