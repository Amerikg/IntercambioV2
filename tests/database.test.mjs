import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("aislamiento, administración y sorteo privado", async () => {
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
      create table public.participants (original_data text);
      insert into public.participants values ('original intacto');
      create function public.create_draw() returns text language sql as $$ select 'original'::text $$;
    `);
    await db.exec(await readFile(new URL("../supabase/migrations/20261214000000_intercambio.sql", import.meta.url), "utf8"));
    const ids = [
      "00000000-0000-0000-0000-000000000001",
      "00000000-0000-0000-0000-000000000002",
      "00000000-0000-0000-0000-000000000003",
      "00000000-0000-0000-0000-000000000004",
      "00000000-0000-0000-0000-000000000005",
    ];
    for (let i = 0; i < ids.length; i++) {
      await db.query("insert into auth.users values ($1, $2, now())", [ids[i], `test${i}@example.test`]);
    }
    await db.query("insert into public.hermana_admin_users values ($1), ($2)", [ids[0], ids[1]]);
    async function login(index) {
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ids[index]]);
      await db.exec("set role authenticated");
    }
    async function rpc(sql, params = []) {
      return db.query(sql, params);
    }

    await login(0);
    const temporary = (await rpc("select public.hermana_admin_add_participant('Temporal', 'temporary@example.test') as id")).rows[0].id;
    await rpc("select public.hermana_admin_remove_participant($1)", [temporary]);
    const restored = (await rpc("select public.hermana_admin_add_participant('Temporal', 'temporary@example.test') as id")).rows[0].id;
    await rpc("select public.hermana_admin_remove_participant($1)", [restored]);
    const people = [];
    for (let i = 0; i < 3; i++) {
      const { rows } = await rpc("select public.hermana_admin_add_participant($1, $2) as id", [
        `Participante ${i}`, `test${i + 1}@example.test`,
      ]);
      people.push(rows[0].id);
      await rpc("select public.hermana_admin_set_attendance($1, true)", [rows[0].id]);
    }
    assert.equal((await rpc("select public.hermana_claim_current_participant() as id")).rows[0].id, null);
    await assert.rejects(() => rpc("select public.hermana_create_draw()"), /not available/);
    await assert.rejects(() => rpc("select public.hermana_admin_set_attendance($1, null)", [people[0]]), /response required/);

    await login(2);
    assert.equal((await rpc("select public.hermana_claim_current_participant() as id")).rows[0].id, people[1]);
    await assert.rejects(() => rpc("select public.hermana_admin_roster()"), /administrator required/);
    await assert.rejects(() => rpc("select public.hermana_admin_add_participant('X', 'x@example.test')"), /administrator required/);
    await assert.rejects(() => rpc("insert into public.hermana_assignments values ($1, $2)", [people[1], people[0]]), /permission denied/);

    await login(0);
    await rpc("select public.hermana_authorize_draw()");
    await db.exec("reset role");
    await db.exec(await readFile(new URL("../supabase/migrations/20261214010000_registro_por_nombre.sql", import.meta.url), "utf8"));
    await login(0);
    await assert.rejects(() => rpc("select public.hermana_admin_remove_participant($1)", [people[1]]), /locked/);
    await assert.rejects(() => rpc("select public.hermana_admin_set_attendance($1, false)", [people[1]]), /locked/);
    const result = await rpc("select public.hermana_create_draw()");
    assert.equal(result.rows[0].hermana_create_draw, "");
    await assert.rejects(() => rpc("select public.hermana_create_draw()"), /not available/);
    assert.equal((await rpc("select * from public.hermana_assignments")).rows.length, 0);

    await login(1);
    assert.equal((await rpc("select public.hermana_claim_current_participant() as id")).rows[0].id, people[0]);
    const adminRows = (await rpc("select * from public.hermana_assignments")).rows;
    assert.equal(adminRows.length, 1);
    assert.equal(adminRows[0].giver_id, people[0]);
    assert.notEqual(adminRows[0].recipient_id, people[0]);
    assert.equal((await rpc("select * from public.hermana_assignments where giver_id = $1", [people[1]])).rows.length, 0);
    await assert.rejects(() => rpc("update public.hermana_assignments set recipient_id = $1", [people[1]]), /permission denied/);
    await assert.rejects(() => rpc("select * from hermana_private.identities"), /permission denied/);
    await assert.rejects(() => rpc("update public.hermana_participants set name = 'Otro' where id = $1", [people[1]]), /permission denied/);

    const recipients = [adminRows[0].recipient_id];
    await db.exec("reset role");
    await db.query("update auth.users set email_confirmed_at = null where id = $1", [ids[3]]);
    await login(3);
    assert.equal((await rpc("select public.hermana_claim_current_participant() as id")).rows[0].id, null);
    assert.equal((await rpc("select * from public.hermana_assignments")).rows.length, 0);
    await db.exec("reset role");
    await db.query("update auth.users set email_confirmed_at = now() where id = $1", [ids[3]]);
    for (let i = 2; i <= 3; i++) {
      await login(i);
      assert.equal((await rpc("select public.hermana_claim_current_participant() as id")).rows[0].id, people[i - 1]);
      const rows = (await rpc("select * from public.hermana_assignments")).rows;
      assert.equal(rows.length, 1);
      assert.equal(rows[0].giver_id, people[i - 1]);
      assert.notEqual(rows[0].recipient_id, people[i - 1]);
      recipients.push(rows[0].recipient_id);
    }
    assert.equal(new Set(recipients).size, 3);
    await login(4);
    assert.equal((await rpc("select public.hermana_claim_current_participant() as id")).rows[0].id, null);
    assert.equal((await rpc("select * from public.hermana_assignments")).rows.length, 0);
    assert.equal((await rpc("select * from public.hermana_participants")).rows.length, 0);
    await db.exec("reset role; set role anon");
    await assert.rejects(() => rpc("select * from public.hermana_assignments"), /permission denied/);
    await assert.rejects(() => rpc("select public.hermana_admin_roster()"), /permission denied/);
    await db.exec("reset role");
    assert.equal((await rpc("select * from public.participants")).rows[0].original_data, "original intacto");
    assert.equal((await rpc("select public.create_draw() as original")).rows[0].original, "original");
  } finally {
    await db.close();
  }
});
