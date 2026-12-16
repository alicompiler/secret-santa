// One-time local setup. Never load this file in the app.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";

const ref = "xblmbjcvntjbdumnesao";
const project = "https://" + ref + ".supabase.co";
const management = "https://api.supabase.com/v1/projects/" + ref;
const email = "santa@example.com";
const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

class SetupError extends Error {}

export async function setup(token, password, request = fetch) {
  if (!/^sbp_\S+$/.test(token)) throw new SetupError("Use a personal access token from the Supabase access tokens page.");
  if (!password || password.length < 8 || password === token) {
    throw new SetupError("Choose a separate shared password of at least 8 characters.");
  }

  const config = read("../config.js");
  const publishable = config.match(/SUPABASE_PUBLISHABLE_KEY = "(sb_publishable_[^"]+)"/)?.[1];
  if (!publishable || !config.includes('SUPABASE_URL = "' + project + '"') ||
      !config.includes('SHARED_EMAIL = "' + email + '"')) {
    throw new SetupError("The app settings no longer match this project's setup script.");
  }

  // Do not log raw errors, headers or response bodies. Some contain credentials.
  async function call(step, url, headers, method = "GET", body) {
    const response = await request(url, {
      method, headers: { ...headers, "Content-Type": "application/json" },
      body: body && JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) {
      let hint = "Check the project's dashboard and try again.";
      if (url.startsWith(management) && [401, 403].includes(response.status)) {
        hint = "Check the token's project, expiry and permissions.";
      } else if (step === "Sign in") {
        hint = "Check the shared password. An existing account's password is never overwritten.";
      } else if (step === "Create account") {
        hint = "Check the password requirements and the shared email in Authentication → Users.";
      }
      const error = new SetupError(step + " failed (HTTP " + response.status + "). " + hint);
      error.status = response.status;
      throw error;
    }
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }
  const manage = (step, route, method, body) =>
    call(step, management + route, { Authorization: "Bearer " + token }, method, body);
  const sql = (step, query) => manage(step, "/database/query", "POST", { query });
  const publicHeaders = { apikey: publishable };

  console.log("Checking the project and existing setup…");
  await call("Project connection", project + "/auth/v1/settings", publicHeaders);
  const [state] = await sql("Check database", `
    select to_regnamespace('santa') is not null as installed,
      to_regprocedure('public.santa_workshop()') is not null as workshop,
      exists(select 1 from auth.users where lower(email) = 'santa@example.com') as registered
  `);
  if (typeof state?.installed !== "boolean" || state.installed !== state.workshop) {
    throw new SetupError("Unexpected database state. No changes made. Check the santa schema.");
  }

  let adminKey;
  if (!state.registered) {
    const keys = await manage("Read project keys", "/api-keys?reveal=true");
    adminKey = keys.find(key => key.type === "secret" && key.api_key?.startsWith("sb_secret_"))?.api_key
      ?? keys.find(key => key.name === "service_role" && key.api_key?.startsWith("eyJ"))?.api_key;
    if (!adminKey || adminKey.includes("*")) {
      throw new SetupError("Check that the project has a secret key and the token can read API key secrets.");
    }
  }

  console.log("Disabling public sign-ups and anonymous sign-ins…");
  await manage("Configure Auth", "/config/auth", "PATCH", {
    disable_signup: true, external_anonymous_users_enabled: false, external_email_enabled: true
  });
  for (let attempt = 0; ; attempt++) {
    const settings = await call("Verify Auth", project + "/auth/v1/settings", publicHeaders);
    if (settings.disable_signup === true && settings.external?.anonymous_users === false &&
        settings.external.email === true) break;
    if (attempt === 15) throw new SetupError("Auth settings are still updating. Run setup again in a minute.");
    await wait(2000);
  }

  if (!state.registered) {
    console.log("Creating the confirmed shared account…");
    const headers = { apikey: adminKey };
    if (adminKey.startsWith("eyJ")) headers.Authorization = "Bearer " + adminKey;
    await call("Create account", project + "/auth/v1/admin/users", headers, "POST",
      { email, password, email_confirm: true });
  }

  console.log("Verifying the shared login…");
  const session = await call("Sign in", project + "/auth/v1/token?grant_type=password",
    publicHeaders, "POST", { email, password });
  if (!session.access_token) throw new SetupError("Supabase did not issue a session.");
  const signedIn = { ...publicHeaders, Authorization: "Bearer " + session.access_token };
  try {
    if (!state.installed) {
      console.log("Installing the Secret Santa database…");
      await sql("Install database", read("./migrations/20261216000000_secret_santa.sql"));
    }
    console.log("Updating registration, office draws and private matches…");
    await sql("Update exchange", read("./migrations/20261216030000_private_matches.sql"));
    for (let attempt = 0; ; attempt++) {
      try {
        const workshop = await call("Verify workshop", project + "/rest/v1/rpc/santa_workshop",
          signedIn, "POST", {});
        if (!Array.isArray(workshop?.people) || typeof workshop.drawn !== "boolean") {
          throw new SetupError("Unexpected workshop response.");
        }
        // Confirm the Data API has picked up the registration signature. No
        // participant is created: the publishable key alone must be denied.
        try {
          await call("Check registration", project + "/rest/v1/rpc/santa_join",
            publicHeaders, "POST", { p_name: null, p_office: null });
          throw new SetupError("Registration unexpectedly allowed public access.");
        } catch (error) {
          if (![401, 403].includes(error.status)) throw error;
        }
        break;
      } catch (error) {
        if (error.status !== 404 || attempt === 10) throw error;
        await wait(1500);
      }
    }
  } finally {
    await call("Close test session", project + "/auth/v1/logout?scope=local", signedIn, "POST");
  }
  console.log("Ready! Auth, shared login, workshop and registration endpoint verified.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [token, password] = readFileSync(0, "utf8").split("\n");
    await setup(token.trim(), password);
  } catch (error) {
    console.error(error instanceof SetupError ? error.message : "Could not complete setup. Check your connection and retry.");
    process.exitCode = 1;
  }
}
