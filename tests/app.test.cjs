const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const read = file => readFileSync(join(__dirname, "..", file), "utf8");

function openApp(t, db) {
  const { window } = new JSDOM(read("index.html"), { runScripts: "outside-only", url: "https://santa.test" });
  t.after(() => window.close());
  window.scrollTo = window.HTMLElement.prototype.scrollIntoView = () => {};
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function (value) {
    if (!this.open) return;
    this.open = false;
    this.returnValue = value;
    this.dispatchEvent(new window.Event("close"));
  };
  if (db) window.supabase = { createClient: () => db };
  const config = db ? read("config.js") : read("config.js").replace(/(const SUPABASE_\w+ = )".*?"/g, '$1""');
  window.eval(config + "\n" + read("app.js"));
  const $ = id => window.document.getElementById(id);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const click = async id => { $(id).click(); await settle(); };
  const submit = async id => { $(id).requestSubmit(); await settle(); };
  const confirm = async () => { $("confirm").close("yes"); await settle(); };
  return { $, click, submit, confirm, window };
}

test("Iraqi Arabic layout, accessible labels and field validation", async t => {
  const { $, click, submit } = openApp(t);
  const doc = $("login").ownerDocument;
  assert.equal(doc.documentElement.lang, "ar-IQ");
  assert.equal(doc.documentElement.dir, "rtl");
  assert.equal(doc.title, "سيكرت سانتا");
  assert.equal(doc.querySelector('[type="email"], [name="email"]'), null);
  await submit("login-form");
  assert.match($("password").validationMessage, /كلمة السر/);
  await click("toggle-password");
  assert.equal($("toggle-password").getAttribute("aria-label"), "إخفاء كلمة السر");
  await click("try");
  const fields = $("register").elements;
  await submit("register");
  assert.match(fields.name.validationMessage, /الاسم/);
  assert.match(fields.office[0].validationMessage, /المكتب/);
  fields.office[1].click();
  assert.equal(fields.office[0].validationMessage, "");
  assert.match($("people").textContent, /نور علي/);
  $("people").querySelector("button").click();
  assert.match($("confirm-text").textContent, /تحذف .*نور علي/);
});

test("example works without a project and never sends participant data", async t => {
  const { $, click, submit, confirm } = openApp(t);
  await click("try");
  assert.equal($("count").textContent, "١٢");
  const fields = $("register").elements;
  fields.name.value = "<b>سارة</b>";
  fields.office.value = "اليرموك";
  await submit("register");
  assert.equal($("people").children.length, 13);
  assert.equal($("people").querySelector("b"), null);
  fields.name.value = "  نور   علي ";
  fields.office.value = "اليرموك";
  await submit("register");
  assert.match($("register-error").textContent, /بنفس المكتب/);
  assert.equal($("people").children.length, 13);
  $("people").querySelector("button").click();
  await confirm();
  assert.equal($("people").children.length, 12);

  const offices = new Map([...$("people").children].map(li =>
    [li.querySelector("bdi").textContent, li.querySelector("span").textContent]
  ));
  assert.match($("office-counts").textContent, /اليرموك · ٦/);
  assert.match($("office-counts").textContent, /العرصات · ٦/);
  for (let i = 0; i < 10; i++) {
    await click("draw");
    assert.equal($("confirm").open, true);
    assert.match($("confirm-text").textContent, /عدد المشاركين ١٢/);
    await confirm();
    assert.equal($("pairs"), null);
    assert.equal($("reveal").elements.person, undefined);
    assert.equal($("people").children.length, 0);
    assert.match($("lookup-hint").textContent, /نور علي/);
    await submit("reveal");
    const recipient = $("recipient").textContent;
    assert.notEqual(recipient, "نور علي");
    assert.equal(offices.get(recipient), "اليرموك");
    await click("hide");
    await submit("reveal");
    assert.equal($("recipient").textContent, recipient);
    await click("hide");
    assert.equal($("recipient").textContent, "");
    await click("again");
  }
  await click("exit");
  assert.equal($("login").hidden, false);
  assert.equal($("workshop").hidden, true);
});

test("a lone employee blocks the draw and an empty office is skipped", async t => {
  const { $, click, confirm } = openApp(t);
  await click("try");
  for (let i = 0; i < 6; i++) {
    const row = [...$("people").children].find(li => li.querySelector("span").textContent === "اليرموك");
    row.querySelector("button").click();
    await confirm();
    if (i === 4) {
      assert.equal($("draw").disabled, true);
      assert.match($("hint").textContent, /اليرموك/);
      await click("draw");
      assert.equal($("confirm").open, false);
    }
  }
  assert.equal($("draw").disabled, false);
  await click("draw");
  await confirm();
  assert.equal($("pairs"), null);
  assert.match($("lookup-hint").textContent, /العرصات/);
});

