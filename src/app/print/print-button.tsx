"use client";

import { Printer } from "lucide-react";

export function PrintButton() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="no-print inline-flex h-9 items-center gap-1.5 rounded-md bg-navy px-3 text-[13px] font-medium text-white hover:bg-navy-2"
    >
      <Printer className="size-4" aria-hidden /> Print or save as PDF
    </button>
  );
}
