import { useEffect, useState, type RefObject } from "react";

/** The page grows with the screen, so a big monitor isn't mostly empty desk. */
export const pageScale = (width: number) => Math.round(Math.min(1.7, Math.max(1, width / 1400)) * 100) / 100;

/**
 * Only the writing: the note covers everything, the bars fade while you type
 * and come back when the mouse moves. Escape or Ctrl+Shift+F leaves.
 */
export function useNoteFullscreen(article: RefObject<HTMLElement | null>, menuOpen: boolean) {
  const [full, setFull] = useState(false);
  const [scale, setScale] = useState(() => pageScale(window.innerWidth));

  function toggle() {
    const next = !full;
    setFull(next);
    // Without the browser's own full screen (iPhone, some embedded views) the note still covers the window.
    if (next) void document.documentElement.requestFullscreen?.().catch(() => undefined);
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "f") {
        // Several notes can be on screen; the one being used is the one that opens.
        if (!full && document.querySelectorAll(".pj-notes__doc").length > 1 && !article.current?.contains(document.activeElement)) return;
        event.preventDefault();
        toggle();
      } else if (full && event.key === "Escape" && !menuOpen && !document.fullscreenElement && !document.querySelector(".cluster-action-menu-panel-v428, .modal")) {
        event.preventDefault();
        event.stopPropagation();
        setFull(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  useEffect(() => {
    if (!full) return;
    const element = article.current;
    const quiet = (on: boolean) => element?.toggleAttribute("data-quiet", on);
    const typed = (event: KeyboardEvent) => { if ((event.target as HTMLElement | null)?.closest?.(".pj-notes__live") && !event.ctrlKey && !event.metaKey && event.key.length === 1) quiet(true); };
    const moved = (event: PointerEvent) => { if (Math.abs(event.movementX) + Math.abs(event.movementY) > 3 || event.pointerType === "touch") quiet(false); };
    const resized = () => setScale(pageScale(window.innerWidth));
    let entered = Boolean(document.fullscreenElement);
    const changed = () => { if (document.fullscreenElement) entered = true; else if (entered) setFull(false); };
    element?.addEventListener("keydown", typed);
    window.addEventListener("pointermove", moved);
    window.addEventListener("pointerdown", moved);
    window.addEventListener("resize", resized);
    document.addEventListener("fullscreenchange", changed);
    resized();
    return () => {
      quiet(false);
      element?.removeEventListener("keydown", typed);
      window.removeEventListener("pointermove", moved);
      window.removeEventListener("pointerdown", moved);
      window.removeEventListener("resize", resized);
      document.removeEventListener("fullscreenchange", changed);
      // The note was closed while full screen.
      if (!article.current && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, [full]);

  return { full, scale, toggle };
}
