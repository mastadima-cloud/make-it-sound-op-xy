import { describe, expect, it } from "vitest";
import {
  createAudioDrivenCCValues,
  measureAudioChannel,
  parseWasapiBridgeSnapshot,
  SPECTRUM_BAND_COUNT,
} from "./audio";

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

  it("accepts exactly eight finite Windows bridge channel measurements", () => {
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
    expect(snapshot.channels[7].rms).toBeCloseTo(0.07);
    expect(snapshot.channels[7].spectrum).toHaveLength(SPECTRUM_BAND_COUNT);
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
