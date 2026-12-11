export type PublicMcpServerStatus = {
  id: string;
  name: string;
  transport: "stdio";
  enabled: boolean;
  approval: "always" | "never";
  autoApproveTools: string[];
  status: "connected" | "disconnected" | "error" | "disabled";
  error: string | null;
  tools: { name: string; description: string; requiresApproval: boolean }[];
};

export type McpServerCatalog = { servers: PublicMcpServerStatus[] };
