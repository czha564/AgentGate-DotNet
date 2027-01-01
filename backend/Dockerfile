# Stage 1: Build & Publish
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

COPY AgentGate.Api/AgentGate.Api.csproj AgentGate.Api/
RUN dotnet restore AgentGate.Api/AgentGate.Api.csproj

COPY AgentGate.Api/ AgentGate.Api/
RUN dotnet publish AgentGate.Api/AgentGate.Api.csproj \
    -c Release \
    -o /app/publish \
    --no-restore

# Stage 2: Runtime (minimal + non-root)
FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
WORKDIR /app

ENV ASPNETCORE_URLS=http://+:8080 \
    DOTNET_EnableDiagnostics=0

COPY --from=build --chown=$APP_UID:$APP_UID /app/publish .

RUN mkdir -p /data/workspaces && chown -R $APP_UID:$APP_UID /data/workspaces

USER $APP_UID
EXPOSE 8080

ENTRYPOINT ["dotnet", "AgentGate.Api.dll"]
