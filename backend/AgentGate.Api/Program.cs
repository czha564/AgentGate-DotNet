using AgentGate.Api.Data;
using AgentGate.Api.Models;
using AgentGate.Api.Services;
using Microsoft.EntityFrameworkCore;
using System.Text.Json;

var builder = WebApplication.CreateBuilder(args);

var defaultDbPath = Path.Combine(builder.Environment.ContentRootPath, "agentgate.db");
var connectionString = builder.Configuration.GetConnectionString("DefaultConnection")
    ?? $"Data Source={defaultDbPath}";

builder.Services.AddDbContext<AgentGateDbContext>(options =>
    options.UseSqlite(connectionString));


builder.Services.AddSingleton<WorkspaceSandboxService>();

// 注册 ApprovalEventBus 为单例服务
builder.Services.AddSingleton<ApprovalEventBus>();

// 注册 Gemini LLM 客户端
builder.Services.AddHttpClient<IAgentLlmClient, GeminiLlmClient>();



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

app.MapPost("/api/sessions", async (CreateSessionRequest? req, AgentGateDbContext db) =>
{
  var title = string.IsNullOrWhiteSpace(req?.Title)
      ? $"Session {DateTime.UtcNow:MM-dd HH:mm}"
      : req.Title.Trim();

  var session = new AgentSession
  {
    Title = title
  };

  db.Sessions.Add(session);
  await db.SaveChangesAsync();

  return Results.Created($"/api/sessions/{session.Id}", session);
});

app.MapGet("/api/sessions", async (AgentGateDbContext db) =>
    await db.Sessions.OrderByDescending(s => s.CreatedAtUtc).ToListAsync());

app.MapGet("/api/workspace/files", (WorkspaceSandboxService sandbox) =>
    Results.Ok(sandbox.ListFiles()));

app.MapDelete("/api/workspace/files", (string relativePath, WorkspaceSandboxService sandbox) =>
{
  try
  {
    sandbox.DeleteFile(relativePath);
    return Results.Ok(new { deleted = relativePath });
  }
  catch (UnauthorizedAccessException ex)
  {
    return Results.Json(new { error = ex.Message }, statusCode: StatusCodes.Status403Forbidden);
  }
  catch (FileNotFoundException ex)
  {
    return Results.NotFound(new { error = ex.Message });
  }
  catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
  {
    return Results.BadRequest(new { error = ex.Message });
  }
});

app.MapPost("/api/workspace/write", async (WriteFileRequest req, WorkspaceSandboxService sandbox) =>
{
  try
  {
    await sandbox.WriteTextAsync(req.RelativePath, req.Content);
    return Results.Ok(new { saved = req.RelativePath });
  }
  catch (UnauthorizedAccessException ex)
  {
    return Results.Json(new { error = ex.Message }, statusCode: StatusCodes.Status403Forbidden);
  }
  catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
  {
    return Results.BadRequest(new { error = ex.Message });
  }
});

app.MapGet("/api/workspace/browse", (string? subPath, WorkspaceSandboxService sandbox) =>
{
  try
  {
    var result = sandbox.Browse(subPath);
    return Results.Ok(result);
  }
  catch (UnauthorizedAccessException ex)
  {
    return Results.Json(new { error = ex.Message }, statusCode: StatusCodes.Status403Forbidden);
  }
  catch (DirectoryNotFoundException ex)
  {
    return Results.NotFound(new { error = ex.Message });
  }
});

app.MapGet("/api/workspace/download", async (string relativePath, WorkspaceSandboxService sandbox) =>
{
  try
  {
    var content = await sandbox.ReadTextAsync(relativePath);
    var fileName = Path.GetFileName(relativePath.Replace('\\', '/'));
    var ext = Path.GetExtension(fileName).ToLowerInvariant();
    var contentType = ext switch
    {
      ".md" => "text/markdown; charset=utf-8",
      ".csv" => "text/csv; charset=utf-8",
      ".txt" => "text/plain; charset=utf-8",
      _ => "application/octet-stream"
    };

    var bytes = System.Text.Encoding.UTF8.GetBytes(content);
    return Results.File(bytes, contentType, fileDownloadName: fileName);
  }
  catch (UnauthorizedAccessException ex)
  {
    return Results.Json(new { error = ex.Message }, statusCode: StatusCodes.Status403Forbidden);
  }
  catch (FileNotFoundException ex)
  {
    return Results.NotFound(new { error = ex.Message });
  }
  catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
  {
    return Results.BadRequest(new { error = ex.Message });
  }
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
      TimestampUtc: DateTime.UtcNow,
      Actor: approval.RequestedBy
  ));


  return Results.Created($"/api/approvals/{approval.Id}", approval);
});

