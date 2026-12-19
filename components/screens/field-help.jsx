'use client';

// "Where do I find this?" beside a field's label on the connection cards. Hover or keyboard focus shows it; a tap or
// click pins it open (phones have no hover) and Escape or a tap elsewhere closes it. The tip is words only: where the
// value lives in the other product and what it looks like, so nobody has to guess what to type.
import * as React from 'react';

import { Icon } from '../kit';

/** @param {{ label: string, children: React.ReactNode }} props `label` is the field's name. The control's own name stays short because it sits inside the field's label and is read out with it. */
export function FieldHelp({ label, children }) {
  const [hover, setHover] = React.useState(false);
  const [pinned, setPinned] = React.useState(false);
  const id = React.useId();
  const wrap = React.useRef(null);
  const open = hover || pinned;
  React.useEffect(() => {
    if (!pinned) return undefined;
    const away = (e) => { if (!wrap.current?.contains(e.target)) setPinned(false); };
    const esc = (e) => { if (e.key === 'Escape') { setPinned(false); setHover(false); } };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [pinned]);
  return (
    <span ref={wrap} data-field-help style={{ display: 'inline-flex' }} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      {/* A span, not a button: a button inside a <label> would become the thing the label names, instead of the input. */}
      <span role="button" tabIndex={0} aria-label="Where to find this" data-help-for={label} aria-expanded={open} aria-describedby={open ? id : undefined}
        onClick={(e) => { e.preventDefault(); setPinned((p) => !p); }} onFocus={() => setHover(true)} onBlur={() => setHover(false)}
        onKeyDown={(e) => { if (e.key === 'Escape') { setPinned(false); setHover(false); } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPinned((p) => !p); } }}
        style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 44, height: 44, margin: '-12px 0', color: 'var(--fg-2)', cursor: 'help', borderRadius: 'var(--r-ctl)' }}>
        <Icon name="CircleHelp" size={18} keep />
      </span>
      {open && (
        <span id={id} role="tooltip" className="cv-small" style={{ position: 'absolute', zIndex: 20, left: 0, top: '100%', marginTop: 4, width: 'min(360px, calc(100vw - 48px))', padding: '10px 12px', borderRadius: 'var(--r-box)', border: '1px solid var(--border-strong)', background: 'var(--surface)', color: 'var(--fg-1)', boxShadow: 'var(--shadow-pop)', fontWeight: 400, whiteSpace: 'normal' }}>
          {children}
        </span>
      )}
    </span>
  );
}

/** A field's label with its tip. Use in place of the label's own span; the tip opens just under the label. */
export function FieldLabel({ children, help }) {
  return (
    <span className="cv-row nowrap" style={{ gap: 0, position: 'relative', alignItems: 'center', justifyContent: 'flex-start' }}>
      <span className="cv-small">{children}</span>
      {help && <FieldHelp label={typeof children === 'string' ? children : 'this field'}>{help}</FieldHelp>}
    </span>
  );
}
