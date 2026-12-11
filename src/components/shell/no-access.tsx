import { Lock } from "lucide-react";

export function NoAccess({ message = "You don't have permission to view this page." }: { message?: string }) {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-lg border border-line bg-surface p-8 text-center">
      <Lock className="mx-auto size-6 text-ink-3" aria-hidden />
      <h1 className="mt-3 text-[16px] font-semibold">No access</h1>
      <p className="mt-1 text-[13px] text-ink-2">{message}</p>
    </div>
  );
}
