# Secret Santa App

This is a tool for my colleges in the company for secret santa.

you know the rules, we need to build an application for the following:

- register people (Name, Office)
- make a draw
- add example for the draw (many people, with an action to make a draw, and what will happen when the draw is conducted)
- show the person that i should gift

Use Supabase to store the data.

Protect the application using a single shared password through Supabase Auth.

Use one predefined Supabase account with its email hardcoded. Display only a password field and authenticate using `signInWithPassword`.

Protection is not a big deal, this tool is just for fun.

Disable public registration and anonymous authentication. Do not implement individual accounts or a custom backend. Never expose the shared password or service role key in the frontend.

The application is just simple html/css/js app, that is 100% responsive.

the offices we have:

- اليرموك
- العرصات

make the design enjoyable

## Preview

Open [index.html](index.html) and choose **جرّب القرعة** (try an example draw). This runs locally with 12 fictional colleagues. You can change the list and draw names. The example shows one participant’s match and can be repeated. Exiting the example discards its data.

## Set up the company exchange

### Upgrade an existing exchange

If registration reports «قاعدة بيانات القرعة تحتاج تحديث», the current app needs the `santa_join` function. In Finder, double-click **Fix Registration.command**. It copies the upgrade to the clipboard and opens the project's Supabase SQL Editor. Paste with **Command+V** and click **Run**. Alternatively, paste the whole [upgrade file](supabase/migrations/20261216030000_private_matches.sql) into the SQL Editor yourself. Wait for **Secret Santa registration ready**, then reload the app and try registering.

This single upgrade works on the original database or any later version. It permanently removes obsolete participant email addresses, enables office draws and assigns private codes to participants who lack one. It keeps existing names, offices, codes and matches. For earlier registrations, distribute codes privately as described below. Updating the database does not require a new shared password.

### Automated setup for the configured project on macOS

Double-click **Setup Secret Santa.command** in Finder. It uses Node.js 24 or newer and opens [Supabase access tokens](https://supabase.com/dashboard/account/tokens). Create a short-lived token scoped to project `xblmbjcvntjbdumnesao`. Grant read and write for Project settings, Auth config and Database. Grant read only for API keys and API key secrets. See [Supabase token permissions](https://supabase.com/docs/guides/platform/personal-access-tokens).

Enter the token and your chosen shared password only at the hidden Terminal prompts. The setup tool uses the [Management API](https://supabase.com/docs/reference/api/introduction) to configure Auth and install missing migrations. It retrieves the project key needed to create the confirmed shared user in memory, checks the login and workshop, and signs out its test session. It preserves existing draws and passwords. Revoke the temporary token when finished. Keep the setup files off the static site.

### Manual setup

1. Use a dedicated Supabase project. In [Auth settings](https://supabase.com/docs/guides/auth/general-configuration), turn off **Allow new users to sign up** and **Allow anonymous sign-ins**. Keep the email provider enabled. The included [CLI configuration](supabase/config.toml) disables both sign-up options for local Supabase. Copying static files does not change hosted Auth settings.
2. In **Authentication → Users**, choose **Add user → Create new user**. Create one confirmed user with the email `santa@example.com` and a shared password. To use another address, replace that email in both [config.js](config.js) and the migration before running it. Use the dashboard to set the password and share it privately.
3. For a new database, run the [initial migration](supabase/migrations/20261216000000_secret_santa.sql) then the [single upgrade](supabase/migrations/20261216030000_private_matches.sql) in the project’s SQL Editor. Leave the Data API enabled for the public schema. The participant table lives in the private `santa` schema. The authenticated functions check the shared account and return only the data the screen needs.
4. In [config.js](config.js), fill in `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` from the project’s Connect dialog. The publishable key starts with `sb_publishable_`. Never put the shared password, secret key or service role key into any project file.
5. Serve `index.html`, `styles.css`, `app.js`, `config.js` and `assets/` from a static HTTPS host. For local testing, run `python3 -m http.server 8000 --bind 127.0.0.1` from this directory and open [localhost](http://127.0.0.1:8000/). The live app loads Supabase JS v2 from jsDelivr. The illustrations are local and the optional web fonts have system fallbacks.

## Run the exchange

- Participants sign in with the shared password and enter their name and office. Names must be distinct within each office. Add a middle name if two people share a name. The app displays a personal code once at registration. Save it privately. If registering a colleague, give only that person their code. Removing a registration before the draw requires its code.
- One action runs a separate draw for each participating office. Each needs at least two people. An empty office is skipped. A lone participant blocks the whole draw until a colleague from the same office joins or the participant is removed. Agree on an organizer because anyone with the shared password can register or start the draw. Refresh the participant list before confirming.
- **سوّي القرعة** (make the draw) shuffles each office into its own ring. Each participant gives one gift and receives one. The database checks the confirmed roster and locks the exchange once the draw succeeds. Use the example for practice. The live screen has no reset or redraw.
- Registration saves the personal code in this browser’s local storage. It stays there after sign-out. Keep a private backup for a new device, a different browser or cleared storage. The most recent registration or successful reveal replaces the saved code for this project. The shared password and match are never saved in local storage.
- After the draw, sign in and tap **منو طلعلي؟** to reveal your recipient. The code fills in automatically on the same browser and site. On another device, enter it once. **خبّي الاسم** hides the match. **امسح الرمز من هالمتصفّح** clears the local copy only.
- The shared login has no separate employee identities. Anyone signed in who knows a participant’s code can see that match. The app never displays all the pairings.

### Existing registrations or a lost code

The Supabase project administrator can look up a code in the SQL Editor without displaying pairings. Substitute the participant’s exact name and office. Verify who requested it and send only that person their code privately. The code works with or without hyphens.

```sql
select name, office, match_code
from santa.participants
where name = 'نور علي' and office = 'اليرموك';
```

## Tests

The app needs no build step. For development tests, install the test dependencies with `npm install` using Node 24 or newer, then run `npm test`. The tests use jsdom for interface interactions, a mocked Supabase client, and an isolated PostgreSQL database in PGlite with simulated Auth claims.
