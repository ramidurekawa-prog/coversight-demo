'use client';

import { engine } from '../components/engine';

/* Last line of defence: if a screen throws, offer to try again first, then a
 * one-click reset instead of a dead page. Reset clears what this browser saved
 * and reloads. For a signed-in group everything is on the server, so the reset
 * loads their restaurant fresh: it is never described as putting the sample
 * back (release record F53). */
export default function DemoError({ reset }: { error: Error; reset: () => void }) {
  const account = (engine.get() as { mode?: string }).mode === 'server';
  return (
    <main className="cv-error" role="alert">
      <div className="cv-error-card">
        <span className="cv-error-ico" aria-hidden="true">!</span>
        <h1>This page didn&apos;t load</h1>
        <p>
          {account
            ? 'Nothing you saved is lost: your data is in your account. Try again first. If it keeps happening, reload from your account. That clears what this browser remembered and loads your restaurant fresh.'
            : 'Nothing you saved is lost. Try again first. If it keeps happening, it’s usually demo data saved in this browser from an older version: resetting puts the sample restaurant group back, and nothing else is affected.'}
        </p>
        <div className="cv-error-acts">
          <button type="button" className="btn btn-primary" onClick={() => reset()}>
            Try again
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              engine.hardReset();
              reset();
              window.location.reload();
            }}
          >
            {account ? 'Reload from my account' : 'Reset the demo'}
          </button>
        </div>
      </div>
    </main>
  );
}
