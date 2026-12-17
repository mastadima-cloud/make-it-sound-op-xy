import type { TrackSettingsMap } from "./types";

export type MidiAccessResult =
  | { ok: true; access: MIDIAccess }
  | { ok: false; reason: string };

function isReservedTrackCC(cc: number): boolean {
  return cc === 7 || cc === 9 || cc === 10 || (cc >= 80 && cc <= 86) || cc === 90 || cc >= 120;
}

export async function requestMidiAccess(): Promise<MidiAccessResult> {
  if (!window.isSecureContext) {
    return { ok: false, reason: "Web MIDI needs a secure page. Use HTTPS or localhost in Chrome." };
  }
  if (!("requestMIDIAccess" in navigator)) {
    return {
      ok: false,
      reason: "Web MIDI is unavailable here. Use the desktop app or desktop Google Chrome and allow MIDI access.",
    };
  }

  try {
    const access = await navigator.requestMIDIAccess({ sysex: false });
    return { ok: true, access };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "MIDI permission was not granted.";
    return { ok: false, reason: `Could not access MIDI: ${detail}` };
  }
}

export class MidiController {
  constructor(private readonly onError: (message: string) => void) {}

  sendControls(output: MIDIOutput, settings: TrackSettingsMap, eqValue: number | null): boolean {
    for (const trackSettings of Object.values(settings)) {
      const reservedControl = trackSettings.controls.find(
        (control) => control.cc !== null && isReservedTrackCC(control.cc),
      );
      if (reservedControl?.cc !== null && reservedControl?.cc !== undefined) {
        this.onError(`CC ${reservedControl.cc} is reserved and cannot be sent as a per-track control.`);
        return false;
      }
    }

    try {
      const timestamp = performance.now() + 1;
      for (const trackSettings of Object.values(settings)) {
        const channel = trackSettings.channel - 1;
        output.send([0xb0 | channel, 7, trackSettings.volume], timestamp);
        output.send([0xb0 | channel, 10, trackSettings.pan], timestamp);
        for (const control of trackSettings.controls) {
          if (control.cc !== null) output.send([0xb0 | channel, control.cc, control.value], timestamp);
        }
      }
      if (eqValue !== null) {
        for (let channel = 0; channel < 4; channel += 1) {
          output.send([0xb0 | channel, 90, eqValue], timestamp);
        }
      }
      return true;
    } catch (error) {
      this.onError(error instanceof Error ? error.message : "MIDI transmission failed.");
      return false;
    }
  }
}
