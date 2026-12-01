// Whose numbers are on screen. A sample group's are the sample's. A real
// group's room is built on sample structure until its own data replaces it
// (docs/release/RELEASE_RECORD.md, B3.1), so until then every page must say
// so: a number that is not the restaurant's is never shown as if it were.
import { KIND_LABEL } from './apply.js';

/**
 * True when a room's numbers are its own: read from its Toast exports, or a room built on its own data
 * (lib/data/empty.js). Everything that chooses between the sample's written content and a room's own reads this,
 * so data typed in by hand is never treated as the sample.
 */
export const onOwnData = (room) => !!(room?.fromToast || room?.ownBase);

/**
 * @param d a derived room (lib/data/model.js deriveRoom)
 * @param sample true when the group in view is the sample group (or the browser-only demo)
 * @returns state: 'sample' (the sample group) · 'none' (a real room with no data of its own) ·
 *          'part' (a real room with some data of its own; the rest is still sample structure) ·
 *          'own' / 'empty' (a room built on its own data: only its own numbers, or none yet)
 */
export function provenance(d, { sample }) {
  if (sample) return { state: 'sample', kinds: [], label: 'Sample data', short: '', why: 'This is the sample restaurant group.' };
  const kinds = Object.keys(d?.inputs || {}).filter((k) => d.inputs[k]);
  /* A room built on its own data (lib/data/empty.js) holds nothing from the sample at any point. */
  if (d?.room?.ownBase) {
    const mine = kinds.map((k) => KIND_LABEL[k] || k);
    return kinds.length
      ? { state: 'own', kinds, label: 'Your data', short: '', why: `Every number here comes from what you added: ${mine.join(', ')}. Anything that needs more data says so instead of showing a number.` }
      : { state: 'empty', kinds, label: 'No data yet', short: 'Add your data to see your numbers.', why: 'This room has no data yet, so it shows no numbers. Add your data to see your own.' };
  }
  if (!kinds.length) {
    return { state: 'none', kinds, label: 'Sample numbers', short: 'Add your data to see your own.', why: 'This room has no data of its own yet, so every number here is from the sample. Add your data to see your own.' };
  }
  const names = kinds.map((k) => KIND_LABEL[k] || k);
  return { state: 'part', kinds, label: 'Partly sample numbers', short: 'Add the rest of your data to replace them.', why: `Yours so far: ${names.join(', ')}. Everything else on this room is still from the sample until you add it.` };
}