test("shared password flow and live RPC boundaries", async t => {
  let loggedIn = false;
  let role;
  let drawn = false;
  const people = [];
  const db = {
    auth: {
      onAuthStateChange() {},
      async signInWithPassword({ email, password }) {
        role = email;
        loggedIn = password === (email === "coordinator@example.com" ? "coordinator-input" : "test-input");
        return { error: loggedIn ? null : { code: "invalid_credentials" } };
      },
      async signOut({ scope }) {
        assert.equal(scope, "local");
        loggedIn = false;
        return { error: null };
      }
    },
    async rpc(name, args) {
      assert.ok(loggedIn);
      if (name === "santa_join") {
        assert.deepEqual(Object.keys(args).sort(), ["p_name", "p_office", "p_wish"]);
        people.push({ id: String(people.length), name: args.p_name, office: args.p_office, checked: true });
        return { data: { workshop: { people, drawn, coordinator: role === "coordinator@example.com" }, code: "1234567890ABCDEF000" + people.length } };
      } else if (name === "santa_confirm_draw") {
        assert.equal(role, "coordinator@example.com");
        assert.equal(args.p_ids.join(), "0,1");
        drawn = true;
      } else if (name === "santa_my_match") {
        assert.deepEqual(Object.keys(args), ["p_code"]);
        const index = ["1234567890ABCDEF0001", "1234567890ABCDEF0002"].indexOf(args.p_code.replaceAll("-", ""));
        return { data: index < 0 ? null : { ...people[1 - index], giver: people[index] } };
      } else assert.equal(name, "santa_workshop");
      return { data: { people: drawn ? [] : people, drawn, coordinator: role === "coordinator@example.com" } };
    }
  };
  const { $, submit, click, confirm, window } = openApp(t, db);
  const storage = window.localStorage;
  $("password").value = "invalid";
  await submit("login-form");
  assert.match($("login-error").textContent, /كلمة السر مو صحيحة/);
  $("password").value = "test-input";
  await submit("login-form");
  assert.equal($("password").value, "");
  assert.equal($("open").hidden, false);
  assert.equal($("draw").disabled, true);
  for (const name of ["A", "B"]) {
    const fields = $("register").elements;
    fields.name.value = name;
    fields.office.value = "العرصات";
    await submit("register");
    assert.equal($("ticket").open, true);
    assert.equal($("ticket-code").textContent, "1234-5678-90AB-CDEF-000" + people.length);
    assert.equal(JSON.parse(Object.values(storage)[0]).length, people.length);
    $("ticket").close();
    assert.equal($("ticket-code").textContent, "");
  }
  assert.equal($("draw").hidden, true);
  assert.equal($("coordinator-only").hidden, false);
  assert.equal($("tools").hidden, true);
  assert.equal($("people").querySelector("button, input"), null);
  await click("exit");
  $("as-coordinator").checked = true;
  $("password").value = "test-input";
  await submit("login-form");
  assert.match($("login-error").textContent, /كلمة السر مو صحيحة/);
  assert.equal($("as-coordinator").checked, true);
  $("password").value = "coordinator-input";
  await submit("login-form");
  assert.equal($("as-coordinator").checked, false);
  assert.equal($("draw").hidden, false);
  assert.equal($("coordinator-only").hidden, true);
  $("people").querySelector("button").click();
  assert.equal($("manage").open, true);
  $("manage").close("remove");
  assert.equal($("confirm").open, true);
  $("confirm").close("cancel");
  await click("draw");
  assert.equal(drawn, false);
  assert.equal($("draw-warning").hidden, false);
  assert.match($("draw-warning").textContent, /تنمسح كل النتائج/);
  assert.ok($("confirm").querySelector('button[value="cancel"][autofocus]'));
  $("confirm").close("cancel");
  assert.equal(drawn, false);
  await click("draw");
  await confirm();
  assert.equal(drawn, true);
  assert.equal($("results"), null);
  assert.equal($("complete").hidden, false);
  assert.equal($("people").children.length, 0);
  assert.equal($("reveal").elements.person, undefined);
  const code = $("reveal").elements.code;
  const saved = $("reveal").elements.saved;
  const pick = value => { saved.value = value; saved.dispatchEvent(new window.Event("change")); };
  // Two people registered here: neither code may be assumed to be the viewer's.
  assert.equal(code.value, "");
  assert.deepEqual([...saved.options].slice(1).map(o => o.textContent), ["B — العرصات", "A — العرصات"]);
  assert.equal($("forget-code").hidden, true);
  pick("1234567890ABCDEF0002");
  assert.equal(code.value, "1234567890ABCDEF0002");
  assert.equal($("match").hidden, true);
  await submit("reveal");
  assert.equal($("recipient").textContent, "A");
  assert.match($("giver").textContent, /B/);
  await click("hide");
  pick("1234567890ABCDEF0002");
  await click("forget-code");
  assert.equal(code.value, "1234567890ABCDEF0001");
  await click("forget-code");
  assert.equal(storage.length, 0);
  assert.equal(code.value, "");
  await submit("reveal");
  assert.match(code.validationMessage, /رمزك الخاص/);
  assert.equal($("match").hidden, true);
  code.value = "0";
  code.dispatchEvent(new code.ownerDocument.defaultView.Event("input"));
  await submit("reveal");
  assert.match($("reveal-error").textContent, /الرمز/);
  assert.equal(storage.length, 0);
  assert.equal($("match").hidden, true);
  code.value = "1234-5678-90AB-CDEF-0001";
  await submit("reveal");
  assert.equal(code.value, "");
  assert.equal($("recipient").textContent, "B");
  assert.equal($("office").textContent, "العرصات");
  await click("exit");
  assert.equal($("recipient").textContent, "");
  assert.equal(loggedIn, false);
  assert.deepEqual(JSON.parse(Object.values(storage)[0]), [{ code: "1234567890ABCDEF0001", name: "A", office: "العرصات" }]);
  assert.equal(code.value, "");

  const reopened = openApp(t, db);
  // A bare code saved by an older version still works.
  reopened.window.localStorage.setItem(Object.keys(storage)[0], "1234567890ABCDEF0001");
  await reopened.click("try");
  await reopened.click("draw");
  await reopened.confirm();
  assert.equal(reopened.$("reveal").elements.code.value, "");
  await reopened.submit("reveal");
  await reopened.click("exit");
  reopened.$("password").value = "test-input";
  await reopened.submit("login-form");
  assert.equal(reopened.$("reveal").elements.code.value, "1234567890ABCDEF0001");
  assert.equal(reopened.$("match").hidden, true);
});

