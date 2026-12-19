import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MAX_STATE_BYTES = 2 * 1024 * 1024;

function nowIso() {
  return new Date().toISOString();
}

function clean(value, max = 1000) {
  const text = String(value || "").replace(/\0/g, "").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function atomicJson(file, value) {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function createStore(workspace) {
  const root = path.join(path.resolve(workspace), "mission-lite-data");
  const stateFile = path.join(root, "state.json");
  const receiptsFile = path.join(root, "receipts.jsonl");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });

  // A receipt is the commit point. Until the complete line is present at
  // the recorded offset, an interrupted transition leaves the old state active.
  function recover(state) {
    if (!state.pending) return state;
    const { pending, ...prior } = state;
    const { offset, line, next } = pending;
    if (!Number.isSafeInteger(offset) || offset < 0 || typeof line !== "string" ||
        next?.schema !== "mission-lite-state/v1" || next.pending) throw new Error("Invalid pending change");
    let fd, committed = false;
    try {
      fd = fs.openSync(receiptsFile, "r");
      const bytes = Buffer.from(line);
      const actual = Buffer.alloc(bytes.length);
      committed = fs.readSync(fd, actual, 0, actual.length, offset) === actual.length && actual.equals(bytes);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    const resolved = committed ? next : prior;
    atomicJson(stateFile, resolved);
    return resolved;
  }

  function readState() {
    try {
      const stat = fs.statSync(stateFile);
      if (!stat.isFile() || stat.size > MAX_STATE_BYTES) throw new Error("state file is too large");
      const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      if (state?.schema !== "mission-lite-state/v1" || (state.action !== null && typeof state.action?.title !== "string")) {
        throw new Error("Invalid state");
      }
      return recover(state);
    } catch (error) {
      if (error.code !== "ENOENT") throw new Error("I can’t read the saved focus. Check your workspace files before making changes.");
      return {
        schema: "mission-lite-state/v1",
        workspace_name: path.basename(path.resolve(workspace)) || "Mission Lite",
        action: null,
        updated_at: nowIso(),
      };
    }
  }

  function writeState(next) {
    const state = {
      schema: "mission-lite-state/v1",
      workspace_name: clean(next.workspace_name || path.basename(path.resolve(workspace)), 120),
      action: next.action || null,
      last_completion: next.last_completion || null,
      updated_at: nowIso(),
    };
    atomicJson(stateFile, state);
    return state;
  }

  function makeReceipt(input) {
    const row = {
      schema: "mission-lite-receipt/v1",
      receipt_id: crypto.randomUUID(),
      type: clean(input.type || "prepared", 40),
      target: clean(input.target || "Mission Lite", 180),
      summary: clean(input.summary, 500),
      ...(input.undoes_receipt_id ? { undoes_receipt_id: input.undoes_receipt_id } : {}),
      external_actions: 0,
      recorded_at: nowIso(),
    };
    return row;
  }

  function logEnd() {
    let fd;
    try {
      fd = fs.openSync(receiptsFile, "r");
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) throw new Error("Unreadable receipts");
      const last = Buffer.alloc(1);
      if (stat.size && fs.readSync(fd, last, 0, 1, stat.size - 1) !== 1) throw new Error("Unreadable receipts");
      return { offset: stat.size, separator: stat.size && last[0] !== 10 ? "\n" : "" };
    } catch (error) {
      if (error.code === "ENOENT") return { offset: 0, separator: "" };
      throw error;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  function commit(prior, changes, row) {
    const { offset, separator } = logEnd();
    const line = separator + JSON.stringify(row);
    const next = {
      ...prior,
      ...changes,
      updated_at: nowIso(),
      history_bytes: offset + Buffer.byteLength(line) + 1,
      history_gap: Boolean(prior.history_gap || offset < (prior.history_bytes || 0)),
    };
    // Save a recovery marker before changing the append-only log. Recovery
    // verifies the bytes and never appends a second copy on restart.
    atomicJson(stateFile, { ...prior, pending: { offset, line, next } });
    fs.appendFileSync(receiptsFile, line + "\n", { mode: 0o600 });
    atomicJson(stateFile, next);
    return row;
  }

  function receipt(input) {
    return commit(readState(), {}, makeReceipt(input));
  }

  function history() {
    const state = readState();
    const expected = state.history_bytes || (state.last_completion ? 1 : 0);
    // Bound reads even after years of local use. Never report a partial history as complete.
    let fd;
    try {
      fd = fs.openSync(receiptsFile, "r");
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) throw new Error("Unreadable receipts");
      const offset = Math.max(0, stat.size - MAX_STATE_BYTES);
      const buffer = Buffer.alloc(stat.size - offset);
      const bytes = fs.readSync(fd, buffer, 0, buffer.length, offset);
      const lines = buffer.toString("utf8", 0, bytes).split("\n");
      if (offset) lines.shift();
      let partial = state.history_gap || stat.size < expected || offset > 0 || bytes < buffer.length;
      const rows = [];
      for (const line of lines.reverse()) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          if (typeof row?.type !== "string" || typeof row.target !== "string" ||
              typeof row.recorded_at !== "string" || !Number.isFinite(Date.parse(row.recorded_at))) {
            partial = true;
          } else {
            rows.push(row);
          }
        } catch {
          partial = true;
        }
      }
      if (state.last_completion && !rows.some(row =>
          row.type === "completed" && row.receipt_id === state.last_completion.receipt_id)) partial = true;
      return { rows, warning: partial ? "Only part of your local history is available. These results may be incomplete." : "" };
    } catch (error) {
      if (error.code === "ENOENT" && (expected || state.history_gap)) {
        return { rows: [], warning: "The local history is missing. These results may be incomplete." };
      }
      return { rows: [], warning: error.code === "ENOENT" ? "" : "I can’t read your local progress history. Check the workspace folder and try again." };
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  function receipts(limit = 20) {
    return history().rows.slice(0, Math.max(1, Math.min(100, limit)));
  }

  function setAction(text, expectedId, expectedUndoId) {
    const title = clean(text, 180);
    const state = readState();
    if ((expectedId !== undefined && expectedId !== (state.action?.id ?? null)) ||
        (expectedUndoId !== undefined && expectedUndoId !== (state.last_completion?.receipt_id ?? null))) {
      throw new Error("Your focus changed in another window. Check the updated focus before replacing it.");
    }
    const action = title ? {
      id: crypto.randomUUID(),
      title,
      context: "Saved on this device. You decide when the work is complete.",
      next: "Mark it done when you finish, or type “Focus on …” to replace it.",
      source: "local conversation",
      permission: "review_only",
      created_at: nowIso(),
    } : null;
    if (!action) throw new Error("A focus needs a title.");
    commit(state, { action, last_completion: null }, makeReceipt({
      type: "prepared", target: title, summary: "Saved as the current local focus. Nothing was sent or executed.",
    }));
    return action;
  }

  function completeAction(expectedId) {
    const state = readState();
    if (expectedId !== undefined && expectedId !== (state.action?.id ?? null)) {
      throw new Error("Your focus changed in another window. Check the updated focus before marking it done.");
    }
    if (!state.action) return null;
    const finished = state.action;
    const row = makeReceipt({ type: "completed", target: finished.title, summary: "You marked this done locally. External results are unverified." });
    commit(state, { action: null, last_completion: { action: finished, receipt_id: row.receipt_id } }, row);
    return finished;
  }

  function undoCompletion(expectedId) {
    const state = readState();
    const previous = state.last_completion;
    if (!previous || state.action) return null;
    if (expectedId !== undefined && expectedId !== previous.receipt_id) {
      throw new Error("The latest completion changed. Check your updated progress before undoing it.");
    }
    const action = { ...previous.action, id: crypto.randomUUID() };
    commit(state, { action, last_completion: null }, makeReceipt({
      type: "reopened", target: action.title, undoes_receipt_id: previous.receipt_id, summary: "You reopened this focus.",
    }));
    return action;
  }

  return { root, readState, writeState, receipt, receipts, history, setAction, completeAction, undoCompletion };
}

function progressHistory(store) {
  const { rows, warning } = store.history();
  const reopened = new Set(rows.filter(row => row.type === "reopened").map(row => row.undoes_receipt_id).filter(Boolean));
  return {
    warning,
    rows: rows.filter(row =>
      (row.type === "completed" && !reopened.has(row.receipt_id)) ||
      row.type === "documented" || row.type === "context_added" || row.type === "reopened"),
  };
}

export function progressAnswer(store, day, now = new Date()) {
  const start = new Date(now);
  if (day === "yesterday") start.setDate(start.getDate() - 1);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1); // A local day can be 23 or 25 hours.
  const { rows, warning } = progressHistory(store);
  const entries = rows.filter(row => {
    const time = Date.parse(row.recorded_at);
    return time >= start && time < end && time <= now;
  });
  const label = start.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const answer = [`${day === "yesterday" ? "Yesterday" : "Today"} · ${label}`];
  if (warning) answer.push(warning);
  const completed = entries.filter(row => row.type === "completed");
  if (completed.length) {
    answer.push(`You marked ${completed.length} ${completed.length === 1 ? "item" : "items"} done in Lite.`);
    for (const row of completed.slice(0, 8)) answer.push(`• ${row.target}`);
    if (completed.length > 8) answer.push(`Plus ${completed.length - 8} earlier. See receipts.jsonl for the full record.`);
    answer.push("Lite can’t verify sends or other external results.");
  } else if (!warning) {
    answer.push("No items marked done in this workspace for that day.");
  }
  for (const row of entries.filter(row => row.type !== "completed").slice(0, 3)) {
    const prefix = row.type === "context_added" ? "File preview" : row.type === "reopened" ? "Reopened" : "Note";
    answer.push(`${prefix} · ${row.target}`);
  }
  const action = store.readState().action;
  if (action) answer.push(`Still in focus now · ${action.title}`);
  else if (!entries.length && !warning) answer.push("Type “Focus on …” to start, then “Done” when you finish.");
  return answer.join("\n");
}

export function buildOverview(store) {
  const state = store.readState();
  const { rows, warning } = progressHistory(store);
  const progress = rows.slice(0, 5)
    .map((row) => ({
      id: row.receipt_id,
      type: row.type,
      title: row.target,
      summary: row.summary,
      date: row.recorded_at,
      evidence: "mission-lite-data/receipts.jsonl",
    }));
  return {
    ok: true,
    workspace: state.workspace_name,
    generated_at: nowIso(),
    action: state.action,
    undo_completion_id: state.last_completion?.receipt_id ?? null,
    history_warning: warning,
    overview: warning && !progress.length
      ? "The local activity log is incomplete. Check your workspace files."
      : state.action
      ? "Your focus stays here when you close Lite. Reopen the same workspace to pick it up again."
      : progress.length
        ? "Your recent activity is saved locally. Choose a new focus when you’re ready."
        : "Save one commitment and mark it done to start your history.",
    progress,
    authority_note: "Mission Lite prepares and organizes locally. It cannot perform external actions.",
  };
}
