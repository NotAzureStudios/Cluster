import { PaletteStrip } from "../palettes/PaletteStrip";
import { DeckCover } from "../decks/DeckCover";
import { LibraryAudioArtwork } from "./LibraryAudioArtwork";
import { isFontFile, LibraryFontSpecimen, LibraryGridExcerpt, LibraryNoteExcerpt } from "./LibraryCardPreviews";
import { LibraryIcon, LibraryItemGlyph } from "./LibraryIcons";
import { LibraryAuthenticatedImage, LibraryModelThumbnail, LibraryTextPreview, LibraryVideoThumbnail } from "./LibraryMediaPreview";
import { isLibraryObject, LibraryObjectPreview } from "./LibraryObjectPreview";
import { isWebLink, LibraryLinkPreview } from "./library-ui";
import type { LibraryItem } from "./library-types";

/** What a Library item looks like on a card: its picture, its first lines, or its icon. */
export function LibraryCardPicture({ item, glyph = 52 }: { item: LibraryItem; glyph?: number }) {
  if ((item.previewKind === "youtube-video" || item.previewKind === "youtube-playlist") && item.youtubeThumbnailUrl) return <span className="library-youtube-card-v229"><img src={item.youtubeThumbnailUrl} alt="" loading="lazy" /><span><LibraryIcon name={item.previewKind === "youtube-playlist" ? "playlist" : "youtube"} size={16} />{item.previewKind === "youtube-playlist" ? "Playlist" : "YouTube"}</span></span>;
  if (isWebLink(item)) return <LibraryLinkPreview item={item} />;
  if (item.previewKind === "image" && item.fileUrl) return <LibraryAuthenticatedImage item={item} compact />;
  if (isFontFile(item)) return <LibraryFontSpecimen item={item} />;
  if (item.type === "note") return <LibraryNoteExcerpt item={item} />;
  if (item.type === "deck" && item.deckCover) return <DeckCover itemId={item.id} cover={item.deckCover} />;
  if (item.type === "grid") return <LibraryGridExcerpt item={item} />;
  if (item.type === "palette") return <PaletteStrip colors={item.paletteColors} variant="card" />;
  if (isLibraryObject(item)) return <LibraryObjectPreview item={item} />;
  if (item.previewKind === "video") return <LibraryVideoThumbnail item={item} />;
  if (item.previewKind === "model") return <LibraryModelThumbnail item={item} />;
  if (item.previewKind === "audio") return <LibraryAudioArtwork item={item} compact />;
  if (item.previewKind === "text") return <LibraryTextPreview item={item} compact />;
  return <LibraryItemGlyph item={item} size={glyph} />;
}
