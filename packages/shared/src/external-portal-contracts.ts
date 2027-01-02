export const CLUSTER_EXTERNAL_PORTAL_SECTIONS = [
  "overview",
  "timeline",
  "delivery",
  "library",
  "tickets",
  "reviews",
  "threads",
] as const;

export type ClusterExternalPortalSection = (typeof CLUSTER_EXTERNAL_PORTAL_SECTIONS)[number];

export const CLUSTER_EXTERNAL_PORTAL_DEFAULT_SECTIONS: readonly ClusterExternalPortalSection[] = ["overview", "library"] as const;

export const CLUSTER_EXTERNAL_PORTAL_SECTION_LABELS: Readonly<Record<ClusterExternalPortalSection, string>> = {
  overview: "Overview",
  timeline: "Timeline & milestones",
  delivery: "Builds & releases",
  library: "Library & deliverables",
  tickets: "Tickets",
  reviews: "Reviews",
  threads: "Comments & threads",
};

const CLUSTER_EXTERNAL_PORTAL_SECTION_SET = new Set<string>(CLUSTER_EXTERNAL_PORTAL_SECTIONS);
export function isClusterExternalPortalSection(value: unknown): value is ClusterExternalPortalSection {
  return typeof value === "string" && CLUSTER_EXTERNAL_PORTAL_SECTION_SET.has(value);
}

export function normalizeClusterExternalPortalSections(values: readonly unknown[] | null | undefined): ClusterExternalPortalSection[] {
  if (!Array.isArray(values)) return [];
  const normalized: ClusterExternalPortalSection[] = [];
  for (const rawValue of values) {
    const raw = typeof rawValue === "string" ? rawValue.trim().toLowerCase() : "";
    if (!isClusterExternalPortalSection(raw) || normalized.includes(raw)) continue;
    const value = raw;
    normalized.push(value);
  }
  return normalized;
}

// ---------------------------------------------------------------------------
// Account types and the external portal.

export const CLUSTER_ACCOUNT_TYPES = ["employee", "contractor", "client", "guest"] as const;
export type ClusterAccountType = (typeof CLUSTER_ACCOUNT_TYPES)[number];
export type ClusterPortalAudience = "contractor" | "client" | "player";

/** What each account type is for. Employees use Cluster itself; everyone
 *  else signs in to a portal and never reaches studio tools. */
export const CLUSTER_ACCOUNT_TYPE_INFO: Readonly<Record<ClusterAccountType, { label: string; plural: string; description: string; portal: ClusterPortalAudience | null; requiresExpiry: boolean; readOnly: boolean }>> = {
  employee: { label: "Employee", plural: "Employees", description: "Studio member. Uses Cluster.", portal: null, requiresExpiry: false, readOnly: false },
  contractor: { label: "Contractor", plural: "Contractors", description: "Works on the projects they're on through the contractor portal.", portal: "contractor", requiresExpiry: true, readOnly: false },
  client: { label: "Client", plural: "Clients", description: "Works with the studio through the client portal.", portal: "client", requiresExpiry: true, readOnly: false },
  guest: { label: "Guest", plural: "Guests", description: "Short-term, view-only access to the projects they're on, through the contractor portal.", portal: "contractor", requiresExpiry: true, readOnly: true },
};

export function clusterAccountType(value: unknown): ClusterAccountType {
  return (CLUSTER_ACCOUNT_TYPES as readonly string[]).includes(String(value)) ? value as ClusterAccountType : "employee";
}
export function clusterAccountPortal(accountType: unknown): ClusterPortalAudience | null {
  return CLUSTER_ACCOUNT_TYPE_INFO[clusterAccountType(accountType)].portal;
}

