import { describe, expect, it } from "vitest";
import {
  createSaturationCurve,
  createAudioDrivenCCValues,
  FREQUENCY_LAYER_RANGES,
  getFrequencyLayerLevels,
  isChannelCountConstraintError,
  measureAudioChannel,
  parseWasapiBridgeSnapshot,
  resolveAudioInputDevice,
  SPECTRUM_BAND_COUNT,
} from "./audio";

describe("createSaturationCurve", () => {
  it("creates a finite, normalized soft-clipping curve for enhancer presets", () => {
    for (const drive of [1.12, 1.35, 1.5]) {
      const curve = createSaturationCurve(drive);

      expect(curve).toHaveLength(2_048);
      expect(curve[0]).toBeCloseTo(-1);
      expect(curve[curve.length - 1]).toBeCloseTo(1);
      expect(Array.from(curve).every(Number.isFinite)).toBe(true);
      expect(Array.from(curve).every((value, index) => index === 0 || value >= curve[index - 1])).toBe(true);
    }
  });
});

describe("isChannelCountConstraintError", () => {
  it("only falls back from an exact channel request when channelCount is unsupported", () => {
    expect(isChannelCountConstraintError({ name: "OverconstrainedError", constraint: "channelCount" })).toBe(true);
    expect(isChannelCountConstraintError({ name: "OverconstrainedError" })).toBe(true);
    expect(isChannelCountConstraintError({ name: "OverconstrainedError", constraint: "deviceId" })).toBe(false);
    expect(isChannelCountConstraintError({ name: "NotAllowedError" })).toBe(false);
  });
});

describe("resolveAudioInputDevice", () => {
  const devices = [
    { deviceId: "mic-id", label: "MacBook Microphone" },
    { deviceId: "opxy-new-id", label: "OP-XY" },
  ];

  it("prefers an exact device ID and refreshes a changed ID by the selected label", () => {
    expect(resolveAudioInputDevice(devices, "opxy-new-id", "OP-XY")).toEqual(devices[1]);
    expect(resolveAudioInputDevice(devices, "opxy-old-id", "OP-XY")).toEqual(devices[1]);
  });

  it("does not silently substitute another input when the selected one is gone", () => {
    expect(resolveAudioInputDevice(devices, "missing-id", "Disconnected OP-XY")).toBeUndefined();
    expect(resolveAudioInputDevice(devices)).toBeUndefined();
    expect(resolveAudioInputDevice([
      { deviceId: "first", label: "Audio input 1" },
      { deviceId: "second", label: "Audio input 1" },
    ], "stale-id", "Audio input 1")).toBeUndefined();
  });
});

describe("measureAudioChannel", () => {
  it("reports silence without inventing a pitch", () => {
    const feature = measureAudioChannel(new Float32Array(8), new Uint8Array(8), 48_000, 16);

    expect(feature).toEqual({
      rms: 0,
      centroidHz: 0,
      low: 0,
      mid: 0,
      high: 0,
      spectrum: Array(SPECTRUM_BAND_COUNT).fill(0),
    });
  });

  it("uses each channel's spectrum to compute its centroid and band balance", () => {
    const spectrum = new Uint8Array(8);
    spectrum[1] = 10;
    spectrum[4] = 30;
    const feature = measureAudioChannel(new Float32Array([0.5, -0.5]), spectrum, 48_000, 16);

    expect(feature.rms).toBeCloseTo(0.5);
    expect(feature.centroidHz).toBeGreaterThan(9_000);
    expect(feature.high).toBe(1);
    expect(feature.low).toBe(0);
    expect(feature.mid).toBe(0);
    expect(feature.spectrum).toHaveLength(SPECTRUM_BAND_COUNT);
    expect(feature.spectrum.reduce((sum, magnitude) => sum + magnitude, 0)).toBeCloseTo(1);
    expect(feature.spectrum[22]).toBeGreaterThan(0);
  });
});

