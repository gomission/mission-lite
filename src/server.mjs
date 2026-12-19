import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildOverview, createStore, progressAnswer } from "./store.mjs";
import { createFeedbackCollector } from "./feedback.mjs";
import { compareVersions, validateReleaseFeed } from "./version.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const focusTemplate = fs.readFileSync(path.join(root, "src/assets/focus.html"), "utf8");
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const FILE_LIMITS = { count: 5, bytes: 1024 * 1024 };
const UPDATE_FEED = "https://gomission.app/releases/latest.json";

function send(res, status, contentType, body, headers = {}) {
  res.writeHead(status, {
    "content-type": contentType,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    ...headers,
  });
  res.end(body);
}

function json(res, status, value) {
  send(res, status, "application/json; charset=utf-8", `${JSON.stringify(value, null, 2)}\n`);
}

async function bodyJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("Request is too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function localRequest(req) {
  const host = String(req.headers.host || "").split(":", 1)[0].toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
}

function clip(value, max = 280) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function previewFiles(files) {
  if (!Array.isArray(files) || !files.length || files.length > FILE_LIMITS.count) {
    throw new Error("Choose 1 to 5 text files. No files were added.");
  }
  let total = 0;
  return files.map(file => {
    const name = clip(file?.name, 120);
    const data = String(file?.data || "");
    const comma = data.indexOf(",");
    const encoded = data.slice(comma + 1);
    const bytes = Buffer.from(encoded, "base64");
    if (!name || comma < 0 || !/^data:[^,]*;base64$/i.test(data.slice(0, comma)) || !bytes.length ||
        bytes.toString("base64") !== encoded || bytes.includes(0)) {
      throw new Error("Choose nonempty UTF-8 text files. No files were added.");
    }
    total += bytes.length;
    if (total > FILE_LIMITS.bytes) throw new Error("Files are too large. Choose up to 1 MiB total.");
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new Error("Lite previews UTF-8 text files only. No files were added.");
    }
    if (!text.trim() || /^%PDF-/.test(text)) throw new Error("Choose nonempty UTF-8 text files. No files were added.");
    return { original_name: name, extracted_text_available: true, analysis: { summary: clip(text, 280), provider: "local-preview" } };
  });
}

function progressDay(text) {
  const query = text.replace(/’/g, "'").toLowerCase();
  if (!/\b(today|yesterday)\b/.test(query)) return null;
  if (!/^(?:(?:please )?(?:show|tell|summari[sz]e|recap|give|list|report)|how|what|did|have|was|which|today|yesterday|progress|my progress|accomplishments|done today|done yesterday)\b/.test(query)) return null;
  if (!/\b(progress|finish(?:ed)?|complete(?:d)?|completion[s]?|done|accomplish(?:ed|ments?)?|changed|achieve(?:d)?|did (?:i|we) do|recap|summary)\b/.test(query)) return null;
  return /\byesterday\b/.test(query) ? "yesterday" : "today";
}

