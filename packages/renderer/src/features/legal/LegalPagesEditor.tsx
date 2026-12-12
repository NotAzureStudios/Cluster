import { useEffect, useState } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterTextarea } from "../../components/ClusterNativeControls";
import { api } from "../../core/api";
import { showToast } from "../../core/toasts";

type Doc = "privacy" | "terms";
const LABEL: Record<Doc, string> = { privacy: "Privacy policy", terms: "Terms of service" };

/** The public /legal pages (Google's sign-in setup links to them). Markdown. */
export function LegalPagesEditor() {
  const [doc, setDoc] = useState<Doc>("privacy");
  const [text, setText] = useState<Record<Doc, string>>({ privacy: "", terms: "" });
  const [saved, setSaved] = useState<Record<Doc, string>>({ privacy: "", terms: "" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    for (const name of ["privacy", "terms"] as Doc[]) {
      void api<{ markdown: string }>(`/api/admin/legal/${name}`).then((result) => {
        setText((current) => ({ ...current, [name]: result.markdown }));
        setSaved((current) => ({ ...current, [name]: result.markdown }));
      });
    }
  }, []);

  async function save(markdown = text[doc]) {
    setBusy(true);
    try {
      await api(`/api/admin/legal/${doc}`, { method: "PUT", body: JSON.stringify({ markdown }) });
      const fresh = markdown.trim() ? markdown : (await api<{ markdown: string }>(`/api/admin/legal/${doc}`)).markdown;
      setText((current) => ({ ...current, [doc]: fresh }));
      setSaved((current) => ({ ...current, [doc]: fresh }));
      showToast({ tone: "success", title: `${LABEL[doc]} saved` });
    } catch (reason) {
      showToast({ tone: "danger", title: reason instanceof Error ? reason.message : "Couldn't save." });
    } finally { setBusy(false); }
  }

  const address = `${window.location.origin}/legal/${doc}`;
  return <section className="settings-card-v092 legal-pages-editor">
    <div className="settings-card-head-v092">
      <h3>Public pages</h3>
      <span>Markdown · no sign-in needed</span>
    </div>
    <div className="legal-pages-editor__bar">
      <ClusterSegmentedControl label="Page" value={doc} onChange={setDoc} options={[{ value: "privacy", label: LABEL.privacy }, { value: "terms", label: LABEL.terms }]} />
      <a href={`/legal/${doc}`} target="_blank" rel="noreferrer" title="Open">{address}</a>
    </div>
    <ClusterTextarea aria-label={LABEL[doc]} rows={16} value={text[doc]} onChange={(event) => setText((current) => ({ ...current, [doc]: event.target.value }))} />
    <div className="legal-pages-editor__actions">
      <ClusterButton type="button" variant="secondary" disabled={busy} onClick={() => void save("")}>Reset to default</ClusterButton>
      <ClusterButton type="button" variant="primary" busy={busy} disabled={text[doc] === saved[doc]} onClick={() => void save()}>Save</ClusterButton>
    </div>
  </section>;
}
