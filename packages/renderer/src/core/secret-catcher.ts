/** Whether a message seems to carry a password, key or token. */
export function looksLikeSecret(text: string) {
  if (/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bAKIA[0-9A-Z]{16}\b|\bxox[abpr]-[A-Za-z0-9-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bAIza[\w-]{35}\b|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/.test(text)) return true;
  const named = /\b(?:password|passwort|passcode|pass|pwd|pw|pin|secret|api[ _-]?key|token|login)\b\s*(?:is|=|:|->)\s*["'`]?(\S{4,})/i.exec(text)?.[1];
  // "the password is wrong" isn't one; something with digits or signs in it probably is.
  return Boolean(named && !/^https?:/i.test(named) && (/\d/.test(named) || /[^\w\s.,!?'"]/.test(named.replace(/[.,!?'"`]+$/, ""))));
}
