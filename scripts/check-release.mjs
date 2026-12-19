import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateReleaseFeed } from "../src/version.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const feed = validateReleaseFeed(JSON.parse(fs.readFileSync(path.join(root, "releases/latest.json"), "utf8")));

if (pkg.version !== feed.version) {
  console.error(`Release drift: package ${pkg.version}, feed ${feed.version}`);
  process.exit(1);
}
const notes = "https://github.com/gomission/mission-lite/blob/v" + pkg.version + "/CHANGELOG.md";
const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
const read = name => fs.readFileSync(path.join(root, name), "utf8");
if (feed.notes_url !== notes || !Number.isFinite(Date.parse(feed.published_at)) ||
    lock.version !== pkg.version || lock.packages[""].version !== pkg.version ||
    !read("CHANGELOG.md").includes("## " + pkg.version + " — " + feed.published_at.slice(0, 10)) ||
    !read("README.md").includes("npx " + pkg.name + "@" + pkg.version)) {
  throw new Error("Check the changelog, install command, lockfile, feed date and release notes.");
}
console.log(`Mission Lite release metadata is aligned at ${pkg.version}.`);
