import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.TIXWIX_WORKER_SERVICE_KEY;
if (!url || !key) {
  throw new Error(
    "Set NEXT_PUBLIC_SUPABASE_URL and TIXWIX_WORKER_SERVICE_KEY to the same authorized environment.",
  );
}
const db = createClient(url, key, {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
    detectSessionInUrl: false,
  },
});

for (const name of ["run_waitlist_sweep", "deliver_notices"]) {
  const { data, error } = await db.rpc(name, { p_limit: 50 });
  if (error)
    throw new Error(
      `${name} failed (${error.code || "database unavailable"}).`,
    );
  console.log(name, data);
}
