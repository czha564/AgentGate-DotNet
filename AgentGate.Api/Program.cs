using AgentGate.Api.Data;
using AgentGate.Api.Models;
using AgentGate.Api.Services;
using Microsoft.EntityFrameworkCore;

var builder = WebApplication.CreateBuilder(args);

var dbPath = Path.Combine(builder.Environment.ContentRootPath, "agentgate.db");
builder.Services.AddDbContext<AgentGateDbContext>(options =>
    options.UseSqlite($"Data Source={dbPath}"));

builder.Services.AddSingleton<WorkspaceSandboxService>();

var app = builder.Build();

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

app.Run();

public record WriteFileRequest(string RelativePath, string Content);
