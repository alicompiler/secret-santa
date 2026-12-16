// Run only on an isolated in-memory database. Auth claims stand in for Supabase's JWT.
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { PGlite } = require("@electric-sql/pglite");

const brief = ({ coordinator, registration_open, drawn, people }) =>
  ({ coordinator, registration_open, drawn, people });

const verifyAll = db => db.exec(`reset role; update santa.participants set checked = true; set role authenticated`);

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
    const installed = await query("select to_regprocedure('public.santa_new_season()') is not null as result");
    const older = installed ? [] : ["20261216010000_name_and_office.sql", "20261216020000_office_draws.sql"];
    for (const file of [...older, "20261216030000_private_matches.sql", "20261216040000_coordinator.sql"]) {
      await db.exec(readFileSync(join(__dirname, "../supabase/migrations", file), "utf8"));
    }
  };
  return { db, query, upgrade };
}

test("one SQL Editor upgrade fixes email-era registration and safely runs twice", async t => {
  const { db, query } = await database(t);
  const repair = ["20261216030000_private_matches.sql", "20261216040000_coordinator.sql"]
    .map(file => readFileSync(join(__dirname, "../supabase/migrations", file), "utf8")).join("\n");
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
  await db.exec(`set test.jwt = '{"email":"coordinator@example.com"}'`);
  await verifyAll(db);
  await query("select public.santa_confirm_draw($1::uuid[]) result", [ids]);
  await db.exec("reset role");
  await db.exec(repair);
  await db.exec("set role authenticated");
  const match = await query("select public.santa_my_match($1) result", [entry.code]);
  assert.deepEqual(match, { name: "نور", office: "اليرموك", wish: "", giver: { name: "علي", office: "اليرموك" } });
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
  for (const old of ["santa_reveal(uuid)", "santa_remove(uuid,text)", "santa_draw_by_office(uuid[])"]) {
    assert.equal(await query("select to_regprocedure($1) as result", ["public." + old]), null);
  }
  assert.deepEqual(brief(await query("select public.santa_workshop() result")), { coordinator: false, registration_open: true, drawn: true, people: [] });
  const { rows } = await db.query("select match_code, office from santa.participants");
  assert.notEqual(rows[0].match_code, rows[1].match_code);
  const match = await query("select public.santa_my_match($1) result", [rows[0].match_code]);
  assert.equal(match.office, rows[1].office);
});

