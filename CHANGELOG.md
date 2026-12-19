# Changelog

## 0.1.0-beta.3 — 2026-12-19

- Ask for today's or yesterday’s completions, with local dates and warnings if history is incomplete.
- See focus and progress change immediately. Mark the current focus done or undo a mistaken completion.
- Get a clear response when reminders are unavailable. File previews accept up to five UTF-8 files, 1 MiB combined.
- Leave diagnostics off unless explicitly enabled. See the diagnostics setting in the app.
- Recover a save interrupted between recording the action and updating the current focus. Warn when expected history is missing.
- Reject stale edits and completions from other tabs. Restrict manual update links to the corresponding Mission Lite release on GitHub.

## 0.1.0-beta.2 — 2026-09-22

- Keep the current focus when chat contains a greeting, question, or conversational message.
- Accept explicit “Focus on …” requests and distinguish “Done” from a new task beginning with “Complete”.
- Handle curly apostrophes in “what’s next” and record completion only once.

## 0.1.0-beta.1 — 2026-08-04

- First public Mission Lite beta.
- Added the local Focus surface, one-current-focus workflow, and receipt-backed progress.
- Added deterministic local text and attachment intake.
- Added a manual HTTPS release check with no automatic installation.
