import { api } from "./api";
import { createWebAuthnCredential, getWebAuthnCredential, requireWebAuthnBrowserOrigin } from "./webauthn-client";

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

/** A passkey in place of the PIN for one action. */
export async function passkeyProof(purpose: string) {
  const start = await api<{ challenge: string; publicKey: any }>("/api/auth/passkey-proof/start", { method: "POST", body: JSON.stringify({ purpose }) });
  return (await api<{ proof: string }>("/api/auth/passkey-proof/verify", { method: "POST", body: JSON.stringify({ challenge: start.challenge, credential: await getWebAuthnCredential(start.publicKey) }) })).proof;
}

/** Set after a password sign-in, so the app can offer a passkey once it opens. */
export const PASSKEY_OFFER_FLAG = "cluster.passkeyOffer";
export const passkeyOfferDismissedKey = (userId: string) => `cluster.passkeyOffer.dismissed.${userId}`;
