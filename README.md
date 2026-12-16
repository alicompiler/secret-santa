# Secret Santa App

An Arabic Secret Santa for our offices. Plain HTML, CSS and JavaScript, with Supabase for storage and sign-in.

To try it without a database, open [index.html](index.html) and choose **جرّب القرعة**. Nothing is saved.

## Who can do what

| | Shared password | Coordinator password |
|---|---|---|
| Register people and see the list | Yes | Yes |
| Close registration, verify, edit or remove people | No | Yes |
| Set the date, budget, note and offices | No | Yes |
| Start a new season | No | Yes |
| Replace a lost code | No | Yes |
| Start or cancel the draw | No | Yes |
| See who has opened their result | No | Yes |
| See a match | With that person's code | With that person's code |

The coordinator ticks **آني المنظّم** on the sign-in screen and enters the coordinator password. The database enforces these rules. Share the coordinator password only with the coordinator.

## Set up or upgrade

You need Node.js 22.13 or newer. The same command sets up a new project and upgrades an existing one. It keeps registrations, codes and draws.

1. Create a short-lived [Supabase access token](https://supabase.com/dashboard/account/tokens) for the project in `config.js`. Grant read and write for Project settings, Auth config and Database, and read for API keys and API key secrets.
2. In a terminal in this folder, run `npm run setup`. On macOS you can double-click **Setup Secret Santa.command** instead.
3. Enter the token, the shared password and the coordinator password. If an account already exists, enter its current password: setup never changes it.
4. When you see **Ready!**, revoke the token.
5. Publish `index.html`, `styles.css`, `app.js`, `config.js` and `assets/` on a static HTTPS host. Leave out the other files.

To change either password, delete that account in Supabase under **Authentication → Users**, then run setup again with the new one. Participants are not affected.

### By hand

1. In Supabase Auth settings, turn off new sign-ups and anonymous sign-ins. Keep the email provider on.
2. Under **Authentication → Users**, create two confirmed users with different passwords: `santa@example.com` and `coordinator@example.com`.
3. In the SQL Editor, run these files from `supabase/migrations` in order. For an existing database, skip the first.
   - `20261216000000_secret_santa.sql`
   - `20261216030000_private_matches.sql`
   - `20261216040000_coordinator.sql`

Always run the coordinator file last. Running `private_matches` on its own lets the shared password start the draw again.

## Run the exchange

- The coordinator opens **الإعدادات** to set the exchange date, budget, a note and the offices. Everyone sees the first three after signing in.
- Everyone registers a name, an office and optionally what they like, which only the coordinator and the person buying their gift can see. Each gets a private code. The browser saves it with their name, but they should keep a copy for other devices.
- Each office has its own draw and needs at least two people. An office with nobody is skipped.
- The coordinator taps **سد التسجيل** to close registration, then **انسخ القائمة للگروب** to post the names and ask everyone to confirm them. They tick each person they have verified and use **تعديل** to fix or remove entries. While registration is closed, only the coordinator can change the list.
- The coordinator taps **سوّي القرعة** to draw. The draw stays blocked until everyone on the list is verified or removed.
- After the draw, the coordinator sees who hasn't opened their result, but never who got whom.
- **إلغاء القرعة** cancels the draw and erases every match, including ones people have seen. Names and codes stay. Tell everyone before drawing again.
- Everyone signs in again and taps **منو طلعلي؟**. If several people registered in the same browser, they pick their name first. The result says whose match it is.

### Someone leaves after the draw

The coordinator opens **خيارات** beside the name and taps **احذف**. Whoever was buying for that person gets the leaver's recipient instead, and no other match changes. That giver goes back to "hasn't looked", so the coordinator can tell who it was. Ask everyone to check their result again. If the office has only two people, cancel the draw instead.

To add someone after the draw, cancel it and draw again.

### Next year

In **الإعدادات**, tap **موسم جديد**. This permanently deletes every name, code and match and reopens registration. Offices stay.

### Lost codes

The coordinator makes a new code with **رمز جديد**, before or after the draw, and sends it only to that person. This also covers a connection that dropped before the code appeared.

The coordinator sees the new code, so after the draw they could use it to look at that match. The old code stops working, so its owner would notice.

## Tests

Run `npm install`, then `npm test`. The tests use an in-memory database and never contact Supabase.
