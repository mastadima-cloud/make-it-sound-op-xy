import { describe, expect, it, vi } from "vitest";
import { MidiController } from "./midi";
import { DEFAULT_TRACK_SETTINGS, type TrackSettingsMap } from "./types";

describe("MidiController", () => {
  it("sends volume and pan on each configured channel without sending notes", () => {
    const send = vi.fn();
    const output = { send } as unknown as MIDIOutput;
    const controller = new MidiController(vi.fn());

    expect(controller.sendControls(output, DEFAULT_TRACK_SETTINGS, null)).toBe(true);

    expect(send).toHaveBeenCalledTimes(24);
    expect(send.mock.calls.every(([message]) => (message[0] & 0xf0) === 0xb0)).toBe(true);
    expect(send).toHaveBeenCalledWith([0xb0, 7, DEFAULT_TRACK_SETTINGS[1].volume], expect.any(Number));
    expect(send).toHaveBeenCalledWith([0xb0, 10, DEFAULT_TRACK_SETTINGS[1].pan], expect.any(Number));
    expect(send).toHaveBeenCalledWith([0xb0, 46, 64], expect.any(Number));
  });

  it("rejects reserved controller numbers in per-track effect slots", () => {
    for (const cc of [7, 9, 10, 86, 90, 120]) {
      const send = vi.fn();
      const onError = vi.fn();
      const output = { send } as unknown as MIDIOutput;
      const settings: TrackSettingsMap = {
        ...DEFAULT_TRACK_SETTINGS,
        1: {
          ...DEFAULT_TRACK_SETTINGS[1],
          controls: [{ cc, value: 100 }, ...DEFAULT_TRACK_SETTINGS[1].controls.slice(1)],
        },
      };
      const controller = new MidiController(onError);

      expect(controller.sendControls(output, settings, null)).toBe(false);
      expect(send).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledWith(expect.stringContaining(`CC ${cc}`));
    }
  });

  it("sends EQ on the four documented MIDI channels when enabled", () => {
    const send = vi.fn();
    const output = { send } as unknown as MIDIOutput;
    const controller = new MidiController(vi.fn());

    expect(controller.sendControls(output, DEFAULT_TRACK_SETTINGS, 91)).toBe(true);
    for (let channel = 0; channel < 4; channel += 1) {
      expect(send).toHaveBeenCalledWith([0xb0 | channel, 90, 91], expect.any(Number));
    }
    expect(send).toHaveBeenCalledTimes(28);
  });
});
