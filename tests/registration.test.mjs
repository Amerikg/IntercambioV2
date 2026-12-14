import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("solicitudes verificadas, aprobación y bloqueo antes del sorteo", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable
        as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to authenticated, anon;
      grant execute on function auth.uid() to authenticated, anon;
    `);
    for (const migration of ["20261214000000_intercambio.sql", "20261214010000_registro_por_nombre.sql"]) {
      await db.exec(await readFile(new URL(`../supabase/migrations/${migration}`, import.meta.url), "utf8"));
    }
    const ids = Array.from({ length: 5 }, (_, i) => `00000000-0000-0000-0000-00000000000${i + 1}`);
    for (let i = 0; i < ids.length; i++) {
      await db.query("insert into auth.users values ($1, $2, now())", [ids[i], `user${i}@example.test`]);
    }
    await db.query("insert into public.hermana_admin_users values ($1), ($2)", [ids[0], ids[1]]);
    async function login(i) {
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ids[i]]);
      await db.exec("set role authenticated");
    }
    const query = (sql, params = []) => db.query(sql, params);

    await login(0);
    const first = (await query("select public.hermana_admin_add_name('Ana') as id")).rows[0].id;
    const second = (await query("select public.hermana_admin_add_name('Sol') as id")).rows[0].id;
    await assert.rejects(() => query("select public.hermana_admin_add_name(' ana ')"), /nombre ya existe/);
    assert.equal((await query("select * from public.hermana_admin_roster()")).rows.length, 2);
    await query("select public.hermana_admin_set_attendance($1, true)", [first]);
    await query("select public.hermana_admin_set_attendance($1, true)", [second]);
    await assert.rejects(() => query("select public.hermana_authorize_draw()"), /cuenta verificada y aprobada/);

    await login(1);
    assert.equal((await query("select * from public.hermana_available_names()")).rows.length, 2);
    await query("select public.hermana_request_registration($1)", [first]);
    assert.equal((await query("select * from public.hermana_my_registration_request()")).rows[0].name, "Ana");
    assert.equal((await query("select public.hermana_claim_current_participant() as id")).rows[0].id, null);
    await assert.rejects(() => query("select * from hermana_private.registration_requests"), /permission denied/);

    await login(2);
    await query("select public.hermana_request_registration($1)", [first]);
    await assert.rejects(() => query("select public.hermana_admin_registration_requests()"), /administrator required/);

    await login(0);
    let requests = (await query("select * from public.hermana_admin_registration_requests()")).rows;
    assert.equal(requests.length, 2);
    const unwanted = requests.find((entry) => entry.email === "user2@example.test");
    await query("select public.hermana_admin_resolve_registration($1, false)", [unwanted.id]);
    requests = (await query("select * from public.hermana_admin_registration_requests()")).rows;
    await query("select public.hermana_admin_resolve_registration($1, true)", [requests[0].id]);
    await assert.rejects(() => query("select public.hermana_authorize_draw()"), /cuenta verificada y aprobada/);

    await login(2);
    assert.equal((await query("select * from public.hermana_my_registration_request()")).rows.length, 0);
    await assert.rejects(() => query("select public.hermana_request_registration($1)", [first]), /no está disponible/);
    await query("select public.hermana_request_registration($1)", [second]);
    await login(0);
    requests = (await query("select * from public.hermana_admin_registration_requests()")).rows;
    await db.exec("reset role");
    await db.query("update auth.users set email_confirmed_at = null where id = $1", [ids[2]]);
    await login(0);
    await assert.rejects(() => query("select public.hermana_admin_resolve_registration($1, true)", [requests[0].id]), /ya no está verificado/);
    await db.exec("reset role");
    await db.query("update auth.users set email_confirmed_at = now() where id = $1", [ids[2]]);
    await login(0);
    await query("select public.hermana_admin_resolve_registration($1, true)", [requests[0].id]);
    await query("select public.hermana_authorize_draw()");
    await query("select public.hermana_create_draw()");
    assert.equal((await query("select * from public.hermana_assignments")).rows.length, 0);
    await assert.rejects(() => query("select public.hermana_admin_resolve_registration($1, true)", [requests[0].id]), /cerrado/);
    await login(1);
    assert.equal((await query("select public.hermana_claim_current_participant() as id")).rows[0].id, first);
    assert.equal((await query("select * from public.hermana_assignments")).rows.length, 1);
    await login(2);
    assert.equal((await query("select public.hermana_claim_current_participant() as id")).rows[0].id, second);
    assert.equal((await query("select * from public.hermana_assignments")).rows[0].giver_id, second);
    await login(3);
    await assert.rejects(() => query("select public.hermana_request_registration($1)", [first]), /cerrado/);
    assert.equal((await query("select * from public.hermana_assignments")).rows.length, 0);
  } finally {
    await db.close();
  }
});
