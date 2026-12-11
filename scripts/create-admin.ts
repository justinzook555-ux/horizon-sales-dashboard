/**
 * One-time setup: gives the first administrator access (after that,
 * administrators add everyone else in Settings → Users).
 *
 *   npm run setup:admin -- you@horizonstructures.com "Your Name"
 *
 * Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY) in .env.local.
 * No email is sent; the person then requests a sign-in link on /login.
 */
import "./load-env";
import { supabaseAdmin } from "../src/lib/supabase/admin";

async function main() {
  const [email, ...nameParts] = process.argv.slice(2);
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    console.error('Usage: npm run setup:admin -- you@example.com "Your Name"');
    process.exit(1);
  }
  const name = nameParts.join(" ").trim() || email;
  const db = supabaseAdmin();
  const lower = email.toLowerCase();

  let userId: string | null = null;
  const created = await db.auth.admin.createUser({ email: lower, email_confirm: true });
  if (created.data.user) userId = created.data.user.id;
  else {
    // Already has a sign-in account: find it.
    for (let page = 1; page <= 20 && !userId; page++) {
      const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
      if (error) throw new Error(error.message);
      userId = data.users.find((u) => u.email?.toLowerCase() === lower)?.id ?? null;
      if (data.users.length < 200) break;
    }
  }
  if (!userId) throw new Error(`Could not create or find a sign-in account for ${lower}: ${created.error?.message ?? "unknown error"}`);

  const { error } = await db.from("app_users").upsert({ id: userId, email: lower, name, role: "admin", active: true, rep_id: null });
  if (error) throw new Error(error.message);
  await db.from("audit_log").insert({ actor: "setup script", action: "user.create_admin", detail: `${lower} made administrator` });
  console.log(`${lower} is now an administrator. Sign in at your dashboard's /login page.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
