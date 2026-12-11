import Link from "next/link";

export default function NotFound() {
  return (
    <main className="route-fallback">
      <h1>页面不存在</h1>
      <p>请求的会话或页面未找到，可能已被删除或地址无效。</p>
      <div className="route-fallback-actions">
        <Link className="button button-primary" href="/">返回首页</Link>
      </div>
    </main>
  );
}
