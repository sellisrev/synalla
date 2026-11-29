// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Signing a posted need (REQUEST, kind 8446). A need is public on the relays, so it must not be signed by the agent's
// own key: anyone could then list every need one person ever posted and build a profile of them. Each need gets a
// fresh one-time key instead; offers answer that key, and only the owner's agent, which keeps the secret key with the
// need, can read sealed replies to it. The identity key is never accepted here.

import { generateSecretKey, getPublicKey, signEvent } from './event.ts';
import type { NostrEvent } from './event.ts';
import type { RequestTemplate } from './askaround.ts';

export interface SignedRequest {
  event: NostrEvent;
  /** The one-time secret key: keep it with the need to open replies; never reuse it for another need. */
  secretKey: string;
}

/**
 * Sign a need built by `buildRequest` with a fresh one-time key. `identityPubkeys` are the owner's long-lived keys;
 * the call throws if the fresh key were one of them (it cannot happen by chance; the check guards against a caller
 * that swaps the key generator).
 */
export function signRequest(template: RequestTemplate, identityPubkeys: readonly string[] = [], keygen: () => string = generateSecretKey): SignedRequest {
  if (!template || template.kind !== 8446) throw new TypeError('signRequest takes a REQUEST template (kind 8446) from buildRequest');
  const secretKey = keygen();
  const pub = getPublicKey(secretKey);
  if (identityPubkeys.includes(pub)) throw new Error('a need must never be signed with an identity key');
  return { event: signEvent(template, secretKey), secretKey };
}
