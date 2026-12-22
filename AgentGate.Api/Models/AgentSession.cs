namespace AgentGate.Api.Models;

public class AgentSession
{
  public Guid Id { get; set; } = Guid.NewGuid();
  public string Title { get; set; } = "New Session";
  public string WorkspaceName { get; set; } = "default";
  public string Status { get; set; } = "Active"; // Active, Completed, Failed
  public DateTime CreatedAtUtc { get; set; } = DateTime.UtcNow;

  public List<ApprovalRequest> ApprovalRequests { get; set; } = [];
}
