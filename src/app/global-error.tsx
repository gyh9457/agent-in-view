"use client";

import { useEffect } from "react";
import "./globals.css";

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[GlobalError]", error);
  }, [error]);

  return (
    <html lang="zh-CN">
      <body>
        <main className="route-fallback" role="alert">
          <h1>应用运行出现异常</h1>
          <p>{error.message || "发生了未预期的错误，请尝试重新加载。"}</p>
          <div className="route-fallback-actions">
            <button type="button" className="button button-primary" onClick={reset}>重试</button>
            <button type="button" className="button" onClick={() => window.location.reload()}>重新加载</button>
          </div>
        </main>
      </body>
    </html>
  );
}
