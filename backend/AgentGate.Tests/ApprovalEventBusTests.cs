using AgentGate.Api.Services;

namespace AgentGate.Tests;

public class ApprovalEventBusTests
{
    private static ApprovalEvent CreateSampleEvent(
        Guid sessionId,
        string type = "approval.created",
        string status = "Pending")
    {
        return new ApprovalEvent(
            Type: type,
            SessionId: sessionId,
            ApprovalId: Guid.NewGuid(),
            Status: status,
            TargetRelativePath: "docs/demo.txt",
            TimestampUtc: DateTime.UtcNow
        );
    }

    [Fact]
    public void Publish_DeliversEventToSubscriberOfSameSession()
    {
        // Arrange
        var bus = new ApprovalEventBus();
        var sessionId = Guid.NewGuid();
        var reader = bus.Subscribe(sessionId);
        var evt = CreateSampleEvent(sessionId);

        // Act
        bus.Publish(evt);

        // Assert
        Assert.True(reader.TryRead(out var received));
        Assert.Equal(evt.ApprovalId, received!.ApprovalId);
        Assert.Equal(evt.Type, received.Type);
        Assert.Equal(evt.Status, received.Status);
        Assert.Equal(evt.TargetRelativePath, received.TargetRelativePath);
    }

    [Fact]
    public void Publish_DoesNotLeakEventToDifferentSession()
    {
        // Arrange
        var bus = new ApprovalEventBus();
        var sessionA = Guid.NewGuid();
        var sessionB = Guid.NewGuid();
        var readerA = bus.Subscribe(sessionA);
        var readerB = bus.Subscribe(sessionB);

        // Act
        bus.Publish(CreateSampleEvent(sessionA));

        // Assert
        Assert.True(readerA.TryRead(out _));
        Assert.False(readerB.TryRead(out _));
    }

    [Fact]
    public void Publish_AfterUnsubscribe_DoesNotDeliverEvent()
    {
        // Arrange
        var bus = new ApprovalEventBus();
        var sessionId = Guid.NewGuid();
        var reader = bus.Subscribe(sessionId);

        // Act
        bus.Unsubscribe(sessionId, reader);
        bus.Publish(CreateSampleEvent(sessionId));

        // Assert
        Assert.False(reader.TryRead(out _));
    }

    [Fact]
    public void Publish_WithMultipleSubscribersInSameSession_DeliversToAll()
    {
        // Arrange
        var bus = new ApprovalEventBus();
        var sessionId = Guid.NewGuid();
        var reader1 = bus.Subscribe(sessionId);
        var reader2 = bus.Subscribe(sessionId);
        var evt = CreateSampleEvent(sessionId, "approval.decided", "Approved");

        // Act
        bus.Publish(evt);

        // Assert
        Assert.True(reader1.TryRead(out var received1));
        Assert.True(reader2.TryRead(out var received2));
        Assert.Equal(evt.ApprovalId, received1!.ApprovalId);
        Assert.Equal(evt.ApprovalId, received2!.ApprovalId);
    }
}
