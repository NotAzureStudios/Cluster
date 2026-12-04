import { useEffect, useMemo, useState, type RefObject } from "react";
import { ClusterFloatingSurface } from "./ClusterFloatingSurface";
import { ClusterSearchField } from "./ClusterSearchField";

// Any emoji works: pick from the grid, search by name, or type/paste one
// (the system emoji keyboard opens in the field: Win + . or Ctrl + Cmd + Space).
const SETS: Array<[string, string]> = [
  ["Smileys", "😀 grin|😄 smile|😂 joy laugh|🤣 rofl|😊 blush|😍 love eyes|🥰 adore|😘 kiss|😎 cool|🤩 star struck|🥳 party|😇 angel|🙂 slight smile|😉 wink|😅 sweat smile|😬 grimace|🤔 think|🤨 raised brow|😐 neutral|😑 meh|🙄 eye roll|😴 sleep|🤤 drool|😮 wow|😲 astonished|😱 scream|😳 flushed|🥺 plead|😢 cry|😭 sob|😤 huff|😠 angry|😡 rage|🤯 mind blown|🥶 cold|🥵 hot|🤢 sick|🤮 vomit|🤧 sneeze|🤒 ill|🤓 nerd|🧐 monocle|🤠 cowboy|🤡 clown|👻 ghost|💀 skull|👽 alien|🤖 robot|💩 poop|😈 devil|🫠 melt|🫡 salute|🤫 shush|🤭 giggle|🫣 peek|🤐 zip"],
  ["Hands", "👍 thumbs up yes|👎 thumbs down no|👏 clap|🙌 raise hands|🙏 pray thanks please|🤝 handshake deal|👋 wave|✌️ peace|🤞 fingers crossed|🤘 rock|👌 ok|🫶 heart hands|💪 strong|👀 eyes looking|🧠 brain|✍️ write|👉 point right|👈 point left|☝️ point up|👇 point down|🫵 you|✋ stop hand|🖐️ hand"],
  ["Symbols", "✅ done check|☑️ check box|✔️ check|❌ no cross|❓ question|❗ exclamation|⚠️ warning|🚫 forbidden|⛔ stop|💯 hundred|🔥 fire|✨ sparkles|⭐ star|🌟 glow star|💥 boom|💡 idea|🎯 target|📌 pin|📍 location|🔒 locked|🔓 unlocked|🔑 key|⏰ alarm|⏳ hourglass waiting|🕐 clock|♻️ recycle|➕ plus|➖ minus|🔁 repeat|🆕 new|🆗 ok|🔴 red|🟠 orange|🟡 yellow|🟢 green|🔵 blue|🟣 purple|⚫ black|⚪ white"],
  ["Hearts", "❤️ red heart|🧡 orange heart|💛 yellow heart|💚 green heart|💙 blue heart|💜 purple heart|🖤 black heart|🤍 white heart|💔 broken heart|💖 sparkle heart|💕 hearts"],
  ["Work", "🚀 rocket ship launch|🎉 tada celebrate|🎊 confetti|🏆 trophy|🥇 gold|🐛 bug|🛠️ tools fix|🔧 wrench|⚙️ gear|🧪 test|📦 package ship|📝 memo note|📎 attach|📅 calendar|📈 up chart|📉 down chart|📊 chart|🗂️ folders|💾 save|🖥️ desktop|💻 laptop|🎮 game controller|🕹️ joystick|🎨 art paint|🎬 film|🎵 music|🎧 audio headphones|📷 camera|🎤 mic|📣 announce|🔍 search|🧩 puzzle|🗑️ trash|🧹 cleanup|☕ coffee|🍕 pizza|🍺 beer|🎂 cake"],
  ["Nature", "🌈 rainbow|☀️ sun|🌙 moon|⚡ zap lightning|❄️ snow|🌊 wave|🌱 sprout|🌲 tree|🌸 blossom|🍀 lucky clover|🐶 dog|🐱 cat|🦊 fox|🐸 frog|🐢 turtle slow|🦄 unicorn|🐝 bee|🦀 crab|🐙 octopus|🐉 dragon"],
];
const ALL = SETS.flatMap(([group, list]) => list.split("|").map((entry) => { const [emoji, ...words] = entry.split(" "); return { emoji, name: words.join(" "), group }; }));
const RECENT_KEY = "cluster:recent-emoji";
const EMOJI = /^\p{Extended_Pictographic}|^\p{Regional_Indicator}{2}|^[#*0-9]️?⃣/u;

/** The first emoji in a string, or "" if there isn't one. */
export function firstEmoji(value: string) {
  const segments = typeof Intl !== "undefined" && "Segmenter" in Intl ? [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value.trim())].map((part) => part.segment) : [...value.trim()];
  return segments.find((segment) => EMOJI.test(segment)) || "";
}
function readRecent(): string[] { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]").slice(0, 16); } catch { return []; } }

/** An emoji picker floating beside `anchorRef`; it closes after a pick. */
export function EmojiPicker({ open, anchorRef, onPick, onClose }: { open: boolean; anchorRef: RefObject<HTMLElement | null>; onPick: (emoji: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const recent = useMemo(readRecent, [open]);
  useEffect(() => { if (open) setQuery(""); }, [open]);
  function pick(emoji: string) {
    try { localStorage.setItem(RECENT_KEY, JSON.stringify([emoji, ...readRecent().filter((item) => item !== emoji)].slice(0, 16))); } catch { /* recent list is a convenience */ }
    onPick(emoji);
    onClose();
  }
  const typed = firstEmoji(query);
  const term = query.trim().toLowerCase();
  const matches = term && !typed ? ALL.filter((item) => item.name.includes(term)) : null;
  return <ClusterFloatingSurface open={open} anchorRef={anchorRef} label="Pick an emoji" placement="bottom-start" mobileMode="popover" autoFocus="first" autoFocusSelector="input" className="emoji-picker" onDismiss={onClose}>
    <ClusterSearchField value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search or type any emoji" aria-label="Search or type any emoji"
      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); const choice = typed || matches?.[0]?.emoji; if (choice) pick(choice); } }} />
    <div className="emoji-picker__scroll">
      {typed ? <div className="emoji-picker__grid"><button type="button" onClick={() => pick(typed)} title="Use this emoji">{typed}</button></div> : null}
      {matches ? <div className="emoji-picker__grid">{matches.map((item) => <button key={item.emoji} type="button" title={item.name} onClick={() => pick(item.emoji)}>{item.emoji}</button>)}</div> : null}
      {!term ? <>
        {recent.length ? <><small>Recent</small><div className="emoji-picker__grid">{recent.map((emoji) => <button key={emoji} type="button" onClick={() => pick(emoji)}>{emoji}</button>)}</div></> : null}
        {SETS.map(([group]) => <div key={group}><small>{group}</small><div className="emoji-picker__grid">{ALL.filter((item) => item.group === group).map((item) => <button key={item.emoji} type="button" title={item.name} onClick={() => pick(item.emoji)}>{item.emoji}</button>)}</div></div>)}
      </> : null}
      {matches && !matches.length ? <p className="emoji-picker__none">Type or paste an emoji</p> : null}
    </div>
  </ClusterFloatingSurface>;
}
