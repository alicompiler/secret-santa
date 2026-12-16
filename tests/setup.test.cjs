const { test } = require("node:test");
const assert = require("node:assert/strict");
const setup = async (...args) => (await import("../supabase/setup.mjs")).setup(...args);

const token = "sbp_test_only";
const password = "local-test-input";

test("setup configures a new exchange and rechecks an installed one without rewriting data", async () => {
  let installed = false;
  let registered = false;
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
      assert.ok(!body?.includes(password));
      if (pathname.endsWith("/database/query")) {
        if (input.query.includes("to_regnamespace")) return ok([{ installed, workshop: installed, registered }]);
        if (!installed) {
          assert.match(input.query, /create table santa.participants/);
          installed = true;
        } else {
          assert.match(input.query, /function public.santa_join\(p_name text, p_office text\)/);
          assert.match(input.query, /function public.santa_my_match/);
          assert.match(input.query, /function public.santa_confirm_draw/);
          updated = true;
        }
        return ok([]);
      }
      if (pathname.endsWith("/api-keys")) {
        assert.equal(search, "?reveal=true");
        assert.ok(!registered);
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
      assert.ok(disabled && !registered);
      assert.equal(headers.apikey, "sb_secret_test");
      assert.deepEqual(input, { email: "santa@example.com", password, email_confirm: true });
      registered = true;
      return ok({});
    }
    assert.match(headers.apikey, /^sb_publishable_/);
    if (pathname === "/auth/v1/settings") return ok({ disable_signup: disabled, external: { anonymous_users: false, email: true } });
    if (pathname === "/auth/v1/token") {
      assert.ok(disabled && registered);
      assert.deepEqual(input, { email: "santa@example.com", password });
      return ok({ access_token: "test_session" });
    }
    if (pathname === "/rest/v1/rpc/santa_join") {
      assert.ok(updated);
      assert.equal(headers.Authorization, undefined);
      assert.deepEqual(input, { p_name: null, p_office: null });
      registrationChecks++;
      return new Response(null, { status: 401 });
    }
    assert.equal(headers.Authorization, "Bearer test_session");
    if (pathname === "/auth/v1/logout") {
      assert.equal(search, "?scope=local");
      logouts++;
      return new Response(null, { status: 204 });
    }
    assert.equal(pathname, "/rest/v1/rpc/santa_workshop");
    assert.ok(installed && updated);
    return ok({ people: [], drawn: false });
  }
  await setup(token, password, request);
  await setup(token, password, request);
  assert.equal(logouts, 2);
  assert.equal(registrationChecks, 2);
});

test("a rejected setup token stops changes and does not echo response details", async () => {
  const calls = [];
  await assert.rejects(setup(token, password, async url => {
    calls.push(url);
    if (url.endsWith("/settings")) return Response.json({});
    return new Response(token + password, { status: 403 });
  }), error => error.status === 403 && !error.message.includes(token) && !error.message.includes(password));
  assert.equal(calls.length, 2);
});
