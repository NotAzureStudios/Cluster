import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { readableTextColor } from "../../../core/color";
import { ClusterIcon } from "../../../components/ClusterIcon";
import { ResourceIdentityMark } from "../../../components/ResourceIdentityMark";
import type { Go } from "./player-parts";
import type { TopButton } from "./player-api";

/** The studio's own buttons. The ones that don't fit wait behind "…". */
export function TopButtons({ buttons, path, base, go }: { buttons: TopButton[]; path: string; base: string; go: Go }) {
  const box = useRef<HTMLDivElement | null>(null), [{ fit }, setFit] = useState({ fit: buttons.length }), [open, setOpen] = useState(false);
  useEffect(() => {
    const again = () => setFit({ fit: buttons.length });
    again(); window.addEventListener("resize", again); void document.fonts?.ready.then(again);
    return () => window.removeEventListener("resize", again);
  }, [buttons]);
  useLayoutEffect(() => {
    const bar = box.current?.closest<HTMLElement>(".pw-top > div");
    if (bar && fit > 0 && bar.scrollWidth > bar.clientWidth) setFit({ fit: fit - 1 });
  });
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => { if (event instanceof KeyboardEvent ? event.key === "Escape" : !box.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away); document.addEventListener("keydown", away);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", away); };
  }, [open]);
  const draw = (button: TopButton, index: number, listed = false) => {
    const look = listed ? "plain" : button.look, filled = look === "filled", bare = look === "icon" && button.icon;
    return <a key={index} className={filled ? "pw-pill" : "pw-top__link"} data-icon={bare || undefined} href={button.url || `${base}${button.path}`} {...(button.url ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      style={filled && button.color ? { background: button.color, "--button-text": readableTextColor(button.color) } as CSSProperties : undefined} aria-current={button.path && path === button.path ? "page" : undefined} title={bare ? button.label : undefined} aria-label={bare ? button.label : undefined}
      onClick={(event) => { setOpen(false); if (button.path && !event.metaKey && !event.ctrlKey && !event.shiftKey) { event.preventDefault(); go(button.path); } }}>
      {button.icon ? <ResourceIdentityMark iconId={button.icon} label="" /> : null}{bare ? null : button.label}</a>;
  };
  return <div ref={box} className="pw-buttons">{buttons.slice(0, fit).map((button, index) => draw(button, index))}
    {fit < buttons.length ? <><button type="button" className="portal__theme" aria-label="More" title="More" aria-expanded={open} onClick={() => setOpen(!open)}><ClusterIcon name="more" /></button>{open ? <div className="pw-more">{buttons.slice(fit).map((button, index) => draw(button, index, true))}</div> : null}</> : null}
  </div>;
}
