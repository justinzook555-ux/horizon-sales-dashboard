"use client";

import { FlaskConical } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

export function DemoBanner({ users, current }: { users: { id: string; label: string }[]; current: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <div className="no-print flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-[#f1d9cd] bg-brand-wash px-4 py-2 text-[13px] sm:px-8 text-brand-ink">
      <div className="flex items-center gap-2 font-medium">
        <FlaskConical className="size-4" aria-hidden />
        Demonstration data. These are generated sample figures, not real Horizon Structures results.
      </div>
      <label className="ml-auto flex items-center gap-2">
        <span>Preview as</span>
        <select
          className="h-7 rounded border border-[#e5c3b3] bg-white px-1.5 text-[13px] text-ink"
          value={current}
          disabled={pending}
          onChange={(e) => {
            const id = e.target.value;
            start(async () => {
              await fetch("/api/demo-user", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
              router.push("/");
              router.refresh();
            });
          }}
        >
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
