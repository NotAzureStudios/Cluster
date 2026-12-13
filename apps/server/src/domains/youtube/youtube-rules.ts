/**
 * Rules, not AI: comment flags, repeated phrases and the pre-publish checklist.
 * Every result can be explained by the rule that produced it.
 */

const QUESTION_START = /^(how|what|why|when|where|which|who|can|could|does|do|did|is|are|was|will|would|should|any)\b/i;
const REQUEST = /\b(can|could|would|will) you (please )?(make|do|show|cover|try|explain|teach)\b|\bplease (make|do|show|cover|add)\b|\b(make|do) (a|another) (video|tutorial|part)\b|\btutorial (on|for|about)\b|\bpart ?(2|two|ii)\b|\bnext video\b|\b(would|i'?d) love (to see|a video)\b|\byou should (make|do|try|cover)\b|\bhow about (a|making|doing)\b|\bvideo (on|about) /i;

export function commentFlags(text: string) {
  const clean = text.trim();
  const flags: string[] = [];
  if (clean.includes("?") || QUESTION_START.test(clean)) flags.push("question");
  if (REQUEST.test(clean)) flags.push("request");
  return flags;
}

const STOP = new Set("a an the and or but so to of in on at for with from by is are was were be been it its this that these those i you he she we they me my your our their just very really too also not no yes can could would will do does did have has had what how why when where which who if then than there here as about into out up down over more most some any all one get got like make made video videos".split(" "));

/** Phrases (two or three words) that several different people wrote. */
export function repeatedPhrases(comments: Array<{ text: string; authorChannelId?: string | null; authorName?: string }>, limit = 12) {
  const people = new Map<string, Set<string>>();
  for (const comment of comments) {
    const author = comment.authorChannelId || comment.authorName || "";
    const words = comment.text.toLowerCase().replace(/https?:\/\/\S+/g, " ").match(/[\p{L}\p{N}']+/gu) || [];
    const seen = new Set<string>();
    for (const size of [2, 3]) {
      for (let index = 0; index + size <= words.length; index += 1) {
        const gram = words.slice(index, index + size);
        if (STOP.has(gram[0]) || STOP.has(gram[size - 1]) || gram.some((word) => word.length < 2)) continue;
        seen.add(gram.join(" "));
      }
    }
    for (const phrase of seen) {
      const set = people.get(phrase) || new Set<string>();
      set.add(author);
      people.set(phrase, set);
    }
  }
  const ranked = [...people].map(([phrase, authors]) => ({ phrase, people: authors.size })).filter((entry) => entry.people >= 2)
    .sort((a, b) => b.people - a.people || b.phrase.split(" ").length - a.phrase.split(" ").length || a.phrase.localeCompare(b.phrase));
  // A three-word phrase covers the two-word phrases inside it when as many people wrote it.
  return ranked.filter((entry, _, all) => !all.some((other) => other !== entry && other.people >= entry.people && other.phrase.includes(entry.phrase))).slice(0, limit);
}

export type Check = { key: string; label: string; state: "pass" | "warn" | "fail" | "info"; detail: string };

/** Description timestamps as YouTube reads them for chapters. */
export function chapterStarts(description: string) {
  const starts: number[] = [];
  for (const line of description.split(/\r?\n/)) {
    const match = line.match(/(?:^|\s)\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?(?=\s|$)/);
    if (!match) continue;
    const parts = match[1].split(":").map(Number);
    starts.push(parts.reduce((total, part) => total * 60 + part, 0));
  }
  return starts;
}

/** YouTube's own chapter rules: start at 0:00, at least three, each at least ten seconds long. */
export function chapterCheck(description: string, durationSeconds: number | null): Check {
  const starts = chapterStarts(description);
  const label = "Chapters";
  if (!starts.length) return { key: "chapters", label, state: durationSeconds && durationSeconds >= 600 ? "warn" : "info", detail: "None. Timestamps in the description add chapters." };
  if (starts[0] !== 0) return { key: "chapters", label, state: "fail", detail: "The first timestamp must be 0:00." };
  if (starts.length < 3) return { key: "chapters", label, state: "fail", detail: "YouTube needs at least three timestamps." };
  for (let index = 1; index < starts.length; index += 1) {
    if (starts[index] <= starts[index - 1]) return { key: "chapters", label, state: "fail", detail: "Timestamps must go in order." };
    if (starts[index] - starts[index - 1] < 10) return { key: "chapters", label, state: "fail", detail: "Each chapter must be at least 10 seconds." };
  }
  if (durationSeconds && starts.at(-1)! >= durationSeconds) return { key: "chapters", label, state: "fail", detail: "A timestamp is past the end of the video." };
  return { key: "chapters", label, state: "pass", detail: `${starts.length} chapters.` };
}

export function prePublishChecklist(video: { title: string; description: string | null; tags: string[]; durationSeconds: number | null; madeForKids: boolean | null; hasCaptions: boolean | null; privacyStatus: string | null; publishAt: Date | string | null }): Check[] {
  const title = video.title.trim(), description = (video.description || "").trim();
  const letters = title.replace(/[^\p{L}]/gu, "");
  const upper = letters ? letters.replace(/[^\p{Lu}]/gu, "").length / letters.length : 0;
  const firstLine = description.split(/\r?\n/).find((line) => line.trim()) || "";
  const hashtags = description.match(/(^|\s)#[\p{L}\p{N}_]+/gu) || [];
  const tagChars = video.tags.reduce((total, tag) => total + tag.length + (tag.includes(" ") ? 2 : 0), 0) + Math.max(0, video.tags.length - 1);
  const checks: Check[] = [
    title.length > 100 ? { key: "title", label: "Title", state: "fail", detail: `${title.length} of 100 characters.` }
      : title.length > 70 ? { key: "title", label: "Title", state: "warn", detail: `${title.length} characters. Search cuts it off after about 70.` }
      : { key: "title", label: "Title", state: "pass", detail: `${title.length} characters.` },
    ...(letters.length >= 8 && upper > 0.6 ? [{ key: "caps", label: "Capitals", state: "warn" as const, detail: "Mostly capitals." }] : []),
    !description ? { key: "description", label: "Description", state: "warn", detail: "Empty." }
      : /^https?:\/\//i.test(firstLine.trim()) ? { key: "description", label: "Description", state: "warn", detail: "Starts with a link. The first line shows in search." }
      : { key: "description", label: "Description", state: "pass", detail: `${description.length} characters.` },
    chapterCheck(description, video.durationSeconds),
    tagChars > 500 ? { key: "tags", label: "Tags", state: "fail", detail: `${tagChars} of 500 characters.` }
      : { key: "tags", label: "Tags", state: video.tags.length ? "pass" : "info", detail: video.tags.length ? `${video.tags.length} tag${video.tags.length === 1 ? "" : "s"}, ${tagChars} of 500 characters.` : "None." },
    hashtags.length > 15 ? { key: "hashtags", label: "Hashtags", state: "fail", detail: `${hashtags.length}. Over 15 and YouTube ignores them all.` }
      : { key: "hashtags", label: "Hashtags", state: "info", detail: hashtags.length ? `${hashtags.length}. The first three show above the title.` : "None." },
    { key: "captions", label: "Captions", state: video.hasCaptions ? "pass" : "info", detail: video.hasCaptions ? "Uploaded." : "Automatic only." },
    { key: "audience", label: "Audience", state: video.madeForKids == null ? "warn" : "pass", detail: video.madeForKids == null ? "Not set." : video.madeForKids ? "Made for kids." : "Not made for kids." },
  ];
  const visibility = String(video.privacyStatus || "");
  checks.push({ key: "visibility", label: "Visibility", state: "info",
    detail: video.publishAt && visibility === "private" ? "Scheduled." : visibility ? visibility.charAt(0).toUpperCase() + visibility.slice(1) + "." : "Unknown." });
  return checks;
}
