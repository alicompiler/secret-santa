const { test } = require("node:test");
const assert = require("node:assert/strict");
const setup = async (...args) => (await import("../supabase/setup.mjs")).setup(...args);

const token = "sbp_test_only";
const password = "local-test-input";
const coordinatorPassword = "coordinator-test-input";
const passwords = { "santa@example.com": password, "coordinator@example.com": coordinatorPassword };

test("setup configures a new exchange and rechecks an installed one without rewriting data", async () => {
  let installed = false;
  const registered = [];
  let updated = false;
  let registrationChecks = 0;
  let disabled = false;
  let logouts = 0;
  const ok = data => Response.json(data);
  async function request(url, { method, headers, body }) {
    const { hostname, pathname, search } = new URL(url);
    const input = body && JSON.parse(body);
    if (hostname === "api.supabase.com") {
      assert.equal(headers.Authorization, "Bearer " + token);
      assert.ok(!body?.includes(password) && !body?.includes(coordinatorPassword));
      if (pathname.endsWith("/database/query")) {
        if (input.query.includes("to_regnamespace")) return ok([{ installed, workshop: installed, registered }]);
        if (!installed) {
          assert.match(input.query, /create table santa.participants/);
          installed = true;
        } else {
          assert.match(input.query, /function public.santa_join\(p_name text, p_office text\)/);
          assert.match(input.query, /function public.santa_my_match/);
          assert.match(input.query, /function public.santa_confirm_draw/);
          assert.ok(input.query.lastIndexOf("perform santa.require_coordinator") > input.query.lastIndexOf("function public.santa_confirm_draw"));
          // A failure must undo everything, or the shared login could draw.
          assert.equal(input.query.match(/^begin;/gm).length, 1);
          assert.equal(input.query.match(/^commit;/gm).length, 1);
          updated = true;
        }
        return ok([]);
      }
      if (pathname.endsWith("/api-keys")) {
        assert.equal(search, "?reveal=true");
        assert.ok(registered.length < 2);
        return ok([{ type: "secret", api_key: "sb_secret_test" }]);
      }
      if (pathname.endsWith("/config/auth")) {
        assert.equal(method, "PATCH");
        assert.deepEqual(input, { disable_signup: true, external_anonymous_users_enabled: false, external_email_enabled: true });
        disabled = true;
        return ok({});
      }
    }
    assert.equal(hostname, "xblmbjcvntjbdumnesao.supabase.co");
    assert.ok(!headers.Authorization?.includes(token));
    if (pathname === "/auth/v1/admin/users") {
      assert.ok(disabled && !registered.includes(input.email));
      assert.equal(headers.apikey, "sb_secret_test");
      assert.deepEqual(input, { email: input.email, password: passwords[input.email], email_confirm: true });
      registered.push(input.email);
      return ok({});
    }
    assert.match(headers.apikey, /^sb_publishable_/);
    if (pathname === "/auth/v1/settings") return ok({ disable_signup: disabled, external: { anonymous_users: false, email: true } });
    if (pathname === "/auth/v1/token") {
      assert.ok(disabled && registered.includes(input.email));
      assert.equal(input.password, passwords[input.email]);
      return ok({ access_token: input.email });
    }
    if (pathname === "/rest/v1/rpc/santa_join") {
      assert.ok(updated);
      assert.equal(headers.Authorization, undefined);
      assert.deepEqual(input, { p_name: null, p_office: null });
      registrationChecks++;
      return new Response(null, { status: 401 });
    }
    const account = headers.Authorization.replace("Bearer ", "");
    assert.ok(account in passwords);
    if (pathname === "/auth/v1/logout") {
      assert.equal(search, "?scope=local");
      logouts++;
      return new Response(null, { status: 204 });
    }
    assert.equal(pathname, "/rest/v1/rpc/santa_workshop");
    assert.ok(installed && updated);
    return ok({ people: [], drawn: false, coordinator: account === "coordinator@example.com" });
  }
  await setup(token, password, coordinatorPassword, request);
  assert.equal(registered.length, 2);
  // An exchange from before the coordinator existed gets only that account.
  registered.pop();
  await setup(token, password, coordinatorPassword, request);
  assert.deepEqual(registered, Object.keys(passwords));
  await setup(token, password, coordinatorPassword, request);
  assert.equal(logouts, 6);
  // A blank shared password skips only that login, and only if it exists.
  await setup(token, "", coordinatorPassword, request);
  assert.equal(logouts, 7);
  registered.shift();
  await assert.rejects(setup(token, "", coordinatorPassword, request), /does not exist yet/);
  assert.equal(registrationChecks, 4);
});

test("a rejected setup token stops changes and does not echo response details", async () => {
  const calls = [];
  await assert.rejects(setup(token, password, coordinatorPassword, async url => {
    calls.push(url);
    if (url.endsWith("/settings")) return Response.json({});
    return new Response(token + password, { status: 403 });
  }), error => error.status === 403 && !error.message.includes(token) && !error.message.includes(password));
  assert.equal(calls.length, 2);
});

test("setup refuses a coordinator password that is missing, short or shared", async () => {
  const request = () => assert.fail("no request expected");
  for (const value of [undefined, "short", password, token]) {
    await assert.rejects(setup(token, password, value, request), /password/);
  }
});
