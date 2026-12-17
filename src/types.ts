export type TrackRole = "drum" | "instrument";

export interface TrackCCControl {
  cc: number | null;
  value: number;
}

export interface TrackSettings {
  channel: number;
  volume: number;
  pan: number;
  controls: TrackCCControl[];
}

export type TrackSettingsMap = Record<number, TrackSettings>;

export const TRACKS: ReadonlyArray<{ id: number; name: string; role: TrackRole }> = [
  { id: 1, name: "Kick / snare", role: "drum" },
  { id: 2, name: "Hats / perc", role: "drum" },
  { id: 3, name: "Bass", role: "instrument" },
  { id: 4, name: "Pluck", role: "instrument" },
  { id: 5, name: "Lead", role: "instrument" },
  { id: 6, name: "Soft pluck", role: "instrument" },
  { id: 7, name: "Strings", role: "instrument" },
  { id: 8, name: "Pad", role: "instrument" },
];

export const DEFAULT_TRACK_SETTINGS: TrackSettingsMap = {
  1: { channel: 1, volume: 112, pan: 64, controls: [{ cc: 46, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }] },
  2: { channel: 2, volume: 96, pan: 64, controls: [{ cc: 46, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }] },
  3: { channel: 3, volume: 112, pan: 64, controls: [{ cc: 46, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }] },
  4: { channel: 4, volume: 92, pan: 53, controls: [{ cc: 46, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }] },
  5: { channel: 5, volume: 88, pan: 76, controls: [{ cc: 46, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }] },
  6: { channel: 6, volume: 86, pan: 42, controls: [{ cc: 46, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }] },
  7: { channel: 7, volume: 80, pan: 88, controls: [{ cc: 46, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }] },
  8: { channel: 8, volume: 78, pan: 34, controls: [{ cc: 46, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }, { cc: null, value: 64 }] },
};
