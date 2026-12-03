// One rule for a cell in any CSV the app hands out. A cell a spreadsheet
// would run as a formula (it starts with = + - @, a tab or a return) gets a
// leading apostrophe, so it opens as text; a plain negative number is left
// alone. Cells with a comma, quote or line break are quoted.

/** @param {unknown} v */
export function safeCell(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
