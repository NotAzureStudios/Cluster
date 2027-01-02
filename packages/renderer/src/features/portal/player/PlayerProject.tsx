import { useEffect, useRef, useState } from "react";
import { api } from "../../../core/api";
import { ClusterIcon } from "../../../components/ClusterIcon";
import { LibraryIcon } from "../../../components/LibraryIcon";
import { hostOf, knownHost } from "../../projects/ProjectPinnedLinks";
import { picture, type PortalHome, type ProjectPage } from "./player-api";
import { BackButton, Cover, Faq, KIND, NewsList, type Go } from "./player-parts";
import { TicketList } from "./PlayerHome";
import { PlayerSubmit, SentCard, type Sent, type SubmitKind } from "./PlayerSubmit";

const youTubeId = (url: string) => /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/.exec(url)?.[1] || "";
const Brand = ({ url }: { url: string }) => { const known = knownHost(url); return known ? <LibraryIcon set="simple-icons" name={known[1]} /> : <ClusterIcon name="link" />; };

export function PlayerProject({ id, home, base, go }: { id: string; home: PortalHome; base: string; go: Go }) {
  const [page, setPage] = useState<ProjectPage | null>(null), [missing, setMissing] = useState(false), [shot, setShot] = useState<number | null>(null), [playing, setPlaying] = useState(false), [asking, setAsking] = useState<SubmitKind | null>(null), [sent, setSent] = useState<Sent | null>(null);
  const form = useRef<HTMLElement | null>(null);
  useEffect(() => { void api<ProjectPage>(`/api/portal/public/projects/${id}`).then((value) => { setPage(value); document.title = `${value.name} · ${home.studioName}`; }).catch(() => setMissing(true)); }, [id]);
  useEffect(() => { if (shot === null) return; const key = (event: KeyboardEvent) => { if (event.key === "Escape") setShot(null); if (event.key === "ArrowRight") move(1); if (event.key === "ArrowLeft") move(-1); }; window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key); });
  const move = (step: number) => setShot((current) => current === null || !page ? null : (current + step + page.screenshots.length) % page.screenshots.length);
  if (missing) return <div className="pw-page"><header className="pw-page__head"><BackButton go={go} /><h1>Not here</h1></header><p className="pw-empty">This project isn't shown anymore.</p></div>;
  if (!page) return <p className="pw-empty">Loading…</p>;
  const video = youTubeId(page.videoUrl), kinds = (["bug", "idea", "support"] as const).filter((kind) => home.types[kind] && page.types[kind]), ask = (kind: SubmitKind) => { setSent(null); setAsking(kind); setTimeout(() => form.current?.scrollIntoView({ behavior: "smooth", block: "start" })); };
  return <div className="pw-home">
    <Cover className="pw-hero pw-hero--project" path={page.cover} color={page.color} width={1920}>
      <BackButton go={go} />
      <div>{page.logo ? <Cover className="pw-logo pw-logo--big" path={page.logo} color={page.color} width={480} /> : null}<h1>{page.name}</h1>{page.summary ? <p>{page.summary}</p> : null}
        <footer>{page.buyUrl ? <a className="pw-buy" href={page.buyUrl} target="_blank" rel="noreferrer"><Brand url={page.buyUrl} />{page.buyLabel || "Get it"}</a> : null}{page.videoUrl ? video ? <button type="button" className="pw-glass" onClick={() => setPlaying(true)}><ClusterIcon name="play" />Watch</button> : <a className="pw-glass" href={page.videoUrl} target="_blank" rel="noreferrer"><ClusterIcon name="play" />Watch</a> : null}
          {page.links.map((link) => <a key={link.url} className="pw-glass" href={link.url} target="_blank" rel="noreferrer" title={link.label || knownHost(link.url)?.[2] || hostOf(link.url)}><Brand url={link.url} />{link.label ? <span>{link.label}</span> : knownHost(link.url) ? null : <span>{hostOf(link.url)}</span>}</a>)}</footer></div>
    </Cover>
    {playing ? <div className="pw-video"><iframe src={`https://www.youtube-nocookie.com/embed/${video}?autoplay=1`} title={page.name} allow="autoplay; fullscreen; picture-in-picture" allowFullScreen /></div> : null}
    {page.screenshots.length ? <div className="pw-shots">{page.screenshots.map((path, index) => <button key={path} type="button" aria-label={`Picture ${index + 1}`} onClick={() => setShot(index)}><img src={picture(path, 960)} alt="" loading="lazy" /></button>)}</div> : null}
    {shot !== null ? <div className="pw-lightbox" role="dialog" aria-label="Picture" onClick={() => setShot(null)}><img src={picture(page.screenshots[shot]!, 1920)} alt="" onClick={(event) => { event.stopPropagation(); move(1); }} /><button type="button" aria-label="Close" onClick={() => setShot(null)}><ClusterIcon name="close" /></button><small>{shot + 1} / {page.screenshots.length}</small></div> : null}
    {page.videos.length ? <section className="pw-block"><h2>Videos</h2><div className="pw-videos">{page.videos.map((entry) => <a key={entry.videoId} href={`https://www.youtube.com/watch?v=${entry.videoId}`} target="_blank" rel="noreferrer">{entry.thumbnailUrl ? <img src={entry.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <i />}<strong>{entry.title}</strong></a>)}</div></section> : null}
    <section ref={form} className="pw-ask pw-ask--here">
      {home.paused ? <p className="pw-notice"><ClusterIcon name="pause" />{home.paused}</p> : <div className="pw-ask__kinds">{kinds.map((kind) => <button key={kind} type="button" data-kind={kind} aria-pressed={asking === kind} onClick={() => asking === kind ? setAsking(null) : ask(kind)}><ClusterIcon name={KIND[kind]!.icon} /><span>{KIND[kind]!.ask}</span></button>)}</div>}
      {asking && !home.paused ? sent ? <SentCard sent={sent} base={base} go={go} again={() => setSent(null)} /> : <div className="pw-card"><PlayerSubmit key={asking} home={home} kinds={[asking]} kind={asking} project={page} onSent={setSent} go={go} /></div> : null}
    </section>
    {page.types.bug || page.types.idea ? <TicketList key={sent?.number || 0} go={go} projectId={page.id} onAsk={kinds.length && !home.paused ? () => ask(kinds[0]!) : undefined} /> : null}
    <NewsList items={page.news} /><Faq entries={page.faq} />
  </div>;
}