export const CLUSTER_CONTRACTOR_PORTAL_FEATURES = ["work", "forms", "files", "time", "calendar", "announcements"] as const;
export type ClusterContractorPortalFeature = (typeof CLUSTER_CONTRACTOR_PORTAL_FEATURES)[number];
export const CLUSTER_CONTRACTOR_PORTAL_FEATURE_INFO: Readonly<Record<ClusterContractorPortalFeature, { label: string; description: string }>> = {
  work: { label: "Work", description: "Cards and tickets assigned to them, and marking them done." },
  forms: { label: "Forms", description: "Forms sent to them." },
  files: { label: "Files", description: "Browse, download and add to their projects' files." },
  time: { label: "Time", description: "Clock in and out, and this week's hours." },
  calendar: { label: "Calendar", description: "Due dates for their work." },
  announcements: { label: "Announcements", description: "Announcements addressed to them." },
};

export type ClusterPortalSiteSettings = { enabled: boolean; host: string };

export type ClusterFaqEntry = { question: string; answer: string };
export type ClusterTicketTypeSwitches = { bug: boolean; idea: boolean; support: boolean };
export const CLUSTER_CONTACT_REASONS = [{ key: "business", label: "Business" }, { key: "press", label: "Press" }, { key: "creator", label: "Creator" }, { key: "legal", label: "Legal" }, { key: "other", label: "Something else" }] as const;
export type ClusterContactReasonKey = (typeof CLUSTER_CONTACT_REASONS)[number]["key"];
export type ClusterTicketRoute = { kind: "user" | "team" | "department"; id: string };
/** Where a button at the top of the player portal can go. */
export const CLUSTER_PORTAL_BUTTON_PAGES = { join: "Join us", contact: "Contact", bug: "Report a bug", idea: "Share an idea", support: "Get help" } as const;
export type ClusterPortalButtonPage = keyof typeof CLUSTER_PORTAL_BUTTON_PAGES;
export type ClusterPortalButton = {
  /** Without one, the name of where it goes. */
  label: string;
  icon: string | null;
  look: "filled" | "plain" | "icon";
  color: string | null;
  to: ClusterPortalButtonPage | "project" | "form" | "link";
  /** The project, the form, or the address. */
  target: string;
};
export const CLUSTER_PORTAL_BUTTON_LIMIT = 8;
/** What the player portal shows and takes. */
export type ClusterPlayerPortalSettings = ClusterPortalSiteSettings & {
  tagline: string;
  buttons: ClusterPortalButton[];
  featuredProjectId: string | null;
  faq: ClusterFaqEntry[];
  types: ClusterTicketTypeSwitches;
  requireSupportEmail: boolean;
  /** Players can get an email when a public bug or idea moves. */
  follows: boolean;
  paused: boolean;
  pausedMessage: string;
  blockedWords: string[];
  /** The studio's own application, on a page of its own. */
  join: { enabled: boolean; formId: string | null; /** People already in the studio can't apply. */ outsideOnly: boolean; coverItemId: string | null; intro: string; lookingFor: string; nextSteps: string };
  /** Other forms anyone can fill in. */
  forms: string[];
  contact: { enabled: boolean; replyTime: string; reasons: Array<{ key: ClusterContactReasonKey; enabled: boolean; route: ClusterTicketRoute | null }> };
};
export type ClusterExternalPortalSettings = {
  contractor: ClusterPortalSiteSettings & { features: ClusterContractorPortalFeature[] };
  client: ClusterPortalSiteSettings;
  player: ClusterPlayerPortalSettings;
};

/** What the player portal shows about one project. */
export type ClusterProjectPublicPage = {
  summary: string;
  coverItemId: string | null;
  logoItemId: string | null;
  videoUrl: string;
  screenshots: string[];
  buyUrl: string;
  buyLabel: string;
  links: Array<{ label: string; url: string }>;
  faq: ClusterFaqEntry[];
  versions: string[];
  platforms: string[];
  types: ClusterTicketTypeSwitches;
  /** Bugs and ideas wait for the studio before they show. */
  checkFirst: boolean;
};

const PORTAL_BUTTONS: ClusterPortalButton[] = [{ label: "", icon: null, look: "filled", color: null, to: "join", target: "" }, { label: "", icon: null, look: "plain", color: null, to: "contact", target: "" }];

