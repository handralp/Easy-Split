# Easy-Split

A small app for splitting group expenses with friends. It installs on Android and iPhone home screens straight from the browser (it's a PWA, so no app store is needed), and all data lives in your own free Supabase project.

**Features**
- Username and password accounts. Usernames are unique and no email or phone number is collected.
- **Superadmin account (you)**: a special `superadmin` account that you create yourself in Supabase. Nobody can sign up with that name from the app. When you sign in as superadmin, Settings → Superadmin controls lets you:
  - give **anyone** a temporary password-reset code,
  - **close sign-ups** once your trip group has joined, so nobody else can make an account,
  - **pause the app**: everyone except you sees a "paused" screen until you switch it back on (no data is deleted),
  - see the list of all accounts.
- Password reset without email: a one-time code from the **superadmin** or a **group admin**. Codes last 24 hours and work once.
- Groups that people join with an invite link or code.
- Splits: **Equal**, **Unequal** (exact amounts), **By parts** and **By percent**. Every amount is rounded to 2 decimals, and the shares always add up exactly.
- Two optional tick-boxes, both off by default: **GST / other** (18% unless you change it, with a one-tap 5%; type any other rate) and **Discount** (a % taken off the bill). The discount comes off first, then GST is added on the discounted amount. Everyone pays in proportion to their part.
- Only the person who added an expense can edit or delete it. Everyone else can **comment**.
- Balances and a "settle up" plan that uses the fewest possible payments.
- A payment only counts once the **receiver confirms** it (when the receiver records it themselves, it counts straight away). **Partial payments** are fine: change the amount when you record it, and the rest stays owed.
- Nobody can **leave a group until they're settled** (zero balance and no payment waiting for confirmation).
- **Excel export** of the whole group (summary, expenses with each person's share, payments, comments). Deleting a group **forces the export first**.
- 8 colour themes, including Paper (warm and easy on the eyes).
- An **install pop-up** that appears every time the app is opened in a browser until it's installed.
- **Auto-update**: the app compares its version tag with `version.json` on the server and updates itself when they differ.

---

## 1. Set up Supabase (about 10 minutes)

1. Go to <https://supabase.com>, sign up, and click **New project**.
   - Pick a name (for example `splitease`), set a database password (save it somewhere), and choose the region **South Asia (Mumbai)**.
2. When the project is ready, open **SQL Editor** → **New query**. Paste the whole of [`supabase/schema.sql`](supabase/schema.sql) and click **Run**. You should see "Success. No rows returned".
3. Open **Authentication** → **Sign In / Providers** → **Email** and turn **off** "Confirm email". Save.
   *(Usernames are turned into private addresses like `asha@easysplit.local` that never receive mail, so confirmation must be off.)*
   Leave "Allow new users to sign up" **on**.
4. Click **Connect** at the top of the project (or **Project Settings** → **API Keys**) and copy:
   - the **Project URL** (`https://xxxx.supabase.co`)
   - the **anon public** key (starts with `eyJ…`) or the newer **publishable** key (`sb_publishable_…`). Either one works.
5. In the `js` folder, rename `config.example.js` to **`config.js`**, open it and paste both values in. (Update zips never include `config.js`, so your keys are never overwritten.)
6. **Create the superadmin account.** Go to **Authentication** → **Users** → **Add user** → **Create new user**:
   - Email: `superadmin@easysplit.local`
   - Password: anything strong (only you know it)
   - Tick **Auto Confirm User**, then **Create user**

   In the app, sign in with username **`superadmin`** and that password. You'll see **Superadmin controls** in Settings. Set your **Display name** there too, so your groups see your name and not "superadmin".
   - To change the superadmin password, use Settings → Change password in the app, or run this in the SQL Editor:
     `update auth.users set encrypted_password = extensions.crypt('NEW-PASSWORD', extensions.gen_salt('bf')) where email = 'superadmin@easysplit.local';`
   - To use a different username for the superadmin (say `trip_admin`), run `update public.app_settings set owner_username = 'trip_admin';`, then create the user `trip_admin@easysplit.local` the same way.
   - Use your normal account for trips. Keep the superadmin account for codes and switches.

The anon/publishable key is designed to be public. The database rules in `schema.sql` decide who can read or change what.

## 2. Put the app online

You need **HTTPS** for installing and offline support. Both options below give you HTTPS for free.

### Option A: Netlify (easiest)
1. Go to <https://app.netlify.com/drop>, sign up, and **drag the whole `easy-split` folder** onto the page.
2. Netlify gives you a link like `https://something.netlify.app`. Rename it under **Site configuration** → **Change site name**.
3. Share that link with your friends.

To publish an update: run the version bump (section 4), then open your site in Netlify → **Deploys** → drag the folder again.

### Option B: GitHub Pages
1. Create a GitHub repository and upload the contents of this folder (keep the `.nojekyll` file).
2. Go to **Settings** → **Pages** → Source: **Deploy from a branch** → `main` / root → Save.
3. Your app is at `https://<your-username>.github.io/<repo-name>/`.

GitHub Pages needs a **public** repository on the free plan. That's fine because nothing secret is in these files.

## 3. Keep Supabase from pausing

Free Supabase projects are **paused after about 7 days without activity**. A group that's in use every few days never gets paused, but quiet weeks happen. Two ways to keep it awake (pick one):

**A. GitHub Action (included)**: [`.github/workflows/keepalive.yml`](.github/workflows/keepalive.yml) calls a tiny `ping()` database function every 3 days.
1. Put this folder in a GitHub repository (the same one as option B above is fine).
2. Repository → **Settings** → **Secrets and variables** → **Actions** → add two secrets: `SUPABASE_URL` and `SUPABASE_ANON_KEY`.
3. **Actions** tab → enable workflows → open "Keep Supabase awake" → **Run workflow** once to check that it's green.

One catch: GitHub turns off scheduled jobs in **public** repositories after 60 days without any commits, and sends you an email first. Clicking "Enable workflow" again fixes it. A **private** repository doesn't have this limit, so if you host on Netlify, keep the repository private.

**B. A free cron service**: at <https://cron-job.org> create a job that runs every 3 days:
- URL: `https://YOUR-PROJECT-ID.supabase.co/rest/v1/rpc/ping`, method **POST**
- Headers: `apikey: <your anon key>` and `Content-Type: application/json`. With an `eyJ…` key also add `Authorization: Bearer <your anon key>`.
- Body: `{}`

If it does get paused, open the Supabase dashboard and click **Restore project**. No data is lost.

## 4. Updating the app (auto-update)

Every time you change any file:
```bash
node scripts/bump-version.mjs        # 1.7 -> 1.8, and 1.9 -> 2.0 (updates version.json and js/version.js)
```
No Node.js? Edit the version number by hand in **both** `version.json` and `js/version.js` so they match.

Then deploy again. Each phone checks `version.json` when the app opens, when it comes back to the foreground, and every 30 minutes. If the deployed version differs from its own, it clears the old cached files and reloads on its own. If someone is in the middle of typing an expense, they see an "Update now" bar instead, so nothing they're typing is lost.

### Updating with GitHub Desktop (GitHub Pages)

1. Unzip the new version somewhere (not inside your repository folder).
2. If the version has an upgrade SQL file (see the table below), run it in Supabase first.
3. Copy everything from the new `easy-split` folder into your repository folder and choose **Replace**. The zip has no `js/config.js`, so your URL and key stay as they are.
4. In GitHub Desktop, type a summary such as "Easy-Split 1.7", click **Commit to main**, then **Push origin**.
5. GitHub Pages publishes in a minute or two. Open the app: it updates itself.

### Database upgrades

Some versions also change the database. Those come with a `supabase/upgrade-<version>.sql` file. Run it **once** in Supabase → **SQL Editor** (paste, **Run**), **before** you push the new app files. Upgrade files only add things; your data stays.

| Version | Run in SQL Editor |
|---|---|
| 1.0.5 | `supabase/upgrade-1.0.5.sql` (display names) |
| 1.7 | `supabase/upgrade-1.7.sql` (removes personal recovery codes) |
| 1.9 | `supabase/upgrade-1.9.sql` (placeholder members). Replaces the 1.8 file, which is no longer needed |

A new install needs only `schema.sql`, which already includes every upgrade.

## 5. Using it

- **Create account** → choose a username (private, for signing in), the name others see, and a password. Change your name any time in **Settings → Display name**.
- **New group** → **Group** tab → **Share**. Friends open the link, sign up, and join. Someone hasn't joined yet? The group admin taps **Group** → **＋ Add someone**, types their name, and includes them in expenses as usual. Once they sign up, the admin taps **⋯** next to their name → **Link** with their username, and all their shares and balance move to their account.
- **Add expense** → what it was for → amount before GST → tick GST and/or Discount if needed → who paid and when (the date is today unless you change it) → split → category.
- **Balances** tab → follow the "fewest payments" plan → tap **I paid**. The receiver gets a **Confirm** button, and the payment counts once they tap it.
- **Forgot password?** Ask for a reset code, then on the sign-in screen tap **Forgot?** and enter it with a new password. The superadmin signs in, opens **Settings → Superadmin controls → Reset someone's password**, and sends the code. A group admin can also do it from **Group** → **⋯** next to the person's name.
- **For a trip**: open sign-ups → share the invite link → once everyone has joined, turn **Allow new sign-ups** off. Pause the app between trips if you like.
- **Export**: tap the export icon at the top of a group, or **Group** → **Export expense sheet**. Pick a file name (or keep the suggested one), then **Export**. The first sheet, **Split**, shows every expense with each person's share and, at the bottom, what each person still has to pay.
- **Back button**: from anywhere inside a group it goes to your groups list; from the groups list it closes the app.

## Files

| Path | What it is |
|---|---|
| `index.html`, `css/app.css`, `js/app.js` | The app |
| `js/money.js` | Split math (all in paise, so totals always add up exactly) |
| `js/xlsx.js` | Builds Excel files in the browser, with no libraries |
| `js/config.js` | Your Supabase URL and key (made from `config.example.js` on first install; never in update zips) |
| `js/version.js`, `version.json` | The version tag used for auto-update |
| `sw.js`, `manifest.webmanifest`, `icons/`, `favicon.ico` | What makes it installable. `icons/` holds the app icon in every size phones and browsers ask for (16 to 512 px, maskable for Android, 152/167/180 for iPhone and iPad). The originals are the `.svg` files. |
| `js/vendor/supabase.js` | Supabase client library (v2.120.1, MIT) |
| `supabase/schema.sql` | Database tables, security rules and server functions (for a new install) |
| `supabase/upgrade-*.sql` | One-time database upgrades for an existing install |
| `supabase/cleanup.sql` | Wipes all groups and accounts except the superadmin (start fresh). Cannot be undone |
| `.github/workflows/keepalive.yml` | Keep-alive job |
| `netlify.toml` | Stops Netlify from caching the version files |

## Good to know

- **iPhone**: the install pop-up shows the steps (Safari → Share → Add to Home Screen). Apple doesn't let websites show a one-tap install button.
- **Android/Chrome**: the pop-up has a one-tap **Install** button.
- Live updates: when someone adds an expense, others see it within a second or two (Supabase Realtime). The app also refreshes whenever it's reopened.
- Free plan limits (500 MB database, 50,000 monthly users) are far beyond what 25 friends will use.
