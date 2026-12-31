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

  public string ResolveSafePath(string pathInput)
  {
    if (string.IsNullOrWhiteSpace(pathInput))
      throw new ArgumentException("文件路径不能为空。", nameof(pathInput));

    var normalizedPath = pathInput.Replace('\\', '/');

    // 绝对路径直接标准化，相对路径拼接到根目录后再标准化
    var candidatePath = Path.IsPathRooted(pathInput)
        ? pathInput
        : Path.Combine(_rootPath, normalizedPath);

    var fullPath = Path.GetFullPath(candidatePath);

    if (!fullPath.StartsWith(_rootWithSep, StringComparison.OrdinalIgnoreCase))
      throw new UnauthorizedAccessException("禁止访问工作区以外的路径。");

    var ext = Path.GetExtension(fullPath);
    if (!AllowedExtensions.Contains(ext))
      throw new InvalidOperationException($"不支持的文件类型: {ext}（仅允许 .md, .txt, .csv）");

    return fullPath;
  }

  public string ResolveSafeDirectory(string? subPath)
  {
    if (string.IsNullOrWhiteSpace(subPath))
      return _rootPath;

    var normalizedPath = subPath.Replace('\\', '/');

    var candidatePath = Path.IsPathRooted(subPath)
        ? subPath
        : Path.Combine(_rootPath, normalizedPath.TrimStart('/'));

    var fullPath = Path.GetFullPath(candidatePath);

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

  public string ResolveSafeWritePath(string pathInput)
  {
    var fullPath = ResolveSafePath(pathInput);
    var rel = Path.GetRelativePath(_rootPath, fullPath).Replace('\\', '/');
    var directorySegments = rel.Split('/', StringSplitOptions.RemoveEmptyEntries).SkipLast(1);

    if (directorySegments.Any(s =>
            s.Equals("source", StringComparison.OrdinalIgnoreCase) ||
            s.Equals("sources", StringComparison.OrdinalIgnoreCase)))
    {
      throw new InvalidOperationException(
          "Cannot save generated files into the Source/Sources folder. Please use Outputs/ instead.");
    }

    return fullPath;
  }

  public async Task WriteTextAsync(string relativePath, string content, CancellationToken ct = default)
  {
    var safePath = ResolveSafeWritePath(relativePath);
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
