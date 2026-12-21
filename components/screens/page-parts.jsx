'use client';

/* A page's parts in the order this person asked Sous for (lib/data/page/parts.js). <PageParts> goes straight inside
 * the page and reads its own <PagePart> children; anything else in it (headline, held notices, panels) stays exactly
 * where it is. The parts really move in the document, so the keyboard and a screen reader follow the same order. With
 * nothing changed the page is drawn as written. */

import * as React from 'react';

import { useSaved } from '../engine';
import { arrange, canArrange, partsOn, partTitle } from '../../lib/data/page/parts';

const StepNumber = React.createContext(/** @type {number|null} */ (null));
/** The number a step now carries, where its part was moved to. Null: the page is as written, so its own number stands. */
export const usePartNumber = () => React.useContext(StepNumber);

/** The parts each page has on screen right now, so Sous never says it moved one that isn't there. */
const drawn = new Map();
export const drawnParts = (page) => drawn.get(page) || [];

/**
 * One part. `numbered`: how many numbered steps it holds; their numbers follow it to its new place.
 * `when` false: this part has nothing to show today, so it isn't there to move.
 * @param {{ id: string, numbered?: number, when?: boolean, children?: React.ReactNode }} p
 */
// eslint-disable-next-line no-unused-vars
export function PagePart({ id, numbered = 0, when = true, children }) { return <>{children}</>; }

/** @param {{ page: string, children?: React.ReactNode }} p */
export function PageParts({ page, children }) {
  const [saved, setSaved] = useSaved('page.layout', {}, { person: true });
  const { order, hidden, moved } = partsOn(page, saved);
  const changed = moved || hidden.length > 0;
  const all = React.Children.toArray(children);
  const isPart = (c) => React.isValidElement(c) && c.type === PagePart && c.props.when !== false;
  const here = all.filter(isPart).map((c) => c.props.id);
  const ids = here.join(' ');
  React.useEffect(() => {
    if (!canArrange(page)) return undefined;
    drawn.set(page, ids ? ids.split(' ') : []);
    return () => { drawn.delete(page); };
  }, [page, ids]);

  const parts = all.filter((c) => isPart(c) && !hidden.includes(c.props.id));
  if (moved) parts.sort((a, b) => order.indexOf(a.props.id) - order.indexOf(b.props.id));
  let step = 1, next = 0;
  const out = all.map((c) => {
    if (!isPart(c)) return c;
    const p = parts[next++];
    if (!p) return null;
    const n = p.props.numbered || 0, at = step;
    step += n;
    return <StepNumber.Provider key={p.key} value={changed && n ? at : null}>{p}</StepNumber.Provider>;
  });
  const gone = hidden.filter((id) => here.includes(id));
  return (
    <>
      {out}
      {gone.length > 0 && (
        <p className="cv-small cv-muted" role="note" data-hidden-parts>
          You hid {gone.map((id) => partTitle(page, id)).join(', ')}.{' '}
          <button type="button" className="cv-link" onClick={() => setSaved((cur) => arrange(page, cur, { order: partsOn(page, cur).order, hidden: [] }), 'Page layout', { quiet: true })}>Show {gone.length === 1 ? 'it' : 'them'} again</button>
        </p>
      )}
    </>
  );
}
