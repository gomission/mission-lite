import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildOverview, createStore, progressAnswer } from "../src/store.mjs";

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mission-lite-durability-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Scope the failure to one synchronous operation on this test's file.
function failOnce(t, method, target, operation) {
  const original = fs[method];
  let injected = false;
  const mock = t.mock.method(fs, method, (...args) => {
    const file = method === "renameSync" ? args[1] : args[0];
    if (!injected && file === target) {
      injected = true;
      throw Object.assign(new Error("Simulated write failure"), { code: "EIO" });
    }
    return original(...args);
  });
  try {
    assert.throws(operation);
    assert.ok(injected, "expected to exercise the intended write");
  } finally {
    mock.mock.restore();
  }
}

test("failed state replacement keeps the previous focus and retry counts once", t => {
  const dir = workspace(t);
  const store = createStore(dir);
  const focus = store.setAction("Review estimate");
  failOnce(t, "renameSync", path.join(store.root, "state.json"), () => store.completeAction(focus.id));

  const restarted = createStore(dir);
  assert.equal(restarted.readState().action?.id, focus.id);
  assert.equal(buildOverview(restarted).progress.length, 0);
  restarted.completeAction(focus.id);
  const overview = buildOverview(createStore(dir));
  assert.equal(overview.action, null);
  assert.deepEqual(overview.progress.map(row => row.title), [focus.title]);
});

test("failed receipt append cannot replace the saved focus", t => {
  const dir = workspace(t);
  const store = createStore(dir);
  const focus = store.setAction("Confirm headcount");
  const before = store.receipts();
  failOnce(t, "appendFileSync", path.join(store.root, "receipts.jsonl"),
    () => store.setAction("Send estimate", focus.id, null));

  const restarted = createStore(dir);
  assert.equal(restarted.readState().action?.id, focus.id);
  assert.deepEqual(restarted.receipts(), before);
  assert.equal(restarted.setAction("Send estimate", focus.id, null).title, "Send estimate");
});

test("restart after a completion append never leaves a duplicate or contradictory result", t => {
  const dir = workspace(t);
  const focus = createStore(dir).setAction("Draft Friday update");
  // Exit without running a catch or finally block. Only the child patches its filesystem.
  const worker = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import fs from "node:fs";
    import path from "node:path";
    const { createStore } = await import(process.argv[1]);
    const store = createStore(process.argv[2]);
    const append = fs.appendFileSync;
    fs.appendFileSync = (file, ...args) => {
      const result = append(file, ...args);
      if (file === path.join(store.root, "receipts.jsonl")) process.exit(74);
      return result;
    };
    store.completeAction(process.argv[3]);
  `, new URL("../src/store.mjs", import.meta.url).href, dir, focus.id],
  { encoding: "utf8", timeout: 10000 });
  assert.equal(worker.status, 74, worker.stderr || "worker missed the interruption point");

  const restarted = createStore(dir);
  const after = buildOverview(restarted);
  if (after.action) {
    assert.equal(after.action.id, focus.id);
    assert.equal(after.progress.length, 0);
    restarted.completeAction(focus.id);
  }
  const recovered = createStore(dir);
  const final = buildOverview(recovered);
  assert.equal(final.action, null);
  assert.deepEqual(final.progress.map(row => row.title), [focus.title]);
  assert.equal(final.undo_completion_id, final.progress[0].id);
  assert.equal(recovered.receipts().filter(row => row.type === "completed").length, 1);
});

for (const condition of ["missing", "empty"]) {
  test(`history warning when the log is ${condition} after completion`, t => {
    const dir = workspace(t);
    const store = createStore(dir);
    store.completeAction(store.setAction("Review quote").id);
    const log = path.join(store.root, "receipts.jsonl");
    if (condition === "missing") fs.renameSync(log, log + ".saved");
    else fs.truncateSync(log, 0);
    const restarted = createStore(dir);
    const { history_warning } = buildOverview(restarted);
    assert.ok(history_warning);
    const answer = progressAnswer(restarted, "today");
    assert.ok(answer.includes(history_warning));
    assert.doesNotMatch(answer, /No items marked done/);
  });
}

test("undo invalidates the old Done button even for the same title", t => {
  const store = createStore(workspace(t));
  const focus = store.setAction("Confirm scope");
  store.completeAction(focus.id);
  const reopened = store.undoCompletion(buildOverview(store).undo_completion_id);
  assert.notEqual(reopened.id, focus.id);
  assert.throws(() => store.completeAction(focus.id));
  assert.equal(store.readState().action?.id, reopened.id);
  assert.deepEqual(buildOverview(store).progress.map(row => row.type), ["reopened"]);
});

test("stale edits cannot overwrite another focus or remove a later undo opportunity", t => {
  const store = createStore(workspace(t));
  const first = store.setAction("Draft update", null, null);
  const next = store.setAction("Check figures", first.id, null);
  assert.throws(() => store.setAction("Old tab", first.id, null));
  assert.equal(store.readState().action.id, next.id);
  store.completeAction(next.id);
  const previousUndo = buildOverview(store).undo_completion_id;
  const third = store.setAction("Review wording", null, previousUndo);
  store.completeAction(third.id);
  const latestUndo = buildOverview(store).undo_completion_id;
  assert.ok(latestUndo);
  assert.notEqual(latestUndo, previousUndo);
  assert.throws(() => store.setAction("Old tab", null, previousUndo));
  assert.throws(() => store.setAction("Empty tab", null, null));
  assert.equal(buildOverview(store).undo_completion_id, latestUndo);
  assert.equal(store.undoCompletion(latestUndo).title, third.title);
});
