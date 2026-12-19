# Mission Lite

Mission Lite is the free, open-source Focus edition of Mission. It keeps one useful move visible, stores progress receipts locally, and gives you a calm place to think without gaining authority over your accounts.

## Run the public beta

Use Node.js 20 or later. Open a terminal in a new private folder. To upgrade from beta.2, stop the previous server with Ctrl+C and back up the folder first. Run the command from the same workspace folder to keep your current focus and local activity.

```sh
npx @gomission/mission-lite@0.1.0-beta.3
```

The first launch may ask npm to install the package. Keep the terminal open. If your browser does not open, use the local address printed in the terminal. No account, paid service or AI key is required. Diagnostics are off by default.

In the browser, select **Choose a focus** and try “Focus on revising the proposal”. Edit it with **Change focus**. Choose **Mark done**, then **Today’s progress** or **Yesterday**. You can also type “What did I finish today?” or “What’s next?”. **Undo done** restores the last completed item until you choose another focus. The correction remains in the receipt log.

Progress follows the computer’s local calendar. Completions are your reports. Lite cannot confirm a send, schedule a reminder or take external actions. It uses local commands and needs no AI provider, account or payment. File previews accept one to five UTF-8 text files up to 1 MiB combined. Previews show up to 280 characters each. The activity log stores file names only. Submit commands separately.

### Reopen, export or remove your workspace

The server listens on `127.0.0.1`. The terminal prints the workspace folder and browser link. Closing the browser leaves the server running. Stop it with Control-C in that terminal. Use the same command and folder to resume. Run only one server per workspace.

While Lite is stopped, copy the **mission-lite-data** folder to export a backup. The folder contains your local focus in `state.json` and your history in `receipts.jsonl`. The chat transcript disappears on reload. Keep the folder private, outside cloud sync or source control. The progress view reads the latest 2 MiB of history and warns if records are missing or unreadable. To erase the local workspace, move only that data folder to the Trash and remove any copies you made.

The source is licensed under Apache 2.0. Mission names and logos are trademarks. The license covers code and confers no endorsement.

## Releases and updates

GitHub Releases are the canonical source for artifacts and checksums. The app's **Check updates** control reads the HTTPS release feed at `https://gomission.app/releases/latest.json`. It never installs software automatically. The beta feed is not yet cryptographically signed. See [releases/README.md](releases/README.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues should be reported using [SECURITY.md](SECURITY.md), not a public issue.

## Optional diagnostics

Mission Lite beta.3 leaves diagnostics off by default. While disabled, it creates no feedback ID or queue, and sends no usage events. The manual update check contacts the release feed only when you request it.

Set `MISSION_LITE_FEEDBACK_ENABLED=1` before launch to opt in. Restart with it unset or set to `0` to opt out. With diagnostics on, Lite sends usage events to `https://gomission.app/api/v1/mission-lite/feedback` unless you specify a different endpoint. They include random session and persistent workspace IDs, app version, platform, timestamps, operation names, counts and outcomes. They exclude message text, workspace paths, attachment names and file contents. No client-side identifier guarantees anonymity. Your network address is visible to the endpoint.

Opted-in events are queued locally in `mission-lite-data/feedback-events.jsonl`. Failed sends can retry on later opted-in use. The identifier is in `feedback-manifest.json`. To discard pending events and the identifier, stop Lite and remove only those two files. An older installation may have stored its diagnostics files inside a nested `mission-lite-data` folder.

For testing, configure `MISSION_LITE_FEEDBACK_ENDPOINT`, `MISSION_LITE_FEEDBACK_BATCH` (25), or `MISSION_LITE_FEEDBACK_FLUSH_MS` (700). Version, build, channel and custom `MISSION_LITE_FEEDBACK_HEADER_*` environment values are forwarded as headers when diagnostics are on. Never put secrets there.

Mission Lite is beta software. Back up important workspace data.
