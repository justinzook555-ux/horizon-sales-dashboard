-- Product lines. The roster itself is NOT seeded here: reps must be added
-- on Settings → Representatives by choosing their real Salesforce user,
-- because the dashboard identifies reps by Salesforce User Id, never by name.
--
-- Business rules are seeded by the app on first use (from the defaults in
-- src/lib/config/business-rules.ts). Reference benchmarks are loaded from
-- Settings → Goals & benchmarks once the roster is mapped.

insert into public.product_lines (name, sort_order) values
  ('Barns', 1),
  ('Sheds', 2),
  ('Kennels', 3),
  ('Greenhouses', 4),
  ('Coops', 5)
on conflict (name) do nothing;

insert into public.integration_settings (key, value, updated_by) values
  ('quickbooks.use_for_sales', 'false'::jsonb, 'migration')
on conflict (key) do nothing;
