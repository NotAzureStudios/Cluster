/** A picture being searched with: one from outside the Library (data) or one already in it (itemId). */
export type LibraryPictureQuery = { label: string; thumbnailUrl: string | null; data?: string; itemId?: string };

const SENT_PIXELS = 512;
const MAX_ORIGINAL_BYTES = 11 * 1024 * 1024;

/** The model looks at 224 pixels, so a small copy finds the same pictures and a phone photo sends in an instant. */
export async function pictureQueryFromFile(file: Blob, name = "Pasted picture"): Promise<LibraryPictureQuery> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (bitmap) {
    const scale = Math.min(1, SENT_PIXELS / Math.min(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (context) {
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      const data = canvas.toDataURL("image/jpeg", 0.9);
      return { label: name, thumbnailUrl: data, data };
    }
  }
  // A format this browser can't draw, like TIFF. The server may still read it.
  if (!file.type.startsWith("image/") || file.size > MAX_ORIGINAL_BYTES) throw new Error("That picture couldn't be read. Try a JPEG or PNG.");
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("That picture couldn't be read."));
    reader.readAsDataURL(file);
  });
  return { label: name, thumbnailUrl: null, data };
}
