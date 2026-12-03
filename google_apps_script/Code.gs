/**
 * Paste this entire file into a script bound to your Google Sheet.
 * Run setup() once in the editor, authorize it, then deploy a Web App:
 * Execute as: Me; Who has access: Anyone. Use the /exec deployment URL.
 * Do not upload any private scoring data to this project.
 */
const RESPONSE_SHEET_NAME = 'Responses';
const ASSIGNMENT_SHEET_NAME = 'Assignments';
const LIST_CAPACITY = 4;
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

// Responses has one row per participant. Each trial occupies seven columns;
// presentation position is encoded in the column prefix (trial_01, etc.).
const SUMMARY_HEADERS = ['kit_id', 'rater_id', 'list', 'started', 'status', 'completed_trials', 'last_saved_at', 'submitted_at'];
const TRIAL_FIELDS = ['trial_id', 'choice', 'wrong_instrument', 'fluency', 'plays_A', 'plays_B', 'time'];
const WIDE_HEADERS = SUMMARY_HEADERS.concat(Array.from({length: 20}, function (_, index) {
  const prefix = 'trial_' + ('0' + (index + 1)).slice(-2) + '_';
  return TRIAL_FIELDS.map(function (field) { return prefix + field; });
}).reduce(function (all, fields) { return all.concat(fields); }, []));
const ASSIGNMENT_HEADERS = ['kit_id', 'rater_id', 'list', 'started', 'status', 'is_test', 'assigned_at', 'trial_order'];

/** Run from the bound Sheet's editor. Existing vertical data is archived and migrated. */
function setup() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error('Open Extensions > Apps Script from the destination Google Sheet, then run setup.');
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', spreadsheet.getId());
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { prepareWorkspace_(spreadsheet); SpreadsheetApp.flush(); }
  finally { lock.releaseLock(); }
}

function doGet() {
  return json_({status: 'ok', protocol: 3, incremental: true, participant_rows: true,
    automatic_assignment: true, capacity_per_list: LIST_CAPACITY});
}

function doPost(e) {
  let lock;
  let locked = false;
  try {
    if (!e || !e.postData || typeof e.postData.contents !== 'string') throw new Error('Missing request body.');
    if (e.postData.contents.length > 100000) throw new Error('Request is too large.');
    let incoming;
    try { incoming = JSON.parse(e.postData.contents); }
    catch (error) { throw new Error('Request body must be valid JSON.'); }
    if (!incoming || incoming.kit_id !== KIT_ID) throw new Error('Unknown kit_id.');
    if (typeof incoming.rater_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(incoming.rater_id)) throw new Error('Invalid participant ID.');
    const assigning = incoming.action === 'assign';
    if (assigning && incoming.protocol !== 3) throw new Error('Reload the updated study website.');
    const payload = assigning ? null : validatePayload_(incoming);
    lock = LockService.getScriptLock();
    locked = lock.tryLock(30000);
    if (!locked) throw new Error('The service is busy. Please try again.');
    const properties = PropertiesService.getScriptProperties();
    const spreadsheetId = properties.getProperty('SPREADSHEET_ID');
    if (!spreadsheetId) throw new Error('The coordinator must run setup() in the Apps Script editor first.');
    const sheets = prepareWorkspace_(SpreadsheetApp.openById(spreadsheetId));
    if (assigning) return json_(reserveAssignment_(sheets, incoming.rater_id));

    const assignment = findAssignment_(sheets.assignments, payload.rater_id);
    if (!assignment) throw new Error('Start from the updated website to receive an automatic assignment.');
    if (assignment.status === 'released') throw new Error('This assignment was released. Please contact the study coordinator.');
    if (assignment.list !== payload.list || assignment.started !== payload.started || JSON.stringify(assignment.order) !== JSON.stringify(payload.order)) {
      throw new Error('This participant has a different saved assignment. Use the original link and browser.');
    }
    const key = sessionPropertyKey_(payload.list, payload.rater_id);
    const stored = properties.getProperty(key);
    const previous = stored ? JSON.parse(stored) : null;
    const fingerprint = digest_(JSON.stringify(payload));
    const completed = payload.responses.filter(isComplete_);
    if (previous) {
      if (previous.started !== payload.started || JSON.stringify(previous.order) !== JSON.stringify(payload.order)) throw new Error('This participant already belongs to another session.');
      if (payload.revision < previous.revision) {
        if (previous.state !== 'saved') throw new Error('A newer save is pending. Retry the latest progress.');
        return receipt_(payload, previous, true);
      }
      if (payload.revision === previous.revision) {
        if (fingerprint !== previous.fingerprint) throw new Error('Conflicting changes were received. Keep the test open in one tab.');
        if (previous.state === 'saved') return receipt_(payload, previous, true);
      } else if (previous.finalized) throw new Error('This session has already been submitted.');
      if (previous.trial_ids.some(function (id) { return !payload.responses.some(function (answer) { return answer.trial_id === id; }); })) throw new Error('Newer answers already exist. Reopen the original test tab.');
      if (previous.completed_ids.some(function (id) { return !completed.some(function (answer) { return answer.trial_id === id; }); })) throw new Error('Previously completed answers cannot be cleared.');
    } else if (assignment.status === 'completed') throw new Error('This session has already been submitted.');

    const now = new Date().toISOString();
    const metadata = {started: payload.started, order: payload.order, revision: payload.revision, fingerprint: fingerprint,
      trial_ids: payload.responses.map(function (answer) { return answer.trial_id; }),
      completed_ids: completed.map(function (answer) { return answer.trial_id; }),
      rows: completed.length, draft_rows: payload.responses.length, finalized: payload.action === 'submit', submitted_at: now, state: 'pending'};
    properties.setProperty(key, JSON.stringify(metadata));
    writeParticipant_(sheets.responses, payload, metadata);
    if (metadata.finalized) setAssignmentStatus_(sheets.assignments, assignment, 'completed');
    SpreadsheetApp.flush();
    metadata.state = 'saved';
    properties.setProperty(key, JSON.stringify(metadata));
    return receipt_(payload, metadata, false);
  } catch (error) {
    return json_({status: 'error', code: error.code || 'save_error', message: error.message || 'Please retry.'});
  } finally { if (locked) lock.releaseLock(); }
}

