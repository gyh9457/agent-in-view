"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[RouteError]", error);
  }, [error]);

  return (
    <main className="route-fallback" role="alert">
      <h1>页面加载出现异常</h1>
      <p>{error.message || "发生了未预期的错误，请重试或返回首页。"}</p>
      <div className="route-fallback-actions">
        <Button type="button" variant="primary" onClick={reset}>重试</Button>
        <Link className="button button-ghost" href="/">返回首页</Link>
      </div>
    </main>
  );
}
