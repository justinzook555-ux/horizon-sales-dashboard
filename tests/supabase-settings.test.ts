import { describe, expect, it } from "vitest";
import { supabaseSettings } from "@/lib/supabase/settings";

describe("Supabase settings names", () => {
  it("reads the names Vercel's Supabase integration creates", () => {
    const s = supabaseSettings({
      SUPABASE_URL: "https://abc.supabase.co",
      SUPABASE_ANON_KEY: "anon",
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
      SUPABASE_SERVICE_ROLE_KEY: "service",
      SUPABASE_SECRET_KEY: "sb_secret_x",
      // A custom public prefix (as typed into the integration) is ignored.
      "Horizon-SalesSUPABASE_URL": "https://wrong.example",
    });
    expect(s).toEqual({ url: "https://abc.supabase.co", publicKey: "anon", serverKey: "service" });
  });

  it("reads a manual setup's NEXT_PUBLIC_ names", () => {
    const s = supabaseSettings({ NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service" });
    expect(s).toEqual({ url: "https://abc.supabase.co", publicKey: "anon", serverKey: "service" });
  });

  it("falls back to Supabase's newer key names and skips blank values", () => {
    const s = supabaseSettings({ SUPABASE_URL: " ", NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x", SUPABASE_SECRET_KEY: "sb_secret_x" });
    expect(s).toEqual({ url: "https://abc.supabase.co", publicKey: "sb_publishable_x", serverKey: "sb_secret_x" });
  });

  it("reports missing settings as null", () => {
    expect(supabaseSettings({})).toEqual({ url: null, publicKey: null, serverKey: null });
  });
});