function getSheet_(spreadsheet, name, headers) {
  const sheet = spreadsheet.getSheetByName(name) || spreadsheet.insertSheet(name);
  if (sheet.getMaxColumns() < headers.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), headers.length - sheet.getMaxColumns());
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
    sheet.setFrozenColumns(3);
  } else {
    const actual = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
    if (sheet.getLastColumn() !== headers.length || !headers.every(function (value, index) { return actual[index] === value; })) throw new Error('Unexpected columns in ' + name + '. Existing data has been preserved; contact the coordinator.');
  }
  return sheet;
}

function isLongSheet_(sheet) {
  if (!sheet || !sheet.getLastRow() || sheet.getLastColumn() !== HEADERS.length) return false;
  const actual = sheet.getRange(1, 1, 1, HEADERS.length).getValues()[0];
  return HEADERS.every(function (value, index) { return actual[index] === value; });
}

function prepareWorkspace_(spreadsheet) {
  const properties = PropertiesService.getScriptProperties();
  if (properties.getProperty('LAYOUT_VERSION') !== '3') {
    ['Responses', 'Drafts'].forEach(function (name) {
      const sheet = spreadsheet.getSheetByName(name);
      if (isLongSheet_(sheet)) {
        const base = 'Legacy_' + name + '_v2';
        let archiveName = base;
        let suffix = 2;
        while (spreadsheet.getSheetByName(archiveName)) archiveName = base + '_' + suffix++;
        sheet.setName(archiveName);
      }
    });
    const responses = getSheet_(spreadsheet, RESPONSE_SHEET_NAME, WIDE_HEADERS);
    const assignments = getSheet_(spreadsheet, ASSIGNMENT_SHEET_NAME, ASSIGNMENT_HEADERS);
    const archives = spreadsheet.getSheets().filter(function (sheet) { return /^Legacy_(Responses|Drafts)_v2(?:_\d+)?$/.test(sheet.getName()) && isLongSheet_(sheet); });
    migrateLegacy_(archives, responses, assignments);
    SpreadsheetApp.flush();
    archives.forEach(function (sheet) { sheet.hideSheet(); });
    properties.setProperty('LAYOUT_VERSION', '3');
    return {responses: responses, assignments: assignments};
  }
  return {responses: getSheet_(spreadsheet, RESPONSE_SHEET_NAME, WIDE_HEADERS), assignments: getSheet_(spreadsheet, ASSIGNMENT_SHEET_NAME, ASSIGNMENT_HEADERS)};
}

function assignmentRows_(sheet) {
  if (sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, ASSIGNMENT_HEADERS.length).getValues()
    .map(function (values, index) { return {row: index + 2, values: values}; })
    .filter(function (entry) { return entry.values[0] === KIT_ID; });
}

function findAssignment_(sheet, id) {
  const entries = assignmentRows_(sheet).filter(function (entry) { return String(entry.values[1]) === id; });
  if (entries.length > 1) throw new Error('Duplicate assignment records were found. Contact the coordinator.');
  if (!entries.length) return null;
  const entry = entries[0];
  return {row: entry.row, rater_id: id, list: String(entry.values[2]), started: String(entry.values[3]),
    status: String(entry.values[4]), is_test: entry.values[5] === true || String(entry.values[5]) === 'true',
    assigned_at: String(entry.values[6]), order: JSON.parse(String(entry.values[7]))};
}

