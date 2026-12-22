'use client';

/* A lever page on a restaurant's own room that has not entered that lever's
 * data yet. The lever pages were written for the sample (every table full),
 * and three of them threw on a room with none ("This page didn't load").
 * The shell shows this instead, on the same rule Lever Check uses to say
 * "No data yet" (leverNeeds in lib/data/page/summary.js), so the two always
 * agree. A page that already has its own empty state is not listed here. */
import * as React from 'react';

import { leverNeeds } from '../../lib/data/page/summary';
import { channelsNeeds } from '../../lib/data/page/channels';
import { CV_PAGES } from '../../lib/pages';
import { useEngine } from '../engine';
import { Button, Icon } from '../kit';
import { Invoices } from './bills';
import { CV_D, CV_ROOM, PageHead, useCv } from './core';

/** page id → the levers it reads (all must be missing), what it shows once they are in, and the Data kind to add. */
export const LEVER_GATES = {
  menu: { levers: ['menu'], kind: 'recipes', shows: 'what each dish leaves you after its food cost, and which prices are worth changing' },
  purchasing: { levers: ['purchasing'], kind: 'invoices', shows: 'whether a rise in food cost came from vendor prices or from what you bought' },
  inventory: { levers: ['inventory', 'bar'], kind: 'counts', shows: 'what was used beyond what you sold, in the kitchen and at the bar' },
  controls: { levers: ['controls'], kind: 'exceptions', shows: 'free food, discounts and cancelled orders by person, against what is normal for their sales' },
  /* Once any sales by channel are in, Sales channels draws its own list of what is left (fees and a packaging price taken on the page). */
  channels: { levers: ['channels'], kind: 'channels', shows: 'what each sales channel leaves you after commissions and packaging', ownSetup: (d) => channelsNeeds(d).some((x) => x.done) },
};

/** What the page still needs on this room, or null when it can be shown. Only ever set for a room on its own data. */
export function leverGate(page, d) {
  const g = LEVER_GATES[page];
  if (!g || !d?.room?.ownBase || g.ownSetup?.(d)) return null;
  const needs = g.levers.map((id) => leverNeeds(id, d));
  if (needs.some((n) => !n.length)) return null;
  return { ...g, needs: [...new Set(needs.flat())] };
}

export function LeverGate({ page, children }) {
  useEngine(); // the room's data changes under the page: re-read when it does
  const cv = useCv();
  const gate = leverGate(page, CV_D);
  if (!gate) return children;
  const title = CV_PAGES[page]?.title ?? 'This page';
  /* A page that reads two levers opens with either one. */
  const either = gate.levers.length > 1;
  const list = gate.needs.join(either ? ' or ' : ' and ');
  // Invoices are added right here, from a photo, an email or by hand: no trip to another page.
  if (page === 'purchasing') {
    return (
      <div className="cv-page wide">
        <PageHead over={`${title} · ${CV_ROOM.name}`} q={CV_D.room.bills?.length ? 'One more invoice shows what moved' : 'Add your first invoice'} />
        <Invoices />
      </div>
    );
  }
  return (
    <div className="cv-page wide">
      <PageHead over={`${title} · ${CV_ROOM.name}`} q={`Add ${list} to see this`} />
      <div className="cv-empty">
        <span className="ico"><Icon name="Inbox" size={22} /></span>
        <span className="cv-h4">No data for this yet</span>
        <span className="cv-small cv-muted" style={{ maxWidth: '52ch' }}>This page shows {gate.shows} once you add {list}. Nothing here is filled in from a sample.</span>
        <Button iconRight="ArrowRight" onClick={() => cv.go('inputs', { kind: gate.kind })}>Add it on Data</Button>
      </div>
    </div>
  );
}
