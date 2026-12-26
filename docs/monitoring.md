# Monitoring

The engine checks itself every day at 08:47 Dubai (04:47 UTC), 90 minutes after the nightly job, and shows the
result at the top of the desk's **System** tab. **Check now** reruns the checks at any time (it never sends an alert).
Code: `src/health.ts`, `src/usage.ts`. Results are stored in `job_runs` (job `health`, newest 90 kept).

| Check | Green | Amber | Red |
|---|---|---|---|
| AI Analyst | checked in within 26 h | 26–50 h (one run missed) | over 50 h, or never |
| Nightly job | ran with no errors | a step failed | no run in 26 h, or did not finish |
| Nightly backup | file in R2, at least half the previous size | under half the previous size | no backup in 26 h, file missing |
| Market ranking | updated within 26 h, 450+ tokens | 26–50 h, or under 450 tokens | over 50 h, or none |
| Returned tokens | none waiting over 2 days | over 2 days | over 4 days |
| Copies and wrapped tokens | every list that holds work moved within 2 days (the search for new copies pauses while over 10 copies wait for the Checker) | a list has not moved for over 2 days | over 4 days |
| Checker | no draft has waited over 2 days for its check | over 2 days | over 4 days |
| Data check | ran within 26 h, nothing wrong or missing in the published rulings | something wrong or missing, or late | never |
| Database usage | under 60% of every limit | 60% or more of a limit, or not connected | 85% or more of a limit |

If the daily check itself has not run for 26 hours, the box turns amber and says so.

Amounts used (Cloudflare documentation, checked 26 December 2026; the account is on the Workers Paid plan since
25 December 2026): 25 billion rows read and 50 million rows written a month, compared per day as a thirtieth of that;
10 GB per database; 5 GB stored for the account. Above these amounts nothing stops, but Cloudflare charges for it.

## Connecting database usage (one-time)

The database's size needs no setup. Daily reads and writes come from Cloudflare's analytics service, which needs a
read-only token. Never paste the token into a chat or a file; it goes only into the Cloudflare dashboard.

1. **Copy your account ID.** In the Cloudflare dashboard, open **Workers & Pages**. The **Account ID** is shown on the
   right-hand side; click it to copy.
2. **Create the token.** Click your profile icon (top right) → **My Profile** → **API Tokens** → **Create Token** →
   **Create Custom Token** (Get started).
   - Token name: `Najm engine usage (read-only)`
   - Permissions: **Account** · **Account Analytics** · **Read** (only this one line)
   - Account Resources: **Include** · your account
   - Leave the rest as it is → **Continue to summary** → **Create Token**. Copy the token; it is shown only once.
3. **Save both as secrets of the engine.** **Workers & Pages** → **sccf-engine** → **Settings** →
   **Variables and Secrets** → **Add**:
   - Type **Secret**, name `CF_ANALYTICS_TOKEN`, value: the token → **Deploy**.
   - Again **Add**: type **Secret**, name `CF_ACCOUNT_ID`, value: the account ID → **Deploy**.
   Use type *Secret* for both: plain variables added in the dashboard are removed by the next automatic deploy.
4. Open the desk and press **Check now**. The "Database usage" line should show the day's reads and writes.

If the line says "Could not read daily reads and writes from Cloudflare", the token's permission or the account ID
is wrong; create a new token as in step 2 and replace the secret.

## Email alert

Cloudflare's free plan can send email only from a domain on Cloudflare, and the engine has none (Scholar's choice of
10 December 2026: use a Claude scheduled task instead). The public page `GET /health/status` gives the latest
check's overall level and the level of the check before it: no check names and no reasons, since those describe the
inside of the engine (the desk shows them). The daily check turns red there when it has not run for
50 hours, so the alert also covers the engine's own schedule stopping.

The Claude scheduled task "Najm Screener – status alert" reads this page every day at 09:13 Dubai (26 minutes after
the check) and emails the Scholar through his Gmail when the level is red, or, once, when it returns from red. It
never changes anything in the engine.
