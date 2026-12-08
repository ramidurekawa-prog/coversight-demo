// What a simulated person can see and press, read inside the page.
// Every function here is passed to page.evaluate, so it must be self-contained
// (no closures over module scope).

/** The page as the person meets it: what is pressable, what text is on the first screen, where they are. */
export function collectState() {
  const scroller = () => { const m = document.querySelector('#cv-main'); return m && m.scrollHeight > m.clientHeight + 2 ? m : (document.scrollingElement || document.documentElement); };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return null;
    return r;
  };
  const inView = (r) => r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
  const nameOf = (el) => (el.getAttribute('aria-label') || el.innerText || el.textContent || el.getAttribute('title') || el.value || '').replace(/\s+/g, ' ').trim();
  const inNav = (el) => !!el.closest('nav, aside, [class*="sidebar"], [class*="cv-nav"]');
  const primary = (() => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--primary)';
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  })();
  const sel = 'a[href], button, [role=button], [role=tab], [role=menuitem], [role=link], [role=option], summary, input[type=submit], input[type=button], select';
  const out = [];
  let n = 0;
  // With a modal open, only what is inside it can be pressed; the page behind is covered.
  const modal = [...document.querySelectorAll('[role=dialog][aria-modal="true"], dialog[open], [role=alertdialog]')].filter((d) => visible(d)).pop();
  for (const el of document.querySelectorAll(sel)) {
    const r = visible(el);
    if (!r) continue;
    if (modal && !modal.contains(el)) continue;
    if (el.closest('[aria-hidden="true"], [inert]')) continue;
    const id = `s${n++}`;
    el.setAttribute('data-sim', id);
    const cs = getComputedStyle(el);
    out.push({
      id,
      name: nameOf(el).slice(0, 120),
      ariaName: !!(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || nameOf(el)),
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || '',
      x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
      view: inView(r) && r.left >= -2 && r.right <= vw + 2,
      nav: inNav(el),
      expanded: el.getAttribute('aria-expanded'),
      current: el.getAttribute('aria-current') === 'page' || (el.tagName === 'A' && (() => { try { return new URL(el.href).pathname === location.pathname; } catch { return false; } })()),
      below: r.top >= vh - 4,
      primary: cs.backgroundColor === primary || el.classList.contains('btn-primary'),
      disabled: el.disabled || el.getAttribute('aria-disabled') === 'true',
    });
  }
  // Text on the first screen (what the person can read without scrolling), and on the whole page.
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = [];
  let all = 0;
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    const s = t.textContent.replace(/\s+/g, ' ').trim();
    if (!s) continue;
    const p = t.parentElement;
    if (!p || p.closest('script, style, noscript, [aria-hidden="true"], .sr-only')) continue;
    const r = visible(p);
    if (!r) continue;
    all += s.split(' ').length;
    if (inView(r)) seen.push(s);
  }
  const dialogs = [...document.querySelectorAll('[role=dialog], dialog[open], [role=alertdialog]')].filter((d) => visible(d)).map((d) => nameOf(d).slice(0, 200));
  const toasts = [...document.querySelectorAll('[role=status], [role=alert], .cv-toast, [class*="toast"]')].filter((d) => visible(d)).map((d) => nameOf(d).slice(0, 160));
  return {
    url: location.pathname + location.search,
    controls: out,
    textInView: seen.join(' • ').slice(0, 6000),
    wordsInView: seen.join(' ').split(/\s+/).filter(Boolean).length,
    wordsTotal: all,
    scrollY: Math.round(scroller().scrollTop),
    scrollMax: Math.max(0, scroller().scrollHeight - scroller().clientHeight),
    navBelow: out.filter((c) => c.nav && c.below).length,
    denied: !!document.querySelector('[data-denied]'),
    crashed: /something went wrong|this page could not load|application error/i.test(document.body.innerText.slice(0, 3000)),
    dialogs,
    toasts,
    // Changes when anything the person could notice changes: the page, the text, what opened, what is pressable on screen.
    sig: `${location.pathname}|${document.body.innerText.length}|${dialogs.length}|${document.querySelectorAll('[aria-expanded="true"]').length}|${out.filter((c) => c.view).map((c) => c.name).join('~').length}|${Math.round(scroller().scrollTop)}`,
  };
}

/**
 * The page's own facts, measured once per page and device: reading load,
 * buttons, accessibility checks. Rough, dependency-free checks (not a full
 * WCAG audit): unnamed controls, missing alt text, unlabeled inputs, small
 * touch targets, low text contrast, sideways scrolling, tiny text.
 */
