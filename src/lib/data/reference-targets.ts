import { REFERENCE_BENCHMARKS, REFERENCE_TARGETS } from "@/lib/config/reference-benchmarks";
import type { SalesRep } from "@/lib/domain/types";
import type { NewTargetInput } from "./repository";

/**
 * Turns the reference figures from the specification into target/benchmark
 * records. Rep-level figures are matched by name to the CURRENT roster
 * (which is keyed by Salesforce User Id); figures for reps not yet on the
 * roster are skipped and reported back.
 */
export function referenceTargetInputs(reps: SalesRep[], effectiveFrom: string): { inputs: NewTargetInput[]; unmatched: string[] } {
  const byName = new Map(reps.filter((r) => !r.excluded).map((r) => [r.name.toLowerCase(), r]));
  const inputs: NewTargetInput[] = [];
  const unmatched = new Set<string>();

  for (const b of REFERENCE_BENCHMARKS) {
    let scopeId: string | null = null;
    if (b.scope === "rep") {
      const rep = byName.get((b.repName ?? "").toLowerCase());
      if (!rep) {
        unmatched.add(b.repName ?? "?");
        continue;
      }
      scopeId = rep.id;
    }
    inputs.push({ measure: b.measure, scope: b.scope, scopeId, kind: "benchmark", status: "unverified", value: b.value, effectiveFrom, source: b.source, notes: b.notes });
  }

  for (const t of REFERENCE_TARGETS) {
    let scopeId: string | null = null;
    if (t.scope === "rep") {
      const rep = byName.get((t.repName ?? "").toLowerCase());
      if (!rep) {
        unmatched.add(t.repName ?? "?");
        continue;
      }
      scopeId = rep.id;
    } else if (t.scope === "product_line") {
      scopeId = t.productLine ?? null;
    }
    inputs.push({ measure: t.measure, scope: t.scope, scopeId, kind: "target", status: t.status, value: t.value, effectiveFrom, source: t.source, notes: t.notes });
  }

  return { inputs, unmatched: [...unmatched] };
}
