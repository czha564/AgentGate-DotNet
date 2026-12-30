namespace AgentGate.Api.Models;

public class ApprovalRequest
{
  public Guid Id { get; set; } = Guid.NewGuid();
  public Guid SessionId { get; set; }
  public string TargetRelativePath { get; set; } = string.Empty;
  public string ProposedContent { get; set; } = string.Empty;
  public string Reason { get; set; } = string.Empty;
  public string Status { get; set; } = "Pending"; // Pending, Approved, Rejected
  public DateTime CreatedAtUtc { get; set; } = DateTime.UtcNow;
  public DateTime? DecidedAtUtc { get; set; }

  // 2 & 6: 多文件来源 & 处理模式
  public string Mode { get; set; } = "rewrite"; // "summarize" | "rewrite"
  public string SourcePathsJson { get; set; } = "[]"; // 存多选文件列表的 JSON

  // 8: 轻量审计留痕字段
  public string RequestedBy { get; set; } = "Operator";
  public string? ModifiedBy { get; set; }
  public DateTime? LastEditedAtUtc { get; set; }
  public string? ReviewedBy { get; set; }
  public string? DecisionNote { get; set; }

  public AgentSession? Session { get; set; }
}
