import { BookOpen, FileText } from "lucide-react";
import Link from "next/link";
import { taskService } from "@/lib/agent/task-service";

export const dynamic = "force-dynamic";

export default function LibraryPage() {
  const documents = taskService().store.listLibrary();
  return (
    <main className="home library-page">
      <header className="home-intro">
        <div><div className="section-kicker"><BookOpen size={16} /> 项目资料库</div><h1>已保存的周报</h1></div>
      </header>
      {documents.length ? (
        <ul className="library-list">
          {documents.map((document) => (
            <li key={document.id}>
              <FileText size={23} />
              <div><h2>{document.title}</h2><p>草稿 v{document.draftVersion} · {document.createdAt.slice(0, 10)}</p></div>
              <Link className="button button-secondary" href={`/tasks/${document.taskId}`}>查看周报</Link>
            </li>
          ))}
        </ul>
      ) : <p className="empty-box">资料库还没有周报。<Link href="/">前往工作台</Link></p>}
    </main>
  );
}
