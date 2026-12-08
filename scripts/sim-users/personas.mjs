// The simulated people. Each one is a real kind of restaurant user, written
// from how people actually use software (docs: real-user-behavior, the
// 8-year-old test), not how we wish they would: they scan, read a few words,
// tap what looks like their goal, and give up quickly.
//
// `role` is the demo's view-as role (lib/pages.js CV_ROLES). The demo has no
// floor role yet, so the floor manager sees the GM view (said in the report).
//
// Traits the runner uses:
//   device / alsoOn  the device of the first run; repeats move to the others
//   readWords   words of labels and headings they take in per screen before acting
//   patience    actions (clicks, scrolls, searches) before they give up
//   scrolls     how many screens down they will scroll looking for something
//   search      whether they ever use Search (Ctrl/Cmd+K)
//   wpm         reading speed, for the modelled human time
//   fat         touch user who misses small targets (phone, tired, older)
//   jargonAllergy  how hard unfamiliar words stop them (0 = not at all, 1 = fully)

export const DEVICES = {
  desktop: { label: 'Desktop 1440', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  laptop: { label: 'Small laptop 1280', viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  // Larger text: an older owner with the browser zoomed to 125 %.
  laptopZoom: { label: 'Laptop at 125% zoom', viewport: { width: 1024, height: 576 }, deviceScaleFactor: 1.25, isMobile: false, hasTouch: false },
  tablet: { label: 'iPad 820', viewport: { width: 820, height: 1180 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
  phone: { label: 'iPhone 390', viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
  phoneSmall: { label: 'Small phone 360', viewport: { width: 360, height: 740 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
};

export const PERSONAS = [
  {
    id: 'owner-busy',
    name: 'Maria, owner, between meetings',
    role: 'owner',
    device: 'desktop',
    alsoOn: ['laptop'],
    readWords: 40, patience: 10, scrolls: 2, search: false, wpm: 200, fat: false, jargonAllergy: 0.4,
    voice: 'I own three restaurants. I check this between meetings. I want the answer, not a lesson. If I cannot see it in a few seconds I close the tab.',
  },
  {
    id: 'owner-tired-phone',
    name: 'Maria at 11:40 PM after close, on her phone',
    role: 'owner',
    device: 'phone',
    alsoOn: ['phoneSmall'],
    readWords: 15, patience: 6, scrolls: 1, search: false, wpm: 150, fat: true, jargonAllergy: 0.8,
    voice: 'It is late and I am exhausted. I am on my phone in the car. I barely read. I tap the biggest thing that looks right and give up if it is not obvious.',
  },
  {
    id: 'owner-older-laptop',
    name: 'Frank, 64, family restaurant owner, zoomed-in laptop',
    role: 'owner',
    device: 'laptopZoom',
    alsoOn: ['tablet'],
    readWords: 25, patience: 8, scrolls: 2, search: false, wpm: 120, fat: true, jargonAllergy: 1,
    voice: 'I have run restaurants for 35 years but I am not a computer person. Words like "modeled" or "variance" mean nothing to me. I keep the text big. I only trust numbers I recognise from my POS.',
  },
  {
    id: 'gm-preshift-phone',
    name: 'Marcus, GM, 30 minutes before doors open',
    role: 'gm',
    device: 'phone',
    alsoOn: ['phoneSmall'],
    readWords: 20, patience: 7, scrolls: 2, search: false, wpm: 180, fat: true, jargonAllergy: 0.6,
    voice: 'I am the GM. Doors open in 30 minutes, I have a line cook out, and I am checking this on my phone while walking the floor. Tell me what to do.',
  },
  {
    id: 'gm-new',
    name: 'Priya, GM in her first week with Coversight',
    role: 'gm',
    device: 'laptop',
    alsoOn: ['desktop'],
    readWords: 60, patience: 14, scrolls: 3, search: true, wpm: 220, fat: false, jargonAllergy: 0.5,
    voice: 'I just started using this. I am careful and willing to look around, but I do not know your names for things yet. I will try Search if I cannot find something.',
  },
  {
    id: 'floor-midshift',
    name: 'Dev, floor manager, mid-shift on a Friday',
    role: 'gm',
    device: 'phoneSmall',
    alsoOn: ['phone'],
    readWords: 10, patience: 5, scrolls: 1, search: false, wpm: 160, fat: true, jargonAllergy: 0.9,
    voice: 'It is Friday 7:30 PM, we are slammed. I have one hand free and ten seconds. I look at the phone, tap once or twice, and put it back in my apron.',
  },
  {
    id: 'accountant-close',
    name: 'Elena, group controller at month end',
    role: 'accountant',
    device: 'desktop',
    alsoOn: ['laptop'],
    readWords: 120, patience: 18, scrolls: 4, search: true, wpm: 250, fat: false, jargonAllergy: 0.2,
    voice: 'I close the books. I read carefully and I need to know where every number comes from and whether it is verified or an estimate.',
  },
  {
    id: 'owner-tablet',
    name: 'Sam, owner, iPad at the bar after lunch',
    role: 'owner',
    device: 'tablet',
    alsoOn: ['phone'],
    readWords: 30, patience: 9, scrolls: 2, search: false, wpm: 190, fat: true, jargonAllergy: 0.6,
    voice: 'I sit at the bar after lunch with my iPad and a coffee. I have a few minutes. Show me how we are doing and what to change.',
  },
];

/** Words a restaurant operator does not use. A label made of these slows or stops a low-reading persona. */
// Coversight's own names (Sous, Covercast, Mise) are not listed: Ramidu wants named parts. The screenshot judge says when one appears with no plain words beside it.
export const JARGON = [
  'modeled', 'modelled', 'variance', 'attribution', 'causal', 'bookable', 'observed', 'cohort', 'baseline', 'delta',
  'throughput', 'regime', 'calibration', 'confidence interval', 'p80', 'mape', 'counterfactual', 'switchback', 'ingest',
  'schema', 'payload', 'sync', 'autonomy', 'guardrail', 'fence', 'fences', 'lever', 'levers', 'packet', 'ledger', 'telemetry',
  'heuristic', 'canonical', 'provenance', 'idempotent', 'accrual', 'accrued', 'scim', 'oidc', 'saml',
];

export const personaById = (id) => PERSONAS.find((p) => p.id === id);
