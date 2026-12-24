/* Network and Node errors in words. The original text stays in the diagnostics a person can copy. */
const SERVICES: Array<[RegExp, string]> = [
  [/google|youtube/i, "Google"], [/github/i, "GitHub"], [/discord/i, "Discord"], [/steam/i, "Steam"], [/epicgames/i, "Epic Games"],
];

function serviceIn(text: string) {
  const host = /\b((?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?\b/i.exec(text)?.[1];
  return SERVICES.find(([pattern]) => pattern.test(host || ""))?.[1] || host || "the other service";
}

export function plainErrorText(text: string) {
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|ENETUNREACH|EHOSTUNREACH/.test(text)) return `The server can't reach ${serviceIn(text)}. Check its internet connection.`;
  if (/ECONNREFUSED/.test(text)) return `Nothing answered at ${serviceIn(text)}. It may be stopped.`;
  if (/ETIMEDOUT|ESOCKETTIMEDOUT|UND_ERR_\w*TIMEOUT/.test(text)) return `No answer from ${serviceIn(text)} in time. Try again.`;
  if (/ECONNRESET|EPIPE|socket hang up/i.test(text)) return `The connection to ${serviceIn(text)} dropped. Try again.`;
  if (/CERT_|SELF_SIGNED|UNABLE_TO_VERIFY|certificate has expired/i.test(text)) return `The security certificate for ${serviceIn(text)} isn't valid.`;
  if (/^(TypeError: )?(fetch failed|Failed to fetch|Load failed|NetworkError\b.*)$/i.test(text.trim())) return "Couldn't connect. Try again.";
  if (/invalid_grant/i.test(text)) return "Google access has expired. Connect the account again.";
  if (/ENOSPC/.test(text)) return "The server is out of disk space.";
  if (/Unexpected (token|end of JSON)/i.test(text)) return "The reply couldn't be read. Try again.";
  return text;
}
