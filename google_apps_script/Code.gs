/**
 * Paste this entire file into a script bound to your Google Sheet.
 * Run setup() once in the editor, authorize it, then deploy a Web App:
 * Execute as: Me; Who has access: Anyone. Use the /exec deployment URL.
 * Do not upload any private scoring data to this project.
 */
const RESPONSE_SHEET_NAME = 'Responses';
const DRAFT_SHEET_NAME = 'Drafts';
const KIT_ID = 'urmp2afc-primary_20';
const HEADERS = [
  'kit_id', 'rater_id', 'list', 'trial_id', 'position', 'choice',
  'wrong_instrument', 'fluency', 'plays_A', 'plays_B', 'time', 'submitted_at'
];

// Blinded trial IDs only; no target letters, conditions, or scoring information.
const TRIALS_BY_LIST = {
  '1': ['t003', 't009', 't018', 't021', 't029', 't031', 't035', 't041', 't045', 't050', 't051', 't053', 't054', 't057', 't060', 't062', 't064', 't070', 't077', 't080'],
  '2': ['t004', 't007', 't010', 't013', 't017', 't020', 't024', 't025', 't038', 't040', 't043', 't047', 't061', 't063', 't073', 't074', 't075', 't076', 't078', 't079'],
  '3': ['t006', 't008', 't011', 't012', 't016', 't019', 't023', 't026', 't030', 't032', 't033', 't036', 't039', 't046', 't049', 't056', 't065', 't066', 't067', 't071'],
  '4': ['t001', 't002', 't005', 't014', 't015', 't022', 't027', 't028', 't034', 't037', 't042', 't044', 't048', 't052', 't055', 't058', 't059', 't068', 't069', 't072']
};

/** Run once from the bound Sheet's Apps Script editor before deployment. */
function setup() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error('Open Extensions > Apps Script from the destination Google Sheet, then run setup.');
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', spreadsheet.getId());
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    getSheet_(spreadsheet, RESPONSE_SHEET_NAME);
    getSheet_(spreadsheet, DRAFT_SHEET_NAME);
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
}

/** Health and capability check; never returns participant records. */
function doGet() {
  return json_({ status: 'ok', protocol: 2, incremental: true });
}

/** Save partial answers immediately, upsert completed trials, or finish a session. */
function doPost(e) {
  let lock;
  let locked = false;
  try {
    if (!e || !e.postData || typeof e.postData.contents !== 'string') throw new Error('Missing request body.');
    if (e.postData.contents.length > 100000) throw new Error('Request is too large.');
    let incoming;
    try { incoming = JSON.parse(e.postData.contents); }
    catch (error) { throw new Error('Request body must be valid JSON.'); }
    const payload = validatePayload_(incoming);
    lock = LockService.getScriptLock();
    locked = lock.tryLock(30000);
    if (!locked) throw new Error('The submission service is busy. Please retry.');

    const properties = PropertiesService.getScriptProperties();
    const spreadsheetId = properties.getProperty('SPREADSHEET_ID');
    if (!spreadsheetId) throw new Error('The coordinator must run setup() in the Apps Script editor first.');
    const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
    const responsesSheet = getSheet_(spreadsheet, RESPONSE_SHEET_NAME);
    const draftsSheet = getSheet_(spreadsheet, DRAFT_SHEET_NAME);
    const propertyKey = 'session:' + KIT_ID + ':' + payload.list + ':' + payload.rater_id;
    const stored = properties.getProperty(propertyKey);
    const previous = stored ? JSON.parse(stored) : null;
    const fingerprint = digest_(JSON.stringify(payload));
    const completed = payload.responses.filter(isComplete_);

    if (previous) {
      if (previous.started !== payload.started || JSON.stringify(previous.order) !== JSON.stringify(payload.order)) {
        throw new Error('This participant ID and list already belong to another session. Use the original link and browser, or contact the coordinator.');
      }
      if (payload.revision < previous.revision) {
        if (previous.state !== 'saved') throw new Error('A newer save is pending. Retry the latest progress.');
        return receipt_(payload, previous, true);
      }
      if (payload.revision === previous.revision) {
        if (fingerprint !== previous.fingerprint) throw new Error('Conflicting changes were received. Keep the test open in one tab.');
        if (previous.state === 'saved') return receipt_(payload, previous, true);
      } else if (previous.finalized) {
        throw new Error('This session has already been submitted. Contact the coordinator before starting again.');
      }
      if (previous.trial_ids.some(function (id) { return !payload.responses.some(function (answer) { return answer.trial_id === id; }); })) {
        throw new Error('The saved session has newer answers. Reopen the original test tab.');
      }
      if (previous.completed_ids.some(function (id) { return !completed.some(function (answer) { return answer.trial_id === id; }); })) {
        throw new Error('Previously completed answers cannot be cleared.');
      }
    } else {
      // Protect rows created with the earlier, final-submission-only backend.
      const legacy = participantRows_(responsesSheet, payload);
      if (legacy.length) {
        const identical = payload.action === 'submit' && legacy.length === 20 && completed.length === 20 && completed.every(function (answer) {
          const row = legacy.find(function (existing) { return existing.values[3] === answer.trial_id; });
          return row && sameAnswer_(row.values, answerRow_(payload, answer, ''));
        });
        if (!identical) throw new Error('This participant ID and list already have saved answers. Contact the coordinator or use a new test ID.');
      }
    }

    const now = new Date().toISOString();
    const metadata = { started: payload.started, order: payload.order, revision: payload.revision, fingerprint: fingerprint,
      trial_ids: payload.responses.map(function (answer) { return answer.trial_id; }),
      completed_ids: completed.map(function (answer) { return answer.trial_id; }),
      rows: completed.length, draft_rows: payload.responses.length,
      finalized: payload.action === 'submit', submitted_at: now, state: 'pending' };
    // Record the revision before writing rows. If a write is interrupted, an
    // identical retry reapplies it; an older request cannot overwrite newer data.
    properties.setProperty(propertyKey, JSON.stringify(metadata));
    upsert_(draftsSheet, payload, payload.responses, now, metadata.finalized);
    upsert_(responsesSheet, payload, completed, now, metadata.finalized);
    SpreadsheetApp.flush();
    metadata.state = 'saved';
    properties.setProperty(propertyKey, JSON.stringify(metadata));
    return receipt_(payload, metadata, false);
  } catch (error) {
    return json_({ status: 'error', message: error.message || 'Saving failed. Please retry or download your answers.' });
  } finally { if (locked) lock.releaseLock(); }
}

