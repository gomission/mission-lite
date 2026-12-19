import assert from "node:assert/strict";
import test from "node:test";
import { compareVersions, validateReleaseFeed } from "../src/version.mjs";

test("compares stable and prerelease versions", () => {
  assert.equal(compareVersions("0.1.0", "0.1.0-beta.1"), 1);
  assert.equal(compareVersions("0.1.0-beta.2", "0.1.0-beta.1"), 1);
  assert.equal(compareVersions("0.1.0-beta.1", "0.1.0-beta.1"), 0);
});

test("validates the public release contract", () => {
  const feed = {
    schema: "mission-lite-release/v1", version: "0.1.0-beta.2", channel: "beta",
    release_url: "https://github.com/gomission/mission-lite/releases/tag/v0.1.0-beta.2",
  };
  assert.equal(validateReleaseFeed(feed).version, feed.version);
  for (const change of [
    { schema: "other" }, { status: "unreleased" }, { channel: "stable" },
    { version: "invalid" }, { version: "0.1.0-beta.3" },
    { release_url: "https://example.com/release" }, { release_url: feed.release_url + "/more" },
  ]) assert.throws(() => validateReleaseFeed({ ...feed, ...change }));
});
