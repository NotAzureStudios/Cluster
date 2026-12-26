/** The address the desktop app opens to sign in: its challenge, and nothing secret. */
export const desktopSignInChallenge = (hash = window.location.hash) => /^#desktop-sign-in\/([A-Za-z0-9_-]{43})$/.exec(hash)?.[1] || null;
