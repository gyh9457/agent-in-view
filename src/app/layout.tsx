import type { Metadata } from "next";
import { Activity, BookOpen } from "lucide-react";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "Agent in View",
  description: "可追踪、可审批、可恢复的 Agent 前端参考应用。",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>
        <header className="site-header">
          <Link href="/" className="brand"><span className="brand-icon"><Activity size={19} /></span>Agent in View</Link>
          <nav aria-label="主导航">
            <Link href="/">工作台</Link>
            <Link href="/library"><BookOpen size={16} />资料库</Link>
          </nav>
        </header>
        {children}
      </body>
    </html>
  );
}
