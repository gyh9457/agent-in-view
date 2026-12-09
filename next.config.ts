import type { NextConfig } from "next";

const config: NextConfig = {
  ...(process.env.AGENT_IN_VIEW_E2E === "1" ? { distDir: ".next/playwright" } : {}),
  serverExternalPackages: ["better-sqlite3"],
  devIndicators: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;
