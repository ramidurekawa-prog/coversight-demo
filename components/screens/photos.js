'use client';

/* Photos and PDFs made ready to send, in the browser: a photo is shrunk so
 * several pages fit one request; a PDF goes as it is. */

export const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);

/** One file (JPEG, long side 2200 px unless a smaller size is asked for). */
export async function prepareMedia(file, { side = 2200, quality = 0.85 } = {}) {
  if (isPdf(file)) return { type: 'application/pdf', data: b64(new Uint8Array(await file.arrayBuffer())) };
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('This browser can’t open that photo (HEIC?). Set the camera to “Most compatible” (JPEG), or take a screenshot of it.'); }
  const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', quality));
  return { type: 'image/jpeg', data: b64(new Uint8Array(await blob.arrayBuffer())) };
}

/** What one request may carry (server/http.ts BODY.large, with room for the envelope). */
const ROOM = 4_200_000;
/** Each step smaller, still sharp enough to read small print. */
const STEPS = [{ side: 2200, quality: 0.85 }, { side: 1900, quality: 0.75 }, { side: 1600, quality: 0.65 }];
export const PAGES_MAX = 10;

/**
 * Files as the requests they go in: all photos together (pages of one invoice
 * stay together), each PDF on its own.
 * @param {File[]} files
 * @returns {Promise<{ name: string, type: string, data: string }[][]>}
 */
export async function pagesOf(files) {
  const photos = files.filter((f) => !isPdf(f)), out = [];
  if (photos.length > PAGES_MAX) throw new Error(`Add up to ${PAGES_MAX} photos at a time.`);
  for (const step of photos.length ? STEPS : []) {
    const pages = [];
    for (const f of photos) pages.push({ name: f.name, ...(await prepareMedia(f, step)) });
    if (pages.reduce((s, p) => s + p.data.length, 0) <= ROOM) { out.push(pages); break; }
    if (step === STEPS[STEPS.length - 1]) throw new Error('Those photos are too large together. Add fewer at a time.');
  }
  for (const f of files.filter(isPdf)) {
    const p = { name: f.name, ...(await prepareMedia(f)) };
    if (p.data.length > ROOM) throw new Error(`${f.name} is over 3 MB. Add a photo of it instead, or forward the email it came in.`);
    out.push([p]);
  }
  return out;
}