export function auditPage(touch) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return null;
    return r;
  };
  const nameOf = (el) => (el.getAttribute('aria-label') || el.innerText || el.textContent || el.getAttribute('title') || el.value || '').replace(/\s+/g, ' ').trim();
  // rgb()/rgba() and color(srgb …) (what color-mix() computes to); anything else can't be judged here.
  const parse = (c) => {
    const m = (c.match(/[\d.]+/g) || []).map(Number);
    if (/^rgba?\(/.test(c)) return m.length >= 3 ? [m[0], m[1], m[2], m[3] ?? 1] : null;
    if (/^color\(srgb/.test(c)) return m.length >= 3 ? [m[0] * 255, m[1] * 255, m[2] * 255, c.includes('/') ? m[3] : 1] : null;
    return null;
  };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const bgOf = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') return null; // can't tell over an image or gradient
      const c = parse(cs.backgroundColor);
      if (!c) return null;
      if (c[3] > 0.95) return c;
    }
    return [255, 255, 255, 1];
  };
  const main = document.querySelector('main') || document.body;
  const controls = [...document.querySelectorAll('a[href], button, [role=button], [role=tab], input, select, textarea, [role=menuitem]')].filter((e) => visible(e) && !e.closest('[aria-hidden="true"]'));
  const small = [];
  const unnamed = [];
  for (const el of controls) {
    const r = el.getBoundingClientRect();
    const n = nameOf(el) || el.getAttribute('aria-labelledby') || (el.id && document.querySelector(`label[for="${el.id}"]`)?.innerText) || el.getAttribute('placeholder');
    if (!n) unnamed.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''}`);
    const min = touch ? 44 : 24;
    const inline = el.tagName === 'A' && getComputedStyle(el).display === 'inline';
    // An off-canvas menu is not something to tap, nor is a skip link that only shows on keyboard focus.
    const onScreen = r.right > 0 && r.left < vw && !(el.tagName === 'A' && /^skip to/i.test(nameOf(el)));
    if (!inline && onScreen && (r.width < min || r.height < min) && r.top < vh * 3) small.push(`${(nameOf(el) || el.tagName).slice(0, 40)} (${Math.round(r.width)}x${Math.round(r.height)})`);
  }
  const imgs = [...document.querySelectorAll('img')].filter((i) => visible(i) && !i.hasAttribute('alt')).length;
  const svgsUnlabeled = [...main.querySelectorAll('svg')].filter((s) => visible(s) && s.getBoundingClientRect().width > 120 && !s.getAttribute('aria-label') && !s.getAttribute('aria-hidden') && !s.querySelector('title') && s.getAttribute('role') !== 'presentation').length;
  const inputs = [...document.querySelectorAll('input:not([type=hidden]), select, textarea')].filter((i) => visible(i) && !(i.getAttribute('aria-label') || i.getAttribute('aria-labelledby') || (i.id && document.querySelector(`label[for="${i.id}"]`)) || i.closest('label'))).length;
  const lowContrast = [];
  let tiny = 0;
  let checked = 0;
  const sizes = new Set();
  for (const el of main.querySelectorAll('*')) {
    if (checked > 600) break;
    const own = [...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim().length > 1);
    if (!own) continue;
    const r = visible(el);
    if (!r || el.closest('[aria-hidden="true"], .sr-only')) continue;
    checked++;
    const cs = getComputedStyle(el);
    const px = parseFloat(cs.fontSize);
    sizes.add(Math.round(px));
    if (px < 12) tiny++;
    const fg = parse(cs.color);
    const bg = bgOf(el);
    if (!bg || !fg) continue;
    const a = fg[3] ?? 1;
    const mix = [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a));
    const L1 = lum(mix); const L2 = lum(bg);
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const large = px >= 24 || (px >= 18.6 && Number(cs.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) lowContrast.push(`"${el.textContent.trim().slice(0, 30)}" ${ratio.toFixed(1)}:1`);
  }
  // Filled main-action buttons on the first screen (rule: one per page).
  const probe = document.createElement('span');
  probe.style.color = 'var(--primary)';
  document.body.appendChild(probe);
  const pc = getComputedStyle(probe).color;
  probe.remove();
  const primaries = controls.filter((e) => getComputedStyle(e).backgroundColor === pc || e.classList.contains('btn-primary'));
  const text = main.innerText || '';
  const firstScreen = [...main.querySelectorAll('*')].filter((e) => { const r = e.getBoundingClientRect(); return r.top < vh && r.bottom > 0 && [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()); }).map((e) => [...e.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join(' ')).join(' ');
  return {
    h1: document.querySelectorAll('h1').length,
    headline: (document.querySelector('h1')?.innerText || '').trim().slice(0, 140),
    wordsTotal: text.split(/\s+/).filter(Boolean).length,
    wordsFirstScreen: firstScreen.split(/\s+/).filter(Boolean).length,
    numbersFirstScreen: (firstScreen.match(/[$]?\d[\d,.]*%?/g) || []).length,
    controls: controls.length,
    primaryFirstScreen: primaries.filter((e) => e.getBoundingClientRect().top < vh).length,
    primaryTotal: primaries.length,
    smallTargets: small.slice(0, 40),
    smallTargetCount: small.length,
    unnamed: unnamed.slice(0, 20),
    imgsNoAlt: imgs,
    chartsUnlabeled: svgsUnlabeled,
    inputsNoLabel: inputs,
    lowContrast: lowContrast.slice(0, 20),
    lowContrastCount: lowContrast.length,
    tinyText: tiny,
    fontSizes: [...sizes].sort((a, b) => a - b),
    overflowX: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) > vw + 2,
    screens: (() => { const m = document.querySelector('#cv-main'); const h = m && m.scrollHeight > m.clientHeight + 2 ? m.scrollHeight / m.clientHeight : (document.scrollingElement?.scrollHeight || vh) / vh; return Math.round(h * 10) / 10; })(),
    text: text.slice(0, 20000),
  };
}
