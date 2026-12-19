import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startMissionLite } from "../src/server.mjs";
import { buildOverview, createStore, progressAnswer } from "../src/store.mjs";

function temporaryWorkspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mission-lite-beta-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function localApp(t) {
  const app = await startMissionLite({ workspace: temporaryWorkspace(t), port: 0 });
  t.after(() => new Promise(resolve => app.server.close(resolve)));
  const html = await (await fetch(app.origin + "/focus")).text();
  const token = html.match(/window\.MISSION_API_TOKEN="([^"]+)"/)[1];
  async function post(payload, status = 200) {
    const response = await fetch(app.origin + (payload.files ? "/api/attachment-intake" : "/api/command-capture"), {
      method: "POST",
      headers: { "content-type": "application/json", "x-mission-lite-token": token },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    assert.equal(response.status, status, result.error);
    return result;
  }
  const ask = async text => (await post({ text })).reply[0];
  return { ask, post, store: app.store, html };
}

test("reads the recorded completion and keeps conversation and reminders read-only", async t => {
  const { ask, store, html } = await localApp(t);
  assert.match(html, /LITE_FEEDBACK=false/);
  assert.match(await ask("How was today’s progress?"), /No items marked done/);
  await ask("Focus on sending the revised proposal");
  await ask("Done");
  await ask("Done");
  await ask("Focus on sending the deck");
  const prior = store.readState();
  const before = store.receipts();
  for (const text of ["How was today’s progress?", "What did I finish today?", "today's progress", "How did I progress today?"]) {
    const reply = await ask(text);
    assert.match(reply, /marked 1 item done.*sending the revised proposal/s);
    assert.match(reply, /can’t verify sends/);
    assert.match(reply, /Still in focus now · sending the deck/);
  }
  assert.doesNotMatch(await ask("What did I accomplish yesterday?"), /proposal/);
  assert.match(await ask("Remind me next Tuesday"), /No alert was set/);
  assert.match(await ask("Create a reminder for tomorrow"), /No alert was set/);
  assert.match(await ask("What should I do today?"), /current focus/);
  await ask("I’m waiting for the budget");
  assert.deepEqual(store.readState(), prior);
  assert.deepEqual(store.receipts(), before);
  assert.deepEqual(fs.readdirSync(store.root).sort(), ["receipts.jsonl", "state.json"]);
});

test("CLI defaults to no diagnostics files even with a configured collector", async t => {
  const dir = temporaryWorkspace(t);
  const env = { ...process.env, MISSION_LITE_FEEDBACK_ENDPOINT: "http://127.0.0.1:1" };
  delete env.MISSION_LITE_FEEDBACK_ENABLED;
  const cli = fileURLToPath(new URL("../bin/mission-lite.mjs", import.meta.url));
  const child = spawn(process.execPath, [cli, "--workspace", dir, "--port", "0", "--no-open"], { env });
  const exited = once(child, "exit");
  try {
    let output = "";
    for await (const chunk of child.stdout) {
      output += chunk;
      if (output.includes("Optional diagnostics")) break;
    }
    assert.match(output, /Optional diagnostics: off/);
    assert.deepEqual(fs.readdirSync(path.join(dir, "mission-lite-data")), []);
  } finally {
    child.kill();
    await exited;
  }
});

test("undo after a restart retracts one completion without deleting its receipt", t => {
  const dir = temporaryWorkspace(t);
  const store = createStore(dir);
  store.setAction("Review Friday plan");
  store.completeAction();
  const reopened = createStore(dir);
  const id = buildOverview(reopened).undo_completion_id;
  assert.ok(id);
  assert.equal(reopened.undoCompletion(id).title, "Review Friday plan");
  assert.equal(reopened.undoCompletion(id), null);
  assert.match(progressAnswer(reopened, "today"), /No items marked done.*Reopened/s);
  assert.deepEqual(reopened.receipts().map(r => r.type), ["reopened", "completed", "prepared"]);
  assert.deepEqual(buildOverview(reopened).progress.map(r => r.type), ["reopened"]);
  reopened.completeAction();
  assert.match(progressAnswer(reopened, "today"), /marked 1 item done/);
});

test("stale UI can neither complete a different task nor undo a different completion", async t => {
  const { ask, post, store } = await localApp(t);
  await ask("Focus on original");
  const previous = store.readState().action;
  await ask("Focus on revision");
  await post({ text: "Focus on stale edit", focus_id: previous.id, undo_completion_id: null }, 400);
  await post({ text: "Done", focus_id: previous.id }, 400);
  assert.equal(store.readState().action.title, "revision");
  await ask("Done");
  await post({ text: "Undo done", undo_completion_id: "old" }, 400);
  assert.equal(store.readState().action, null);
  assert.match(await ask("Undo done"), /Reopened/);
});

test("local midnight divides receipts correctly across the DST change and past the overview window", t => {
  const store = createStore(temporaryWorkspace(t));
  const now = new Date(2026, 2, 9, 0, 4);
  const row = (target, time, type = "completed") => JSON.stringify({ type, target, recorded_at: time.toISOString() });
  const lines = [
    row("Earlier", new Date(2026, 2, 7, 23, 59)),
    row("Start", new Date(2026, 2, 8, 0)),
    row("End", new Date(2026, 2, 8, 23, 59)),
    row("Present", new Date(2026, 2, 9, 0)),
    row("Future", new Date(2026, 2, 9, 5)),
    ...Array.from({ length: 120 }, () => row("Plan", now, "prepared")),
  ];
  fs.writeFileSync(path.join(store.root, "receipts.jsonl"), lines.join("\n")+"\n");
  const yesterday = progressAnswer(store, "yesterday", now);
  assert.match(yesterday, /2 items done.*End.*Start/s);
  assert.doesNotMatch(yesterday, /Earlier|Present|Future|Plan/);
  const today = progressAnswer(store, "today", now);
  assert.match(today, /1 item done.*Present/s);
  assert.doesNotMatch(today, /Earlier|Start|End|Future|Plan/);
});

test("unavailable, damaged and oversized history never looks like an empty day", t => {
  const store = createStore(temporaryWorkspace(t));
  const file = path.join(store.root, "receipts.jsonl");
  fs.mkdirSync(file);
  assert.match(progressAnswer(store, "today"), /can’t read/);
  assert.doesNotMatch(progressAnswer(store, "today"), /No items/);
  fs.rmdirSync(file);
  for (const corrupt of ["malformed", "x".repeat(2100000)]) {
    fs.writeFileSync(file, corrupt + "\n");
    store.receipt({ type: "completed", target: "Valid entry" });
    assert.match(progressAnswer(store, "today"), /incomplete.*Valid entry/s);
    assert.match(buildOverview(store).history_warning, /incomplete/);
  }
  const stateFile = path.join(store.root, "state.json");
  fs.writeFileSync(stateFile, "damaged");
  assert.throws(() => store.setAction("Replace"), /can’t read/);
  assert.equal(fs.readFileSync(stateFile, "utf8"), "damaged");
});

test("validates actual bytes and file counts before recording a text preview", async t => {
  const { post, store, ask } = await localApp(t);
  const file = text => ({ name: "notes.txt", size: 1, data: "data:text/plain;base64," + Buffer.from(text).toString("base64") });
  const note = file("unpublished content");
  await post({ files: Array(6).fill(note) }, 400);
  await post({ files: [note, file([0, 1])] }, 400);
  await post({ files: [file("%PDF-1.4")] }, 400);
  await post({ files: [note, file("a".repeat(1024 * 1024))] }, 413);
  assert.deepEqual(store.receipts(), []);
  const result = await post({ files: Array(5).fill(note) });
  assert.equal(result.processed, 5);
  assert.match(result.results[0].analysis.summary, /unpublished content/);
  assert.doesNotMatch(JSON.stringify(store.receipts()), /unpublished content/);
  assert.match(await ask("Today's progress?"), /No items marked done.*File preview.*notes.txt/s);
});
