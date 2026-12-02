'use client';

import * as React from 'react';

import s from './auth.module.css';

/**
 * A six-digit code: one real input drawn as six slots, so pasting the whole
 * code, the phone's "from Messages/Mail" autofill and the keyboard all work.
 */
export const CodeInput = React.forwardRef(function CodeInput({ value, onChange, onComplete, invalid, describedBy, disabled, id = 'cv-code' }, ref) {
  const [focused, setFocused] = React.useState(false);
  const digits = value.split('');
  const set = (raw) => {
    const v = raw.replace(/\D/g, '').slice(0, 6);
    onChange(v);
    if (v.length === 6 && onComplete) onComplete(v);
  };
  // The step's heading takes focus first (for screen readers), so a digit typed or a code pasted
  // anywhere on the screen still lands in the field without a click.
  const inner = React.useRef(null);
  const latest = React.useRef({ value, set });
  latest.current = { value, set };
  React.useEffect(() => {
    const typing = () => ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName || '');
    const key = (e) => {
      if (disabled || typing() || e.metaKey || e.ctrlKey || e.altKey || !/^\d$/.test(e.key)) return;
      e.preventDefault();
      inner.current?.focus();
      latest.current.set(latest.current.value + e.key);
    };
    const paste = (e) => {
      if (disabled || typing()) return;
      const t = e.clipboardData?.getData('text') || '';
      if (!/\d/.test(t)) return;
      e.preventDefault();
      inner.current?.focus();
      latest.current.set(t);
    };
    window.addEventListener('keydown', key);
    window.addEventListener('paste', paste);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('paste', paste); };
  }, [disabled]);
  return (
    <div className={s.code}>
      <div className={s.codeSlots} aria-hidden="true">
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} className={`${s.codeSlot} ${focused && (i === Math.min(digits.length, 5)) ? s.on : ''} ${invalid ? s.bad : ''}`}>{digits[i] ?? ''}</span>
        ))}
      </div>
      <input
        ref={(el) => { inner.current = el; if (typeof ref === 'function') ref(el); else if (ref) ref.current = el; }}
        id={id}
        className={s.codeInput}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        value={value}
        disabled={disabled}
        aria-invalid={invalid ? 'true' : 'false'}
        aria-describedby={describedBy}
        onChange={(e) => set(e.target.value)}
        onPaste={(e) => { const t = e.clipboardData.getData('text'); if (t) { e.preventDefault(); set(t); } }}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      />
    </div>
  );
});
