// The terms and privacy policy a new person agrees to at account setup (data plan, decision 7).
// Off until Coversight sets all three, after the lawyer's review:
//   LEGAL_TERMS_VERSION  a short label for the wording, like "2027-01" (a new label asks again on the next setup)
//   LEGAL_TERMS_URL      the published terms (https)
//   LEGAL_PRIVACY_URL    the published privacy policy (https)
// When off, setup asks nothing and records nothing. Pure: reads only the env passed in.

const https = (u) => {
  try { const x = new URL(String(u)); return x.protocol === 'https:' ? x.toString() : null; } catch { return null; }
};

/** @returns {{ version: string, terms: string, privacy: string } | null} */
export function legalTerms(env = {}) {
  const version = String(env.LEGAL_TERMS_VERSION ?? '').trim();
  const terms = https(env.LEGAL_TERMS_URL);
  const privacy = https(env.LEGAL_PRIVACY_URL);
  if (!version || version.length > 40 || !/^[\w.-]+$/.test(version) || !terms || !privacy) return null;
  return { version, terms, privacy };
}

/** Where a person's yes is kept: one row per person in their group (snapshots), never pooled or exported to others. */
export const LEGAL_KIND = 'legal.terms';
