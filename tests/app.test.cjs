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
  let drawn = false;
  const people = [];
  const db = {
    auth: {
      onAuthStateChange() {},
      async signInWithPassword({ email, password }) {
        assert.equal(email, "santa@example.com");
        loggedIn = password === "test-input";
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
        assert.deepEqual(Object.keys(args).sort(), ["p_name", "p_office"]);
        people.push({ id: String(people.length), name: args.p_name, office: args.p_office });
        return { data: { workshop: { people, drawn }, code: "1234567890ABCDEF000" + people.length } };
      } else if (name === "santa_confirm_draw") {
        assert.equal(args.p_ids.join(), "0,1");
        drawn = true;
      } else if (name === "santa_my_match") {
        assert.deepEqual(Object.keys(args), ["p_code"]);
        const index = ["1234567890ABCDEF0001", "1234567890ABCDEF0002"].indexOf(args.p_code.replaceAll("-", ""));
        return { data: index < 0 ? null : people[1 - index] };
      } else assert.equal(name, "santa_workshop");
      return { data: { people: drawn ? [] : people, drawn } };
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
    assert.deepEqual(Object.values(storage), ["1234567890ABCDEF000" + people.length]);
    $("ticket").close();
    assert.equal($("ticket-code").textContent, "");
  }
  await click("draw");
  assert.equal(drawn, false);
  assert.equal($("draw-warning").hidden, false);
  assert.match($("draw-warning").textContent, /القرعة نهائية/);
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
  assert.equal(code.value, "1234567890ABCDEF0002");
  assert.equal($("match").hidden, true);
  await submit("reveal");
  assert.equal($("recipient").textContent, "A");
  await click("hide");
  assert.equal(code.value, "1234567890ABCDEF0002");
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
  assert.deepEqual(Object.values(storage), ["1234567890ABCDEF0001"]);
  assert.equal(code.value, "");

  const reopened = openApp(t, db);
  Object.assign(reopened.window.localStorage, storage);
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
