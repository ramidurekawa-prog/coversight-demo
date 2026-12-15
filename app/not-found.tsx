import Link from 'next/link';

/* A page that doesn't exist (teardown P3-03): said plainly, with the way back. */
export const metadata = { title: 'Page not found · Coversight Demo' };

export default function NotFound() {
  return (
    <main className="cv-error" role="alert">
      <div className="cv-error-card">
        <h1>This page doesn&apos;t exist</h1>
        <p>The address may be mistyped, or the page has moved. Everything is still where you left it.</p>
        <div className="cv-error-acts">
          <Link href="/" className="btn btn-primary">Go to Last week</Link>
          <Link href="/today" className="btn btn-secondary">Open Today</Link>
        </div>
      </div>
    </main>
  );
}