export const CLUSTER_EXTERNAL_PORTAL_DEFAULTS: ClusterExternalPortalSettings = {
  contractor: { enabled: true, host: "", features: ["work", "forms", "files", "time", "announcements"] },
  client: { enabled: false, host: "" },
  player: {
    enabled: false, host: "", tagline: "", buttons: PORTAL_BUTTONS, featuredProjectId: null, faq: [], types: { bug: true, idea: true, support: true }, requireSupportEmail: true, follows: true, paused: false, pausedMessage: "", blockedWords: [],
    join: { enabled: false, formId: null, outsideOnly: true, coverItemId: null, intro: "", lookingFor: "", nextSteps: "" }, forms: [],
    contact: { enabled: false, replyTime: "", reasons: CLUSTER_CONTACT_REASONS.map(({ key }) => ({ key, enabled: true, route: null })) },
  },
};

const text = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const ref = (value: unknown) => typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : null;
const list = <T>(value: unknown, max: number, read: (entry: any) => T | null) => (Array.isArray(value) ? value : []).map(read).filter((entry): entry is T => entry !== null && entry !== "").slice(0, max);
const faq = (value: unknown) => list<ClusterFaqEntry>(value, 40, (entry) => text(entry?.question, 200) && text(entry?.answer, 4000) ? { question: text(entry.question, 200), answer: text(entry.answer, 4000) } : null);
const types = (value: any): ClusterTicketTypeSwitches => ({ bug: value?.bug !== false, idea: value?.idea !== false, support: value?.support !== false });
/** An https address, or nothing. */
export function publicWebAddress(value: unknown) {
  const raw = text(value, 500);
  if (!raw) return "";
  try { const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); return ["https:", "http:"].includes(url.protocol) && url.hostname.includes(".") ? url.toString() : ""; } catch { return ""; }
}

/** A button that has somewhere to go, or nothing. */
function portalButton(input: any): ClusterPortalButton | null {
  const page = Object.hasOwn(CLUSTER_PORTAL_BUTTON_PAGES, String(input?.to)), target = input?.to === "link" ? publicWebAddress(input.target) : input?.to === "project" || input?.to === "form" ? ref(input.target) || "" : "";
  if (!page && !target) return null;
  return {
    label: text(input.label, 30), icon: /^[a-z0-9:_-]{1,120}$/i.test(String(input.icon || "")) ? String(input.icon) : null,
    look: input.look === "plain" || (input.look === "icon" && input.icon) ? input.look : "filled", color: /^#[0-9a-f]{6}$/i.test(String(input.color || "")) ? String(input.color).toLowerCase() : null, to: input.to, target,
  };
}
/** Every form people without an account can fill in: the ones offered, the ones behind a button, and the application. */
export function playerPortalForms({ forms, buttons, join }: Pick<ClusterPlayerPortalSettings, "forms" | "buttons" | "join">) {
  return [...new Set([...forms, ...buttons.filter((button) => button.to === "form").map((button) => button.target), ...(join.enabled && join.formId ? [join.formId] : [])])];
}

