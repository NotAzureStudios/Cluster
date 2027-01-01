import { useEffect, useRef, useState } from "react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { PDF_PARTS } from "../viewer/pdf-parts";

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

/** A shared PDF, page under page. Pages are drawn as they come near the screen. */
export default function SharePdf({ src, title, onFailed }: { src: string; title: string; onFailed: () => void }) {
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [ratio, setRatio] = useState(1.294);
  useEffect(() => {
    let live = true;
    const task = getDocument({ ...PDF_PARTS, url: src, withCredentials: true, enableXfa: false });
    void task.promise.then(async (next) => {
      const { width, height } = (await next.getPage(1)).getViewport({ scale: 1 });
      if (live) { setRatio(height / width); setDocument(next); }
    }).catch(() => { if (live) onFailed(); });
    return () => { live = false; void task.destroy(); };
  }, [src]);
  return <div className="share-pdf" aria-label={title}>{document ? Array.from({ length: document.numPages }, (_, index) => <Page key={index} document={document} number={index + 1} ratio={ratio} />) : null}</div>;
}

function Page({ document, number, ratio }: { document: PDFDocumentProxy; number: number; ratio: number }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const node = canvas.current!;
    let render: { cancel: () => void } | null = null, live = true;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void document.getPage(number).then((page) => {
        if (!live) return;
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(4, (node.clientWidth / base.width) * Math.min(2, window.devicePixelRatio || 1)) });
        node.width = viewport.width; node.height = viewport.height;
        node.style.aspectRatio = `${base.width} / ${base.height}`;
        const task = page.render({ canvas: node, viewport });
        render = task;
        return task.promise;
      }).catch(() => undefined);
    }, { rootMargin: "800px" });
    observer.observe(node);
    return () => { live = false; observer.disconnect(); render?.cancel(); };
  }, [document, number]);
  return <canvas ref={canvas} role="img" aria-label={`Page ${number}`} style={{ aspectRatio: `1 / ${ratio}` }} />;
}
