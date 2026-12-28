using System.Text;
using System.Text.Json;

namespace AgentGate.Api.Services;

public interface IAgentLlmClient
{
  Task<string> ProposeDocumentEditAsync(
      string relativePath,
      string currentContent,
      string instruction,
      CancellationToken ct = default);
}

public sealed class GeminiLlmClient : IAgentLlmClient
{
  private readonly HttpClient _http;
  private readonly IConfiguration _config;

  public GeminiLlmClient(HttpClient http, IConfiguration config)
  {
    _http = http;
    _config = config;
  }

  public async Task<string> ProposeDocumentEditAsync(
      string relativePath,
      string currentContent,
      string instruction,
      CancellationToken ct = default)
  {
    var apiKey = _config["Gemini:ApiKey"];
    if (string.IsNullOrWhiteSpace(apiKey))
    {
      throw new InvalidOperationException("Gemini:ApiKey is not configured. Set it via dotnet user-secrets or environment variables.");
    }

    var model = _config["Gemini:Model"] ?? "gemini-3.5-flash-lite";
    var url = $"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent";

    var prompt = $"""
            You are an assistant editing a workspace file.
            File path: {relativePath}
            Instruction: {instruction}

            Current content:
            ```
            {currentContent}
            ```

            Return ONLY the updated full file content, with no markdown code fences and no extra commentary.
            """;

    var payload = new
    {
      contents = new[]
        {
                new
                {
                    parts = new[]
                    {
                        new { text = prompt }
                    }
                }
            }
    };

    using var req = new HttpRequestMessage(HttpMethod.Post, url);
    req.Headers.Add("X-goog-api-key", apiKey);
    req.Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");

    using var resp = await _http.SendAsync(req, ct);
    var body = await resp.Content.ReadAsStringAsync(ct);

    if (!resp.IsSuccessStatusCode)
    {
      throw new HttpRequestException($"Gemini API failed ({(int)resp.StatusCode}): {body}");
    }

    using var doc = JsonDocument.Parse(body);
    var text = doc.RootElement
        .GetProperty("candidates")[0]
        .GetProperty("content")
        .GetProperty("parts")[0]
        .GetProperty("text")
        .GetString();

    return text ?? string.Empty;
  }
}
