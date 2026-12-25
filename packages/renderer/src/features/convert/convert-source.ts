import { inferReviewMediumFromResource, mediaConversionPresetsFor } from "@cluster/shared";

/** True when the Convert menu has at least one preset for this file. */
export function canConvertFile(file: { mimeType?: string | null; originalName?: string | null; title?: string | null; extension?: string | null }) {
  const name = String(file.originalName || file.title || "");
  const extension = String(file.extension || (name.includes(".") ? name.split(".").pop() : "") || "").toLowerCase();
  const medium = inferReviewMediumFromResource(String(file.mimeType || ""), name || `file.${extension}`);
  return mediaConversionPresetsFor(medium, extension).length > 0;
}
