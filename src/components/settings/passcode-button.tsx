"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import type { PasscodeResult } from "@/app/(app)/settings/actions";

/**
 * Creates or resets one salesperson's personal passcode and shows it once,
 * on this screen only. It never goes into a link or the browser's history.
 */
export function PasscodeButton({
  repId,
  label,
  confirm,
  create,
}: {
  repId: string;
  label: string;
  confirm?: string;
  create: (repId: string) => Promise<PasscodeResult>;
}) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<PasscodeResult | null>(null);

  if (result?.ok) {
    return (
      <div role="status" className="space-y-1.5 rounded-md border border-good/40 bg-good-wash px-3 py-2.5">
        <p className="text-[12px] text-ink-2">{result.name}&apos;s personal passcode (shown only now):</p>
        <p className="font-mono text-[20px] font-semibold tracking-wider text-ink">{result.code}</p>
        <p className="text-[12px] text-ink-2">
          Give it to {result.name.split(" ")[0]} in person. They type it once on each device they use. Capitals and dashes don&apos;t matter.
        </p>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <Button
        size="xs"
        variant="outline"
        type="button"
        disabled={pending}
        onClick={() => {
          if (confirm && !window.confirm(confirm)) return;
          start(async () => setResult(await create(repId)));
        }}
      >
        {pending ? "Creating…" : label}
      </Button>
      {result && !result.ok && (
        <p role="alert" className="text-[12px] text-bad-ink">
          {result.message}
        </p>
      )}
    </div>
  );
}