test("registration still displays the private code when local storage is blocked", async t => {
  const workshop = { people: [], drawn: false };
  const db = {
    auth: { onAuthStateChange() {}, async signInWithPassword() { return {}; } },
    async rpc(name) {
      return { data: name === "santa_join" ? { workshop, code: "1234567890ABCDEF0001" } : workshop };
    }
  };
  const { $, submit, window } = openApp(t, db);
  Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked"); } });
  $("password").value = "test-input";
  await submit("login-form");
  $("register").elements.name.value = "نور";
  $("register").elements.office.value = "اليرموك";
  await submit("register");
  assert.equal($("ticket").open, true);
  assert.match($("ticket-storage").textContent, /ما سمح/);
  assert.equal($("ticket-code").textContent, "1234-5678-90AB-CDEF-0001");
});

test("coordinator tools appear only for the coordinator", async t => {
  const calls = [];
  const state = { coordinator: true, registration_open: true, drawn: false, people: [
    { id: "1", name: "A", office: "اليرموك", checked: false, seen: false },
    { id: "2", name: "B", office: "اليرموك", checked: true, seen: true }
  ] };
  const db = {
    auth: { onAuthStateChange() {}, async signInWithPassword() { return {}; } },
    async rpc(name, args) {
      calls.push([name, args]);
      if (name === "santa_set_registration") state.registration_open = args.p_open;
      if (name === "santa_check") state.people[0].checked = args.p_checked;
      if (name === "santa_confirm_draw") state.drawn = true;
      if (name === "santa_cancel_draw") state.drawn = false;
      if (state.reject) return { error: { message: state.reject } };
      if (name === "santa_my_match") return { error: { message: "not_drawn" } };
      const data = structuredClone(state);
      return { data: name === "santa_new_code" ? { workshop: data, code: "1234567890ABCDEF0009" } : data };
    }
  };
  const { $, submit, click, confirm, window } = openApp(t, db);
  const last = () => calls.at(-1);
  $("password").value = "x";
  await submit("login-form");
  assert.equal($("tools").hidden, false);
  // One unverified person blocks the draw.
  assert.equal($("draw").disabled, true);
  assert.match($("hint").textContent, /أشّر/);
  $("people").querySelector("input").click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual({ ...last()[1] }, { p_id: "1", p_checked: true });
  assert.equal($("people").querySelector("input").checked, true);
  assert.equal($("draw").disabled, false);
  await click("toggle-registration");
  assert.equal(state.registration_open, false);
  assert.equal($("register").hidden, false);

  $("people").querySelector("button").click();
  $("manage-form").elements.editName.value = " A  Fixed ";
  $("manage-form").elements.editOffice.value = "العرصات";
  $("manage-form").elements.editWish.value = " tea ";
  $("manage-form").querySelector('[value="save"]').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual({ ...last()[1] }, { p_id: "1", p_name: "A Fixed", p_office: "العرصات", p_wish: "tea" });
  $("people").querySelector("button").click();
  $("manage").close("code");
  await confirm();
  assert.equal($("ticket-code").textContent, "1234-5678-90AB-CDEF-0009");
  assert.equal(window.localStorage.length, 0);
  $("ticket").close();

  await click("draw");
  await confirm();
  assert.equal($("follow-up").hidden, false);
  assert.equal($("results-list").children.length, 2);
  $("results-list").querySelector("button").click();
  assert.equal($("manage-fields").hidden, true);
  $("manage").close("remove");
  assert.match($("confirm-text").textContent, /A — اليرموك.*باقي النتائج ما تتغيّر/);
  $("confirm").close("cancel");

  await click("open-settings");
  const settings = $("settings-form").elements;
  assert.equal(settings.officeList.value, "اليرموك\nالعرصات");
  settings.eventDate.value = "2026-12-30";
  settings.budget.value = "25";
  const save = async () => {
    $("settings-form").querySelector('[value="save"]').click();
    await new Promise(resolve => setImmediate(resolve));
  };
  // A rejected save keeps the dialog and what was typed.
  state.reject = "office_in_use";
  await save();
  assert.equal($("settings").open, true);
  assert.equal(settings.budget.value, "25");
  assert.match($("settings-error").textContent, /ناس مسجّلين/);
  delete state.reject;
  await save();
  assert.equal($("settings").open, false);
  assert.equal(last()[0], "santa_save_settings");
  assert.equal(last()[1].p_date, "2026-12-30");
  assert.equal(last()[1].p_offices.length, 2);
  Object.assign(state, { offices: ["One"], event: { date: "2026-12-30", budget: "<b>25</b>", note: "" } });
  await click("refresh-results");
  assert.match($("event").textContent, /<b>25<\/b>/);
  assert.equal($("office-options").querySelectorAll("input:checked").length, 1);
  // An abandoned invalid field must not block the next save.
  await click("open-settings");
  settings.officeList.value = "";
  await save();
  assert.equal($("settings").open, true);
  assert.notEqual(settings.officeList.validationMessage, "");
  $("settings").close("cancel");
  await click("open-settings");
  assert.equal(settings.officeList.validationMessage, "");
  $("settings").close("season");
  assert.equal($("confirm-word").hidden, false);
  assert.equal($("confirm-form").checkValidity(), false);
  $("confirm-form").elements.confirmWord.value = "مسح";
  $("confirm-form").elements.confirmWord.setCustomValidity("");
  assert.equal($("confirm-form").checkValidity(), true);
  await confirm();
  assert.equal(last()[0], "santa_new_season");

  await click("cancel-draw");
  assert.equal($("confirm-word").hidden, true);
  await confirm();
  assert.equal($("open").hidden, false);

  // A cancelled draw must not erase the code saved in a participant's browser.
  state.coordinator = false;
  state.drawn = true;
  state.people = [];
  const key = `secret-santa:code:${read("config.js").match(/https:[^"]+/)[0]}`;
  window.localStorage.setItem(key, "1234567890ABCDEF0001");
  await click("refresh-list");
  assert.equal($("follow-up").hidden, true);
  state.drawn = false;
  await submit("reveal");
  assert.match($("work-error").textContent, /انلغت/);
  assert.equal(window.localStorage.getItem(key), "1234567890ABCDEF0001");
  assert.equal($("open").hidden, false);
  assert.equal($("tools").hidden, true);
  assert.equal($("register").hidden, true);
  assert.equal($("registration-closed").hidden, false);
});
