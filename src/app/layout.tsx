import type { Metadata } from "next";
import { QueryProvider } from "@/components/conversations/query-provider";
import "./globals.css";

export const metadata: Metadata = {
  title: "Agent in View",
  description: "本地优先的多会话 Agent 工作台",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body><QueryProvider>{children}</QueryProvider></body></html>;
}
