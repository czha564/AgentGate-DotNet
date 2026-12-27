using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;

namespace AgentGate.Tests;

public class HighRiskApiTests : IClassFixture<WebApplicationFactory<Program>>
{
  private readonly WebApplicationFactory<Program> _factory;

  public HighRiskApiTests(WebApplicationFactory<Program> factory)
  {
    _factory = factory;
  }

  // 辅助方法：创建 Session 并返回 Id
  private async Task<Guid> CreateSessionAsync(HttpClient client)
  {
    var resp = await client.PostAsync("/api/sessions", null);
    resp.EnsureSuccessStatusCode();
    using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
    return doc.RootElement.GetProperty("id").GetGuid();
  }

  // 辅助方法：为指定 Session 创建一条 Pending 审批并返回 Id
  private async Task<Guid> CreateApprovalAsync(HttpClient client, Guid sessionId, string path = "notes/test.md")
  {
    var resp = await client.PostAsJsonAsync($"/api/sessions/{sessionId}/approvals", new
    {
      targetRelativePath = path,
      proposedContent = "hello",
      reason = "high-risk api test"
    });
    resp.EnsureSuccessStatusCode();
    using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
    return doc.RootElement.GetProperty("id").GetGuid();
  }

  // ---------------------------------------------------------
  // 1. 安全测试：/api/workspace/write 必须返回语义正确的 403 / 400
  //    如果未捕获异常直接抛 500，这里会立刻变红抓出问题
  // ---------------------------------------------------------
  [Theory]
  [InlineData("../outside.md", HttpStatusCode.Forbidden)]
  [InlineData(@"..\outside.md", HttpStatusCode.Forbidden)]
  [InlineData(@"\Windows\System32\drivers\etc\hosts", HttpStatusCode.Forbidden)]
  [InlineData("malware.exe", HttpStatusCode.BadRequest)]
  [InlineData("", HttpStatusCode.BadRequest)]
  public async Task WorkspaceWrite_WithUnsafePathOrExtension_ReturnsExpectedClientError(
      string relativePath,
      HttpStatusCode expectedStatus)
  {
    var client = _factory.CreateClient();

    var resp = await client.PostAsJsonAsync("/api/workspace/write", new
    {
      relativePath,
      content = "should never be written"
    });

    Assert.Equal(expectedStatus, resp.StatusCode);
  }

  // ---------------------------------------------------------
  // 2. SSE 实时流测试：验证 : connected -> approval.created -> approval.decided
  // ---------------------------------------------------------
  [Fact]
  public async Task SessionEvents_SseStream_ReceivesConnectedCreatedAndDecided()
  {
    var client = _factory.CreateClient();
    var sessionId = await CreateSessionAsync(client);

    using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
    using var req = new HttpRequestMessage(HttpMethod.Get, $"/api/sessions/{sessionId}/events");
    using var resp = await client.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token);

    Assert.Equal(HttpStatusCode.OK, resp.StatusCode);
    Assert.Equal("text/event-stream", resp.Content.Headers.ContentType?.MediaType);

    await using var stream = await resp.Content.ReadAsStreamAsync(cts.Token);
    using var reader = new StreamReader(stream);

    // 1) 首行必须是连接确认注释
    var firstLine = await reader.ReadLineAsync(cts.Token);
    Assert.Equal(": connected", firstLine);

    // 2) 触发 approval.created 并读取
    var approvalId = await CreateApprovalAsync(client, sessionId, "sse/check.md");
    var sawCreated = await WaitForSseEventAsync(reader, "approval.created", approvalId, cts.Token);
    Assert.True(sawCreated, "Did not receive 'approval.created' event with matching ApprovalId.");

    // 3) 触发 approval.decided 并读取
    var decideResp = await client.PostAsJsonAsync($"/api/approvals/{approvalId}/decision", new
    {
      decision = "Approve"
    });
    decideResp.EnsureSuccessStatusCode();

    var sawDecided = await WaitForSseEventAsync(reader, "approval.decided", approvalId, cts.Token);
    Assert.True(sawDecided, "Did not receive 'approval.decided' event with matching ApprovalId.");
  }

  private static async Task<bool> WaitForSseEventAsync(
      StreamReader reader,
      string expectedEvent,
      Guid expectedApprovalId,
      CancellationToken ct)
  {
    var sawEvent = false;
    var sawApprovalId = false;

    while (!ct.IsCancellationRequested)
    {
      var line = await reader.ReadLineAsync(ct);
      if (line is null) break;

      if (line == $"event: {expectedEvent}")
      {
        sawEvent = true;
        continue;
      }

      if (sawEvent && line.StartsWith("data: "))
      {
        sawApprovalId = line.Contains(expectedApprovalId.ToString(), StringComparison.OrdinalIgnoreCase);
        return sawApprovalId;
      }
    }

    return sawEvent && sawApprovalId;
  }

  // ---------------------------------------------------------
  // 3. 并发竞态测试：连续 10 轮对同一条 Pending 审批同时发 2 次 decision
  //    预期每一轮都只能有 1 次成功 (200)，另 1 次被拒绝 (400 / 409)
  // ---------------------------------------------------------
  [Fact]
  public async Task DecideApproval_ConcurrentRequests_OnlyOneShouldSucceed()
  {
    var client = _factory.CreateClient();
    var sessionId = await CreateSessionAsync(client);

    for (var round = 1; round <= 10; round++)
    {
      var approvalId = await CreateApprovalAsync(client, sessionId, $"race/check-{round}.md");

      var task1 = client.PostAsJsonAsync($"/api/approvals/{approvalId}/decision", new { decision = "Approve" });
      var task2 = client.PostAsJsonAsync($"/api/approvals/{approvalId}/decision", new { decision = "Reject" });

      var responses = await Task.WhenAll(task1, task2);
      var statuses = responses.Select(r => (int)r.StatusCode).ToArray();

      var successCount = responses.Count(r => r.StatusCode == HttpStatusCode.OK);
      var rejectedCount = responses.Count(r =>
          r.StatusCode is HttpStatusCode.BadRequest or HttpStatusCode.Conflict);

      Assert.True(
          successCount == 1 && rejectedCount == 1,
          $"Round {round} race condition detected! Status codes: [{string.Join(", ", statuses)}]");
    }
  }
}
