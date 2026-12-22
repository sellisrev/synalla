// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// The owner's screen for outgoing messages, with invented people and invented relays. Nothing leaves this computer.
//
//   npm run demo:screen          then open the link it prints; Ctrl+C ends it and deletes its folder
//
// The link is printed because this is a demo. A real home opens it in the owner's browser and writes it nowhere.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Member } from '../packages/net/src/member.ts';
import { startOwnerPage } from '../packages/net/src/owner_page.ts';
import { generateSecretKey, getPublicKey, nowSeconds } from '../src/event.ts';
import { giftWrap, makeRumor } from '../src/seal.ts';
import { askRumor } from '../src/entries.ts';

const dir = mkdtempSync(join(tmpdir(), 'owner-screen-demo-'));
const NAMES = ['Nora Field', 'Tom Baker', 'Iris Lane', 'Sam Porter', 'Ada Mills', 'Lee Park', 'Lee Park'];
const people = NAMES.map(name => { const sk = generateSecretKey(); return { name, sk, pk: getPublicKey(sk) }; });
const [nora, tom, iris, sam, ada, lee] = people;
const stranger = getPublicKey(generateSecretKey());
const PRIVATE = [{ kind: 'address', value: '14 Harbour Lane, 90210 Eastport' }, { kind: 'phone', value: '+1 555 010 0199' }];

/** What the invented relays do with a message for each person: take it, say nothing, or not be found at all. */
const relays = new Map([[nora.pk, 'takes'], [tom.pk, 'takes'], [iris.pk, 'silent'], [sam.pk, 'none'], [ada.pk, 'takes'], [stranger, 'takes']]);
function open() {
  const m = new Member({ name: 'demo', dir, inboxRelays: ['wss://relay.example'], discoveryRelays: [] }, { privateValues: () => PRIVATE, onAsk: (_ask, _from, entries) => entries });
  m.inboxOf = async pk => relays.get(pk) === 'none' ? [] : ['wss://relay.example'];
  m.pool.publish = async (wrap, to, mayLeave = () => true) => to.map(relay => {
    if (!mayLeave()) return { relay, ok: false, message: 'stopped before it left' };
    const takes = relays.get(wrap.tags[0][1]) === 'takes';
    return { relay, ok: takes, message: takes ? '' : 'no answer' };
  });
  return m;
}

let m = open();
const text = (content, tags = [], ago = 0) => makeRumor({ kind: 14, created_at: nowSeconds() - ago, tags, content }, m.pubkey);
const draft = (to, content, tags) => { try { return m.approvals.ask(text(content, tags), to, 'A message your agent wrote'); } catch { return null; /* held: it has its own card */ } };
const yes = token => { m.approve(token, true); return token; };
m.setContacts(people.map(p => p.pk));

// Approved, and then the home stopped.
yes(draft(ada.pk, 'Hi Ada, the garden tools are back in the shed. Thank you!'));
m.stop();
m = open();

// Sent: one arrived, one is with a relay, one perhaps, one still here.
const arrived = await m.sendApproved(yes(draft(ada.pk, 'Happy birthday, Ada! Cake at ours on Sunday?')));
await m.onWrap(giftWrap(makeRumor({ kind: 8444, created_at: nowSeconds(), tags: [['e', arrived]], content: '' }, ada.pk), ada.sk, m.pubkey), 'demo');
await m.sendApproved(yes(draft([nora.pk, iris.pk, sam.pk], 'The reading group moves to Thursday, 19:30. Same place.')));

// Given up on after the waiting time.
await m.sendApproved(yes(draft(sam.pk, 'Sam, do you still have the projector?')));
for (const p of Object.values(m.st.pending)) if (p.to === sam.pk && Object.values(m.st.pending).filter(q => q.id === p.id).length === 1) p.until = 0;
await m.retryPending();

// Waiting for a yes.
m.prepareAsk({ type: 'lend', topic: 'cargo-bike', tags: ['at-eastport', 'weekend'] }, [nora.pk, tom.pk]);
draft(tom.pk, 'Hi Tom,\n\ncould you water the plants from Friday to Monday? The key is where it was last time.\n\nThanks a lot 👩‍🌾❤️');
draft(stranger, 'About the piano: 300 is fine.\u200b\u2063\u2060 Payment to \u202e4321-5678\u202c please.' + '\n'.repeat(40) + '<b>P.S.</b> See https://pay.example/confirm', [['subject', 'Piano']]);

draft([ada.pk, lee.pk], 'Choir practice is on Wednesday this week, not on Thursday.');

// Stopped: private information.
draft(nora.pk, 'Nora, come by on Saturday at 3: 14 Harbour Lane, second bell. If you get lost, call 555 010 0199.');
m.setEntries([{ v: 'circle/1', id: 'pump', type: 'lend', topic: 'bike-repair', tags: [], text: 'Bike pump to lend. Pick it up at 14 Harbour Lane.', expires: nowSeconds() + 30 * 86400 }]);
await m.onWrap(giftWrap(askRumor({ v: 'circle/1', type: 'lend', topic: 'bike-repair', tags: [], at: nowSeconds() }, tom.pk), tom.sk, m.pubkey), 'demo');

const names = new Map(people.map(p => [p.pk, p.name]));
const page = await startOwnerPage({ member: m, nameOf: pk => names.get(pk) });
console.log(`Open this in your browser:\n${page.url}`);
const end = () => { page.close(); m.stop(); rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on('SIGINT', end); process.on('SIGTERM', end);
