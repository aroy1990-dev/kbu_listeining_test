# Caption Listening Test

Static GitHub Pages frontend for `urmp2afc-primary_20`, with a Google Apps Script backend that saves answers to Google Sheets as they are selected. Partial trials are retained in Drafts; complete trials are upserted in Responses with the exact scoring columns. Submit confirms all 20 trials.

**Start with [DEPLOY.md](DEPLOY.md).** It covers the Google Sheet, deployment, a full test submission, GitHub Pages, participant links, and CSV export.

There is no build step and no dependency installation. Serve this directory with `python3 -m http.server 8000` to test locally. Participant instructions, question text, options, captions, and trial assignments come from `questions.json`.

The private scoring key belongs outside this repository. It is ignored by Git and is never loaded by the frontend or backend. Publish only the contents of this dedicated directory.
