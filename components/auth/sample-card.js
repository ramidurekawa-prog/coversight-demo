// The one Today card shown beside the sign-in form: the top card of the sample
// group's first room, computed by the same model and queue as the Today page
// (lib/data/page/today.js), never typed. Pure; runs on the server.
import { deriveRoom } from '../../lib/data/model.js';
import { todayCards } from '../../lib/data/page/today.js';
import { SEED } from '../../lib/data/seed.js';

/** @returns {{ room: string, title: string, body: string, value: string | null, claim: string } | null} */
export function sampleTodayCard() {
  try {
    const roomId = Object.keys(SEED.rooms)[0];
    const d = deriveRoom(SEED, roomId);
    const card = todayCards(d, { today: SEED.now.iso }).find((c) => !c.blocked);
    if (!card) return null;
    const loc = (SEED.locs || []).find((l) => l.id === roomId);
    return { room: loc?.name || roomId, title: card.title, body: card.body, value: card.value || null, claim: card.claim || 'none' };
  } catch {
    return null;
  }
}