async function remoteVersion(currentVersion) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const response = await fetch(UPDATE_FEED, { redirect: "error", signal: controller.signal, headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`Release feed returned ${response.status}`);
    const feed = validateReleaseFeed(await response.json());
    return {
      ok: true,
      current_version: currentVersion,
      latest_version: feed.version,
      update_available: compareVersions(feed.version, currentVersion) > 0,
      release_url: feed.release_url,
      channel: feed.channel || "beta",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function startMissionLite({ workspace, port = 8798, feedback = {} } = {}) {
  const store = createStore(workspace || process.cwd());
  const token = crypto.randomBytes(24).toString("base64url");
  const feedbackCollector = createFeedbackCollector({
    workspaceRoot: path.dirname(store.root),
    appVersion: pkg.version,
    enabled: feedback.enabled,
    endpoint: feedback.endpoint,
    flushBatch: Number(feedback.flushBatch || 25),
    flushIntervalMs: Number(feedback.flushIntervalMs || 700),
  });

  feedbackCollector.record("app_boot");

  const handler = async (req, res) => {
    try {
      if (!localRequest(req)) return json(res, 403, { ok: false, error: "Local requests only" });
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/focus")) {
        const bootstrap = `<script>window.MISSION_API_TOKEN=${JSON.stringify(token)};window.MISSION_WORKSPACE_STORAGE_ID=${JSON.stringify(crypto.createHash("sha256").update(store.root).digest("hex").slice(0, 16))};</script>`;
        const settings = `<script>window.LITE_FILE_LIMITS=${JSON.stringify(FILE_LIMITS)};window.LITE_FEEDBACK=${feedbackCollector.enabled};</script>`;
        return send(res, 200, "text/html; charset=utf-8", focusTemplate.replace("</head>", `${bootstrap}${settings}\n</head>`));
      }
      if (req.method === "GET" && url.pathname === "/api/focus-overview") return json(res, 200, buildOverview(store));
      if (req.method === "GET" && url.pathname === "/api/version") {
        if (url.searchParams.get("check") !== "1") return json(res, 200, { ok: true, current_version: pkg.version, update_feed: UPDATE_FEED });
        try {
          const start = Date.now();
          const update = await remoteVersion(pkg.version);
          feedbackCollector.record("version_check", {
            ok: true,
            elapsed_ms: Date.now() - start,
            current_version: update.current_version,
            latest_version: update.latest_version,
            update_available: update.update_available,
          });
          return json(res, 200, update);
        } catch (error) {
          feedbackCollector.record("version_check", {
            ok: false,
            elapsed_ms: null,
            reason: "update_unavailable",
          });
          return json(res, 503, { ok: false, current_version: pkg.version, error: error.message || "Update check failed" });
        }
      }
      if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { ok: true, app: "Mission Lite", version: pkg.version });
      if (req.method === "POST") {
        if (req.headers["x-mission-lite-token"] !== token) return json(res, 403, { ok: false, error: "Invalid local request token" });
        const input = await bodyJson(req);
        if (url.pathname === "/api/command-capture") {
          const text = clip(String(input.text || "").replace(/\0/g, ""), 1000);
          if (!text) {
            feedbackCollector.record("command_capture", {
              ok: false,
              reason: "missing_text",
              source: "focus-chat",
            });
            return json(res, 400, { ok: false, error: "Write what you want Mission Lite to hold in focus." });
          }
          if (/^(done|complete|completed|finished)[.!]?$/i.test(text)) {
            const finished = store.completeAction(input.focus_id);
            feedbackCollector.record("command_capture", {
              ok: true,
              action: "complete",
              had_active_focus: Boolean(finished),
              source: "focus-chat",
              text_length: text.length,
            });
            return json(res, 200, {
              ok: true,
              reply: [
                finished
                  ? `Recorded “${finished.title}” as complete locally. Lite did nothing outside this workspace. Type “Undo done” to reopen it.`
                  : "There is no active focus to complete yet.",
              ],
            });
          }
          if (/^undo (?:done|completion)[.!]?$/i.test(text)) {
            const restored = store.undoCompletion(input.undo_completion_id);
            return json(res, 200, { ok: true, reply: [restored
              ? `Reopened “${restored.title}”. It no longer counts as completed.`
              : "There’s no recent completion to undo. Your current focus is unchanged."] });
          }
          const explicitFocus = text.match(/^(?:(?:set|change|switch) (?:my |the |our )?focus (?:to|on)|focus on)\s+(.+)$/i);
          if (!explicitFocus && /\b(?:remind me|reminder[s]?|notify me|alert me|set an? alarm)\b/i.test(text)) {
            const current = store.readState().action;
            return json(res, 200, { ok: true, reply: [
              `Lite can’t schedule reminders. No alert was set. Use your calendar for a timed reminder.${current ? ` Your focus is still “${current.title}”.` : ""}`,
            ] });
          }
          const day = progressDay(text);
          if (day) {
            return json(res, 200, { ok: true, reply: [progressAnswer(store, day)] });
          }
          if (!explicitFocus && /^(?:what (?:matters|should i|is my focus)|what['’]s (?:my focus|next)|what is next|what(?:['’]s| is) still waiting)\b/i.test(text)) {
            const current = store.readState().action;
            feedbackCollector.record("command_capture", {
              ok: true,
              action: "query",
              source: "focus-chat",
              has_focus: Boolean(current),
              text_length: text.length,
            });
            return json(res, 200, {
              ok: true,
              reply: [
                current
                  ? `Your current focus is “${current.title}”. ${current.next}`
                  : "Nothing is in focus yet. Tell me the one outcome you want to move to, and I’ll hold it locally.",
              ],
            });
          }
          const isQuestion = /\?|^(?:how|why|what|when|where|who|can|could|would|should|do|does|is|are)\b/i.test(text);
          const isTask = /^(?:please\s+)?(?:write|build|design|create|ship|review|finish|prepare|fix|draft|plan|research|test|complete)\b/i.test(text);
          if (!explicitFocus && (isQuestion || !isTask)) {
            const current = store.readState().action;
            const greeting = /^(?:gm|hi|hello|hey|good morning|good afternoon|good evening)[.!]?$/i.test(text);
            feedbackCollector.record("command_capture", {
              ok: true, action: "conversation", source: "focus-chat",
              has_focus: Boolean(current), text_length: text.length,
            });
            return json(res, 200, {
              ok: true,
              reply: [greeting
                ? "Hi. What would you like to make progress on?"
                : `${current ? `Your focus is still “${current.title}”. ` : ""}I can keep one outcome in focus and record your progress. Say “Focus on …” to choose it, or “Done” when you finish.`,
              ],
            });
          }
          const action = store.setAction(explicitFocus ? explicitFocus[1] : text, input.focus_id, input.undo_completion_id);
          feedbackCollector.record("command_capture", {
            ok: true,
            action: "set_focus",
            source: "focus-chat",
            text_length: text.length,
          });
          return json(res, 200, {
            ok: true,
            reply: [
              `I saved “${action.title}” as your local focus. Type “Done” when you finish.`,
            ],
          });
        }
        if (url.pathname === "/api/attachment-intake") {
          const results = previewFiles(input.files);
          store.receipt({
            type: "context_added",
            target: results.map((row) => row.original_name).join(", "),
            summary: "Previewed locally. Only file names were saved. Nothing was sent or completed.",
          });
          feedbackCollector.record("attachment_intake", {
            ok: true,
            files: {
              total: results.length,
              extracted_text: results.filter((entry) => entry.extracted_text_available).length,
            },
            source: "focus-chat",
          });
          return json(res, 200, { ok: true, processed: results.length, failed: 0, results });
        }
      }
      return json(res, 404, { ok: false, error: "Not found" });
    } catch (error) {
      return json(res, /too large/i.test(error.message || "") ? 413 : 400, { ok: false, error: error.message || "Request failed" });
    }
  };

  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  return { server, version: pkg.version, origin: `http://127.0.0.1:${address.port}`, store };
}
