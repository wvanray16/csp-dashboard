# Deploying the CSP Dashboard to a permanent URL (Render)

Your project is now a self-contained Node app. One server serves BOTH the dashboard
and the live Yahoo Finance data, so one deployment = one permanent link for students.

Files that get deployed (already committed to git here):
- csp-dashboard.html   (the dashboard)
- csp-data-server.js   (the server + Yahoo Finance API)
- package.json         (start script: `npm start`)
- package-lock.json
- .gitignore           (keeps node_modules out)

---

## Step 1 — Put the code on GitHub (no command line needed)

1. Go to https://github.com and sign in (create a free account if needed).
2. Click the "+" (top right) → "New repository".
3. Name it e.g. `csp-dashboard`. Leave it Public. Do NOT add a README. Click
   "Create repository".
4. On the next page, click the link "uploading an existing file".
5. Open your `C:\csp-bridge` folder in File Explorer. Select these FIVE items:
      csp-dashboard.html
      csp-data-server.js
      package.json
      package-lock.json
      .gitignore
   (Do NOT include the `node_modules` folder — the host builds it itself.)
6. Drag those five files onto the GitHub upload page. Wait for them to finish, then
   click "Commit changes".

## Step 2 — Deploy on Render

1. Go to https://render.com and sign up (the "Sign in with GitHub" option is easiest —
   it lets Render see your repo).
2. Click "New +" → "Web Service".
3. Connect / pick your `csp-dashboard` GitHub repository.
4. Render auto-detects Node. Confirm these settings:
      - Language / Runtime: Node
      - Build Command:  npm install
      - Start Command:  npm start
      - Instance Type:  Free
5. Click "Create Web Service". The first build takes ~2-3 minutes.
6. When it finishes you'll get a permanent URL like:
      https://csp-dashboard.onrender.com
   That is the link you share with students. It opens straight into Live mode.

## Step 3 — Share it

Send students the Render URL. The dashboard loads in Live mode automatically and pulls
current quotes/options for the watchlist.

---

## Good to know

- FREE TIER SLEEP: After 15 minutes with no visitors, Render's free server "sleeps."
  The next student to open the link waits ~50 seconds while it wakes up, then it's fast
  again for everyone. To avoid this, upgrade that Render service to a paid instance
  (~$7/mo) or use a paid host — the app code is identical.

- LIVE DATA RELIABILITY: Yahoo Finance's free data works great from a home PC but can
  occasionally rate-limit a cloud server's shared IP. If students ever see "Fetching…"
  errors, it's usually temporary. The demo snapshot (toggle at the top of the dashboard)
  always works as a fallback for teaching.

- UPDATING LATER: To change the dashboard, upload the new file(s) to the GitHub repo
  (same drag-and-drop). Render auto-redeploys within a couple minutes. The URL never
  changes.
