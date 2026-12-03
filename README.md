# Caption Listening Test

Static GitHub Pages frontend for `urmp2afc-primary_20`. Each participant is assigned automatically to a balanced random list, with four places per list and sixteen in total. There is no list picker. The server remembers the allocation and shuffled trial order.

Google Sheets stores **one row per participant** in Responses, updating the same row as answers are selected. Existing vertical data is preserved in hidden archive tabs and migrated automatically. Submit confirms all 20 trials. Export the wide Responses CSV and run `convert_responses_for_scoring.py` to produce the original scorer's 12-column trial format.

**Start with [DEPLOY.md](DEPLOY.md).** It covers the Google Sheet, deployment, a full test submission, GitHub Pages, participant links, and CSV export.

There is no build step and no dependency installation. Serve this directory with `python3 -m http.server 8000` to test locally. Participant instructions, question text, options, captions, and trial assignments come from `questions.json`.

The private scoring key belongs outside this repository. It is ignored by Git and is never loaded by the frontend or backend. Publish only the contents of this dedicated directory.
