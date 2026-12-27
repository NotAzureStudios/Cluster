import { foldPictureText, normalizeSearchText, parseMediaQuery, parseTakenWindow, parseTimeOfDay, type MediaQuery } from "@cluster/shared";

// The one translation of what someone typed into a Library query. The Library
// listing, picture search, select-all-matching and smart collections share it.

const NOTHING = { id: { in: [] as string[] } };
const media = (where: any) => ({ mediaInfo: { is: where } });
const contains = (value: string) => ({ contains: value, mode: "insensitive" as const });

/** Tags are singular ("dog"), so "dogs" has to find them too. */
function tagForms(word: string) {
  const tag = word.toLowerCase().trim();
  return [...new Set([tag, tag.replace(/s$/, ""), tag.replace(/es$/, ""), tag.replace(/ies$/, "y")])].filter(Boolean);
}

/** Words in the picture. The forgiving match needs four letters, or it would find them across any two words. */
function pictureTextClauses(value: string) {
  const folded = foldPictureText(value);
  return [media({ pictureText: contains(value) }), ...(folded.length >= 4 ? [media({ pictureTextSearch: { contains: folded } })] : [])];
}

function wordClause(word: string) {
  const place = normalizeSearchText(word);
  return { OR: [
    ...["title", "body", "previewText", "tags", "externalUrl", "originalName", "metadata"].map((field) => ({ [field]: contains(word) })),
    media({ autoTags: { hasSome: tagForms(word) } }),
    media({ camera: contains(word) }),
    ...pictureTextClauses(word),
    ...(place ? [media({ placeSearch: { contains: ` ${place}` } })] : []),
  ] };
}

/** taken:, time:, place:, camera:, tag:, text:, has: and missing:. A value that means nothing matches nothing. */
export function libraryFilterClauses(filters: MediaQuery["filters"], now = new Date()): any[] {
  const has = (value: string) => {
    const field = value.toLowerCase();
    if (["location", "place", "gps"].includes(field)) return media({ latitude: { not: null } });
    if (["date", "taken"].includes(field)) return media({ takenAt: { not: null } });
    if (field === "time") return media({ takenMinute: { not: null } });
    if (field === "camera") return media({ camera: { not: null } });
    if (field === "text") return media({ pictureText: { not: null } });
    if (["tag", "tags"].includes(field)) return { OR: [{ tags: { not: "[]" } }, media({ autoTags: { isEmpty: false } })] };
    return null;
  };
  return [
    ...(filters.taken || []).map((value) => { const window = parseTakenWindow(value, now); return window ? media({ takenAt: { gte: new Date(window.start), lte: new Date(window.end) } }) : NOTHING; }),
    ...(filters.time || []).map((value) => {
      const window = parseTimeOfDay(value);
      if (!window) return NOTHING;
      const after = { takenMinute: { gte: window.start } }; const before = { takenMinute: { lt: window.end } };
      return media(window.start < window.end ? { AND: [after, before] } : { OR: [after, before] });
    }),
    ...(filters.place || []).map((value) => { const words = normalizeSearchText(value).split(" ").filter(Boolean); return words.length ? media({ AND: words.map((word) => ({ placeSearch: { contains: ` ${word}` } })) }) : NOTHING; }),
    ...(filters.camera || []).map((value) => media({ OR: [{ camera: contains(value) }, { lens: contains(value) }] })),
    ...(filters.tag || []).map((value) => ({ OR: [{ tags: contains(value) }, media({ autoTags: { hasSome: tagForms(value) } })] })),
    ...(filters.text || []).map((value) => ({ OR: pictureTextClauses(value) })),
    ...(filters.has || []).map((value) => has(value) || NOTHING),
    ...(filters.missing || []).map((value) => { const clause = has(value); return clause ? { NOT: clause } : NOTHING; }),
  ];
}

/** Everything typed: each word has to be found somewhere, and every filter has to hold. */
export function librarySearchClauses(raw: string, now = new Date()): any[] {
  const query = parseMediaQuery(raw);
  const filters = libraryFilterClauses(query.filters, now);
  if (!query.words.length) return filters;
  const everyWord = { AND: query.words.map(wordClause) };
  // "group of people" and "game screenshot" are single tags.
  return [...filters, query.words.length > 1 ? { OR: [everyWord, media({ autoTags: { hasSome: tagForms(query.text) } })] } : everyWord];
}
