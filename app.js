// Google Sheets submission endpoint. Paste the deployed Web App /exec URL here.
const SUBMIT_URL = "https://script.google.com/macros/s/AKfycbwUYhljCTqQTVQ_cvrLFyzcjGzVS7Mwz-YBEYyrGGhm2XWNFg37rPGWy5sPoPw46qqvgQ/exec";

(() => {
  "use strict";

  const app = document.getElementById("app");
  const params = new URLSearchParams(window.location.search);
  const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
  const LISTS = ["1", "2", "3", "4"];
  const assignedId = params.get("pid") || "";
  const CSV_COLUMNS = ["kit_id", "rater_id", "list", "trial_id", "position", "choice", "wrong_instrument", "fluency", "plays_A", "plays_B", "time", "submitted_at"];
  let kit;
  let trialsById;
  let session = null;
  let sessionKey = "";
  let sending = false;
  let storageProblem = false;
  let syncInFlight = null;
  let retryTimer = null;
  let participantId = "";
  let assigning = false;

  function esc(value) {
    return String(value).replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
  }

  function warnStorage() {
    storageProblem = true;
    const warning = document.getElementById("storage-warning");
    warning.textContent = "This browser could not save your progress. Keep this tab open and download a backup of your completed answers before leaving.";
    warning.hidden = false;
  }

  function readStorage(key) {
    try { return localStorage.getItem(key); }
    catch { warnStorage(); return null; }
  }

  function writeStorage(key, value) {
    try { localStorage.setItem(key, value); return true; }
    catch { warnStorage(); return false; }
  }

  function keyFor(list, id) {
    return `listening:${kit.kit_id}:v1:${list}:${id}`;
  }

  function save() {
    if (!session) return;
    const saved = writeStorage(sessionKey, JSON.stringify(session));
    if (saved) writeStorage(`listening:${kit.kit_id}:last:${session.list}`, sessionKey);
    updateSyncStatus();
  }

  function hasActivity(answer) {
    return answer && (answer.plays_A > 0 || answer.plays_B > 0 ||
      ["choice", "wrong_instrument", "fluency"].some(field => answer[field] !== null));
  }

  function syncState() {
    if (!session.sync || !Number.isSafeInteger(session.sync.revision) || !Number.isSafeInteger(session.sync.acknowledged)) {
      session.sync = { revision: Object.values(session.answers).some(hasActivity) ? 1 : 0,
        acknowledged: 0, message: "", retryDelay: 5000 };
    }
    return session.sync;
  }

  function endpointConfigured() {
    return /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(SUBMIT_URL);
  }

  function updateSyncStatus() {
    if (!session) return;
    const sync = syncState();
    const status = document.getElementById("save-status");
    if (status) status.textContent = sync.message ? "Saved on this device · waiting to sync" :
      sync.revision > sync.acknowledged ? "Saving to Google Sheets…" :
      sync.acknowledged > 0 ? "Saved to Google Sheets" : "Progress saved on this device";
    const warning = document.getElementById("sync-warning");
    if (warning) {
      warning.hidden = !sync.message || session.submission?.status === "submitted";
      warning.textContent = sync.message ? `${sync.message} Your answers are kept on this device and saving will be retried. Please keep this tab open.` : "";
    }
  }

  function progressPayload(action) {
    return { kit_id: kit.kit_id, rater_id: session.rater_id, list: session.list, started: session.started,
      protocol: 3, action, revision: syncState().revision, order: [...session.order],
      responses: session.order.map(id => session.answers[id]).filter(hasActivity)
        .map(answer => ({ ...answer, time: answer.time || session.started })) };
  }

  function recordChange() {
    const sync = syncState();
    sync.revision += 1;
    save();
    syncProgress();
  }

  async function sendSnapshot(snapshot) {
    if (!endpointConfigured()) throw new Error("Automatic saving is not configured yet.");
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 45000);
    try {
      const response = await fetch(SUBMIT_URL, {
        method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(snapshot), mode: "cors", credentials: "omit", redirect: "follow",
        keepalive: true, signal: controller.signal
      });
      if (!response.ok) throw new Error("The saving service could not be reached.");
      const result = await response.json();
      if (result.status !== "ok") throw new Error(result.message || "Saving was not confirmed.");
      if (result.protocol !== 3 || result.participant_rows !== 1) throw new Error("The study team's saving service needs an update.");
      if (result.kit_id !== kit.kit_id || result.rater_id !== session.rater_id || String(result.list) !== session.list ||
          result.revision !== snapshot.revision || !validDate(result.submitted_at) ||
          result.draft_rows !== snapshot.responses.length || result.rows !== snapshot.responses.filter(complete).length ||
          (snapshot.action === "submit" && (result.rows !== 20 || result.finalized !== true))) {
        throw new Error("The service did not confirm the latest answers. Keep the test in one tab.");
      }
      return result;
    } finally { window.clearTimeout(timeout); }
  }

  function syncProgress() {
    if (!session || sending || session.index === 20 || session.submission?.status === "submitted") return Promise.resolve();
    if (syncInFlight) return syncInFlight;
    const sync = syncState();
    if (sync.acknowledged >= sync.revision || !Object.values(session.answers).some(hasActivity)) return Promise.resolve();
    window.clearTimeout(retryTimer);
    const snapshot = progressPayload("save_progress");
    let succeeded = false;
    syncInFlight = sendSnapshot(snapshot).then(result => {
      sync.acknowledged = result.revision;
      sync.message = "";
      sync.retryDelay = 5000;
      succeeded = true;
      save();
    }).catch(failure => {
      sync.message = failure.name === "AbortError" ? "Saving timed out." : failure.message;
      save();
      retryTimer = window.setTimeout(syncProgress, sync.retryDelay || 5000);
      sync.retryDelay = Math.min((sync.retryDelay || 5000) * 2, 30000);
    }).finally(() => {
      syncInFlight = null;
      if (succeeded && !sending && session.index < 20 && sync.acknowledged < sync.revision) syncProgress();
    });
    updateSyncStatus();
    return syncInFlight;
  }

  function validDate(value) {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T.*Z$/.test(value) && Number.isFinite(Date.parse(value));
  }

  function complete(answer) {
    return Boolean(answer && ["A", "B", "cannot_tell"].includes(answer.choice) &&
      ["yes", "no"].includes(answer.wrong_instrument) && Number.isInteger(answer.fluency) &&
      answer.fluency >= 1 && answer.fluency <= 5 && Number.isInteger(answer.plays_A) && answer.plays_A > 0 &&
      Number.isInteger(answer.plays_B) && answer.plays_B > 0 && validDate(answer.time));
  }

  function restore(key) {
    const raw = readStorage(key);
    if (!raw) return false;
    const saved = JSON.parse(raw);
    const expectedIds = kit.trials.filter(trial => String(trial.list) === saved.list).map(trial => trial.trial_id);
    if (saved.version !== 1 || saved.kit_id !== kit.kit_id || !LISTS.includes(saved.list) ||
        !ID_PATTERN.test(saved.rater_id) || key !== keyFor(saved.list, saved.rater_id) ||
        !validDate(saved.started) || !Array.isArray(saved.order) || saved.order.length !== 20 ||
        new Set(saved.order).size !== 20 || expectedIds.length !== 20 ||
        !saved.order.every(id => expectedIds.includes(id)) ||
        !Number.isInteger(saved.index) || saved.index < 0 || saved.index > 20 ||
        !saved.answers || typeof saved.answers !== "object" || Array.isArray(saved.answers)) {
      throw new Error("The saved session cannot be restored. Please contact the study coordinator; your saved data has been kept.");
    }
    for (const [id, answer] of Object.entries(saved.answers)) {
      if (!saved.order.includes(id) || !answer || answer.trial_id !== id || answer.position !== saved.order.indexOf(id) + 1 ||
          !Number.isInteger(answer.plays_A) || answer.plays_A < 0 || !Number.isInteger(answer.plays_B) || answer.plays_B < 0 ||
          (answer.choice !== null && !["A", "B", "cannot_tell"].includes(answer.choice)) ||
          (answer.wrong_instrument !== null && !["yes", "no"].includes(answer.wrong_instrument)) ||
          (answer.fluency !== null && (!Number.isInteger(answer.fluency) || answer.fluency < 1 || answer.fluency > 5))) {
        throw new Error("Some saved answers could not be read. Please contact the study coordinator; your saved data has been kept.");
      }
    }
    session = saved;
    sessionKey = key;
    syncState();
    return true;
  }

  function replaceView(html) {
    document.querySelectorAll("audio").forEach(audio => audio.pause());
    app.innerHTML = html;
    app.setAttribute("aria-busy", "false");
    app.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  async function requestAssignment(id) {
    if (!endpointConfigured()) throw new Error("Automatic assignment is not configured yet. Please contact the study coordinator.");
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 45000);
    try {
      const response = await fetch(SUBMIT_URL, { method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ kit_id: kit.kit_id, rater_id: id, protocol: 3, action: "assign" }),
        mode: "cors", credentials: "omit", redirect: "follow", signal: controller.signal });
      if (!response.ok) throw new Error("We couldn’t connect to assign your study list. Please try again.");
      const result = await response.json();
      if (result.status !== "ok") throw new Error(result.message || "A study list could not be assigned. Please try again.");
      const expected = kit.trials.filter(trial => String(trial.list) === String(result.list)).map(trial => trial.trial_id);
      if (result.protocol !== 3 || result.kit_id !== kit.kit_id || result.rater_id !== id || !LISTS.includes(String(result.list)) ||
          !validDate(result.started) || !Array.isArray(result.order) || result.order.length !== 20 ||
          new Set(result.order).size !== 20 || !result.order.every(trialId => expected.includes(trialId)) ||
          !Number.isSafeInteger(result.saved_revision) || result.saved_revision < 0) {
        throw new Error("The study team's assignment service needs an update. Please contact the coordinator.");
      }
      return result;
    } finally { window.clearTimeout(timeout); }
  }

  function showStart(message = "") {
    replaceView(`<section class="intro">
      <span class="eyebrow">20 trials · about 10 minutes</span>
      <h1>Listen. Read. Compare.</h1>
      <p class="lead">${esc(kit.participant_instructions.welcome)}</p>
    </section>
    <section class="card">
      <h2>Before you begin</h2>
      <p class="instruction-details">${esc(kit.participant_instructions.details)}</p>
      <form id="start-form" novalidate>
        <div class="start-grid">
          <div><label class="field-label" for="rater-id">Participant ID</label>
            <input id="rater-id" name="rater_id" type="text" autocomplete="off" spellcheck="false" value="${esc(participantId)}" readonly aria-describedby="id-help">
            <p id="id-help" class="help">This ID keeps your progress connected to you.</p>
          </div>
          <div><span class="field-label">Your study list</span><div class="assignment">Assigned automatically</div>
            <p class="help">A study list will be assigned when you begin.</p>
          </div>
        </div>
        <p id="start-error" class="notice error" role="alert" ${message ? "" : "hidden"}>${esc(message)}</p>
        <button id="begin" class="button" type="submit">Begin listening</button>
        <p class="help">Your answers are sent to the study team automatically as you listen and answer. Progress is also saved on this device. Use the same link and browser to resume, and keep the test in one tab.</p>
      </form>
    </section>`);

    document.getElementById("start-form").addEventListener("submit", async event => {
      event.preventDefault();
      if (assigning) return;
      const error = document.getElementById("start-error");
      const button = document.getElementById("begin");
      if (!ID_PATTERN.test(participantId)) {
        error.textContent = "This participant link is invalid. Please contact the study coordinator.";
        error.hidden = false;
        return;
      }
      assigning = true;
      button.disabled = true;
      button.textContent = "Assigning your list…";
      error.hidden = true;
      try {
        // Persist the identity before the request, including when browser storage
        // is unavailable. A retry cannot accidentally reserve another place.
        const url = new URL(window.location.href);
        url.searchParams.delete("list");
        url.searchParams.set("pid", participantId);
        window.history.replaceState(null, "", url);
        writeStorage(`listening:${kit.kit_id}:participant-id`, participantId);
        const assignment = await requestAssignment(participantId);
        const list = String(assignment.list);
        const key = keyFor(list, participantId);
        if (restore(key)) {
          if (session.started !== assignment.started || JSON.stringify(session.order) !== JSON.stringify(assignment.order)) {
            throw new Error("Your saved progress belongs to a different session. Please contact the coordinator; your data has been kept.");
          }
        } else {
          if (assignment.completed) throw new Error("This participant has already completed the test. Thank you for taking part.");
          if (assignment.saved_revision > 0) throw new Error("This participant already has saved answers. Please use the original browser and link, or contact the coordinator.");
          sessionKey = key;
          session = { version: 1, kit_id: kit.kit_id, rater_id: participantId, list,
            started: assignment.started, order: assignment.order,
            index: 0, answers: {}, submission: null,
            sync: { revision: 0, acknowledged: 0, message: "", retryDelay: 5000 } };
        }
        save();
        showSession();
      } catch (failure) {
        error.textContent = failure.name === "AbortError" ? "Assignment took too long. Please try again; your ID has been kept." : failure.message;
        error.hidden = false;
      } finally {
        assigning = false;
        if (button.isConnected) { button.disabled = false; button.textContent = "Begin listening"; }
      }
    });
  }

  function currentAnswer() {
    const id = session.order[session.index];
    if (!session.answers[id]) {
      session.answers[id] = { trial_id: id, position: session.index + 1, choice: null,
        wrong_instrument: null, fluency: null, plays_A: 0, plays_B: 0, time: null };
    }
    return session.answers[id];
  }

  function questionMarkup(question, answer) {
    return `<fieldset id="question-${esc(question.field)}"><legend>${esc(question.prompt)}</legend><div class="options">${question.options.map(option =>
      `<label class="option"><input type="radio" name="${esc(question.field)}" value="${esc(option.value)}" required ${String(answer[question.field]) === String(option.value) ? "checked" : ""}><span>${esc(option.label)}</span></label>`
    ).join("")}</div></fieldset>`;
  }

  function showSession() {
    if (session.submission?.status === "submitted") return showSuccess();
    if (session.index === session.order.length) return showFallback(session.submission?.message || "Your answers are complete, but submission has not been confirmed. Please retry or download your answers.");
    showTrial();
    syncProgress();
  }

  function showTrial() {
    const trial = trialsById.get(session.order[session.index]);
    const answer = currentAnswer();
    replaceView(`<div class="session-meta"><span>Participant ${esc(session.rater_id)} · List ${esc(session.list)}</span><span id="save-status">${storageProblem ? "Download a backup before leaving" : "Progress saved on this device"}</span></div>
      <div class="progress-heading"><h1 id="trial-heading">Trial ${session.index + 1} of ${session.order.length}</h1><span>Listen to both clips, then answer below</span></div>
      <progress value="${session.index}" max="${session.order.length}" aria-label="Completed trials"></progress>
      <div class="clips">${["A", "B"].map(letter => `<section class="clip" aria-labelledby="clip-${letter}-heading">
        <div class="clip-heading"><h2 id="clip-${letter}-heading">Clip ${letter}</h2><span class="play-count" id="plays-${letter}" aria-live="polite"></span></div>
        <audio id="audio-${letter}" aria-label="Clip ${letter}" controls preload="metadata" src="audio/${encodeURIComponent(trial[`audio_${letter}`])}"></audio>
        <p class="help warning audio-error" id="audio-error-${letter}" role="alert" hidden>Clip ${letter} could not load. Check your connection and refresh. If needed, try a current Chrome, Firefox, Edge or Safari browser; your saved answers will remain here.</p>
      </section>`).join("")}</div>
      <section class="card"><span class="eyebrow">Caption</span><blockquote class="caption">${esc(trial.caption)}</blockquote>
        <form id="trial-form" novalidate>${kit.questions.map(question => questionMarkup(question, answer)).join("")}
          <p id="trial-error" class="notice error" role="alert" tabindex="-1" hidden></p>
          <div class="trial-navigation"><button id="back" class="button secondary" type="button" ${session.index === 0 ? "disabled" : ""}>Back</button>
            <button id="next" class="button" type="submit">${session.index === session.order.length - 1 ? "Submit" : "Next"}</button></div>
        </form>
      </section><div class="backup-actions"><button class="button quiet" id="backup-json" type="button">Download completed answers (JSON)</button><button class="button quiet" id="backup-csv" type="button">Download CSV</button></div>`);

    function updateCount(letter) {
      const count = answer[`plays_${letter}`];
      const label = document.getElementById(`plays-${letter}`);
      label.textContent = count ? `Played ${count} ${count === 1 ? "time" : "times"}` : "Not played yet";
      label.classList.toggle("played", count > 0);
    }
    for (const letter of ["A", "B"]) {
      const audio = document.getElementById(`audio-${letter}`);
      const otherAudio = document.getElementById(`audio-${letter === "A" ? "B" : "A"}`);
      const errorMessage = document.getElementById(`audio-error-${letter}`);
      updateCount(letter);
      audio.addEventListener("play", () => {
        if (!audio.isConnected) { audio.pause(); return; }
        otherAudio.pause();
        answer[`plays_${letter}`] += 1;
        answer.time = new Date().toISOString();
        updateCount(letter);
        recordChange();
      });
      // A removed player can emit a late media error while the next view loads.
      // Keep its event attached to its own warning, never the next trial's UI.
      audio.addEventListener("error", () => {
        if (audio.isConnected && audio.error) errorMessage.hidden = false;
      });
      for (const eventName of ["loadeddata", "canplay", "playing"]) {
        audio.addEventListener(eventName, () => { errorMessage.hidden = true; });
      }
    }
    const form = document.getElementById("trial-form");
    form.addEventListener("change", event => {
      const field = event.target.name;
      if (!kit.questions.some(question => question.field === field)) return;
      answer[field] = field === "fluency" ? Number(event.target.value) : event.target.value;
      answer.time = new Date().toISOString();
      recordChange();
    });
    document.getElementById("back").addEventListener("click", () => { session.index -= 1; save(); showSession(); });
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (sending || session.index >= session.order.length) return;
      const missingQuestions = kit.questions.some(question => answer[question.field] === null);
      const missingClips = !answer.plays_A || !answer.plays_B;
      if (missingQuestions || missingClips) {
        const error = document.getElementById("trial-error");
        error.textContent = [missingClips ? "Please play both Clip A and Clip B at least once." : "", missingQuestions ? "Please answer all three questions before continuing." : ""].filter(Boolean).join(" ");
        error.hidden = false;
        error.focus();
        return;
      }
      answer.time = new Date().toISOString();
      recordChange();
      session.index += 1;
      save();
      if (session.index === session.order.length) submitSession();
      else showSession();
    });
    bindDownloads("backup-json", "backup-csv");
    updateSyncStatus();
  }

  function payload() {
    return { kit_id: kit.kit_id, rater_id: session.rater_id, list: session.list, started: session.started,
      responses: session.order.map(id => session.answers[id]).filter(complete).map(answer => ({ ...answer })) };
  }

  function bindDownloads(jsonId = "download-json", csvId = "download-csv") {
    document.getElementById(jsonId).addEventListener("click", () => download("json"));
    document.getElementById(csvId).addEventListener("click", () => download("csv"));
  }

  function download(kind) {
    const data = payload();
    const submittedAt = session.submission?.submitted_at || "";
    const quote = value => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const body = kind === "json" ? JSON.stringify(data, null, 2) : CSV_COLUMNS.join(",") + "\r\n" +
      data.responses.map(answer => {
        const row = { kit_id: data.kit_id, rater_id: data.rater_id, list: data.list, ...answer, submitted_at: submittedAt };
        return CSV_COLUMNS.map(column => quote(row[column])).join(",");
      }).join("\r\n") + "\r\n";
    const url = URL.createObjectURL(new Blob([body], { type: kind === "json" ? "application/json;charset=utf-8" : "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `responses_${kit.kit_id}_${session.rater_id}_list${session.list}.${kind}`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function submitSession() {
    if (sending || session.submission?.status === "submitted") return;
    if (payload().responses.length !== session.order.length) {
      session.index = session.order.findIndex(id => !complete(session.answers[id]));
      save();
      showSession();
      return;
    }
    if (!endpointConfigured()) {
      session.submission = { status: "failed", message: "Automatic submission is not set up yet. Your answers are still available here. Please download JSON or CSV and send the file to the study coordinator." };
      save();
      showFallback(session.submission.message);
      return;
    }

    sending = true;
    session.submission = { status: "pending" };
    save();
    replaceView(`<section class="card centered" role="status"><span class="spinner" aria-hidden="true"></span><h1>Saving your answers…</h1><p>Please keep this tab open while we confirm your submission.</p><p class="help">Your answers are also kept on this device.</p></section>`);
    app.setAttribute("aria-busy", "true");
    try {
      // Serialize final confirmation after any earlier save. A lost final
      // acknowledgment retries the same revision and cannot add duplicate rows.
      if (syncInFlight) await syncInFlight;
      window.clearTimeout(retryTimer);
      const sync = syncState();
      if (!sync.finalRevision) {
        sync.revision += 1;
        sync.finalRevision = sync.revision;
      }
      save();
      const result = await sendSnapshot(progressPayload("submit"));
      sync.acknowledged = result.revision;
      sync.message = "";
      session.submission = { status: "submitted", submitted_at: result.submitted_at };
      save();
      showSuccess();
    } catch (failure) {
      session.submission = { status: "failed", message: `Submission could not be confirmed. ${failure.name === "AbortError" ? "The request timed out." : failure.message} Your answers are still available. Retry, or download JSON or CSV and send the file to the study coordinator. Retrying will not add duplicate rows.` };
      save();
      showFallback(session.submission.message);
    } finally {
      sending = false;
    }
  }

  function showFallback(message) {
    replaceView(`<section class="card centered"><span class="eyebrow">20 of 20 trials complete</span><h1>Your answers are ready.</h1>
      <p class="notice warning" role="alert">${esc(message)}</p>
      <div class="actions"><button id="retry" class="button" type="button">Retry submission</button><button id="download-json" class="button secondary" type="button">Download JSON</button><button id="download-csv" class="button secondary" type="button">Download CSV</button></div>
      <p class="help">Participant ${esc(session.rater_id)} · List ${esc(session.list)} · ${payload().responses.length} completed answers. Save a file before clearing browser data or changing devices.</p></section>`);
    bindDownloads();
    document.getElementById("retry").addEventListener("click", submitSession);
  }

  function showSuccess() {
    replaceView(`<section class="card centered"><span class="confirmation-mark" aria-hidden="true">✓</span><span class="eyebrow">Submission received</span><h1>Thank you for listening.</h1>
      <p>All ${session.order.length} answers have been saved successfully. You can close this page.</p>
      <p class="muted">Participant ${esc(session.rater_id)} · List ${esc(session.list)}</p>
      <div class="actions"><button id="download-json" class="button secondary" type="button">Download JSON</button><button id="download-csv" class="button secondary" type="button">Download CSV</button></div>
      <p class="help">An optional copy for your records. This session has already been submitted.</p></section>`);
    bindDownloads();
  }

  function validateKit(data) {
    if (!data || typeof data.kit_id !== "string" || !data.participant_instructions?.welcome || !data.participant_instructions?.details ||
        !Array.isArray(data.trials) || data.trials.length !== 80 || !Array.isArray(data.questions) || data.questions.length !== 3) throw new Error("The study data is incomplete.");
    const expectedOptions = { choice: ["A", "B", "cannot_tell"], wrong_instrument: ["yes", "no"], fluency: ["1", "2", "3", "4", "5"] };
    if (new Set(data.questions.map(question => question.field)).size !== 3 || data.questions.some(question =>
      !expectedOptions[question.field] || !question.prompt || question.required !== true || !Array.isArray(question.options) ||
      JSON.stringify(question.options.map(option => String(option.value))) !== JSON.stringify(expectedOptions[question.field]))) throw new Error("The study questions could not be loaded.");
    const ids = new Set();
    const counts = Object.fromEntries(LISTS.map(list => [list, 0]));
    for (const trial of data.trials) {
      if (typeof trial.trial_id !== "string" || ids.has(trial.trial_id) || !LISTS.includes(String(trial.list)) || typeof trial.caption !== "string" ||
          ![trial.audio_A, trial.audio_B].every(name => typeof name === "string" && /^s[a-f0-9]+\.flac$/.test(name))) throw new Error("The study trials could not be loaded.");
      ids.add(trial.trial_id);
      counts[String(trial.list)] += 1;
    }
    if (Object.values(counts).some(count => count !== 20)) throw new Error("Each study list must contain 20 trials.");
  }

  async function init() {
    try {
      const response = await fetch("questions.json", { cache: "no-cache" });
      if (!response.ok) throw new Error("Study data could not be downloaded. Check your connection and refresh.");
      kit = await response.json();
      validateKit(kit);
      trialsById = new Map(kit.trials.map(trial => [trial.trial_id, trial]));
      const identityKey = `listening:${kit.kit_id}:participant-id`;
      participantId = assignedId || readStorage(identityKey) || `P_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
      if (!ID_PATTERN.test(participantId)) { showStart("This participant link is invalid. Please contact the study coordinator."); return; }
      writeStorage(identityKey, participantId);
      // List URL parameters are deliberately ignored. Existing sessions resume
      // their saved allocation; new sessions must reserve a balanced server slot.
      for (const list of LISTS) {
        const candidate = keyFor(list, participantId);
        try {
          if (restore(candidate)) { showSession(); return; }
        } catch (failure) { showStart(failure.message); return; }
      }
      showStart();
    } catch (failure) {
      replaceView(`<section class="card"><h1>We couldn’t load the test.</h1><p class="notice error" role="alert">${esc(failure.message)}</p><p>Open this page through the study website, or use a local HTTP server. Then refresh to try again.</p><button id="reload" class="button" type="button">Try again</button></section>`);
      document.getElementById("reload").addEventListener("click", () => window.location.reload());
    }
  }

  window.addEventListener("online", syncProgress);
  window.addEventListener("pagehide", () => {
    if (!session || session.submission?.status === "submitted" || !endpointConfigured() ||
        syncState().acknowledged >= syncState().revision || !Object.values(session.answers).some(hasActivity)) return;
    if (typeof navigator !== "undefined" && navigator.sendBeacon) {
      const action = syncState().finalRevision ? "submit" : "save_progress";
      navigator.sendBeacon(SUBMIT_URL, new Blob([JSON.stringify(progressPayload(action))], { type: "text/plain;charset=utf-8" }));
    }
  });
  init();
})();
