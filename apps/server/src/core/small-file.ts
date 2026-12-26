import fs from "node:fs/promises";
import path from "node:path";

/** One small JSON file: missing is `null`, and a write never leaves half of one. */
export async function readSmallFile<T>(file: string): Promise<T | null> {
  try { return JSON.parse(await fs.readFile(file, "utf8")) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

export async function writeSmallFile(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(`${file}.next`, JSON.stringify(value), { mode: 0o600 });
  await fs.rename(`${file}.next`, file);
}