function getSheet_(spreadsheet, name) {
  const sheet = spreadsheet.getSheetByName(name) || spreadsheet.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  } else {
    const header = sheet.getRange(1, 1, 1, HEADERS.length).getValues()[0];
    if (sheet.getLastColumn() !== HEADERS.length || !HEADERS.every(function (name, index) { return header[index] === name; })) {
      throw new Error('The ' + name + ' sheet must have the exact 12 supplied column headers.');
    }
  }
  return sheet;
}

function participantRows_(sheet, payload) {
  if (sheet.getLastRow() <= 1) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, HEADERS.length).getValues()
    .map(function (values, index) { return { values: values, row: index + 2 }; })
    .filter(function (entry) { return entry.values[0] === KIT_ID && String(entry.values[1]) === payload.rater_id && String(entry.values[2]) === payload.list; });
}

function upsert_(sheet, payload, answers, now, finalizing) {
  const existing = participantRows_(sheet, payload);
  const byTrial = {};
  existing.forEach(function (entry) {
    if (byTrial[entry.values[3]]) throw new Error('Duplicate trial rows were found. Contact the coordinator.');
    byTrial[entry.values[3]] = entry;
  });
  const additions = [];
  answers.forEach(function (answer) {
    const row = answerRow_(payload, answer, now);
    const prior = byTrial[answer.trial_id];
    if (!prior) additions.push(row);
    else if (finalizing || !sameAnswer_(prior.values, row)) writeRows_(sheet, prior.row, [row]);
  });
  if (additions.length) writeRows_(sheet, sheet.getLastRow() + 1, additions);
}

function writeRows_(sheet, start, rows) {
  sheet.getRange(start, 2, rows.length, 1).setNumberFormat('@');
  sheet.getRange(start, 11, rows.length, 2).setNumberFormat('@');
  sheet.getRange(start, 1, rows.length, HEADERS.length).setValues(rows);
}

function answerRow_(payload, answer, timestamp) {
  return [KIT_ID, payload.rater_id, Number(payload.list), answer.trial_id, answer.position,
    answer.choice === null ? '' : answer.choice, answer.wrong_instrument === null ? '' : answer.wrong_instrument,
    answer.fluency === null ? '' : answer.fluency, answer.plays_A, answer.plays_B, answer.time, timestamp];
}

