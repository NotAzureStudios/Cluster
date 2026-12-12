import { api } from "./api";
import { createWebAuthnCredential, requireWebAuthnBrowserOrigin } from "./webauthn-client";

/**
 * Adds a passkey to the signed-in account. The first passkey also turns on
 * two-step sign-in, so the server returns recovery codes the person must keep.
 */
export async function addPasskey(stillCurrent: () => boolean = () => true) {
  requireWebAuthnBrowserOrigin();
  const start = await api<{ ok: boolean; publicKey: any }>("/api/auth/mfa/passkeys/enroll/start", { method: "POST", body: JSON.stringify({}) });
  if (!stillCurrent()) throw new Error("The account changed. Try again.");
  const credential = await createWebAuthnCredential(start.publicKey);
  // Don't finish for a different account if the person switched while the prompt was open.
  if (!stillCurrent()) throw new Error("The account changed. Try again.");
  return api<{ ok: boolean; factor: { id: string; attachment?: string | null }; recoveryCodes?: string[] }>("/api/auth/mfa/passkeys/enroll/verify", { method: "POST", body: JSON.stringify({ credential }) });
}

/** Set after a password sign-in, so the app can offer a passkey once it opens. */
export const PASSKEY_OFFER_FLAG = "cluster.passkeyOffer";
export const passkeyOfferDismissedKey = (userId: string) => `cluster.passkeyOffer.dismissed.${userId}`;
