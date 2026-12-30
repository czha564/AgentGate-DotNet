using System.Collections.Concurrent;
using System.Threading.Channels;

namespace AgentGate.Api.Services;

public record ApprovalEvent(
    string Type,          // e.g. "approval.created" or "approval.decided"
    Guid SessionId,
    Guid ApprovalId,
    string Status,
    string TargetRelativePath,
    DateTime TimestampUtc,
    string? Actor = null
);

public class ApprovalEventBus
{
  private readonly ConcurrentDictionary<Guid, List<Channel<ApprovalEvent>>> _subscribers = new();
  private readonly object _lock = new();

  public ChannelReader<ApprovalEvent> Subscribe(Guid sessionId)
  {
    var channel = Channel.CreateUnbounded<ApprovalEvent>();
    lock (_lock)
    {
      if (!_subscribers.TryGetValue(sessionId, out var list))
      {
        list = [];
        _subscribers[sessionId] = list;
      }
      list.Add(channel);
    }
    return channel.Reader;
  }

  public void Unsubscribe(Guid sessionId, ChannelReader<ApprovalEvent> reader)
  {
    lock (_lock)
    {
      if (!_subscribers.TryGetValue(sessionId, out var list)) return;

      list.RemoveAll(c => ReferenceEquals(c.Reader, reader));
      if (list.Count == 0)
      {
        _subscribers.TryRemove(sessionId, out _);
      }
    }
  }

  public void Publish(ApprovalEvent evt)
  {
    List<Channel<ApprovalEvent>> snapshot;
    lock (_lock)
    {
      if (!_subscribers.TryGetValue(evt.SessionId, out var list)) return;
      snapshot = [.. list];
    }

    foreach (var channel in snapshot)
    {
      channel.Writer.TryWrite(evt);
    }
  }
}