describe("getFrequencyLayerLevels", () => {
  it("maps audio energy to exactly one of five independent frequency layers", () => {
    for (let layerIndex = 0; layerIndex < FREQUENCY_LAYER_RANGES.length; layerIndex += 1) {
      const spectrum = Array(SPECTRUM_BAND_COUNT).fill(0);
      spectrum[FREQUENCY_LAYER_RANGES[layerIndex].start] = 1;
      const levels = getFrequencyLayerLevels({
        inputChannels: 1,
        channels: [{
          rms: 0.1,
          centroidHz: 1_000,
          low: 0.3,
          mid: 0.4,
          high: 0.3,
          spectrum,
        }],
      });

      expect(levels).toHaveLength(5);
      expect(levels[layerIndex]).toBe(1);
      expect(levels.filter((_, index) => index !== layerIndex).every((level) => level === 0)).toBe(true);
    }
  });

  it("does not invent frequency energy without an active audio signal", () => {
    const levels = getFrequencyLayerLevels({
      inputChannels: 1,
      channels: [{
        rms: 0,
        centroidHz: 0,
        low: 0,
        mid: 0,
        high: 0,
        spectrum: Array(SPECTRUM_BAND_COUNT).fill(0),
      }],
    });

    expect(levels).toEqual([0, 0, 0, 0, 0]);
  });
});

describe("createAudioDrivenCCValues", () => {
  it("randomizes each track parameter while using the matching channel spectrum", () => {
    const channels = Array.from({ length: 8 }, (_, index) => ({
      rms: 0.05 + index * 0.01,
      centroidHz: 200 + index * 900,
      low: index === 0 ? 0.9 : 0.1,
      mid: 0.3,
      high: index === 7 ? 0.9 : 0.1,
      spectrum: Array(SPECTRUM_BAND_COUNT).fill(0),
    }));

    const lowRandom = createAudioDrivenCCValues(channels, () => 0.1);
    const highRandom = createAudioDrivenCCValues(channels, () => 0.9);

    expect(lowRandom).toHaveLength(8);
    expect(lowRandom[0]).not.toBe(lowRandom[7]);
    expect(lowRandom).not.toEqual(highRandom);
    expect(lowRandom.every((value) => value >= 0 && value <= 127)).toBe(true);
  });
});

describe("parseWasapiBridgeSnapshot", () => {
  it("accepts exactly eight finite channel measurements with spectrum bands", () => {
    const snapshot = parseWasapiBridgeSnapshot({
      inputChannels: 8,
      channels: Array.from({ length: 8 }, (_, index) => ({
        rms: index / 100,
        centroidHz: index * 100,
        low: 0.2,
        mid: 0.5,
        high: 0.3,
        spectrum: Array(SPECTRUM_BAND_COUNT).fill(1 / SPECTRUM_BAND_COUNT),
      })),
    });

    expect(snapshot.inputChannels).toBe(8);
    expect(snapshot.spectrumResolution).toBe("24-band");
    expect(snapshot.channels[7].rms).toBeCloseTo(0.07);
    expect(snapshot.channels[7].spectrum).toHaveLength(SPECTRUM_BAND_COUNT);
  });

  it("keeps older Windows bridges working when they only return low/mid/high levels", () => {
    const snapshot = parseWasapiBridgeSnapshot({
      inputChannels: 8,
      channels: Array.from({ length: 8 }, () => ({
        rms: 0.05,
        centroidHz: 900,
        low: 0.5,
        mid: 0.3,
        high: 0.2,
      })),
    });

    expect(snapshot.spectrumResolution).toBe("3-band");
    expect(snapshot.channels[0].spectrum).toHaveLength(SPECTRUM_BAND_COUNT);
    expect(snapshot.channels[0].spectrum.slice(0, 5)).toEqual(Array(5).fill(0.1));
    expect(snapshot.channels[0].spectrum.slice(5, 15)).toEqual(Array(10).fill(0.03));
    expect(snapshot.channels[0].spectrum.slice(15)).toEqual(Array(9).fill(0.2 / 9));
    expect(getFrequencyLayerLevels(snapshot).some((level) => level > 0)).toBe(true);
  });

  it("rejects incomplete or malformed Windows bridge snapshots", () => {
    expect(() => parseWasapiBridgeSnapshot({ inputChannels: 2, channels: [] })).toThrow(/exactly 8/);
    expect(() => parseWasapiBridgeSnapshot({
      inputChannels: 8,
      channels: Array.from({ length: 8 }, () => ({
        rms: NaN,
        centroidHz: 0,
        low: 0,
        mid: 0,
        high: 0,
        spectrum: Array(SPECTRUM_BAND_COUNT).fill(0),
      })),
    })).toThrow(/invalid rms/);
  });
});
