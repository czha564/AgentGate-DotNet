namespace AgentGate.Api.Services;

public class WorkspaceSandboxService
{
  private static readonly HashSet<string> AllowedExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".md", ".txt", ".csv"
    };

  private readonly string _rootPath;

  public WorkspaceSandboxService(IWebHostEnvironment env)
  {
    _rootPath = Path.GetFullPath(Path.Combine(env.ContentRootPath, "workspaces"));
    Directory.CreateDirectory(_rootPath);
  }

  public string ResolveSafePath(string relativePath)
  {
    if (string.IsNullOrWhiteSpace(relativePath))
      throw new ArgumentException("文件路径不能为空。", nameof(relativePath));

    // 统一将 Windows 反斜杠转为 /，保证 Linux/Windows 下路径安全校验一致
    var normalizedPath = relativePath.Replace('\\', '/');

    if (Path.IsPathRooted(normalizedPath))
      throw new UnauthorizedAccessException("不允许使用绝对路径。");

    var fullPath = Path.GetFullPath(Path.Combine(_rootPath, normalizedPath));
    var rootWithSep = _rootPath.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;

    if (!fullPath.StartsWith(rootWithSep, StringComparison.OrdinalIgnoreCase))
      throw new UnauthorizedAccessException("禁止访问工作区以外的路径。");

    var ext = Path.GetExtension(fullPath);
    if (!AllowedExtensions.Contains(ext))
      throw new InvalidOperationException($"不支持的文件类型: {ext}（仅允许 .md, .txt, .csv）");

    return fullPath;
  }

  public async Task WriteTextAsync(string relativePath, string content, CancellationToken ct = default)
  {
    var safePath = ResolveSafePath(relativePath);
    var dir = Path.GetDirectoryName(safePath);
    if (!string.IsNullOrEmpty(dir))
      Directory.CreateDirectory(dir);

    await File.WriteAllTextAsync(safePath, content, ct);
  }

  public async Task<string> ReadTextAsync(string relativePath, CancellationToken ct = default)
  {
    var safePath = ResolveSafePath(relativePath);
    if (!File.Exists(safePath))
      throw new FileNotFoundException("工作区中找不到指定文件。", relativePath);

    return await File.ReadAllTextAsync(safePath, ct);
  }

  public void DeleteFile(string relativePath)
  {
    var safePath = ResolveSafePath(relativePath);
    if (!File.Exists(safePath))
      throw new FileNotFoundException("工作区中找不到指定文件。", relativePath);

    File.Delete(safePath);
  }

  public IReadOnlyList<string> ListFiles()
  {
    return Directory.EnumerateFiles(_rootPath, "*", SearchOption.AllDirectories)
        .Where(f => AllowedExtensions.Contains(Path.GetExtension(f)))
        .Select(f => Path.GetRelativePath(_rootPath, f).Replace('\\', '/'))
        .OrderBy(f => f)
        .ToList();
  }
}
