// One-time local setup. Never load this file in the app.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";

const sharedEmail = "santa@example.com";
const coordinatorEmail = "coordinator@example.com";
const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
// The project comes from the app's own settings, so both always match.
const config = read("../config.js");
const ref = config.match(/SUPABASE_URL = "https:\/\/([a-z0-9]+)\.supabase\.co"/)?.[1];
const project = "https://" + ref + ".supabase.co";
const management = "https://api.supabase.com/v1/projects/" + ref;

class SetupError extends Error {}

// One transaction: private_matches alone would let the shared login draw.
export function exchangeSql() {
  return read("./migrations/20261216030000_private_matches.sql").replace(/^commit;[\s\S]*/m, "") +
    read("./migrations/20261216040000_coordinator.sql").replace(/^begin;\r?$/m, "");
}

export async function setup(token, password, coordinatorPassword, request = fetch) {
  if (!/^sbp_\S+$/.test(token)) throw new SetupError("Use a personal access token from the Supabase access tokens page.");
  // The shared password may be blank once its account exists. It is then not checked.
  for (const value of password ? [password, coordinatorPassword] : [coordinatorPassword]) {
    if (!value || value.length < 8 || value === token) {
      throw new SetupError("Choose shared and coordinator passwords of at least 8 characters, separate from the token.");
    }
  }
  if (password === coordinatorPassword) {
    throw new SetupError("The coordinator password must differ from the shared password.");
  }
  const accounts = [
    { label: "shared", email: sharedEmail, password, coordinator: false },
    { label: "coordinator", email: coordinatorEmail, password: coordinatorPassword, coordinator: true }
  ];

  const publishable = config.match(/SUPABASE_PUBLISHABLE_KEY = "(sb_publishable_[^"]+)"/)?.[1];
  if (!publishable || !ref ||
      !config.includes('SHARED_EMAIL = "' + sharedEmail + '"') ||
      !config.includes('COORDINATOR_EMAIL = "' + coordinatorEmail + '"')) {
    throw new SetupError("Check the project URL, publishable key and emails in config.js.");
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
      } else if (step.startsWith("Sign in")) {
        hint = "Check that password. An existing account's password is never overwritten.";
      } else if (step.startsWith("Create")) {
        hint = "Check the password requirements and the account email in Authentication → Users.";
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
      to_jsonb(array(select lower(email) from auth.users
        where lower(email) in ('santa@example.com', 'coordinator@example.com'))) as registered
  `);
  if (typeof state?.installed !== "boolean" || state.installed !== state.workshop ||
      !Array.isArray(state.registered)) {
    throw new SetupError("Unexpected database state. No changes made. Check the santa schema.");
  }

  const missing = accounts.filter(account => !state.registered.includes(account.email));
  if (!password && missing.some(account => account.email === sharedEmail)) {
    throw new SetupError("The shared account does not exist yet. Choose a shared password.");
  }
  let adminKey;
  if (missing.length) {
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

  for (const { label, email, password } of missing) {
    console.log("Creating the confirmed " + label + " account…");
    const headers = { apikey: adminKey };
    if (adminKey.startsWith("eyJ")) headers.Authorization = "Bearer " + adminKey;
    await call("Create " + label + " account", project + "/auth/v1/admin/users", headers, "POST",
      { email, password, email_confirm: true });
  }

  console.log(password ? "Verifying both logins…" : "Verifying the coordinator login…");
  const sessions = [];
  try {
    for (const { label, email, password, coordinator } of accounts.filter(account => account.password)) {
      const session = await call("Sign in (" + label + ")", project + "/auth/v1/token?grant_type=password",
        publicHeaders, "POST", { email, password });
      if (!session.access_token) throw new SetupError("Supabase did not issue a session.");
      sessions.push({ coordinator, headers: { ...publicHeaders, Authorization: "Bearer " + session.access_token } });
    }
    if (!state.installed) {
      console.log("Installing the Secret Santa database…");
      await sql("Install database", read("./migrations/20261216000000_secret_santa.sql"));
    }
    console.log("Updating registration, office draws, private matches and coordinator access…");
    await sql("Update exchange", exchangeSql());
    for (let attempt = 0; ; attempt++) {
      try {
        for (const { coordinator, headers } of sessions) {
          const workshop = await call("Verify workshop", project + "/rest/v1/rpc/santa_workshop",
            headers, "POST", {});
          if (!Array.isArray(workshop?.people) || typeof workshop.drawn !== "boolean" ||
              workshop.coordinator !== coordinator) {
            throw new SetupError("Unexpected workshop response.");
          }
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
    for (const { headers } of sessions) {
      await call("Close test session", project + "/auth/v1/logout?scope=local", headers, "POST");
    }
  }
  console.log("Ready! Auth, login, workshop and registration endpoint verified.");
}

// Typed values are never echoed, put in argument lists or saved.
async function askHidden(labels) {
  const muted = new Writable({ write: (chunk, encoding, done) => done() });
  const prompt = createInterface({ input: process.stdin, output: muted, terminal: true, historySize: 0 });
  prompt.on("SIGINT", () => {
    process.stdout.write("\nCancelled. No changes made.\n");
    process.exit(130);
  });
  const answers = [];
  for (const label of labels) {
    process.stdout.write(label + ": ");
    answers.push(await prompt.question(""));
    process.stdout.write("\n");
  }
  prompt.close();
  return answers;
}

async function readInputs() {
  // Piped input: token, shared password and coordinator password, one per line.
  if (process.argv.includes("--stdin")) return readFileSync(0, "utf8").split(/\r?\n/);
  // Without a real terminal the typed values would be visible.
  if (!process.stdin.isTTY) {
    throw new SetupError("Run this in PowerShell, Windows Terminal or macOS Terminal, so your passwords stay hidden.");
  }
  console.log("Secret Santa setup for " + ref + ". Inputs are hidden. Press Enter after each one.");
  console.log("For an account that already exists, enter its current password.");
  console.log("You can leave an existing shared password blank to skip checking it.");
  const [token, shared, sharedAgain, coordinator, coordinatorAgain] = await askHidden([
    "Supabase access token", "Shared password (8 or more characters)", "Confirm shared password",
    "Coordinator password (8 or more characters)", "Confirm coordinator password"
  ]);
  if (shared !== sharedAgain || coordinator !== coordinatorAgain) {
    throw new SetupError("Passwords did not match. No changes made.");
  }
  return [token, shared, coordinator];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [token, password, coordinatorPassword] = await readInputs();
    await setup(token.trim(), password, coordinatorPassword);
  } catch (error) {
    console.error(error instanceof SetupError ? error.message : "Could not complete setup. Check your connection and retry.");
    process.exitCode = 1;
  }
}
