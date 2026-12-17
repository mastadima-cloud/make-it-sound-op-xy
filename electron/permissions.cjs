// Chromium currently routes standard Web MIDI permission checks through midiSysex.
const MIDI_PERMISSION_NAMES = new Set(["midi", "midiSysex"]);

function isAudioOnlyPermission(permission, details) {
  return permission === "media" &&
    details?.mediaTypes?.includes("audio") &&
    !details?.mediaTypes?.includes("video");
}

function isAudioPermissionCheck(permission, details) {
  return permission === "media" && details?.mediaType === "audio";
}

function canGrantPermissionRequest(permission, details) {
  return isAudioOnlyPermission(permission, details) || MIDI_PERMISSION_NAMES.has(permission);
}

function canGrantPermissionCheck(permission, details) {
  return isAudioPermissionCheck(permission, details) || MIDI_PERMISSION_NAMES.has(permission);
}

module.exports = { canGrantPermissionCheck, canGrantPermissionRequest };
