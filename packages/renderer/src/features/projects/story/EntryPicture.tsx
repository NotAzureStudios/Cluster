import { LibraryIcon } from "../../../components/LibraryIcon";
import { useLibraryDerivative } from "../../library/library-derivative-client";
import { KINDS, type StoryEntry } from "./story-data";

/** A character's or place's picture, or the icon for what it is until it has one. */
export function EntryPicture({ entry, size = "small", title }: { entry: Pick<StoryEntry, "kind" | "name" | "pictureItemId" | "color">; size?: "small" | "large"; title?: string }) {
  const { image } = useLibraryDerivative(entry.pictureItemId, "thumbnail");
  return <span className="st-pic" data-size={size} data-round={entry.kind === "character" || undefined} title={title} style={{ "--who": entry.color || "var(--accent)" } as React.CSSProperties}>
    {image ? <img src={image} alt="" /> : <LibraryIcon set="tabler" name={KINDS[entry.kind].icon} />}
  </span>;
}
