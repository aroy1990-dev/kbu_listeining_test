# Listening test: setup, automatic assignment, and export

Public website: https://aroy1990-dev.github.io/kbu_listeining_test/

The site is already hosted on GitHub Pages from `main`, root folder. `app.js` already contains your Google Apps Script Web App URL. No build tools or paid hosting are needed.

## Upgrade your existing Google Sheet to version 3

1. Open the existing response Sheet and choose **Extensions → Apps Script**.
2. Replace `Code.gs` with the current `google_apps_script/Code.gs` from this repository. Save.
3. Select **setup** from the function dropdown and click **Run**. Your existing spreadsheet connection is retained. This creates the new layout and migrates existing records.
4. Open **Deploy → Manage deployments → Edit** (pencil).
5. Under **Version**, choose **New version**, then **Deploy**. Keep **Execute as: Me** and anonymous **Anyone** access. The Web App URL stays the same.
6. Open the Web App URL in an incognito window. Its health response should include:

   ```json
   {"status":"ok","protocol":3,"incremental":true,"participant_rows":true,"automatic_assignment":true,"capacity_per_list":4}
   ```

The backend also prepares/migrates the layout on its first request if setup has not been rerun, but running setup lets you inspect the new Sheet immediately.

Original vertical Responses and Drafts tabs are renamed `Legacy_Responses_v2` and `Legacy_Drafts_v2` and hidden after successful migration. Their contents are preserved. You can unhide them if you need the original records. Migration retains the newest answer for each trial and preserves saved assignments and trial order; rerunning setup does not duplicate participant rows.

## What the Sheet now contains

### Responses: one row per participant

Each participant occupies exactly one data row, created when they begin. Every play or answer updates that same row. The first eight columns are:

```text
kit_id,rater_id,list,started,status,completed_trials,last_saved_at,submitted_at
```

They are followed by seven columns for each presentation position, from 01 through 20:

```text
trial_01_trial_id,trial_01_choice,trial_01_wrong_instrument,trial_01_fluency,trial_01_plays_A,trial_01_plays_B,trial_01_time
...
trial_20_trial_id,trial_20_choice,trial_20_wrong_instrument,trial_20_fluency,trial_20_plays_A,trial_20_plays_B,trial_20_time
```

There are 148 columns in total. The header and first three columns are frozen so the participant identity remains visible while you scroll horizontally. `status` is `in_progress` until final submission, then `completed`. Partial answers stay in this same row; no separate Drafts tab is needed.

### Assignments: automatic recruitment balance

This has one row per participant, recording their list, start time, status, test flag, and shuffled trial order. Allocation happens on the server under `LockService.getScriptLock()`:

- The server chooses randomly among lists with the fewest allocated participants.
- Each list has a maximum of four real participants.
- A returning participant keeps the same list and trial order.
- Repeated clicks, lost acknowledgments, and refreshes do not reserve extra places.
- A seventeenth new participant sees a study-full message.
- IDs beginning with `TEST` do not consume the sixteen recruitment places.
- `?list=` is ignored by the frontend and cannot select or change an allocation.

Places are reserved when someone presses Begin, so an unfinished session keeps its place. If a participant abandons the study and will not return, set that participant's **status in Assignments** to **released**. A replacement can then be allocated to the freed list. Existing response data is preserved. Do not release completed participants or delete assignment rows to manage capacity.

## Share one common participant link

Send everyone the same link:

```text
https://aroy1990-dev.github.io/kbu_listeining_test/
```

A participant ID is generated automatically and kept in their browser. There is no ID entry or list dropdown. They read the instructions and press **Begin listening** to receive their list.

If you prefer your own participant labels, send individual links such as:

```text
https://aroy1990-dev.github.io/kbu_listeining_test/?pid=R01
https://aroy1990-dev.github.io/kbu_listeining_test/?pid=R02
```

Use a different ID for each listener. These links still assign the list automatically. Keep the same link and browser to resume. A browser with saved progress resumes directly without reserving another place.

## How automatic saving works

A play or answer click immediately starts a background save. If a save is already running, the latest changes are sent as soon as it finishes. Revision numbers prevent delayed requests from overwriting newer answers. The same participant row is updated throughout the session.

The page shows **Saved to Google Sheets** once the latest changes are confirmed. Network failures leave changes in localStorage and retry automatically, including after reconnection. A best-effort page-close beacon also sends the latest pending changes. Starting a new test requires an online server assignment; an assigned session can retain answers on the device while offline.

Submit confirms all 20 trials and closes the session. A lost acknowledgment retries the identical revision without adding another row. JSON/CSV fallback downloads remain available if final confirmation fails. Browser data must not be cleared before changes are saved or downloaded.

## Test before recruiting

Use a test link so the trial run does not consume a real place:

```text
https://aroy1990-dev.github.io/kbu_listeining_test/?pid=TEST_LAYOUT_01
```