function normalizePlayerPortal(input: any): Omit<ClusterPlayerPortalSettings, "enabled" | "host"> {
  const route = (value: any): ClusterTicketRoute | null => ["user", "team", "department"].includes(value?.kind) && ref(value?.id) ? { kind: value.kind, id: ref(value.id)! } : null;
  return {
    tagline: text(input?.tagline, 200), buttons: Array.isArray(input?.buttons) ? list(input.buttons, CLUSTER_PORTAL_BUTTON_LIMIT, portalButton) : PORTAL_BUTTONS.map((button) => ({ ...button })), featuredProjectId: ref(input?.featuredProjectId), faq: faq(input?.faq), types: types(input?.types),
    requireSupportEmail: input?.requireSupportEmail !== false, follows: input?.follows !== false, paused: input?.paused === true, pausedMessage: text(input?.pausedMessage, 300),
    blockedWords: [...new Set(list<string>(input?.blockedWords, 300, (entry) => text(entry, 60).toLowerCase()))],
    join: { enabled: input?.join?.enabled === true, formId: ref(input?.join?.formId), outsideOnly: input?.join?.outsideOnly !== false, coverItemId: ref(input?.join?.coverItemId), intro: text(input?.join?.intro, 2000), lookingFor: text(input?.join?.lookingFor, 4000), nextSteps: text(input?.join?.nextSteps, 2000) },
    forms: [...new Set(list<string>(input?.forms, 30, (entry) => ref(entry)))],
    contact: { enabled: input?.contact?.enabled === true, replyTime: text(input?.contact?.replyTime, 120), reasons: CLUSTER_CONTACT_REASONS.map(({ key }) => { const saved = (Array.isArray(input?.contact?.reasons) ? input.contact.reasons : []).find((entry: any) => entry?.key === key); return { key, enabled: saved?.enabled !== false, route: route(saved?.route) }; }) },
  };
}

export function normalizeProjectPublicPage(value: unknown): ClusterProjectPublicPage {
  const input = (typeof value === "string" ? (() => { try { return JSON.parse(value); } catch { return {}; } })() : value) as any || {};
  return {
    summary: text(input.summary, 600), coverItemId: ref(input.coverItemId), logoItemId: ref(input.logoItemId), videoUrl: publicWebAddress(input.videoUrl), screenshots: [...new Set(list<string>(input.screenshots, 12, (entry) => ref(entry)))],
    buyUrl: publicWebAddress(input.buyUrl), buyLabel: text(input.buyLabel, 40), links: list(input.links, 12, (entry) => publicWebAddress(entry?.url) ? { label: text(entry?.label, 40), url: publicWebAddress(entry.url) } : null),
    faq: faq(input.faq), versions: [...new Set(list<string>(input.versions, 40, (entry) => text(entry, 40)))], platforms: [...new Set(list<string>(input.platforms, 20, (entry) => text(entry, 40)))], types: types(input.types), checkFirst: input.checkFirst === true,
  };
}

/** A host name, lower-cased, without scheme, path or port. Empty when unset. */
export function normalizePortalHost(value: unknown) {
  const raw = String(value || "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").split(/[/?#]/)[0].replace(/:\d+$/, "");
  return /^[a-z0-9.-]{1,253}$/.test(raw) && raw.includes(".") || raw === "localhost" ? raw : "";
}

export function normalizeExternalPortalSettings(value: unknown): ClusterExternalPortalSettings {
  const input = (typeof value === "string" ? (() => { try { return JSON.parse(value); } catch { return {}; } })() : value) as any || {};
  const site = (key: ClusterPortalAudience) => ({
    enabled: typeof input?.[key]?.enabled === "boolean" ? input[key].enabled : CLUSTER_EXTERNAL_PORTAL_DEFAULTS[key].enabled,
    host: normalizePortalHost(input?.[key]?.host),
  });
  const features = Array.isArray(input?.contractor?.features)
    ? CLUSTER_CONTRACTOR_PORTAL_FEATURES.filter((feature) => input.contractor.features.includes(feature))
    : [...CLUSTER_EXTERNAL_PORTAL_DEFAULTS.contractor.features];
  return { contractor: { ...site("contractor"), features }, client: site("client"), player: { ...site("player"), ...normalizePlayerPortal(input?.player) } };
}

/** Which portals a host serves. Portals without their own host are served on
 *  the main address under /portal; several portals may share one host. */
export function portalAudiencesForHost(settings: ClusterExternalPortalSettings, host: string): ClusterPortalAudience[] {
  const normalized = normalizePortalHost(host);
  if (!normalized) return [];
  return (["contractor", "client", "player"] as const).filter((key) => settings[key].enabled && settings[key].host === normalized);
}
