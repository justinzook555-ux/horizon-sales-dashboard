// Shown the moment a page is opened, while its figures are worked out, so a
// click never looks like nothing happened.
export default function Loading() {
  return (
    <div role="status" aria-live="polite">
      <p className="mb-6 text-[13px] text-ink-2">Loading the latest figures… The first view after a quiet spell can take a little longer.</p>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4" aria-hidden="true">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="h-36 rounded-lg border border-line bg-surface p-4">
            <div className="h-3 w-1/2 rounded bg-hover motion-safe:animate-pulse" />
            <div className="mt-4 h-7 w-1/3 rounded bg-hover motion-safe:animate-pulse" />
            <div className="mt-6 h-3 w-3/4 rounded bg-hover motion-safe:animate-pulse" />
          </div>
        ))}
      </div>
      <div className="mt-8 h-64 rounded-lg border border-line bg-surface motion-safe:animate-pulse" aria-hidden="true" />
    </div>
  );
}
