const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { canGrantPermissionCheck, canGrantPermissionRequest } = require("./permissions.cjs");

describe("desktop permission policy", () => {
  it("allows Chromium's midiSysex permission mapping for Web MIDI access", () => {
    assert.equal(canGrantPermissionRequest("midiSysex"), true);
    assert.equal(canGrantPermissionCheck("midiSysex"), true);
  });

  it("allows audio input but does not allow video or unrelated permissions", () => {
    const audio = { mediaTypes: ["audio"] };
    const audioAndVideo = { mediaTypes: ["audio", "video"] };
    assert.equal(canGrantPermissionRequest("media", audio), true);
    assert.equal(canGrantPermissionRequest("media", audioAndVideo), false);
    assert.equal(canGrantPermissionCheck("media", { mediaType: "audio" }), true);
    assert.equal(canGrantPermissionCheck("media", { mediaType: "video" }), false);
    assert.equal(canGrantPermissionRequest("notifications"), false);
    assert.equal(canGrantPermissionCheck("notifications"), false);
  });
});