function isTestId_(id) { return /^TEST/i.test(id); }

function reserveAssignment_(sheets, id) {
  let assignment = findAssignment_(sheets.assignments, id);
  const resumed = !!assignment;
  if (assignment && assignment.status === 'released') throw new Error('This assignment was released. Please contact the coordinator.');
  if (!assignment) {
    const counts = {'1': 0, '2': 0, '3': 0, '4': 0};
    assignmentRows_(sheets.assignments).forEach(function (entry) {
      if (String(entry.values[4]) !== 'released' && entry.values[5] !== true && String(entry.values[5]) !== 'true') counts[String(entry.values[2])] += 1;
    });
    const test = isTestId_(id);
    const available = Object.keys(TRIALS_BY_LIST).filter(function (list) { return test || counts[list] < LIST_CAPACITY; });
    if (!available.length) { const full = new Error('All 16 study places have been assigned. Please contact the study coordinator.'); full.code = 'study_full'; throw full; }
    const minimum = test ? 0 : Math.min.apply(null, available.map(function (list) { return counts[list]; }));
    const candidates = test ? available : available.filter(function (list) { return counts[list] === minimum; });
    const list = candidates[Math.floor(Math.random() * candidates.length)];
    const now = new Date().toISOString();
    assignment = {rater_id: id, list: list, started: now, status: 'in_progress', is_test: test, assigned_at: now, order: shuffle_(TRIALS_BY_LIST[list].slice())};
    writeAssignment_(sheets.assignments, assignment);
    assignment = findAssignment_(sheets.assignments, id);
  }
  const key = sessionPropertyKey_(assignment.list, id);
  const stored = PropertiesService.getScriptProperties().getProperty(key);
  const metadata = stored ? JSON.parse(stored) : null;
  if (!participantRowNumber_(sheets.responses, id)) writeParticipant_(sheets.responses,
    {rater_id: id, list: assignment.list, started: assignment.started, order: assignment.order, responses: []},
    {rows: 0, finalized: false, submitted_at: assignment.assigned_at});
  SpreadsheetApp.flush();
  return {status: 'ok', protocol: 3, kit_id: KIT_ID, rater_id: id, list: assignment.list,
    started: assignment.started, order: assignment.order, resumed: resumed,
    saved_revision: metadata ? metadata.revision : 0, completed: assignment.status === 'completed', participant_rows: 1};
}

function shuffle_(values) {
  for (let index = values.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    const value = values[index]; values[index] = values[other]; values[other] = value;
  }
  return values;
}

function writeAssignment_(sheet, assignment) {
  const row = sheet.getLastRow() + 1;
  sheet.getRange(row, 2, 1, 1).setNumberFormat('@');
  sheet.getRange(row, 4, 1, 1).setNumberFormat('@');
  sheet.getRange(row, 7, 1, 2).setNumberFormat('@');
  sheet.getRange(row, 1, 1, ASSIGNMENT_HEADERS.length).setValues([[KIT_ID, assignment.rater_id, Number(assignment.list), assignment.started,
    assignment.status, assignment.is_test, assignment.assigned_at, JSON.stringify(assignment.order)]]);
}

function setAssignmentStatus_(sheet, assignment, status) {
  sheet.getRange(assignment.row, 5, 1, 1).setValues([[status]]);
}

function participantRowNumber_(sheet, id) {
  if (sheet.getLastRow() < 2) return 0;
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues();
  const matches = [];
  rows.forEach(function (row, index) { if (row[0] === KIT_ID && String(row[1]) === id) matches.push(index + 2); });
  if (matches.length > 1) throw new Error('Duplicate participant rows were found. Contact the coordinator.');
  return matches[0] || 0;
}

function writeParticipant_(sheet, payload, metadata) {
  const answers = {};
  payload.responses.forEach(function (answer) { answers[answer.trial_id] = answer; });
  const row = [KIT_ID, payload.rater_id, Number(payload.list), payload.started,
    metadata.finalized ? 'completed' : 'in_progress', metadata.rows, metadata.submitted_at, metadata.finalized ? metadata.submitted_at : ''];
  payload.order.forEach(function (id) {
    const answer = answers[id] || {trial_id: id, choice: null, wrong_instrument: null, fluency: null, plays_A: 0, plays_B: 0, time: ''};
    TRIAL_FIELDS.forEach(function (field) { row.push(answer[field] == null ? '' : answer[field]); });
  });
  const rowNumber = participantRowNumber_(sheet, payload.rater_id) || sheet.getLastRow() + 1;
  sheet.getRange(rowNumber, 1, 1, WIDE_HEADERS.length).setNumberFormat('@');
  sheet.getRange(rowNumber, 1, 1, WIDE_HEADERS.length).setValues([row]);
}

