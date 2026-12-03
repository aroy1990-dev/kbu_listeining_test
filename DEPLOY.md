# Deploy the listening test to GitHub Pages and Google Sheets

The website is already built in the **`github_pages` subfolder** of the original listening-test package. This folder is the repository root and the only folder to publish. No build tools or paid hosting are needed.

The two steps requiring your Google account are creating a Sheet and authorizing/deploying its Apps Script. The frontend is configured with your deployed Web App URL. Backend version 2 saves each answer and clip play while the participant works; Submit confirms the complete session.

## 1. Keep the scoring key private

The original package should stay arranged like this:

```text
listening_test_full_package/
  answer_key.json              PRIVATE: stays here, outside the website/repository
  INSTRUCTIONS.md              original experiment notes
  reference_index.html        original reference interface
  audio/                      original audio
  questions.json              original blinded data
  github_pages/               PUBLISH ONLY THIS FOLDER
    .git/                     local Git metadata, initialized on main
    .gitignore
    .nojekyll
    index.html
    styles.css
    app.js
    questions.json
    audio/                    40 anonymized FLAC files
    google_apps_script/Code.gs
    DEPLOY.md
    README.md
```

Do not move or copy `answer_key.json` into `github_pages`. Both the original package and the dedicated repository have ignore rules for this filename. Gitignore does not stop an HTTP server from serving a file, which is why the physical separation matters. Always start the local server inside `github_pages`.

## 2. Create the Google Sheet and install the backend

