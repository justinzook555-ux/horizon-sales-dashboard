import { NextResponse } from "next/server";
import { z } from "zod";
import { DEMO_USER_COOKIE } from "@/lib/auth/session";
import { getRepository } from "@/lib/data";
import { env } from "@/lib/env";

/** Demo mode only: choose which demonstration user (and role) to preview. */
export async function POST(req: Request) {
  if (env.dataMode === "live") return NextResponse.json({ error: "Not available" }, { status: 404 });
  const body = z.object({ id: z.string().min(1).max(64) }).safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const users = await getRepository().listUsers();
  if (!users.some((u) => u.id === body.data.id)) return NextResponse.json({ error: "Unknown demo user" }, { status: 400 });
  const res = NextResponse.json({ ok: true });
  res.cookies.set(DEMO_USER_COOKIE, body.data.id, { httpOnly: true, sameSite: "lax", path: "/", secure: process.env.NODE_ENV === "production" });
  return res;
}
