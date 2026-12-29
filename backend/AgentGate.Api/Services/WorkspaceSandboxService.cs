namespace AgentGate.Api.Services;

public record WorkspaceBrowseEntry(
    string Name,
    string RelativePath,
    bool IsDirectory,
    long? SizeBytes = null
);

public record WorkspaceBrowseResult(
    string RootDisplay,
    string CurrentPath,
    string? ParentPath,
    IReadOnlyList<WorkspaceBrowseEntry> Entries
);

public class WorkspaceSandboxService
{
  private static readonly HashSet<string> AllowedExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".md", ".txt", ".csv"
    };

  private static readonly HashSet<string> IgnoredDirectories = new(StringComparer.OrdinalIgnoreCase)
    {
        ".git", ".github", ".vs", ".vscode", "node_modules", "bin", "obj", "dist", "build"
    };

  private readonly string _rootPath;
  private readonly string _rootWithSep;

  public WorkspaceSandboxService(IWebHostEnvironment env, IConfiguration? config = null)
  {
    var configuredRoot = config?["AllowedBaseRoot"];
    var rawRoot = string.IsNullOrWhiteSpace(configuredRoot)
        ? Path.Combine(env.ContentRootPath, "workspaces")
        : configuredRoot;

    _rootPath = Path.GetFullPath(rawRoot);
    _rootWithSep = _rootPath.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
    Directory.CreateDirectory(_rootPath);
  }

  public string RootPath => _rootPath;

  public string ResolveSafePath(string relativePath)
  {
    if (string.IsNullOrWhiteSpace(relativePath))
      throw new ArgumentException("文件路径不能为空。", nameof(relativePath));

    var normalizedPath = relativePath.Replace('\\', '/');

    if (Path.IsPathRooted(normalizedPath))
      throw new UnauthorizedAccessException("不允许使用绝对路径。");

    var fullPath = Path.GetFullPath(Path.Combine(_rootPath, normalizedPath));

    if (!fullPath.StartsWith(_rootWithSep, StringComparison.OrdinalIgnoreCase))
      throw new UnauthorizedAccessException("禁止访问工作区以外的路径。");

    var ext = Path.GetExtension(fullPath);
    if (!AllowedExtensions.Contains(ext))
      throw new InvalidOperationException($"不支持的文件类型: {ext}（仅允许 .md, .txt, .csv）");

    return fullPath;
  }

  public string ResolveSafeDirectory(string? relativeSubPath)
  {
    if (string.IsNullOrWhiteSpace(relativeSubPath) || relativeSubPath.Trim() == ".")
      return _rootPath;

    var normalizedPath = relativeSubPath.Replace('\\', '/').TrimStart('/');

    if (Path.IsPathRooted(normalizedPath))
      throw new UnauthorizedAccessException("不允许使用绝对路径。");

    var fullPath = Path.GetFullPath(Path.Combine(_rootPath, normalizedPath));

    var isRoot = string.Equals(
        fullPath.TrimEnd(Path.DirectorySeparatorChar),
        _rootPath.TrimEnd(Path.DirectorySeparatorChar),
        StringComparison.OrdinalIgnoreCase
    );

    if (!isRoot && !fullPath.StartsWith(_rootWithSep, StringComparison.OrdinalIgnoreCase))
      throw new UnauthorizedAccessException("禁止访问工作区以外的目录。");

    return fullPath;
  }

  public string CreateFolder(string relativeFolder)
  {
    if (string.IsNullOrWhiteSpace(relativeFolder) || relativeFolder.Trim() == ".")
      throw new ArgumentException("子文件夹名称不能为空。", nameof(relativeFolder));

    var fullPath = ResolveSafeDirectory(relativeFolder);
    Directory.CreateDirectory(fullPath);
    return Path.GetRelativePath(_rootPath, fullPath).Replace('\\', '/');
  }

  public IReadOnlyList<string> ListFolders()
  {
    var enumOptions = new EnumerationOptions
    {
      RecurseSubdirectories = true,
      IgnoreInaccessible = true
    };

    return Directory.EnumerateDirectories(_rootPath, "*", enumOptions)
        .Select(d => Path.GetRelativePath(_rootPath, d).Replace('\\', '/'))
        .Where(rel =>
        {
          var parts = rel.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
          return !parts.Any(p => p.StartsWith('.') || IgnoredDirectories.Contains(p));
        })
        .OrderBy(rel => rel, StringComparer.OrdinalIgnoreCase)
        .ToList();
  }

  public WorkspaceBrowseResult Browse(string? relativeSubPath = null)
  {
    var dirPath = ResolveSafeDirectory(relativeSubPath);
    if (!Directory.Exists(dirPath))
      throw new DirectoryNotFoundException($"工作区中找不到目录: {relativeSubPath}");

    var currentRel = Path.GetRelativePath(_rootPath, dirPath).Replace('\\', '/');
    if (currentRel == ".")
      currentRel = string.Empty;

    string? parentRel = null;
    if (!string.IsNullOrEmpty(currentRel))
    {
      var lastSlash = currentRel.LastIndexOf('/');
      parentRel = lastSlash >= 0 ? currentRel[..lastSlash] : string.Empty;
    }

    var dirs = Directory.EnumerateDirectories(dirPath, "*", SearchOption.TopDirectoryOnly)
        .Select(d => new DirectoryInfo(d))
        .Where(d => !d.Name.StartsWith('.') && !IgnoredDirectories.Contains(d.Name))
        .OrderBy(d => d.Name, StringComparer.OrdinalIgnoreCase)
        .Select(d => new WorkspaceBrowseEntry(
            Name: d.Name,
            RelativePath: Path.GetRelativePath(_rootPath, d.FullName).Replace('\\', '/'),
            IsDirectory: true
        ));

    var files = Directory.EnumerateFiles(dirPath, "*", SearchOption.TopDirectoryOnly)
        .Select(f => new FileInfo(f))
        .Where(f => AllowedExtensions.Contains(f.Extension))
        .OrderBy(f => f.Name, StringComparer.OrdinalIgnoreCase)
        .Select(f => new WorkspaceBrowseEntry(
            Name: f.Name,
            RelativePath: Path.GetRelativePath(_rootPath, f.FullName).Replace('\\', '/'),
            IsDirectory: false,
            SizeBytes: f.Length
        ));

    return new WorkspaceBrowseResult(
        RootDisplay: _rootPath,
        CurrentPath: currentRel,
        ParentPath: parentRel,
        Entries: dirs.Concat(files).ToList()
    );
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

  public IReadOnlyList<string> ListFiles(string? relativeSubPath = null)
  {
    var baseDir = ResolveSafeDirectory(relativeSubPath);
    if (!Directory.Exists(baseDir))
      return [];

    var enumOptions = new EnumerationOptions
    {
      RecurseSubdirectories = true,
      IgnoreInaccessible = true
    };

    return Directory.EnumerateFiles(baseDir, "*", enumOptions)
        .Where(f => AllowedExtensions.Contains(Path.GetExtension(f)))
        .Where(f =>
        {
          var rel = Path.GetRelativePath(_rootPath, f);
          var parts = rel.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
          return !parts.SkipLast(1).Any(p => p.StartsWith('.') || IgnoredDirectories.Contains(p));
        })
        .Select(f => Path.GetRelativePath(_rootPath, f).Replace('\\', '/'))
        .OrderBy(f => f, StringComparer.OrdinalIgnoreCase)
        .ToList();
  }
}
