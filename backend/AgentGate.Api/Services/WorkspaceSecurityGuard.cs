using System.Security.Cryptography;
using System.Text;

namespace AgentGate.Api.Services;

public static class WorkspaceSecurityGuard
{
  private static readonly HashSet<string> ProtectedFolderNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "source", "sources"
    };

  /// <summary>
  /// 拦截写入 Source / Sources 目录，防止覆盖原始文件。
  /// </summary>
  public static void EnsureNotProtectedWritePath(string rootPath, string fullPath)
  {
    var rel = Path.GetRelativePath(rootPath, fullPath).Replace('\\', '/');
    var directorySegments = rel.Split('/', StringSplitOptions.RemoveEmptyEntries).SkipLast(1);

    if (directorySegments.Any(s => ProtectedFolderNames.Contains(s)))
    {
      throw new InvalidOperationException(
          "Cannot save generated files into the Source/Sources folder. Please use Outputs/ instead.");
    }
  }

  /// <summary>
  /// 从目标路径逐级向上检查到 rootPath，防止符号链接（symlink / reparse point）逃出工作区。
  /// </summary>
  public static void EnsureNoSymlinkEscape(string rootPath, string rootWithSep, string fullPath)
  {
    var current = Path.GetFullPath(fullPath);

    while (!string.IsNullOrEmpty(current))
    {
      var info = File.Exists(current)
          ? (FileSystemInfo)new FileInfo(current)
          : Directory.Exists(current)
              ? new DirectoryInfo(current)
              : null;

      if (info is not null && (info.Attributes & FileAttributes.ReparsePoint) != 0)
      {
        var resolved = info.ResolveLinkTarget(returnFinalTarget: true);
        if (resolved is null)
          throw new UnauthorizedAccessException("无法解析符号链接目标，已拒绝访问。");

        var targetFull = Path.GetFullPath(resolved.FullName);
        if (!IsSamePath(targetFull, rootPath) &&
            !targetFull.StartsWith(rootWithSep, StringComparison.OrdinalIgnoreCase))
        {
          throw new UnauthorizedAccessException("禁止通过符号链接访问工作区以外的路径。");
        }
      }

      if (IsSamePath(current, rootPath))
        break;

      current = Path.GetDirectoryName(current);
    }
  }

  /// <summary>
  /// 临时文件写入 + 原子替换（缓解 TOCTOU 与并发写坏文件），并返回内容 SHA-256 哈希。
  /// </summary>
  public static async Task<string> WriteTextAtomicAsync(
      string rootPath,
      string rootWithSep,
      string safePath,
      string content,
      CancellationToken ct = default)
  {
    var dir = Path.GetDirectoryName(safePath);
    if (!string.IsNullOrEmpty(dir))
    {
      Directory.CreateDirectory(dir);
      EnsureNoSymlinkEscape(rootPath, rootWithSep, dir);
    }

    var bytes = Encoding.UTF8.GetBytes(content);
    var sha256Hex = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

    var tempPath = $"{safePath}.{Guid.NewGuid():N}.tmp";
    try
    {
      await File.WriteAllBytesAsync(tempPath, bytes, ct);
      File.Move(tempPath, safePath, overwrite: true);
    }
    finally
    {
      if (File.Exists(tempPath))
      {
        try { File.Delete(tempPath); } catch { /* ignore cleanup failure */ }
      }
    }

    return sha256Hex;
  }

  private static bool IsSamePath(string pathA, string pathB) =>
      string.Equals(
          pathA.TrimEnd(Path.DirectorySeparatorChar),
          pathB.TrimEnd(Path.DirectorySeparatorChar),
          StringComparison.OrdinalIgnoreCase);
}
