using System.Net;
using System.Net.Http.Json;
using AgentGate.Api.Models;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Data.Sqlite;

namespace AgentGate.Tests;

public class ApprovalApiIntegrationTests : IClassFixture<IsolatedApiFactory>
{
  private readonly HttpClient _client;

  public ApprovalApiIntegrationTests(IsolatedApiFactory factory)
  {
    _client = factory.CreateClient();
  }

  private async Task<AgentSession> CreateSessionAsync()
  {
    var response = await _client.PostAsync("/api/sessions", content: null);
    Assert.Equal(HttpStatusCode.Created, response.StatusCode);

    var session = await response.Content.ReadFromJsonAsync<AgentSession>();
    Assert.NotNull(session);
    return session!;
  }

  private async Task<ApprovalRequest> CreateApprovalAsync(Guid sessionId, string path = "docs/test.md")
  {
    var payload = new
    {
      targetRelativePath = path,
      proposedContent = "# Integration Test",
      reason = "Automated API test"
    };

    var response = await _client.PostAsJsonAsync($"/api/sessions/{sessionId}/approvals", payload);
    Assert.Equal(HttpStatusCode.Created, response.StatusCode);

    var approval = await response.Content.ReadFromJsonAsync<ApprovalRequest>();
    Assert.NotNull(approval);
    return approval!;
  }

  // 1. 健康检查
  [Fact]
  public async Task Health_ReturnsOk()
  {
    var response = await _client.GetAsync("/health");
    Assert.Equal(HttpStatusCode.OK, response.StatusCode);
  }

  // 2. 完整闭环：创建会话 -> 提交审批 -> 列表可查到
  [Fact]
  public async Task CreateApproval_WithValidSession_ReturnsCreatedAndAppearsInList()
  {
    var session = await CreateSessionAsync();
    var approval = await CreateApprovalAsync(session.Id, "docs/happy-path.md");

    Assert.Equal("Pending", approval.Status);
    Assert.Equal(session.Id, approval.SessionId);

    var list = await _client.GetFromJsonAsync<List<ApprovalRequest>>("/api/approvals?status=Pending");
    Assert.NotNull(list);
    Assert.Contains(list!, a => a.Id == approval.Id);
  }

  // 3. 异常场景：给不存在的 sessionId 提审批 -> 404
  [Fact]
  public async Task CreateApproval_WithNonExistentSession_ReturnsNotFound()
  {
    var payload = new
    {
      targetRelativePath = "docs/ghost.md",
      proposedContent = "ghost",
      reason = "should fail"
    };

    var response = await _client.PostAsJsonAsync($"/api/sessions/{Guid.NewGuid()}/approvals", payload);
    Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
  }

  // 4. 大小写不敏感 + 去空格： "  approve  " / "reject" 都能正常流转
  [Theory]
  [InlineData("  approve  ", "Approved")]
  [InlineData("REJECT", "Rejected")]
  public async Task Decision_NormalizesCaseAndWhitespace(string rawDecision, string expectedStatus)
  {
    var session = await CreateSessionAsync();
    var approval = await CreateApprovalAsync(session.Id);

    var response = await _client.PostAsJsonAsync(
        $"/api/approvals/{approval.Id}/decision",
        new { decision = rawDecision });

    Assert.Equal(HttpStatusCode.OK, response.StatusCode);

    var updated = await response.Content.ReadFromJsonAsync<ApprovalRequest>();
    Assert.NotNull(updated);
    Assert.Equal(expectedStatus, updated!.Status);
    Assert.NotNull(updated.DecidedAtUtc);
  }

  // 5. 防重复审批：已决定的记录再次提交 -> 400
  [Fact]
  public async Task Decision_WhenAlreadyDecided_ReturnsBadRequest()
  {
    var session = await CreateSessionAsync();
    var approval = await CreateApprovalAsync(session.Id);

    var first = await _client.PostAsJsonAsync(
        $"/api/approvals/{approval.Id}/decision",
        new { decision = "Approve" });
    Assert.Equal(HttpStatusCode.OK, first.StatusCode);

    var second = await _client.PostAsJsonAsync(
        $"/api/approvals/{approval.Id}/decision",
        new { decision = "Reject" });
    Assert.Equal(HttpStatusCode.Conflict, second.StatusCode);

  }

  // 6. 非法 decision 值 -> 400
  [Theory]
  [InlineData("Maybe")]
  [InlineData("")]
  public async Task Decision_WithInvalidValue_ReturnsBadRequest(string invalidDecision)
  {
    var session = await CreateSessionAsync();
    var approval = await CreateApprovalAsync(session.Id);

    var response = await _client.PostAsJsonAsync(
        $"/api/approvals/{approval.Id}/decision",
        new { decision = invalidDecision });

    Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
  }

  // 7. 不存在的审批 ID -> 404
  [Fact]
  public async Task Decision_WithNonExistentApprovalId_ReturnsNotFound()
  {
    var response = await _client.PostAsJsonAsync(
        $"/api/approvals/{Guid.NewGuid()}/decision",
        new { decision = "Approve" });

    Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
  }
}

/// <summary>
/// 每个测试类使用独立的临时 ContentRoot，避免污染本地开发的 agentgate.db 和 workspaces 目录
/// </summary>
public class IsolatedApiFactory : WebApplicationFactory<Program>
{
  private readonly string _tempContentRoot;

  public IsolatedApiFactory()
  {
    _tempContentRoot = Path.Combine(Path.GetTempPath(), $"agentgate-api-tests-{Guid.NewGuid():N}");
    Directory.CreateDirectory(_tempContentRoot);
  }

  protected override void ConfigureWebHost(IWebHostBuilder builder)
  {
    builder.UseContentRoot(_tempContentRoot);
    builder.UseSetting("AllowedBaseRoot", Path.Combine(_tempContentRoot, "workspaces"));
  }

  protected override void Dispose(bool disposing)
  {
    base.Dispose(disposing);
    if (disposing)
    {
      // 释放 SQLite 文件锁，确保 Windows 下能顺利删除临时目录
      SqliteConnection.ClearAllPools();
      if (Directory.Exists(_tempContentRoot))
      {
        Directory.Delete(_tempContentRoot, recursive: true);
      }
    }
  }
}