// 3. 提交人工审批决定（Approve / Reject，支持自审与审批前微调）
app.MapPost("/api/approvals/{id:guid}/decision", async (
    Guid id,
    ApprovalDecisionRequest req,
    AgentGateDbContext db,
    WorkspaceSandboxService sandbox,
    ApprovalEventBus eventBus) =>
{
  var normalized = req.Decision.Trim();
  string newStatus;
  if (normalized.Equals("Approve", StringComparison.OrdinalIgnoreCase))
  {
    newStatus = "Approved";
  }
  else if (normalized.Equals("Reject", StringComparison.OrdinalIgnoreCase))
  {
    newStatus = "Rejected";
  }
  else
  {
    return Results.BadRequest(new { error = "Decision must be 'Approve' or 'Reject'" });
  }

  var existing = await db.ApprovalRequests.AsNoTracking().FirstOrDefaultAsync(a => a.Id == id);
  if (existing is null)
  {
    return Results.NotFound(new { error = "Approval request not found" });
  }
  if (existing.Status != "Pending")
  {
    return Results.Conflict(new { error = $"Already decided: {existing.Status}" });
  }

  var decidedAt = DateTime.UtcNow;
  var reviewedBy = string.IsNullOrWhiteSpace(req.ReviewedBy) ? "Reviewer" : req.ReviewedBy.Trim();
  var note = string.IsNullOrWhiteSpace(req.DecisionNote) ? null : req.DecisionNote.Trim();
  var finalContent = req.EditedContent ?? existing.ProposedContent;
  var contentEdited = req.EditedContent is not null && req.EditedContent != existing.ProposedContent;
  var modifiedBy = contentEdited
      ? (string.IsNullOrWhiteSpace(req.ModifiedBy) ? reviewedBy : req.ModifiedBy.Trim())
      : existing.ModifiedBy;
  DateTime? lastEditedAt = contentEdited ? decidedAt : existing.LastEditedAtUtc;

  // 原子条件更新：只有当 Id 匹配且 Status 仍为 Pending 时才会更新成功
  var affectedRows = await db.ApprovalRequests
      .Where(a => a.Id == id && a.Status == "Pending")
      .ExecuteUpdateAsync(setters => setters
          .SetProperty(a => a.Status, newStatus)
          .SetProperty(a => a.DecidedAtUtc, decidedAt)
          .SetProperty(a => a.ReviewedBy, reviewedBy)
          .SetProperty(a => a.DecisionNote, note)
          .SetProperty(a => a.ProposedContent, finalContent)
          .SetProperty(a => a.ModifiedBy, modifiedBy)
          .SetProperty(a => a.LastEditedAtUtc, lastEditedAt));

  if (affectedRows == 0)
  {
    var latest = await db.ApprovalRequests.AsNoTracking().FirstAsync(a => a.Id == id);
    return Results.Conflict(new { error = $"Already decided: {latest.Status}" });
  }

  var updated = await db.ApprovalRequests.AsNoTracking().FirstAsync(a => a.Id == id);

  if (updated.Status == "Approved")
  {
    try
    {
      // 规则 6：TargetRelativePath 已存在则直接覆盖；不存在则自动导出新文件
      await sandbox.WriteTextAsync(updated.TargetRelativePath, updated.ProposedContent);
    }
    catch (UnauthorizedAccessException ex)
    {
      return Results.Json(new { error = ex.Message }, statusCode: StatusCodes.Status403Forbidden);
    }
    catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
    {
      return Results.BadRequest(new { error = ex.Message });
    }
  }

  eventBus.Publish(new ApprovalEvent(
      Type: "approval.decided",
      SessionId: updated.SessionId,
      ApprovalId: updated.Id,
      Status: updated.Status,
      TargetRelativePath: updated.TargetRelativePath,
      TimestampUtc: decidedAt,
      Actor: updated.ReviewedBy
  ));

  return Results.Ok(updated);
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


// Agent 读取工作区一个或多个文档，调用 Gemini 生成总结或改写草稿并写入 Pending 审批
app.MapPost("/api/sessions/{sessionId:guid}/agent/propose-edit", async (
    Guid sessionId,
    AgentProposeEditRequest req,
    AgentGateDbContext db,
    WorkspaceSandboxService sandbox,
    IAgentLlmClient llm,
    ApprovalEventBus eventBus,
    CancellationToken ct) =>
{
  var sessionExists = await db.Sessions.AnyAsync(s => s.Id == sessionId, ct);
  if (!sessionExists)
  {
    return Results.NotFound(new { error = "Session not found" });
  }

  if (string.IsNullOrWhiteSpace(req.TargetRelativePath))
  {
    return Results.BadRequest(new { error = "TargetRelativePath is required." });
  }

  var mode = string.Equals(req.Mode?.Trim(), "summarize", StringComparison.OrdinalIgnoreCase)
      ? "summarize"
      : "rewrite";

  // 没传 SourcePaths 时，默认读 TargetRelativePath（兼容旧的单文件调用）
  var sourcePaths = (req.SourcePaths is { Count: > 0 }
          ? req.SourcePaths
          : new List<string> { req.TargetRelativePath })
      .Where(p => !string.IsNullOrWhiteSpace(p))
      .Select(p => p.Trim())
      .Distinct(StringComparer.OrdinalIgnoreCase)
      .ToList();

  var contentBlocks = new List<string>();
  try
  {
    foreach (var path in sourcePaths)
    {
      var text = await sandbox.ReadTextAsync(path);
      contentBlocks.Add($"=== SOURCE FILE: {path} ===\n{text}");
    }
  }
  catch (UnauthorizedAccessException ex)
  {
    return Results.Json(new { error = ex.Message }, statusCode: StatusCodes.Status403Forbidden);
  }
  catch (FileNotFoundException ex)
  {
    return Results.NotFound(new { error = ex.Message });
  }
  catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
  {
    return Results.BadRequest(new { error = ex.Message });
  }

  var combinedContent = string.Join("\n\n", contentBlocks);
  var modePrompt = mode == "summarize"
      ? $"[MODE: SUMMARIZE] Combine and summarize the {sourcePaths.Count} source file(s) into a clear Markdown report for output file '{req.TargetRelativePath}'.\nInstruction: {req.Instruction}"
      : $"[MODE: REWRITE] Rewrite or merge the {sourcePaths.Count} source file(s) into the target file '{req.TargetRelativePath}'.\nInstruction: {req.Instruction}";

  var proposedContent = await llm.ProposeDocumentEditAsync(
      req.TargetRelativePath,
      combinedContent,
      modePrompt,
      ct);

  var requestedBy = string.IsNullOrWhiteSpace(req.RequestedBy) ? "Operator" : req.RequestedBy.Trim();

  var approval = new ApprovalRequest
  {
    SessionId = sessionId,
    TargetRelativePath = req.TargetRelativePath.Trim(),
    ProposedContent = proposedContent,
    Reason = req.Instruction,
    Status = "Pending",
    Mode = mode,
    SourcePathsJson = JsonSerializer.Serialize(sourcePaths),
    RequestedBy = requestedBy
  };

  db.ApprovalRequests.Add(approval);
  await db.SaveChangesAsync(ct);

  eventBus.Publish(new ApprovalEvent(
      Type: "approval.created",
      SessionId: approval.SessionId,
      ApprovalId: approval.Id,
      Status: approval.Status,
      TargetRelativePath: approval.TargetRelativePath,
      TimestampUtc: DateTime.UtcNow,
      Actor: approval.RequestedBy
  ));

  return Results.Created($"/api/approvals/{approval.Id}", approval);
});

app.MapPost("/api/approvals/{id:guid}/export", async (
    Guid id,
    ExportApprovalRequest req,
    AgentGateDbContext db,
    WorkspaceSandboxService sandbox) =>
{
  if (string.IsNullOrWhiteSpace(req.TargetRelativePath))
  {
    return Results.BadRequest(new { error = "TargetRelativePath is required." });
  }

  var approval = await db.ApprovalRequests.FindAsync(id);
  if (approval is null)
  {
    return Results.NotFound(new { error = "Approval request not found" });
  }

  if (approval.Status != "Approved")
  {
    return Results.BadRequest(new { error = "Only approved items can be exported." });
  }

  var cleanPath = req.TargetRelativePath.Trim();
  try
  {
    await sandbox.WriteTextAsync(cleanPath, approval.ProposedContent);
  }
  catch (UnauthorizedAccessException ex)
  {
    return Results.Json(new { error = ex.Message }, statusCode: StatusCodes.Status403Forbidden);
  }
  catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
  {
    return Results.BadRequest(new { error = ex.Message });
  }

  approval.TargetRelativePath = cleanPath;
  await db.SaveChangesAsync();

  return Results.Ok(approval);
});




app.Run();

public record WriteFileRequest(string RelativePath, string Content);

record CreateApprovalRequest(
    string TargetRelativePath,
    string ProposedContent,
    string Reason
);



record ApprovalDecisionRequest(
    string Decision, // "Approve" 或 "Reject"
    string? ReviewedBy = null,
    string? DecisionNote = null,
    string? EditedContent = null,
    string? ModifiedBy = null
);

record AgentProposeEditRequest(
    string TargetRelativePath,
    string Instruction,
    List<string>? SourcePaths = null,
    string? Mode = null, // "summarize" | "rewrite"
    string? RequestedBy = null
);

record CreateSessionRequest(string? Title);

record ExportApprovalRequest(string TargetRelativePath);


public partial class Program { }
