/** /legal/privacy or /legal/terms: shown to anyone, before sign-in. */
export function publicLegalDocument(): "privacy" | "terms" | null {
  const match = /^\/legal\/(privacy|terms)\/?$/.exec(window.location.pathname);
  return match ? match[1] as "privacy" | "terms" : null;
}