1. Confirm that there is no list picker and the ID is fixed.
2. Press Begin. Check Assignments: one list is assigned, and `is_test` is true.
3. Check Responses: the test participant has one row, with `completed_trials` equal to zero.
4. Select just one answer, before playing audio or clicking Next. Wait for **Saved to Google Sheets** and confirm that the corresponding `trial_01_...` cell updates in that row.
5. Play both clips, answer all three questions, and edit an answer. The same row should update, with no extra response rows.
6. Refresh and use Back. Answers, play counts, list, and order should remain.
7. Complete all 20 trials and Submit. The row should show `completed` and 20 completed trials.
8. Refresh the Thank You screen; it should stay submitted.
9. Use a fresh TEST ID for another run. Test records are excluded from quota counts and from scoring conversion by default.

A partial test can remain saved without blocking real recruitment. Do not test the live site with R01–R16 unless you intend to reserve those real participant IDs.

## Export for the existing scoring script

The new wide layout is intended for viewing one participant per row. Your original scorer expects one trial per row, so use the supplied converter after downloading:

1. Select the **Responses** tab.
2. Choose **File → Download → Comma-separated values (.csv)**.
3. Save the export privately, outside the public website repository.
4. Convert it:

   ```bash
   python3 convert_responses_for_scoring.py \
     '/path/to/Responses.csv' \
     --out '/path/to/private/responses_for_scoring.csv'
   ```

By default, this exports only completed participants and excludes IDs beginning with TEST. Sixteen completed real participants produce 320 trial rows. Use `--include-in-progress` only if you intentionally want completed trials from unfinished sessions; use `--include-tests` for a scoring-pipeline test.

The converted CSV has the original exact columns:

```text
kit_id,rater_id,list,trial_id,position,choice,wrong_instrument,fluency,plays_A,plays_B,time,submitted_at
```

Run your existing scorer from its original evaluation-code repository, for example:

```bash
python -m src.analysis.score_listener_eval \
  --key /Users/abhinabaroy/Downloads/listening_test_full_package/answer_key.json \
  /path/to/private/responses_for_scoring.csv \
  --out /path/to/private/listener_scores
```

The scorer itself is not included in this package. Participant JSON backups and their trial-row CSV backups remain compatible with the original response format. Avoid scoring a participant twice from both a Sheet export and a backup file.

## Local testing and future website updates

The dedicated repository is:

```text
/Users/abhinabaroy/Downloads/listening_test_full_package/github_pages
```

Serve only that directory:

```bash
cd /Users/abhinabaroy/Downloads/listening_test_full_package/github_pages
python3 -m http.server 8000
```

Open `http://localhost:8000/?pid=TEST_LOCAL_01`. Localhost and the public site have separate browser storage; use separate test IDs. Press Control-C in Terminal to stop the server.

For later frontend changes:

```bash
git status
node --check app.js
git add index.html styles.css app.js google_apps_script DEPLOY.md README.md convert_responses_for_scoring.py
 git diff --cached --stat
git commit -m "Update listening test"
git push origin main
```

GitHub Pages is configured to deploy `main`, root folder. Apps Script code changes must also be saved and deployed as a new Web App version; pushing Code.gs to GitHub alone does not update Google's running backend.

## Keep private experiment data outside the website

`answer_key.json` stays in the original package, one directory above this dedicated repository. It is never copied into the website, fetched by the frontend, or committed. Its filename is ignored by Git, including nested copies. CSV exports are also gitignored.

Before any publication:

```bash
git check-ignore -v answer_key.json nested/answer_key.json
find . -name answer_key.json -print
git ls-files answer_key.json
```

The first command should report ignore matches; the other two should print nothing. Gitignore does not prevent a local server from serving a file, so keep the key physically outside this directory.

## Troubleshooting

- **Assignment service needs an update:** deploy the current Code.gs as a new version, and verify protocol 3 in its health response.
- **All places assigned:** review the sixteen real assignments. Release only a genuinely abandoned, unfinished assignment if a replacement is needed.
- **Saved answers already exist in another browser:** use the original browser/link to resume. The site protects the existing data instead of overwriting it with a blank session.
- **Spreadsheet layout error during migration:** original vertical data remains in the archive tabs. Review the specific participant or columns reported before retrying setup.
- **Health check works but saving fails:** check Apps Script → Executions, spreadsheet setup, and anonymous Web App access. Health checks do not write data.
- **Network/CORS error:** keep the supplied `text/plain;charset=utf-8` content type, `mode: cors`, and redirect following. Do not use `no-cors`, because its opaque response cannot confirm saving.
- **Audio cannot load:** check the connection and a current FLAC-capable browser, then refresh. Saved progress remains in the browser.

References: [Google Apps Script Web Apps](https://developers.google.com/apps-script/guides/web), [Content Service](https://developers.google.com/apps-script/guides/content), [GitHub Pages publishing](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).
