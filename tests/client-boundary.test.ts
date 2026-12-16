import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A page that runs on the server can render a browser component but can't
 * call a plain function exported from a browser-only ("use client") file:
 * that crashes the page at run time, not at build time. Every name a
 * server file imports from such a file must be a component (Capitalized)
 * or a type.
 */

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : [];
  });
}

const all = files("src");
const isClient = (src: string) => /^\s*["']use client["']/.test(src);
const clientModules = new Set(
  all.filter((f) => isClient(readFileSync(f, "utf8"))).map((f) => "@/" + f.replace(/^src\//, "").replace(/\.tsx?$/, "")),
);

describe("server files and browser-only files", () => {
  it("server files import only components and types from browser-only files", () => {
    const problems: string[] = [];
    for (const f of all) {
      const src = readFileSync(f, "utf8");
      if (isClient(src) || /^\s*["']use server["']/.test(src)) continue;
      for (const m of src.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s+from\s+["']([^"']+)["']/g)) {
        if (m[1] || !clientModules.has(m[3])) continue;
        for (const raw of m[2].split(",")) {
          const name = raw.trim();
          if (!name || name.startsWith("type ")) continue;
          if (!/^[A-Z]/.test(name)) problems.push(`${f}: ${name} from ${m[3]}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
