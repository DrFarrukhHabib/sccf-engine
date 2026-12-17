# Backups and restoring the database

The engine's data (tokens, rulings, signatures, events, questions, rankings) lives in one Cloudflare D1 database,
`sccf`. Three things protect it:

| Protection | What it covers | Where |
| --- | --- | --- |
| **Time Travel** (Cloudflare, built in, free) | The live database at any minute in the last **7 days** | Cloudflare |
| **Nightly backups** | A full copy every night at 03:17 UTC (07:17 Dubai), kept **90 days** | R2 bucket `sccf-backups`, folder `exports/YYYY-MM-DD/` |
| **Restore test** | Proves a backup really restores, complete, every month | GitHub → Actions → **restore-test** |

Never paste a token or password into a chat or a file. Tokens go only into the GitHub or Cloudflare settings pages.

---

## 1. One-time setup for the restore test

### 1a. Create a Cloudflare token for the restore test

1. **Copy your account ID.** In the Cloudflare dashboard, open **Workers & Pages**. The **Account ID** is on the
   right-hand side; click it to copy. (It is the same value as the engine's `CF_ACCOUNT_ID` secret.)
2. Click your profile icon (top right) → **My Profile** → **API Tokens** → **Create Token** →
   **Create Custom Token** (Get started).
   - Token name: `Najm restore test`
   - Permissions, two lines:
     - **Account** · **D1** · **Edit**
     - **Account** · **Workers R2 Storage** · **Read**
   - Account Resources: **Include** · your account
   - Leave the rest as it is → **Continue to summary** → **Create Token**. Copy the token; it is shown only once.

Cloudflare cannot limit a D1 token to one database, so this token could in principle change `sccf`. The protection
is in the restore test itself: it only ever names `sccf-restore-test` and refuses the live database by name and by ID
(`src/restore/guard.ts`). If you ever stop running the restore test, delete this token (same page → **⋯** → **Delete**).

### 1b. Store it in GitHub

On GitHub, open the repository **sccf-engine** → **Settings** → **Secrets and variables** → **Actions** →
**New repository secret**:

- Name `CF_RESTORE_TOKEN`, secret: the token → **Add secret**.
- Again **New repository secret**: name `CF_ACCOUNT_ID`, secret: the account ID → **Add secret**.

### 1c. Make `main` GitHub's default branch

GitHub only shows the **Run workflow** button, and only runs monthly schedules, for workflows on the default branch,
which is still `feat/engine`.

1. First check that Cloudflare deploys from `main`: Cloudflare dashboard → **Workers & Pages** → **sccf-engine** →
   **Settings** → **Build** (look for the production branch, under branch control). It should say `main`. If it says anything else,
   stop and tell Claude.
2. GitHub → **sccf-engine** → **Settings** → **General** → **Default branch** → the switch icon → choose `main` →
   **Update** → confirm.

From then on, new pull requests target `main` by default.

---

## 2. Running the restore test

It runs by itself at 00:37 UTC (04:37 Dubai) on the 2nd of each month, just after the free plan's daily limits
reset. To run it by hand:

1. GitHub → **sccf-engine** → **Actions** → **restore-test** (left) → **Run workflow** (right).
2. Fill in, or leave as they are:
   - **Backup day**: e.g. `2026-12-11`. Empty means the newest backup from today or yesterday (UTC).
   - **Keep the spare database afterwards**: leave unticked, unless you want to look at it in the Cloudflare dashboard.
   - **max_writes**: leave `60000`. A run uses about 3 writes per restored row. On 17 December 2026 the full backup
     (17,777 rows) needed about 49,000; with only the newest night of market rankings restored (see below) it needs
     about 29,500. The engine itself uses under 10,000 a day, so 60,000 leaves a safe margin within the account's 100,000.
3. **Run workflow**. It takes a few minutes. Open the run and scroll to its **Summary**.

**Only the newest night of market rankings is restored** (your decision, 17 December 2026). The backup keeps all 14
nights (7,000 rows), and the summary shows them in the column "Left out by design". The rankings are fetched again every
night, the Top 500 lists are kept separately and restored in full, and leaving out the older nights saves about 40% of
the writes. The only effect after a real restore: the fast track (tokens in the top 100 for 7 nights in a row) pauses
until 7 new nights have built up, about a week.

**Passed** means: every table in the database is in the backup; every table has the same number of rows (apart from
the older rankings left out by design); every row is identical, value by value; and three sample rulings (the oldest, a middle one and the newest) came back with all their
signatures and events. The summary also gives the number of tokens with an approved ruling, to compare with the
Approved tab on the desk on the backup's date. It can be slightly lower on the desk, because withdrawn or returned rulings
are not shown there as approved.

**Failed** (GitHub also emails you): the summary says why. The usual causes:

| Message | What to do |
| --- | --- |
| The secrets … are not set | Do 1a and 1b. |
| No backup found in exports/… | The nightly backup did not run. The desk's status box should already show it red. Run again with an older **Backup day**, and tell Claude. |
| Stopped before importing: about N writes … | The backup has outgrown the 60,000 limit. Run again just after 00:00 UTC with a higher **max_writes** (the account has 100,000 writes a day, shared with the engine), and tell Claude. |
| Any table with **NO** in the Match column | The backup does not restore completely. Tell Claude at once; do not rely on the backups until fixed. |
| Could not delete the spare database | Delete it by hand: Cloudflare dashboard → **Storage & databases** → **D1 SQL database** → `sccf-restore-test` → **Settings** → **Delete**. Check the name: never delete `sccf`. |

The spare database exists only for the few minutes of a run. A free account may have 10 databases, so it does not
crowd anything out.

---

## 3. Emergency: the live database is damaged or lost

First decide which case you are in.

- **Damaged, and the damage is less than 7 days old** (for example wrong data written, rulings missing, something
  deleted by mistake, and `sccf` still exists): use **A. Time Travel**. It keeps every change up to the minute
  you choose.
- **Lost** (the database is gone), **or the damage is older than 7 days**, **or Time Travel fails**: use
  **B. Restore from a nightly backup**. Everything written after that backup is lost and must be redone.

In both cases, first stop new changes: pause the scheduled task **Najm Screener – AI Analyst** in Claude, and do not
approve anything on the desk until the restore is finished.

### A. Time Travel (damage within 7 days)

This changes the live database. It needs a computer with Node.js (https://nodejs.org, the LTS version).

1. Work out the last good moment, in UTC (Dubai minus 4 hours), e.g. `2026-12-14T21:00:00Z`.
2. Open a terminal (Mac: **Terminal**; Windows: **PowerShell**) and run:
   ```
   npx wrangler login
   ```
   A browser window opens; approve the login there.
3. Check that moment exists in Time Travel:
   ```
   npx wrangler d1 time-travel info sccf --timestamp=2026-12-14T21:00:00Z
   ```
   It prints a **bookmark**. Copy the whole output into a note.
4. Restore:
   ```
   npx wrangler d1 time-travel restore sccf --timestamp=2026-12-14T21:00:00Z
   ```
   Answer `y`. Copy its whole output into the same note. It includes a bookmark for the state just before the
   restore, which lets the restore itself be undone if you chose the wrong moment.
5. Open the desk, press **Check now** in the status box, and look at the Approved tab and a few rulings.
6. Restart the AI Analyst task.

### B. Restore from a nightly backup

This does not change the damaged database. It builds a checked copy beside it and then points the engine at the copy.

1. **Build the copy.** Run the restore test (section 2) with **Backup day** = the last good day, and **tick
   "Keep the spare database afterwards"**. Wait for **Passed**. If it fails, stop and get help: that copy is not complete.
2. **Copy its ID.** Cloudflare dashboard → **Storage & databases** → **D1 SQL database** → `sccf-restore-test` → copy the
   **Database ID**.
3. **Point the engine at it.** On GitHub, open `wrangler.toml` on branch `main` → pencil icon (Edit) → on the line
   `database_id = "…"` replace the ID with the copied one. Change nothing else; `database_name` stays `"sccf"`
   (it is only the label the engine's commands use). **Commit changes…** → choose **Create a new branch … and start a
   pull request** → **Propose changes** → **Create pull request** → **Merge**. The merge deploys automatically.
   The engine now reads and writes the restored copy, and its migrations and catalog step runs against it as usual.
4. **Check.** Open the desk → **Check now**; look at the Approved tab and a few rulings; open
   `/health/status`.
5. **Redo what was lost.** Anything after the backup's time (03:17 UTC that night) is not in the copy: approvals,
   returns and drafts from that day. Restart the AI Analyst task; it drafts again whatever is missing. Re-approve
   rulings you had approved after the backup. The fast track starts again after 7 nights (only the newest night of
   rankings is restored); the ranking line on the status box is green from the first night.
6. **Afterwards, with Claude:**
   - The live database is now called `sccf-restore-test` in Cloudflare. The restore test's safety guard sees that its
     ID is the live one and will refuse to touch it, so a monthly run fails safely instead of deleting it. Ask Claude
     to give the restore test a new spare name before relying on it again.
   - Keep the old damaged `sccf` until you know what went wrong; delete it later in the dashboard.

---

## How it works (for Claude)

- `scripts/restore-test.ts`, run by `.github/workflows/restore-test.yml`: lists `exports/<day>/` through the R2 API,
  downloads with `wrangler r2 object get`, removes a leftover spare database, `wrangler d1 create sccf-restore-test`,
  `d1 migrations apply` (migrations only; `deploy:cf` would also load the catalog, code-review item 18), checks every
  table is empty, `keepNewestRankings` (only the newest night of `market_snapshots`), `src/restore/plan.ts` `dumpToSql`, `d1 execute --file`, reads every table back in pages of 5,000,
  `compareRestore`, spot checks, report to the run summary, `d1 delete`.
- wrangler runs in a temporary folder with a settings file naming only the spare database; `assertSafeTarget`
  guards every changing step. The SQL file route is used because restoring inside the Worker (`restoreExport`) is
  limited to 50 queries and 10 ms of CPU per request on the free plan.
- Rehearsal without Cloudflare: `RESTORE_LOCAL=1 BACKUP_FILE=backup.json npx tsx scripts/restore-test.ts`.
- Cloudflare free-plan limits that apply (checked 11 December 2026): 10 databases, 500 MB each, 5 GB per account;
  100,000 rows written a day per account (writes from Wrangler count); Time Travel 7 days; file imports up to 5 GB;
  30 s per API call.
