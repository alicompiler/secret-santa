// Run only on an isolated in-memory database. Auth claims stand in for Supabase's JWT.
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { PGlite } = require("@electric-sql/pglite");

async function database(t) {
  const db = new PGlite();
  t.after(() => db.close());
  const query = async (sql, params) => (await db.query(sql, params)).rows[0]?.result;
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql as
      $$select 'c9f9272f-47bf-42cc-a030-b48b081efec3'::uuid$$;
    create function auth.jwt() returns jsonb language sql as
      $$select current_setting('test.jwt')::jsonb$$;
  `);
  await db.exec(readFileSync(join(__dirname, "../supabase/migrations/20261216000000_secret_santa.sql"), "utf8"));
  const upgrade = async () => {
    for (const file of ["20261216010000_name_and_office.sql", "20261216020000_office_draws.sql", "20261216030000_private_matches.sql"]) {
      await db.exec(readFileSync(join(__dirname, "../supabase/migrations", file), "utf8"));
    }
  };
  return { db, query, upgrade };
}

test("one SQL Editor upgrade fixes email-era registration and safely runs twice", async t => {
  const { db, query } = await database(t);
  const repair = readFileSync(join(__dirname, "../supabase/migrations/20261216030000_private_matches.sql"), "utf8");
  await db.exec(`
    set test.jwt = '{"email":"santa@example.com"}';
    select public.santa_register('نور', 'old@example.com', 'اليرموك');
  `);
  await db.exec(repair);
  await db.exec("set role authenticated");
  const entry = await query("select public.santa_join(p_name => 'علي', p_office => 'اليرموك') result");
  assert.equal(entry.workshop.people.length, 2);
  assert.match(entry.code, /^[A-F0-9]{20}$/);
  const ids = entry.workshop.people.map(p => p.id);
  await query("select public.santa_confirm_draw($1::uuid[]) result", [ids]);
  await db.exec("reset role");
  await db.exec(repair);
  await db.exec("set role authenticated");
  const match = await query("select public.santa_my_match($1) result", [entry.code]);
  assert.deepEqual(match, { name: "نور", office: "اليرموك" });
});

test("upgrade keeps existing participants and draw assignments", async t => {
  const { db, query, upgrade } = await database(t);
  await db.exec(`
    set test.jwt = '{"email":"santa@example.com"}';
    select public.santa_register('نور علي', 'a@example.com', 'اليرموك');
    select public.santa_register('نور علي', 'b@example.com', 'العرصات');
    select public.santa_draw(array(select id from santa.participants));
  `);
  const before = await db.query("select id, recipient_id from santa.participants order by id");
  await upgrade();
  assert.deepEqual((await db.query("select id, recipient_id from santa.participants order by id")).rows, before.rows);
  assert.equal(await query("select to_regprocedure('public.santa_draw(uuid[])') as result"), null);
  assert.equal(await query("select to_regprocedure('public.santa_reveal(text)') as result"), null);
  assert.equal(await query("select to_regprocedure('public.santa_register(text,text,text)') as result"), null);
  await assert.rejects(db.query("select work_email from santa.participants"), /does not exist/);
  for (const old of ["santa_reveal(uuid)", "santa_remove(uuid)", "santa_draw_by_office(uuid[])"]) {
    assert.equal(await query("select to_regprocedure($1) as result", ["public." + old]), null);
  }
  assert.deepEqual(await query("select public.santa_workshop() result"), { drawn: true, people: [] });
  const { rows } = await db.query("select match_code, office from santa.participants");
  assert.notEqual(rows[0].match_code, rows[1].match_code);
  const match = await query("select public.santa_my_match($1) result", [rows[0].match_code]);
  assert.equal(match.office, rows[1].office);
});

test("only the shared login can manage a single, immutable exchange", async t => {
  const { db, query, upgrade } = await database(t);
  await upgrade();
  const workshop = () => query("select public.santa_workshop() result");
  const draw = ids => query("select public.santa_confirm_draw($1::uuid[]) result", [ids]);
  const codes = new Map();
  const add = async (name, office) => {
    const { code, workshop } = await query("select public.santa_join($1,$2) result", [name, office]);
    assert.match(code, /^[0-9A-F]{20}$/);
    assert.ok(!JSON.stringify(workshop).includes(code));
    const added = workshop.people.find(person => !codes.has(person.id));
    assert.equal(added.office, office);
    assert.equal(added.name, name.trim().replace(/\s+/g, " "));
    codes.set(added.id, code);
    return workshop;
  };
  const reveal = code => query("select public.santa_my_match($1) result", [code]);
  const remove = (id, code = codes.get(id)) => query("select public.santa_remove($1,$2) result", [id, code]);

  await db.exec("set role anon");
  await assert.rejects(workshop(), /permission denied/);
  await assert.rejects(draw([]), /permission denied/);
  await assert.rejects(add("test", "اليرموك"), /permission denied/);
  await assert.rejects(reveal(null), /permission denied/);
  await db.exec(`set role authenticated; set test.jwt = '{"email":"wrong@example.com"}'`);
  await assert.rejects(workshop(), /shared_login_required/);
  await db.exec(`set test.jwt = '{"email":"santa@example.com","is_anonymous":true}'`);
  await assert.rejects(workshop(), /shared_login_required/);
  await db.exec(`set test.jwt = '{"email":"santa@example.com","is_anonymous":false}'`);
  await assert.rejects(db.query("select * from santa.participants"), /permission denied/);
  assert.deepEqual(await workshop(), { drawn: false, people: [] });
  await assert.rejects(draw([]), /too_few/);
  await assert.rejects(add("A", "unknown"), /check constraint/);
  const first = await add(" Test  Name ", "اليرموك");
  assert.equal(first.people[0].name, "Test Name");
  await assert.rejects(add("test   name", "اليرموك"), /duplicate_participant/);
  const other = await add("Test Name", "العرصات");
  assert.equal(other.people.length, 2);
  await assert.rejects(draw(other.people.map(p => p.id)), /office_too_small/);
  const uneven = await add("Second Person", "اليرموك");
  await assert.rejects(draw(uneven.people.map(p => p.id)), /office_too_small/);
  assert.deepEqual(await workshop(), uneven);
  const otherId = other.people.find(p => p.office === "العرصات").id;
  await assert.rejects(remove(first.people[0].id, codes.get(otherId)), /invalid_code/);
  await remove(uneven.people.find(p => p.name === "Second Person").id);
  await remove(otherId);
  await assert.rejects(draw([first.people[0].id]), /too_few/);
  assert.deepEqual((await remove(first.people[0].id)).people, []);

  const size = 35;
  for (let i = 0; i < size; i++) {
    await add("Person " + i, i % 2 ? "اليرموك" : "العرصات");
  }
  const { people } = await workshop();
  assert.deepEqual(Object.keys(people[0]).sort(), ["id", "name", "office"]);
  const ids = people.map(p => p.id);
  await assert.rejects(draw(ids.slice(1)), /roster_changed/);
  await assert.rejects(draw([...ids.slice(1), ids[1]]), /roster_changed/);
  assert.equal(await reveal(codes.get(ids[0])), null);
  assert.deepEqual(await draw(ids), { drawn: true, people: [] });
  assert.deepEqual(await workshop(), { drawn: true, people: [] });
  assert.equal(await reveal(ids[0]), null);
  assert.equal(await reveal(people[0].name), null);
  assert.equal(await reveal(""), null);
  await assert.rejects(draw(ids), /draw_closed/);
  await assert.rejects(remove(ids[0]), /draw_closed/);
  await assert.rejects(add("Late", "العرصات"), /draw_closed/);
  assert.equal(await reveal("00000000-0000-0000-0000-000000000000"), null);

  const recipients = new Set();
  for (let i = 0; i < size; i++) {
    const match = await reveal(codes.get(ids[i]));
    assert.deepEqual(Object.keys(match).sort(), ["name", "office"]);
    assert.deepEqual(match, await reveal(codes.get(ids[i]).toLowerCase().match(/.{4}/g).join("-")));
    assert.notEqual(match.name, people[i].name);
    assert.equal(match.office, people[i].office);
    assert.equal(match.office, people.find(p => p.name === match.name).office);
    recipients.add(match.name);
  }
  assert.equal(recipients.size, size);
});

test("a single participating office with two employees gets a reciprocal pair", async t => {
  const { db, query, upgrade } = await database(t);
  await upgrade();
  await db.exec(`
    set role authenticated;
    set test.jwt = '{"email":"santa@example.com"}';
  `);
  const codes = new Map();
  for (const name of ["علي", "نور"]) {
    const data = await query("select public.santa_join($1, 'العرصات') result", [name]);
    codes.set(name, data.code);
  }
  const { people } = await query("select public.santa_workshop() result");
  const ids = people.map(person => person.id);
  await query("select public.santa_confirm_draw($1::uuid[]) result", [ids]);
  for (let i = 0; i < 2; i++) {
    const recipient = await query("select public.santa_my_match($1) result", [codes.get(people[i].name)]);
    assert.equal(recipient.name, people[1 - i].name);
    assert.equal(recipient.office, "العرصات");
  }
});
