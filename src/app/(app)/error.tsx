"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

// Shown instead of a bare "server error" when a page couldn't be worked out,
// usually because the database was briefly too busy to answer. Reads are
// already retried a few times before this appears, so it should be rare.
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <div role="alert" className="mx-auto max-w-xl rounded-lg border border-line bg-surface p-6">
      <h1 className="text-lg font-semibold">This page didn’t load</h1>
      <p className="mt-2 text-sm text-ink-2">
        The dashboard couldn’t read its figures from the database just now. This is usually a short delay on the database side, and
        trying again normally works. Nothing was changed.
      </p>
      <button
        type="button"
        onClick={() =>
          start(() => {
            router.refresh();
            reset();
          })
        }
        disabled={pending}
        className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-md bg-brand px-3 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-60"
      >
        <RefreshCw className={pending ? "size-4 animate-spin" : "size-4"} aria-hidden /> Try again
      </button>
      {error.digest && (
        <p className="mt-4 text-[12px] text-ink-3">If this keeps happening, note the time and this reference: {error.digest}</p>
      )}
    </div>
  );
}
