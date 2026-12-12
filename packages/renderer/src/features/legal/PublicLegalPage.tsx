import { useEffect, useState } from "react";
import { ClusterStudioMark } from "../../components/ClusterStudioMark";
import { api } from "../../core/api";
import { renderMarkdown } from "../../core/markdown";
import "./public-legal.css";

export default function PublicLegalPage({ document }: { document: "privacy" | "terms" }) {
  const [page, setPage] = useState<{ studioName: string; markdown: string; updatedAt: string | null } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    window.document.title = `${document === "privacy" ? "Privacy policy" : "Terms of service"} · Cluster`;
    api<{ studioName: string; markdown: string; updatedAt: string | null }>(`/api/public/v1/legal/${document}`).then(setPage).catch(() => setFailed(true));
  }, [document]);
  return <main className="cl-legal">
    <header className="cl-legal__bar">
      <a href="/" aria-label="Cluster sign-in"><ClusterStudioMark studioName={page?.studioName} /></a>
      <nav>
        <a href="/legal/privacy" aria-current={document === "privacy" ? "page" : undefined}>Privacy</a>
        <a href="/legal/terms" aria-current={document === "terms" ? "page" : undefined}>Terms</a>
      </nav>
    </header>
    <article className="cl-legal__body">
      {page ? <>
        {page.updatedAt ? <p className="cl-legal__date">Updated {new Date(page.updatedAt).toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" })}</p> : null}
        {renderMarkdown(page.markdown)}
      </> : failed ? <p>This page couldn't load. Try again in a moment.</p> : null}
    </article>
  </main>;
}