function sameAnswer_(left, right) {
  return right.slice(0, 11).every(function (value, index) { return String(value) === String(left[index]); });
}

function validatePayload_(incoming) {
  if (!incoming || incoming.kit_id !== KIT_ID) throw new Error('Unknown kit_id.');
  if (typeof incoming.rater_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(incoming.rater_id)) throw new Error('Invalid participant ID.');
  const list = String(incoming.list);
  if (!Object.prototype.hasOwnProperty.call(TRIALS_BY_LIST, list)) throw new Error('List must be 1, 2, 3, or 4.');
  if (!isTimestamp_(incoming.started)) throw new Error('Missing or invalid session start time.');
  const legacy = incoming.protocol === undefined;
  const action = legacy ? 'submit' : incoming.action;
  const revision = legacy ? 1 : incoming.revision;
  if ((!legacy && incoming.protocol !== 2) || ['save_progress', 'submit'].indexOf(action) === -1) throw new Error('Unsupported save protocol.');
  if (!Number.isSafeInteger(revision) || revision < 1 || revision > 1000000) throw new Error('Invalid progress revision.');
  if (!Array.isArray(incoming.responses) || incoming.responses.length < 1 || incoming.responses.length > 20) throw new Error('Send between 1 and 20 trial records.');
  const order = legacy ? incoming.responses.map(function (answer) { return answer.trial_id; }) : incoming.order;
  if (!Array.isArray(order) || order.length !== 20 || new Set(order).size !== 20 || !order.every(function (id) { return TRIALS_BY_LIST[list].indexOf(id) !== -1; })) throw new Error('The trial order must include the assigned list exactly once.');
  const seen = {};
  const responses = incoming.responses.map(function (answer) {
    if (!answer || typeof answer.trial_id !== 'string' || order.indexOf(answer.trial_id) === -1 || seen[answer.trial_id]) throw new Error('Trial IDs must be unique and belong to the assigned list.');
    seen[answer.trial_id] = true;
    if (answer.position !== order.indexOf(answer.trial_id) + 1) throw new Error('Trial positions must match the saved presentation order.');
    const choice = answer.choice == null ? null : answer.choice;
    const wrong = answer.wrong_instrument == null ? null : answer.wrong_instrument;
    const fluency = answer.fluency == null ? null : answer.fluency;
    if (choice !== null && ['A', 'B', 'cannot_tell'].indexOf(choice) === -1) throw new Error('Invalid choice value.');
    if (wrong !== null && ['yes', 'no'].indexOf(wrong) === -1) throw new Error('Invalid wrong_instrument value.');
    if (fluency !== null && (!Number.isInteger(fluency) || fluency < 1 || fluency > 5)) throw new Error('Fluency must be an integer from 1 to 5.');
    if (![answer.plays_A, answer.plays_B].every(function (count) { return Number.isInteger(count) && count >= 0 && count <= 1000000; })) throw new Error('Invalid clip play counts.');
    if (!isTimestamp_(answer.time)) throw new Error('Invalid trial timestamp.');
    return { trial_id: answer.trial_id, position: answer.position, choice: choice, wrong_instrument: wrong,
      fluency: fluency, plays_A: answer.plays_A, plays_B: answer.plays_B, time: answer.time };
  }).sort(function (left, right) { return left.position - right.position; });
  if (action === 'submit' && (responses.length !== 20 || !responses.every(isComplete_))) throw new Error('Finish all 20 trials and play both clips before submitting.');
  return { kit_id: KIT_ID, rater_id: incoming.rater_id, list: list, started: incoming.started,
    action: action, revision: revision, order: order.slice(), responses: responses };
}

function isComplete_(answer) {
  return answer.choice !== null && answer.wrong_instrument !== null && answer.fluency !== null && answer.plays_A > 0 && answer.plays_B > 0;
}

function isTimestamp_(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) && Number.isFinite(Date.parse(value));
}

function digest_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8)
    .map(function (byte) { return ('0' + (byte & 255).toString(16)).slice(-2); }).join('');
}

function receipt_(payload, metadata, duplicate) {
  return json_({ status: 'ok', protocol: 2, kit_id: KIT_ID, rater_id: payload.rater_id, list: payload.list,
    revision: metadata.revision, rows: metadata.rows, draft_rows: metadata.draft_rows,
    finalized: metadata.finalized, submitted_at: metadata.submitted_at, duplicate: duplicate });
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
