using AgentGate.Api.Models;
using Microsoft.EntityFrameworkCore;

namespace AgentGate.Api.Data;

public class AgentGateDbContext(DbContextOptions<AgentGateDbContext> options) : DbContext(options)
{
  public DbSet<AgentSession> Sessions => Set<AgentSession>();
  public DbSet<ApprovalRequest> ApprovalRequests => Set<ApprovalRequest>();

  protected override void OnModelCreating(ModelBuilder modelBuilder)
  {
    modelBuilder.Entity<AgentSession>(entity =>
    {
      entity.HasKey(s => s.Id);
      entity.Property(s => s.Title).HasMaxLength(200).IsRequired();
      entity.Property(s => s.WorkspaceName).HasMaxLength(100).IsRequired();
      entity.Property(s => s.Status).HasMaxLength(40).IsRequired();
    });

    modelBuilder.Entity<ApprovalRequest>(entity =>
    {
      entity.HasKey(a => a.Id);
      entity.Property(a => a.TargetRelativePath).HasMaxLength(300).IsRequired();
      entity.Property(a => a.Status).HasMaxLength(40).IsRequired();

      entity.HasOne(a => a.Session)
                .WithMany(s => s.ApprovalRequests)
                .HasForeignKey(a => a.SessionId)
                .OnDelete(DeleteBehavior.Cascade);
    });
  }
}
