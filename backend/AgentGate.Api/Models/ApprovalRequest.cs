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

  public AgentSession? Session { get; set; }
}