1. Open [Google Sheets](https://sheets.google.com) and create a blank spreadsheet. Name it **Listening Test Responses**. Keep the spreadsheet itself private.
2. In that Sheet, choose **Extensions → Apps Script**.
3. In the Apps Script editor, open `Code.gs`, remove the sample contents, and paste the entire supplied **`google_apps_script/Code.gs`** file.
4. Save the project. Name it **Listening Test Receiver**.
5. In the function dropdown next to Run, choose **`setup`** and click **Run**.
6. Authorize the script with your Google account when prompted. It needs access to your spreadsheet to write the trial rows.
7. Return to the Sheet. You should see **Responses** and **Drafts** tabs with the exact 12 headers below. Drafts retains partial trials as soon as a clip is played or an answer is selected. Responses contains complete, valid trial records ready for scoring, saved without waiting for Next or the end of the test. The setup function also saves the spreadsheet ID in the script's private properties, so the deployed Web App can reliably reopen the right spreadsheet.

```text
kit_id,rater_id,list,trial_id,position,choice,wrong_instrument,fluency,plays_A,plays_B,time,submitted_at
```

The backend also creates either tab and its headers on the first save if needed. Both use the exact 12 scoring columns. Do not rename, rearrange, or add columns while collecting data. Export the Responses tab for scoring; Drafts deliberately includes incomplete answers.

## 3. Deploy the Google Apps Script Web App

1. In Apps Script, click **Deploy → New deployment**.
2. Click the deployment-type gear and choose **Web app**.
3. Enter a description such as `Listening test v1`.
4. Set **Execute as: Me**.
5. Set **Who has access: Anyone**. Use the option allowing anonymous access, rather than an option requiring a Google login. If your organization disables this option, use a Google account where anonymous Web Apps are allowed or ask your administrator.
6. Click **Deploy**, completing any Google authorization required for your own script.
7. Copy the **Web app URL**. It has this shape and ends in **`/exec`**:

   ```text
   https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec
   ```

8. Open that URL in a private/incognito browser window where you are not signed into Google. It should show:

   ```json
   {"status":"ok","protocol":2,"incremental":true}
   ```

   This checks reachability and confirms that incremental saving is deployed. A response containing only `status: ok` is the older backend: deploy the current Code.gs as a new version. The test in the next section verifies actual writes.

9. Your current `github_pages/app.js` already contains the supplied Web App URL. For a different deployment, update the constant at the top while keeping the quotation marks:

   ```js
   const SUBMIT_URL = "https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec";
   ```

Use the stable `script.google.com` **`/exec`** URL. Do not use a `/dev` URL, a spreadsheet sharing URL, or a redirected `script.googleusercontent.com` URL.

If you later change `Code.gs`, save it and choose **Deploy → Manage deployments → Edit → Version: New version → Deploy**. Editing code alone does not update the deployed version. The existing deployment URL can stay the same.

Google's references: [Web Apps](https://developers.google.com/apps-script/guides/web) and [Content Service](https://developers.google.com/apps-script/guides/content). Content Service redirects responses; the frontend follows redirects and checks the returned JSON before confirming success.

## 4. Test locally before recruiting anyone

### Start the site

Open Terminal and run:

```bash
cd /Users/abhinabaroy/Downloads/listening_test_full_package/github_pages
python3 -m http.server 8000
```

Leave that Terminal window running. Open:

```text
http://localhost:8000/?list=1&pid=TEST01
```

Use a disposable ID beginning with `TEST`, never a real participant ID, for setup tests. Use a new test ID for another complete run; a completed session intentionally remains completed after refresh.

### Check the participant flow

1. Confirm that **List 1** and **TEST01** are selected by the link.
2. Begin the test. Confirm that it says **Trial 1 of 20**.
3. Click **Next** before listening or answering: it should require both clips and all three answers.
4. Play Clip A, then Clip B. Starting either should pause the other. Each play event, including a resume after pausing, increments its counter. Listening is required to start each clip at least once; this is not a full-duration listening check.
5. Answer all three questions. Refresh immediately, even before clicking Next. The answers, counts, and trial order should remain.
6. Advance, then click **Back**. Confirm that the previous answers and play counts remain.
7. Before clicking Next on trial 1, select just one answer and check the Drafts tab: that partial answer should appear immediately. Once all three answers and both play counts are present, the same trial should also appear in Responses. Change an answer and confirm its existing row updates rather than creating another row. Complete all 20 trials and click **Submit** for final confirmation; expect a spinner and then **Thank you for listening** after the backend acknowledges it.
8. Refresh the thank-you screen. It should remain submitted and should not POST again.
9. Test `?list=2`, `?list=3`, and `?list=4` with separate test IDs. Each must contain 20 trials from the assigned list. Open the base URL without `?list=` to see the list dropdown.
10. In your browser's Developer Tools, check the **Console** for JavaScript errors during normal operation.

### Verify the Sheet values

Open the **Responses** tab. Rows should appear progressively. After a full `TEST01` submission there should be **20 unique data rows** for that participant in Responses, with:

| Column | Expected value |
| --- | --- |
| `kit_id` | `urmp2afc-primary_20` |
| `rater_id` | `TEST01` |
| `list` | `1` |
| `trial_id` | 20 distinct IDs belonging to List 1 in `questions.json` |
| `position` | Integers `1` through `20`, in the shuffled presentation order |
| `choice` | Exactly `A`, `B`, or `cannot_tell` |
| `wrong_instrument` | Exactly `yes` or `no` |
| `fluency` | Integer `1` through `5` |
| `plays_A`, `plays_B` | Integers of at least `1` |
| `time` | UTC ISO timestamp from the participant's browser |
| `submitted_at` | UTC ISO timestamp from the backend; the same for the 20-row batch |

Before Submit, each answer change updates the same participant/trial row. Increasing revision numbers prevent old or delayed requests from overwriting newer answers; requests are serialized in the browser and protected by the script lock in the backend. After Submit, the session is finalized and identical retries return success without adding rows. Another session using the same participant/list ID is rejected. Use unique IDs and keep each participant on their assigned list. After testing, remove clearly marked TEST rows from both Responses and Drafts, keeping their headers; use a fresh test ID for another run because private session receipts remain in Script Properties.

### Verify the fallback

Before replacing the placeholder URL, a full test session should finish with a clear fallback screen offering **Download JSON** and **Download CSV**. With the endpoint configured, test a network failure by going offline just before Submit; then go online and retry. A failed request may already have reached the server, so the backend detects identical retries under its script lock.

The JSON contains `kit_id`, `rater_id`, `list`, `started`, and `responses`. CSV backups use the same 12 columns as the Sheet; `submitted_at` is blank until a submission has been confirmed. During a trial, backup downloads contain completed answers so far. Incomplete answers stay in localStorage and are restored on refresh.

A single answer selection or clip play triggers an immediate background POST. If another save is in flight, the latest changes are sent as soon as it completes. Pending changes persist in localStorage, retry automatically with a short backoff and on reconnection, and use a best-effort page-close beacon. Watch for **Saved to Google Sheets** above a trial; a warning means the latest changes are still queued on the device.

The frontend never clears responses automatically. Browser storage can still be cleared by the participant or browser; download a file before clearing data, changing devices, or leaving if a storage warning is visible. Use the same browser and origin to resume: localhost and the published GitHub Pages site have separate storage.

## 5. Push only the dedicated directory to your GitHub repository

Your supplied destination is [aroy1990-dev/kbu_listeining_test](https://github.com/aroy1990-dev/kbu_listeining_test). A local Git repository has already been initialized inside `github_pages`, on branch **main**, with this remote. Use the following commands for a first publication or later updates.

Open a second Terminal window while the local server runs:

```bash
cd /Users/abhinabaroy/Downloads/listening_test_full_package/github_pages
git status
git remote -v
```

Confirm that the printed working directory is the dedicated folder:

```bash
pwd
```

### Check the key exclusion before staging

```bash
git check-ignore -v answer_key.json nested/answer_key.json
test ! -e answer_key.json && echo "PASS: no scoring key in website root"
find . -name answer_key.json -print
```

The first command should report `.gitignore` matches for both paths. The second should print PASS. The `find` command should print nothing. These checks do not read or upload the private key.

### Stage, inspect, commit, and push

First ensure `SUBMIT_URL` contains the real Web App URL and your full test succeeded. Then explicitly stage only the intended project files:

```bash
git add .gitignore .nojekyll index.html styles.css app.js questions.json audio google_apps_script DEPLOY.md README.md
git diff --cached --stat
git diff --cached --name-only
```

Check the staged filenames. There must be **no** `answer_key.json`, original package files, downloaded participant responses, or credentials.

```bash
git ls-files --error-unmatch answer_key.json
```

That last command **must fail** with “did not match any file(s) known to git.” Failure here is the expected safe result: the scoring key is not tracked.

Then:

```bash
git commit -m "Add blinded listening test with Google Sheets submission"
git push -u origin main
```

If GitHub asks for authentication, authenticate to the `aroy1990-dev` account. If using GitHub CLI, run `gh auth login --hostname github.com`, follow its prompts, then `gh auth setup-git` before retrying the push. Do not paste account tokens into this project's files.

If the remote contains an initial README commit and rejects the push, preserve it:

```bash
git pull origin main --allow-unrelated-histories --no-rebase
```

Resolve any README conflict, stage the resolved README, complete the merge, and push again. Do not force-push to discard remote history.

## 6. Enable GitHub Pages

1. Open your GitHub repository.
2. Choose **Settings → Pages**.
3. Under **Build and deployment**, choose **Source: Deploy from a branch**.
4. Select **Branch: main** and **Folder: / (root)**. Click **Save**.
5. Wait for the Pages deployment to finish. GitHub will display the live URL. The expected URL for this repository is:

   ```text
   https://aroy1990-dev.github.io/kbu_listeining_test/
   ```

6. Open that published URL with a fresh test ID and make a full submission. This confirms that submission also works from the actual Pages origin.

The `.nojekyll` file allows GitHub Pages to serve this as a plain static project. All asset paths are relative, so they work under the repository's URL subdirectory.

GitHub reference: [Configuring a publishing source](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).

## 7. Share the participant links

Share one assigned list with each group of four listeners:

| Group | Participant IDs | Assigned link |
| --- | --- | --- |
| List 1 | R01–R04 | `https://aroy1990-dev.github.io/kbu_listeining_test/?list=1` |
| List 2 | R05–R08 | `https://aroy1990-dev.github.io/kbu_listeining_test/?list=2` |
| List 3 | R09–R12 | `https://aroy1990-dev.github.io/kbu_listeining_test/?list=3` |
| List 4 | R13–R16 | `https://aroy1990-dev.github.io/kbu_listeining_test/?list=4` |

You can also include each assigned participant's ID directly. For example:

```text
https://aroy1990-dev.github.io/kbu_listeining_test/?list=1&pid=R01
https://aroy1990-dev.github.io/kbu_listeining_test/?list=2&pid=R05
https://aroy1990-dev.github.io/kbu_listeining_test/?list=3&pid=R09
https://aroy1990-dev.github.io/kbu_listeining_test/?list=4&pid=R13
```

Without `?list=`, the start screen requires a list selection. Trial order is shuffled once when the participant starts and persists for that participant/list in that browser. URL assignment selects a list; it does not enforce recruitment quotas. Track invitations so there are four listeners per list.

## 8. Export and score

1. Confirm there are **320 real data rows** for 16 complete listeners, plus the one header row.
2. Select the **Responses** tab.
3. Choose **File → Download → Comma-separated values (.csv)**. This exports the current tab.
4. Save the CSV privately, outside this repository. Keep the original column names and values.
5. Run your existing `score_listener_eval.py` / `src.analysis.score_listener_eval` from the original evaluation-code repository. The scorer itself is not included in this package. Following the module invocation in `INSTRUCTIONS.md`, for example:

   ```bash
   python -m src.analysis.score_listener_eval \
     --key /Users/abhinabaroy/Downloads/listening_test_full_package/answer_key.json \
     /path/to/downloaded/Responses.csv \
     --out /path/to/private/listener_scores
   ```

   Activate the scoring project's environment first if needed. Participant JSON fallback files can be passed to the scorer instead, as documented in the original instructions. Avoid scoring a participant twice if their responses appear both in the Sheet CSV and a fallback file.

## Troubleshooting

- **The page shows a fallback immediately:** paste the deployed `/exec` URL into `SUBMIT_URL`, save, and refresh. Push that change again for the published website.
- **Health check asks for sign-in:** redeploy with anonymous **Anyone** access. Test in an incognito window.
- **The backend says to run setup:** run `setup` from the Apps Script editor bound to your destination Sheet, and authorize it.
- **Immediate saving reports that the service needs an update:** replace Apps Script Code.gs with the current file, save, then choose Deploy → Manage deployments → Edit → New version → Deploy. Existing spreadsheet setup is retained; the Web App URL can stay the same.
- **Health check works but saving fails:** check **Apps Script → Executions** and verify the full POST test, deployment version, spreadsheet setup, and exact headers. The health check intentionally does not write data.
- **CORS/network error:** use `Content-Type: text/plain;charset=utf-8` as supplied; keep `mode: "cors"` and redirect following enabled. Do not switch to `mode: "no-cors"`: an opaque response cannot confirm that rows were saved. Check anonymous access and use the stable `/exec` URL. Save a fallback file while resolving access or browser/network restrictions.
- **No new rows on retry:** saves update the same participant/trial row. Search Responses and Drafts for the participant ID; identical retries do not add rows.
- **Participant ID already belongs to a session:** reuse the original browser and link to resume. A submitted session is closed. Use a fresh TEST ID for another setup run.
- **Audio cannot play:** check the network, the deployed `audio` directory, and a current browser with FLAC support. Errors are shown next to the affected player; refresh restores saved progress.
- **An old session appears:** reuse is intentional for the same ID/list. For a new setup test, use a new `TEST` ID instead of clearing real participant data.

To stop the local server, return to its Terminal window and press **Control-C**.