test("only the two logins can manage a single, immutable exchange, and only the coordinator draws", async t => {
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
  const as = name => db.exec(`set test.jwt = '{"email":"${name}@example.com","is_anonymous":false}'`);
  const reveal = code => query("select public.santa_my_match($1) result", [code]);
  const remove = id => query("select public.santa_remove($1,false) result", [id]);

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
  assert.deepEqual(brief(await workshop()), { coordinator: false, registration_open: true, drawn: false, people: [] });
  await assert.rejects(draw([]), /coordinator_required/);
  await as("coordinator");
  await assert.rejects(draw([]), /too_few/);
  await assert.rejects(add("A", "unknown"), /unknown_office/);
  const first = await add(" Test  Name ", "اليرموك");
  assert.equal(first.people[0].name, "Test Name");
  await assert.rejects(add("test   name", "اليرموك"), /duplicate_participant/);
  const other = await add("Test Name", "العرصات");
  assert.equal(other.people.length, 2);
  await assert.rejects(draw(other.people.map(p => p.id)), /office_too_small/);
  const uneven = await add("Second Person", "اليرموك");
  await assert.rejects(draw(uneven.people.map(p => p.id)), /office_too_small/);
  assert.deepEqual(await workshop(), uneven);
  await as("santa");
  await assert.rejects(draw(uneven.people.map(p => p.id)), /coordinator_required/);
  const otherId = other.people.find(p => p.office === "العرصات").id;
  await assert.rejects(remove(otherId), /coordinator_required/);
  await as("coordinator");
  await remove(uneven.people.find(p => p.name === "Second Person").id);
  await remove(otherId);
  await assert.rejects(remove(otherId), /roster_changed/);
  await assert.rejects(draw([first.people[0].id]), /too_few/);
  assert.deepEqual((await remove(first.people[0].id)).people, []);

  const size = 35;
  for (let i = 0; i < size; i++) {
    await add("Person " + i, i % 2 ? "اليرموك" : "العرصات");
  }
  await as("santa");
  const { people } = await workshop();
  assert.deepEqual(Object.keys(people[0]).sort(), ["id", "name", "office"]);
  const ids = people.map(p => p.id);
  await as("santa");
  await assert.rejects(draw(ids), /coordinator_required/);
  assert.equal((await workshop()).drawn, false);
  await as("coordinator");
  await assert.rejects(draw(ids.slice(1)), /roster_changed/);
  await assert.rejects(draw([...ids.slice(1), ids[1]]), /roster_changed/);
  await assert.rejects(reveal(codes.get(ids[0])), /not_drawn/);
  await assert.rejects(draw(ids), /not_verified/);
  await verifyAll(db);
  const drawn = await draw(ids);
  assert.equal(drawn.drawn, true);
  assert.deepEqual(Object.keys(drawn.people[0]).sort(), ["checked", "id", "name", "office", "seen", "wish"]);
  await as("santa");
  assert.deepEqual(brief(await workshop()), { coordinator: false, registration_open: true, drawn: true, people: [] });
  await as("coordinator");
  assert.equal(await reveal(ids[0]), null);
  assert.equal(await reveal(people[0].name), null);
  assert.equal(await reveal(""), null);
  await assert.rejects(draw(ids), /draw_closed/);
  await assert.rejects(add("Late", "العرصات"), /draw_closed/);
  assert.equal(await reveal("00000000-0000-0000-0000-000000000000"), null);

  await as("santa");
  const recipients = new Set();
  for (let i = 0; i < size; i++) {
    const match = await reveal(codes.get(ids[i]));
    assert.deepEqual(Object.keys(match).sort(), ["giver", "name", "office", "wish"]);
    assert.deepEqual(match.giver, { name: people[i].name, office: people[i].office });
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
    set test.jwt = '{"email":"coordinator@example.com"}';
  `);
  const codes = new Map();
  for (const name of ["علي", "نور"]) {
    const data = await query("select public.santa_join($1, 'العرصات') result", [name]);
    codes.set(name, data.code);
  }
  const { people } = await query("select public.santa_workshop() result");
  const ids = people.map(person => person.id);
  await verifyAll(db);
  await query("select public.santa_confirm_draw($1::uuid[]) result", [ids]);
  for (let i = 0; i < 2; i++) {
    const recipient = await query("select public.santa_my_match($1) result", [codes.get(people[i].name)]);
    assert.equal(recipient.name, people[1 - i].name);
    assert.equal(recipient.office, "العرصات");
  }
});

test("coordinator tools verify, edit, close registration, replace codes and cancel a draw", async t => {
  const { db, query, upgrade } = await database(t);
  await upgrade();
  const as = name => db.exec(`set test.jwt = '{"email":"${name}@example.com"}'`);
  const call = (name, ...args) =>
    query(`select public.santa_${name}(${args.map((_, i) => "$" + (i + 1))}) result`, args);
  await db.exec("set role authenticated");
  await as("santa");
  const codes = {};
  for (const name of ["A", "B", "C"]) codes[name] = (await call("join", name, "اليرموك")).code;
  const { people } = await call("workshop");
  const id = name => people.find(p => p.name === name).id;
  const ids = people.map(p => p.id);

  const tools = [["set_registration", false], ["check", id("A"), true], ["edit", id("A"), "X", "اليرموك", ""],
    ["save_settings", null, "", "", ["X"]], ["new_season"],
    ["remove", id("A"), false], ["new_code", id("A")], ["cancel_draw"]];
  for (const tool of tools) await assert.rejects(call(...tool), /coordinator_required/);
  await assert.rejects(db.query("select * from santa.settings"), /permission denied/);
  await db.exec("set role anon");
  for (const tool of tools) await assert.rejects(call(...tool), /permission denied/);
  await db.exec("set role authenticated");

  await as("coordinator");
  assert.equal((await call("set_registration", false)).registration_open, false);
  await as("santa");
  await assert.rejects(call("join", "Late", "اليرموك"), /registration_closed/);
  await as("coordinator");
  const late = await call("join", "Late", "اليرموك");
  await call("remove", late.workshop.people.find(p => p.name === "Late").id, false);
  const find = (state, name) => state.people.find(p => p.name === name);
  assert.equal(find(await call("check", id("A"), true), "A").checked, true);
  await assert.rejects(call("edit", id("A"), " b ", "اليرموك", ""), /duplicate_participant/);
  await assert.rejects(call("edit", id("A"), " ", "اليرموك", ""), /check constraint/);
  assert.equal(find(await call("edit", id("A"), " A  Fixed ", "اليرموك", ""), "A Fixed").id, id("A"));
  await assert.rejects(call("cancel_draw"), /not_drawn/);

  await call("check", id("B"), true);
  await assert.rejects(call("confirm_draw", ids), /not_verified/);
  await call("check", id("C"), true);
  await call("confirm_draw", ids);
  await as("santa");
  assert.equal((await call("my_match", codes.A)).giver.name, "A Fixed");
  await as("coordinator");
  let state = await call("workshop");
  assert.deepEqual(state.people.filter(p => p.seen).map(p => p.name), ["A Fixed"]);
  assert.ok(!JSON.stringify(state).includes("recipient"));
  const before = await call("my_match", codes.B);
  const { code } = await call("new_code", id("B"));
  assert.equal(await call("my_match", codes.B), null);
  assert.deepEqual(await call("my_match", code), before);
  await assert.rejects(call("edit", id("A"), "Z", "اليرموك", ""), /draw_closed/);

  state = await call("cancel_draw");
  assert.equal(state.drawn, false);
  assert.equal(state.registration_open, false);
  assert.equal(state.people.length, 3);
  assert.ok(state.people.every(p => !p.seen));
  await assert.rejects(call("my_match", codes.A), /not_drawn/);
  assert.equal((await call("confirm_draw", ids)).drawn, true);
  assert.equal((await call("my_match", codes.A)).giver.name, "A Fixed");
});

test("settings, gift ideas, leavers and a new season", async t => {
  const { db, query, upgrade } = await database(t);
  await upgrade();
  const call = (name, ...args) =>
    query(`select public.santa_${name}(${args.map((_, i) => "$" + (i + 1))}) result`, args);
  await db.exec(`set role authenticated; set test.jwt = '{"email":"coordinator@example.com"}'`);
  const save = offices => call("save_settings", "2026-12-30", " 25 ", "note", offices);
  let state = await save([" One ", "", "Two", "One"]);
  assert.deepEqual(state.offices, ["One", "Two"]);
  assert.deepEqual(state.event, { date: "2026-12-30", budget: "25", note: "note" });
  await assert.rejects(save([]), /invalid_offices/);
  await assert.rejects(save(["x".repeat(25)]), /invalid_offices/);

  const codes = {};
  for (const name of ["A", "B", "C"]) codes[name] = (await call("join", name, "One", " likes " + name)).code;
  for (const name of ["D", "E"]) codes[name] = (await call("join", name, "Two")).code;
  await assert.rejects(call("join", "F", "اليرموك"), /unknown_office/);
  await assert.rejects(call("join", "F", "One", "x".repeat(201)), /check constraint/);
  await assert.rejects(save(["One"]), /office_in_use/);
  // Settings and people survive running the upgrade again.
  await db.exec("reset role");
  await upgrade();
  await db.exec("set role authenticated");
  state = await call("workshop");
  assert.deepEqual(state.offices, ["One", "Two"]);
  assert.equal(state.people.length, 5);
  const id = name => state.people.find(p => p.name === name).id;

  await verifyAll(db);
  await call("confirm_draw", state.people.map(p => p.id));
  const matches = {};
  for (const name in codes) matches[name] = await call("my_match", codes[name]);
  assert.equal(matches.A.wish, "likes " + matches.A.name);
  await assert.rejects(call("remove", id("D"), true), /pair_left/);
  await assert.rejects(call("remove", id("A"), false), /roster_changed/);
  const giver = matches.B.name === "A" ? "B" : "C";
  const after = await call("remove", id("A"), true);
  assert.equal(after.drawn, true);
  assert.deepEqual(after.people.filter(p => !p.seen).map(p => p.name), [giver]);
  assert.equal((await call("my_match", codes[giver])).name, matches.A.name);
  for (const name of ["B", "C", "D", "E"].filter(n => n !== giver)) {
    assert.deepEqual(await call("my_match", codes[name]), matches[name]);
  }

  state = await call("new_season");
  assert.deepEqual(brief(state), { coordinator: true, registration_open: true, drawn: false, people: [] });
  assert.deepEqual(state.event, { date: null, budget: "", note: "" });
  assert.deepEqual(state.offices, ["One", "Two"]);
});