function sessionPropertyKey_(list, id) { return 'session:' + KIT_ID + ':' + list + ':' + id; }

function migrateLegacy_(archives, responsesSheet, assignmentsSheet) {
  const groups = {};
  archives.forEach(function (sheet) {
    if (sheet.getLastRow() < 2) return;
    sheet.getRange(2, 1, sheet.getLastRow() - 1, HEADERS.length).getValues().forEach(function (row) {
      if (row[0] !== KIT_ID) return;
      const id = String(row[1]); const list = String(row[2]);
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id) || !TRIALS_BY_LIST[list]) throw new Error('A legacy participant record needs review. Archived data has been preserved.');
      const key = id + '|' + list;
      const group = groups[key] || (groups[key] = {rater_id: id, list: list, answers: {}});
      const timestamp = row[10] instanceof Date ? row[10].toISOString() : String(row[10]);
      const savedAt = row[11] instanceof Date ? row[11].toISOString() : String(row[11]);
      const answer = {trial_id: String(row[3]), position: Number(row[4]), choice: row[5] === '' ? null : row[5],
        wrong_instrument: row[6] === '' ? null : row[6], fluency: row[7] === '' ? null : Number(row[7]),
        plays_A: Number(row[8]) || 0, plays_B: Number(row[9]) || 0, time: isTimestamp_(timestamp) ? timestamp : new Date().toISOString()};
      const previous = group.answers[answer.trial_id];
      const savedTime = Date.parse(savedAt) || Date.parse(answer.time);
      if (!previous || savedTime >= previous.savedTime) group.answers[answer.trial_id] = {answer: answer, savedTime: savedTime};
    });
  });
  const ids = {};
  Object.keys(groups).forEach(function (key) {
    const group = groups[key];
    if (ids[group.rater_id] && ids[group.rater_id] !== group.list) throw new Error('A legacy participant ID appears on multiple lists. Archived data is preserved; review this ID before migration.');
    ids[group.rater_id] = group.list;
  });
  Object.keys(groups).forEach(function (key) {
    const group = groups[key];
    if (participantRowNumber_(responsesSheet, group.rater_id)) return;
    const saved = PropertiesService.getScriptProperties().getProperty(sessionPropertyKey_(group.list, group.rater_id));
    const prior = saved ? JSON.parse(saved) : null;
    const answers = Object.keys(group.answers).map(function (id) { return group.answers[id].answer; }).sort(function (left, right) { return left.position - right.position; });
    let order = prior ? prior.order : Array(20).fill(null);
    if (!prior) {
      answers.forEach(function (answer) {
        if (answer.position < 1 || answer.position > 20 || (order[answer.position - 1] && order[answer.position - 1] !== answer.trial_id)) throw new Error('Conflicting legacy positions require review; archives were preserved.');
        order[answer.position - 1] = answer.trial_id;
      });
      const remaining = shuffle_(TRIALS_BY_LIST[group.list].filter(function (id) { return order.indexOf(id) === -1; }));
      order = order.map(function (id) { return id || remaining.shift(); });
    }
    const started = prior ? prior.started : answers[0].time;
    const complete = answers.filter(isComplete_).length;
    const finalized = prior ? prior.finalized : complete === 20;
    const now = new Date().toISOString();
    const assignment = {rater_id: group.rater_id, list: group.list, started: started, order: order,
      status: finalized ? 'completed' : 'in_progress', is_test: isTestId_(group.rater_id), assigned_at: started};
    if (!findAssignment_(assignmentsSheet, group.rater_id)) writeAssignment_(assignmentsSheet, assignment);
    writeParticipant_(responsesSheet, {rater_id: group.rater_id, list: group.list, started: started, order: order, responses: answers},
      {rows: complete, finalized: finalized, submitted_at: prior ? prior.submitted_at : now});
  });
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
  if ((!legacy && [2, 3].indexOf(incoming.protocol) === -1) || ['save_progress', 'submit'].indexOf(action) === -1) throw new Error('Unsupported save protocol.');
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
  return json_({status: 'ok', protocol: 3, kit_id: KIT_ID, rater_id: payload.rater_id, list: payload.list,
    revision: metadata.revision, rows: metadata.rows, draft_rows: metadata.draft_rows, participant_rows: 1,
    finalized: metadata.finalized, submitted_at: metadata.submitted_at, duplicate: duplicate});
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
