"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Cable, RefreshCw, X } from "lucide-react";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import type { McpServerCatalog, PublicMcpServerStatus } from "@/lib/mcp/contracts";
import { api, ApiError } from "./api";

const mcpServersKey = ["mcp-servers"];
const serverStatuses = { connected: "已连接", disconnected: "未连接", error: "异常", disabled: "已禁用" };

export function useMcpServers() {
  return useQuery({
    queryKey: mcpServersKey,
    queryFn: ({ signal }) => api<McpServerCatalog>("/api/mcp/servers", "GET", undefined, signal),
    retry: false,
  });
}

function McpServerStatus({ server }: { server: PublicMcpServerStatus }) {
  const heading = useId();
  return <section className="mcp-server" aria-labelledby={heading}>
    <div className="mcp-server-heading">
      <h3 id={heading}>{server.name}</h3>
      <code>({server.id})</code>
      <span className="status-badge" data-status={server.status}>{serverStatuses[server.status]}</span>
      <span className="status-badge">{server.approval === "always" ? "默认需审批" : "默认免审批"}</span>
    </div>
    {server.status === "error" && server.error && <p className="mcp-error">{server.error}</p>}
    {server.tools.length > 0 && <ul className="mcp-server-tools" aria-label={`${server.name}的工具`}>
      {server.tools.map((tool) => <li key={tool.name}>
        <code>{tool.name}</code>
        <span className="status-badge" data-status={tool.requiresApproval ? "awaiting_approval" : undefined}>
          {tool.requiresApproval ? "需审批" : "免审批"}
        </span>
        {tool.description && <p>{tool.description}</p>}
      </li>)}
    </ul>}
  </section>;
}

export function McpStatusPanel({ query }: { query: UseQueryResult<McpServerCatalog> }) {
  const client = useQueryClient();
  const refresh = useMutation({
    mutationFn: () => api<McpServerCatalog>("/api/mcp/servers/refresh", "POST"),
    onSuccess: async (catalog) => {
      await client.cancelQueries({ queryKey: mcpServersKey });
      client.setQueryData(mcpServersKey, catalog);
    },
  });
  const { data, error, isPending } = query;
  const problem = refresh.error ?? error;
  const configError = problem instanceof ApiError && problem.status === 503;
  const servers = configError ? [] : data?.servers ?? [];
  return <Dialog.Root onOpenChange={(open) => {
    if (!open || refresh.isPending) return;
    if (refresh.isError) refresh.reset();
    if (!query.isFetching) void query.refetch();
  }}>
    <Dialog.Trigger render={<Button className="mcp-tools-button" variant="ghost" />}>
      <Cable size={16} aria-hidden="true" />MCP 工具
      {servers.length > 0 && <span className="status-badge" aria-label={`${servers.length} 个服务`}>{servers.length}</span>}
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Backdrop className="modal-backdrop" />
      <Dialog.Popup className="modal mcp-status-panel">
        <header className="mcp-panel-heading">
          <Dialog.Title>MCP 服务</Dialog.Title>
          <Button disabled={refresh.isPending} onClick={() => refresh.mutate()}>
            <RefreshCw size={14} aria-hidden="true" />{refresh.isPending ? "正在刷新…" : "刷新连接"}
          </Button>
          <Dialog.Close render={<Button variant="ghost" aria-label="关闭 MCP 服务" />}><X size={17} aria-hidden="true" /></Dialog.Close>
        </header>
        <div className="mcp-panel-body">
          {problem && <p className="mcp-error" role="alert">{problem.message}</p>}
          {!problem && isPending && <p role="status">正在读取 MCP 服务…</p>}
          {!problem && !isPending && !servers.length && <p>当前没有 MCP 服务。在服务端配置 <code>MCP_SERVERS</code> 后可在这里查看。</p>}
          {servers.map((server) => <McpServerStatus key={server.id} server={server} />)}
        </div>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}
