'use client';

import * as React from 'react';

import { historyWords, whenWords } from '../../lib/data/page/task-history.js';
import { Empty, Failed, Waiting, useLoad } from './states';

/* Who changed a task or a meeting action, what and when (release record B4.1b): one small "History" link on the
 * item, read only when it is opened. The server decides who may read it (a task or an action a role is not shown
 * has no history for that role) and shapes every name for the reader; this only says the lines in plain words. */

/** The lines, oldest first, each one sentence and its time. */
export function HistoryLines({ lines }) {
  if (!lines?.length) return <Empty title="No changes recorded yet" />;
  return (
    <ol className="cv-col" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {lines.map((e, i) => (
        <li key={i} className="cv-small"><span>{historyWords(e)}</span> <span className="cv-xs cv-faint">· {whenWords(e.at)}</span></li>
      ))}
    </ol>
  );
}

function HistoryBody({ load, rev }) {
  // Read again when the item moves on (`rev`: its version), so an open history never stops short of the row above it.
  const st = useLoad(() => load().then((b) => b?.history?.history ?? []), [rev]);
  if (st.failed) return <Failed what="its history" error={st.error} onRetry={st.retry} />;
  if (st.data === undefined) return <Waiting what="its history" lines={0} inline />;
  return <HistoryLines lines={st.data} />;
}

/**
 * The link and, once tapped, the history under it.
 * @param {{ load: () => Promise<any>, title: string, rev?: unknown }} p `rev`: the item's version; `load`: the history read (GET `/api/tasks?history=<id>` or the meeting's); `title`: the item's name, for a screen reader.
 */
export function ItemHistory({ load, title, rev = null }) {
  const [open, setOpen] = React.useState(false);
  const id = React.useId();
  return (
    <div className="cv-col">
      <button type="button" className="cv-link cv-xs" style={{ alignSelf: 'flex-start' }} aria-expanded={open} aria-controls={id} aria-label={`History: ${title}`} onClick={() => setOpen(!open)}>{open ? 'Hide history' : 'History'}</button>
      {open && <div id={id}><HistoryBody load={load} rev={rev} /></div>}
    </div>
  );
}
