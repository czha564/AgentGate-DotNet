using AgentGate.Api.Data;
using AgentGate.Api.Models;
using AgentGate.Api.Services;
using Microsoft.EntityFrameworkCore;
using System.Text.Json;

var builder = WebApplication.CreateBuilder(args);

var dbPath = Path.Combine(builder.Environment.ContentRootPath, "agentgate.db");
builder.Services.AddDbContext<AgentGateDbContext>(options =>
    options.UseSqlite($"Data Source={dbPath}"));

builder.Services.AddSingleton<WorkspaceSandboxService>();

// 注册 ApprovalEventBus 为单例服务
builder.Services.AddSingleton<ApprovalEventBus>();


// 在 var app = builder.Build(); 之前
const string FrontendCorsPolicy = "FrontendDev";

builder.Services.AddCors(options =>
{
  options.AddPolicy(FrontendCorsPolicy, policy =>
  {
    policy.WithOrigins("http://localhost:5173")
            .AllowAnyHeader()
            .AllowAnyMethod();
  });
});


var app = builder.Build();

app.UseCors(FrontendCorsPolicy);

// 启动时自动创建 SQLite 数据库和表结构
using (var scope = app.Services.CreateScope())
{
  var db = scope.ServiceProvider.GetRequiredService<AgentGateDbContext>();
  db.Database.EnsureCreated();
}

app.MapGet("/health", () => Results.Ok(new { status = "ok", service = "AgentGate.Api" }));

app.MapPost("/api/sessions", async (AgentGateDbContext db) =>
{
  var session = new AgentSession { Title = "Day 1 Test Session" };
  db.Sessions.Add(session);
  await db.SaveChangesAsync();
  return Results.Created($"/api/sessions/{session.Id}", session);
});

app.MapGet("/api/sessions", async (AgentGateDbContext db) =>
    await db.Sessions.OrderByDescending(s => s.CreatedAtUtc).ToListAsync());

app.MapGet("/api/workspace/files", (WorkspaceSandboxService sandbox) =>
    Results.Ok(sandbox.ListFiles()));

app.MapPost("/api/workspace/write", async (WriteFileRequest req, WorkspaceSandboxService sandbox) =>
{
  await sandbox.WriteTextAsync(req.RelativePath, req.Content);
  return Results.Ok(new { saved = req.RelativePath });
});


//3 APIs in approval workflow
// 1. 查看审批列表（可选按状态筛选，例如 /api/approvals?status=Pending）
app.MapGet("/api/approvals", async (string? status, AgentGateDbContext db) =>
{
  var query = db.ApprovalRequests.AsQueryable();

  if (!string.IsNullOrWhiteSpace(status))
  {
    query = query.Where(a => a.Status == status);
  }

  var approvals = await query
      .OrderByDescending(a => a.CreatedAtUtc)
      .ToListAsync();

  return Results.Ok(approvals);
});

// 2. 为指定会话创建一条待审批申请（模拟 AI 请求写文件）
app.MapPost("/api/sessions/{sessionId:guid}/approvals", async (
  Guid sessionId,
    CreateApprovalRequest req,
    AgentGateDbContext db,
    ApprovalEventBus eventBus) =>
{
  // 先检查 session 是否存在
  var sessionExists = await db.Sessions.AnyAsync(s => s.Id == sessionId);
  if (!sessionExists)
  {
    return Results.NotFound(new { error = "Session not found" });
  }

  var approval = new ApprovalRequest
  {
    SessionId = sessionId,
    TargetRelativePath = req.TargetRelativePath,
    ProposedContent = req.ProposedContent,
    Reason = req.Reason,
    Status = "Pending"
  };

  db.ApprovalRequests.Add(approval);
  await db.SaveChangesAsync();

  eventBus.Publish(new ApprovalEvent(
      Type: "approval.created",
      SessionId: approval.SessionId,
      ApprovalId: approval.Id,
      Status: approval.Status,
      TargetRelativePath: approval.TargetRelativePath,
      TimestampUtc: DateTime.UtcNow
  ));


  return Results.Created($"/api/approvals/{approval.Id}", approval);
});

// 3. 提交人工审批决定（Approve / Reject）
app.MapPost("/api/approvals/{id:guid}/decision", async (
    Guid id,
    ApprovalDecisionRequest req,
    AgentGateDbContext db,
    ApprovalEventBus eventBus) =>
{
  var approval = await db.ApprovalRequests.FindAsync(id);
  if (approval is null)
  {
    return Results.NotFound(new { error = "Approval request not found" });
  }

  if (approval.Status != "Pending")
  {
    return Results.BadRequest(new { error = $"Already decided: {approval.Status}" });
  }

  var normalized = req.Decision.Trim();
  if (normalized.Equals("Approve", StringComparison.OrdinalIgnoreCase))
  {
    approval.Status = "Approved";
  }
  else if (normalized.Equals("Reject", StringComparison.OrdinalIgnoreCase))
  {
    approval.Status = "Rejected";
  }
  else
  {
    return Results.BadRequest(new { error = "Decision must be 'Approve' or 'Reject'" });
  }

  approval.DecidedAtUtc = DateTime.UtcNow;
  await db.SaveChangesAsync();

  eventBus.Publish(new ApprovalEvent(
      Type: "approval.decided",
      SessionId: approval.SessionId,
      ApprovalId: approval.Id,
      Status: approval.Status,
      TargetRelativePath: approval.TargetRelativePath,
      TimestampUtc: DateTime.UtcNow
  ));

  return Results.Ok(approval);
});


// SSE：订阅指定会话的实时审批事件
app.MapGet("/api/sessions/{sessionId:guid}/events", async (
    Guid sessionId,
    ApprovalEventBus eventBus,
    HttpContext context,
    CancellationToken cancellationToken) =>
{
  context.Response.Headers.ContentType = "text/event-stream";
  context.Response.Headers.CacheControl = "no-cache";
  context.Response.Headers.Connection = "keep-alive";

  var reader = eventBus.Subscribe(sessionId);

  // 先发一条连接成功注释行，让客户端立刻确认连上了
  await context.Response.WriteAsync(": connected\n\n", cancellationToken);
  await context.Response.Body.FlushAsync(cancellationToken);

  try
  {
    await foreach (var evt in reader.ReadAllAsync(cancellationToken))
    {
      var json = JsonSerializer.Serialize(evt);
      await context.Response.WriteAsync($"event: {evt.Type}\n", cancellationToken);
      await context.Response.WriteAsync($"data: {json}\n\n", cancellationToken);
      await context.Response.Body.FlushAsync(cancellationToken);
    }
  }
  catch (OperationCanceledException)
  {
    // 客户端主动断开连接时会进这里，属于正常退出
  }
  finally
  {
    eventBus.Unsubscribe(sessionId, reader);
  }
});



app.Run();

public record WriteFileRequest(string RelativePath, string Content);

record CreateApprovalRequest(
    string TargetRelativePath,
    string ProposedContent,
    string Reason
);

record ApprovalDecisionRequest(
    string Decision // "Approve" 或 "Reject"
);

public partial class Program { }
