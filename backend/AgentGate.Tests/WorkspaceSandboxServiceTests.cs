using AgentGate.Api.Services;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.FileProviders;

namespace AgentGate.Tests;

public class WorkspaceSandboxServiceTests : IDisposable
{
  private readonly string _tempRoot;
  private readonly WorkspaceSandboxService _service;

  public WorkspaceSandboxServiceTests()
  {
    // 每个测试使用独立的临时目录，避免污染项目仓库或测试间互相干扰
    _tempRoot = Path.Combine(Path.GetTempPath(), $"agentgate-tests-{Guid.NewGuid():N}");
    Directory.CreateDirectory(_tempRoot);
    var env = new FakeWebHostEnvironment(_tempRoot);
    _service = new WorkspaceSandboxService(env);
  }

  public void Dispose()
  {
    if (Directory.Exists(_tempRoot))
    {
      Directory.Delete(_tempRoot, recursive: true);
    }
  }

  // 1. 等价类划分 & 大小写不敏感：合法相对路径与允许的扩展名应放行
  [Theory]
  [InlineData("notes.md")]
  [InlineData("docs/meeting-notes.txt")]
  [InlineData("data/report.csv")]
  [InlineData("docs/UPPERCASE.MD")]
  [InlineData("docs/Mixed.Txt")]
  public void ResolveSafePath_WithValidRelativePathAndAllowedExtension_ReturnsPathInsideWorkspace(string relativePath)
  {
    var result = _service.ResolveSafePath(relativePath);
    var workspaceRoot = Path.GetFullPath(Path.Combine(_tempRoot, "workspaces"))
        .TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;

    Assert.StartsWith(workspaceRoot, result, StringComparison.OrdinalIgnoreCase);
  }

  // 2. 异常输入：空路径或纯空白字符
  [Theory]
  [InlineData("")]
  [InlineData("   ")]
  public void ResolveSafePath_WithEmptyOrWhitespacePath_ThrowsArgumentException(string relativePath)
  {
    Assert.Throws<ArgumentException>(() => _service.ResolveSafePath(relativePath));
  }

  // 3. 安全边界：路径穿越（Path Traversal）必须被拦截
  [Theory]
  [InlineData("../outside.txt")]
  [InlineData("docs/../../outside.txt")]
  [InlineData("..\\outside.md")]
  public void ResolveSafePath_WithPathTraversal_ThrowsUnauthorizedAccessException(string relativePath)
  {
    Assert.Throws<UnauthorizedAccessException>(() => _service.ResolveSafePath(relativePath));
  }

  // 4. 安全边界：绝对路径必须被拦截
  [Theory]
  [InlineData("/etc/passwd")]
  [InlineData("\\Windows\\System32\\drivers\\etc\\hosts")]
  public void ResolveSafePath_WithRootedPath_ThrowsUnauthorizedAccessException(string relativePath)
  {
    Assert.Throws<UnauthorizedAccessException>(() => _service.ResolveSafePath(relativePath));
  }

  // 5. 白名单校验：非 .md / .txt / .csv 扩展名或无扩展名应拒绝
  [Theory]
  [InlineData("script.exe")]
  [InlineData("config.json")]
  [InlineData("malware.ps1")]
  [InlineData("README")]
  public void ResolveSafePath_WithDisallowedExtension_ThrowsInvalidOperationException(string relativePath)
  {
    Assert.Throws<InvalidOperationException>(() => _service.ResolveSafePath(relativePath));
  }

  // 6. 写入与读取闭环：自动创建子目录并准确读回内容
  [Fact]
  public async Task WriteAndReadTextAsync_CreatesSubdirectoryAndPersistsContent()
  {
    const string path = "nested/folder/summary.md";
    const string content = "# Meeting Summary\nApproved by user.";

    await _service.WriteTextAsync(path, content);
    var actual = await _service.ReadTextAsync(path);

    Assert.Equal(content, actual);
  }

  // 7. 覆盖写入：同路径再次写入应更新内容而不是追加
  [Fact]
  public async Task WriteTextAsync_WhenFileExists_OverwritesContent()
  {
    const string path = "docs/overwrite.txt";

    await _service.WriteTextAsync(path, "first version");
    await _service.WriteTextAsync(path, "second version");
    var actual = await _service.ReadTextAsync(path);

    Assert.Equal("second version", actual);
  }

  // 8. 异常场景：读取不存在的合法路径文件应抛出 FileNotFoundException
  [Fact]
  public async Task ReadTextAsync_WhenFileDoesNotExist_ThrowsFileNotFoundException()
  {
    await Assert.ThrowsAsync<FileNotFoundException>(() => _service.ReadTextAsync("missing/file.txt"));
  }

  // 9. 列表过滤与排序：统一返回正斜杠、按字典序排列、过滤掉非白名单文件
  [Fact]
  public async Task ListFiles_ReturnsSortedNormalizedAllowedFilesOnly()
  {
    await _service.WriteTextAsync("z-last.txt", "z");
    await _service.WriteTextAsync("a-sub/first.md", "a");
    await _service.WriteTextAsync("m-mid.csv", "m");

    // 手动在工作区放一个非法扩展名文件，验证 ListFiles 会把它过滤掉
    var workspaceDir = Path.Combine(_tempRoot, "workspaces");
    await File.WriteAllTextAsync(Path.Combine(workspaceDir, "ignored.json"), "{}");

    var files = _service.ListFiles();

    Assert.Equal(new[] { "a-sub/first.md", "m-mid.csv", "z-last.txt" }, files);
  }

  private sealed class FakeWebHostEnvironment(string contentRootPath) : IWebHostEnvironment
  {
    public string ApplicationName { get; set; } = "AgentGate.Tests";
    public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
    public string WebRootPath { get; set; } = contentRootPath;
    public string EnvironmentName { get; set; } = "Testing";
    public string ContentRootPath { get; set; } = contentRootPath;
    public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
  }
}
