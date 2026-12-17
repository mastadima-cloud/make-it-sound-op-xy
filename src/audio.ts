export interface AudioChannelFeature {
  rms: number;
  centroidHz: number;
  low: number;
  mid: number;
  high: number;
  spectrum: number[];
}

export const SPECTRUM_BAND_COUNT = 24;
export const FREQUENCY_LAYER_RANGES = [
  { start: 0, end: 5 },
  { start: 5, end: 10 },
  { start: 10, end: 15 },
  { start: 15, end: 20 },
  { start: 20, end: 24 },
] as const;

export interface AudioSnapshot {
  inputChannels: number;
  channels: AudioChannelFeature[];
  spectrumResolution?: "24-band" | "3-band";
}

export type SoundEnhancerPreset = "off" | "warm" | "punch" | "bright";

export function getFrequencyLayerLevels(snapshot: AudioSnapshot): number[] {
  const activeChannels = snapshot.channels
    .slice(0, snapshot.inputChannels)
    .filter((channel) => channel.rms > 0.00005);

  return FREQUENCY_LAYER_RANGES.map(({ start, end }) => {
    if (activeChannels.length === 0) return 0;
    const level = activeChannels.reduce((total, channel) => {
      const bandEnergy = channel.spectrum
        .slice(start, end)
        .reduce((sum, magnitude) => sum + magnitude, 0) / (end - start);
      return total + Math.sqrt(channel.rms * bandEnergy);
    }, 0) / activeChannels.length;
    return Math.min(1, level * 8);
  });
}

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

export function resolveAudioInputDevice(
  devices: AudioInputDevice[],
  deviceId?: string,
  deviceLabel?: string,
): AudioInputDevice | undefined {
  if (!deviceId && !deviceLabel) return undefined;
  const byId = devices.find((device) => device.deviceId === deviceId);
  if (byId) return byId;
  const labelMatches = devices.filter((device) => device.label === deviceLabel);
  return labelMatches.length === 1 ? labelMatches[0] : undefined;
}

export interface AudioCaptureDiagnostics {
  source: string;
  trackLabel: string;
  trackChannels: number | null;
  trackChannelRange?: string | null;
  channelCountRequest?: string;
  deviceSelection?: string;
  trackSampleRate: number | null;
  trackSampleSize: number | null;
  contextState?: AudioContextState;
  contextSampleRate?: number;
}

export interface AudioAnalyzer {
  readonly deviceId: string;
  readonly diagnostics: AudioCaptureDiagnostics;
  readonly lastError?: string;
  onDisconnect: (() => void) | null;
  read(): AudioSnapshot;
  close(): Promise<void>;
}

interface SoundEnhancerNodes {
  lowShelf: BiquadFilterNode;
  highShelf: BiquadFilterNode;
  compressor: DynamicsCompressorNode;
  shaper: WaveShaperNode;
  output: GainNode;
}

interface SoundEnhancerSettings {
  lowShelfDb: number;
  highShelfDb: number;
  thresholdDb: number;
  ratio: number;
  drive: number;
  outputGain: number;
}

const SOUND_ENHANCER_SETTINGS: Record<Exclude<SoundEnhancerPreset, "off">, SoundEnhancerSettings> = {
  warm: { lowShelfDb: 2.5, highShelfDb: 1, thresholdDb: -20, ratio: 2.5, drive: 1.12, outputGain: 0.82 },
  punch: { lowShelfDb: 2, highShelfDb: 2, thresholdDb: -24, ratio: 4.5, drive: 1.5, outputGain: 0.9 },
  bright: { lowShelfDb: 0.5, highShelfDb: 4, thresholdDb: -21, ratio: 3.2, drive: 1.35, outputGain: 0.85 },
};

export function createSaturationCurve(drive: number): Float32Array {
  const curve = new Float32Array(2_048);
  const normalization = Math.tanh(drive);
  for (let index = 0; index < curve.length; index += 1) {
    const input = (index / (curve.length - 1)) * 2 - 1;
    curve[index] = Math.tanh(input * drive) / normalization;
  }
  return curve;
}

const EMPTY_FEATURE: AudioChannelFeature = {
  rms: 0,
  centroidHz: 0,
  low: 0,
  mid: 0,
  high: 0,
  spectrum: Array(SPECTRUM_BAND_COUNT).fill(0),
};

export function createAudioDrivenCCValues(
  channels: AudioChannelFeature[],
  random: () => number = Math.random,
): number[] {
  return Array.from({ length: 8 }, (_, index) => {
    const feature = channels[index] ?? EMPTY_FEATURE;
    const spectralTilt = feature.high - feature.low;
    const brightness = Math.max(0, Math.min(1, feature.centroidHz / 10_000));
    const energy = Math.max(0, Math.min(1, feature.rms * 6));
    const randomVariation = random() * 48 - 24;
    return Math.round(Math.max(0, Math.min(
      127,
      64 + spectralTilt * 24 + (brightness - 0.4) * 36 + (energy - 0.15) * 24 + randomVariation,
    )));
  });
}

export function measureAudioChannel(
  timeData: Float32Array,
  spectrum: Uint8Array,
  sampleRate: number,
  fftSize: number,
): AudioChannelFeature {
  let squareSum = 0;
  for (const sample of timeData) squareSum += sample * sample;
  const rms = timeData.length > 0 ? Math.sqrt(squareSum / timeData.length) : 0;

  let total = 0;
  let weightedFrequency = 0;
  let low = 0;
  let mid = 0;
  let high = 0;
  const spectrumBands = Array(SPECTRUM_BAND_COUNT).fill(0) as number[];
  const binWidth = sampleRate / fftSize;
  const minFrequency = 40;
  const maxFrequency = 16_000;
  const logFrequencyRange = Math.log(maxFrequency / minFrequency);

  for (let bin = 1; bin < spectrum.length; bin += 1) {
    const magnitude = spectrum[bin];
    const frequency = bin * binWidth;
    total += magnitude;
    weightedFrequency += magnitude * frequency;
    if (frequency < 250) low += magnitude;
    else if (frequency < 2_500) mid += magnitude;
    else high += magnitude;

    if (frequency >= minFrequency && frequency <= maxFrequency) {
      const band = Math.min(
        SPECTRUM_BAND_COUNT - 1,
        Math.floor((Math.log(frequency / minFrequency) / logFrequencyRange) * SPECTRUM_BAND_COUNT),
      );
      spectrumBands[band] += magnitude;
    }
  }

  const normalizer = total > 0 ? 1 / total : 0;
  return {
    rms,
    centroidHz: total > 0 ? weightedFrequency / total : 0,
    low: low * normalizer,
    mid: mid * normalizer,
    high: high * normalizer,
    spectrum: spectrumBands.map((magnitude) => magnitude * normalizer),
  };
}

export class USBAudioAnalyzer implements AudioAnalyzer {
  private readonly stream: MediaStream;
  private readonly context: AudioContext;
  private readonly audioTrack: MediaStreamTrack;
  private readonly inputChannels: number;
  private readonly analysers: Array<{ node: AnalyserNode; timeData: Float32Array; spectrum: Uint8Array }>;
  private readonly soundEnhancer: SoundEnhancerNodes;
  private closed = false;
  onDisconnect: (() => void) | null = null;
  private readonly handleTrackEnded = () => this.onDisconnect?.();

  get deviceId(): string {
    return this.audioTrack.getSettings().deviceId ?? "";
  }

  get diagnostics(): AudioCaptureDiagnostics {
    const settings = this.audioTrack.getSettings();
    return {
      source: "Chrome getUserMedia",
      trackLabel: this.audioTrack.label || "unlabeled input",
      trackChannels: settings.channelCount ?? null,
      trackChannelRange: (() => {
        const range = this.audioTrack.getCapabilities?.().channelCount;
        return range ? `${range.min}-${range.max}` : null;
      })(),
      channelCountRequest: this.channelCountRequest,
      deviceSelection: this.deviceSelection,
      trackSampleRate: settings.sampleRate ?? null,
      trackSampleSize: settings.sampleSize ?? null,
      contextState: this.context.state,
      contextSampleRate: this.context.sampleRate,
    };
  }

  private constructor(
    stream: MediaStream,
    context: AudioContext,
    audioTrack: MediaStreamTrack,
    inputChannels: number,
    analysers: Array<{ node: AnalyserNode; timeData: Float32Array; spectrum: Uint8Array }>,
    soundEnhancer: SoundEnhancerNodes,
    private readonly channelCountRequest: string,
    private readonly deviceSelection: string,
  ) {
    this.stream = stream;
    this.context = context;
    this.audioTrack = audioTrack;
    this.inputChannels = inputChannels;
    this.analysers = analysers;
    this.soundEnhancer = soundEnhancer;
    audioTrack.addEventListener("ended", this.handleTrackEnded);
  }

  static async connect(deviceId?: string, deviceLabel?: string): Promise<USBAudioAnalyzer> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("This browser does not provide microphone or USB audio input access.");
    }

    let selectedDeviceId = deviceId;
    let selectedDeviceLabel = deviceLabel;
    if (deviceId) {
      const currentInputs = await listAudioInputs();
      const selectedDevice = resolveAudioInputDevice(currentInputs, deviceId, deviceLabel);
      if (!selectedDevice) {
        throw new Error(
          `The selected audio input${deviceLabel ? ` "${deviceLabel}"` : ""} is no longer available. Refresh inputs and select it again.`,
        );
      }
      selectedDeviceId = selectedDevice.deviceId;
      selectedDeviceLabel = selectedDevice.label;
    }

    const audioConstraints: MediaTrackConstraints = {
      ...(selectedDeviceId ? { deviceId: { ideal: selectedDeviceId } } : {}),
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
    let stream: MediaStream;
    let channelCountRequest: string;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { ...audioConstraints, channelCount: { exact: 8 } },
        video: false,
      });
      channelCountRequest = "exact 8";
    } catch (error) {
      if (!isChannelCountConstraintError(error)) throw error;
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { ...audioConstraints, channelCount: { ideal: 8 } },
        video: false,
      });
      channelCountRequest = "ideal 8 fallback";
    }

    let context: AudioContext | null = null;
    try {
      const audioTrack = stream.getAudioTracks()[0];
      if (!audioTrack) throw new Error("The selected input did not provide an audio track.");
      if (selectedDeviceLabel && audioTrack.label && audioTrack.label !== selectedDeviceLabel) {
        throw new Error(
          `Requested "${selectedDeviceLabel}" but the system opened "${audioTrack.label}". Refresh inputs and reselect the OP-XY.`,
        );
      }
      const inputChannels = audioTrack.getSettings().channelCount ?? 1;
      const audioContext = new AudioContext();
      context = audioContext;
      await audioContext.resume();

      const source = audioContext.createMediaStreamSource(stream);
      const splitter = audioContext.createChannelSplitter(8);
      source.connect(splitter);
      const highPass = audioContext.createBiquadFilter();
      highPass.type = "highpass";
      highPass.frequency.value = 28;
      const lowShelf = audioContext.createBiquadFilter();
      lowShelf.type = "lowshelf";
      lowShelf.frequency.value = 150;
      const compressor = audioContext.createDynamicsCompressor();
      compressor.knee.value = 18;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.16;
      const highShelf = audioContext.createBiquadFilter();
      highShelf.type = "highshelf";
      highShelf.frequency.value = 6_000;
      const shaper = audioContext.createWaveShaper();
      shaper.oversample = "2x";
      shaper.curve = createSaturationCurve(1);
      const enhancerOutput = audioContext.createGain();
      enhancerOutput.gain.value = 0;
      source.connect(highPass);
      highPass.connect(lowShelf);
      lowShelf.connect(compressor);
      compressor.connect(highShelf);
      highShelf.connect(shaper);
      shaper.connect(enhancerOutput);
      enhancerOutput.connect(audioContext.destination);
      const analysers = Array.from({ length: 8 }, (_, channel) => {
        const node = audioContext.createAnalyser();
        node.fftSize = 2_048;
        node.smoothingTimeConstant = 0.65;
        splitter.connect(node, channel);
        return {
          node,
          timeData: new Float32Array(node.fftSize),
          spectrum: new Uint8Array(node.frequencyBinCount),
        };
      });

      return new USBAudioAnalyzer(
        stream,
        audioContext,
        audioTrack,
        inputChannels,
        analysers,
        { lowShelf, highShelf, compressor, shaper, output: enhancerOutput },
        channelCountRequest,
        selectedDeviceId ? "preferred device ID; input label verified" : "system default",
      );
    } catch (error) {
      for (const track of stream.getTracks()) track.stop();
      if (context && context.state !== "closed") await context.close();
      throw error;
    }
  }

  read(): AudioSnapshot {
    const channels = this.analysers.map(({ node, timeData, spectrum }, index) => {
      if (index >= this.inputChannels || this.closed) return EMPTY_FEATURE;
      node.getFloatTimeDomainData(timeData);
      node.getByteFrequencyData(spectrum);
      return measureAudioChannel(timeData, spectrum, this.context.sampleRate, node.fftSize);
    });

    return { inputChannels: this.inputChannels, channels, spectrumResolution: "24-band" };
  }

  setSoundEnhancer(preset: SoundEnhancerPreset): void {
    if (this.closed) return;
    const { lowShelf, highShelf, compressor, shaper, output } = this.soundEnhancer;
    const now = this.context.currentTime;
    if (preset === "off") {
      output.gain.setTargetAtTime(0, now, 0.025);
      return;
    }

    const settings = SOUND_ENHANCER_SETTINGS[preset];
    lowShelf.gain.setTargetAtTime(settings.lowShelfDb, now, 0.025);
    highShelf.gain.setTargetAtTime(settings.highShelfDb, now, 0.025);
    compressor.threshold.setTargetAtTime(settings.thresholdDb, now, 0.025);
    compressor.ratio.setTargetAtTime(settings.ratio, now, 0.025);
    shaper.curve = createSaturationCurve(settings.drive);
    output.gain.setTargetAtTime(settings.outputGain, now, 0.025);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.audioTrack.removeEventListener("ended", this.handleTrackEnded);
    for (const track of this.stream.getTracks()) track.stop();
    if (this.context.state !== "closed") await this.context.close();
  }
}

interface WasapiBridgeStatus {
  ready: true;
  inputChannels: 8;
  sampleRate: number;
  sampleSize: number;
  source: string;
}

const WASAPI_BRIDGE_URL = "http://127.0.0.1:47831";
const WASAPI_POLL_INTERVAL_MS = 100;
const WASAPI_FAILURE_LIMIT = 20;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isChannelCountConstraintError(error: unknown): boolean {
  if (!isRecord(error) || error.name !== "OverconstrainedError") return false;
  return error.constraint === undefined || error.constraint === "channelCount";
}

function readFiniteNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Windows audio bridge returned an invalid ${key} value.`);
  }
  return value;
}

function coarseSpectrumFromBands(entry: Record<string, unknown>): number[] {
  const low = readFiniteNumber(entry, "low");
  const mid = readFiniteNumber(entry, "mid");
  const high = readFiniteNumber(entry, "high");
  if ([low, mid, high].some((value) => value < 0 || value > 1)) {
    throw new Error("Windows audio bridge returned an invalid low/mid/high level.");
  }
  return Array.from({ length: SPECTRUM_BAND_COUNT }, (_, index) => {
    if (index < 5) return low / 5;
    if (index < 15) return mid / 10;
    return high / 9;
  });
}

export function parseWasapiBridgeSnapshot(value: unknown): AudioSnapshot {
  if (isRecord(value) && typeof value.error === "string") {
    throw new Error(`Windows audio bridge capture failed: ${value.error}`);
  }
  if (!isRecord(value) || value.inputChannels !== 8 || !Array.isArray(value.channels) || value.channels.length !== 8) {
    throw new Error("Windows audio bridge must provide exactly 8 channel measurements.");
  }

  const rawChannels: unknown[] = value.channels;
  let hasCoarseSpectrum = false;
  const channels = rawChannels.map((entry) => {
    if (!isRecord(entry)) throw new Error("Windows audio bridge returned an invalid channel measurement.");
    let spectrum: number[];
    if (entry.spectrum === undefined) {
      hasCoarseSpectrum = true;
      spectrum = coarseSpectrumFromBands(entry);
    } else {
      if (!Array.isArray(entry.spectrum) || entry.spectrum.length !== SPECTRUM_BAND_COUNT) {
        throw new Error(`Windows audio bridge must provide ${SPECTRUM_BAND_COUNT} spectrum bands per channel.`);
      }
      spectrum = entry.spectrum.map((band) => {
        if (typeof band !== "number" || !Number.isFinite(band) || band < 0 || band > 1) {
          throw new Error("Windows audio bridge returned an invalid spectrum band.");
        }
        return band;
      });
    }
    return {
      rms: readFiniteNumber(entry, "rms"),
      centroidHz: readFiniteNumber(entry, "centroidHz"),
      low: readFiniteNumber(entry, "low"),
      mid: readFiniteNumber(entry, "mid"),
      high: readFiniteNumber(entry, "high"),
      spectrum,
    };
  });

  return { inputChannels: 8, channels, spectrumResolution: hasCoarseSpectrum ? "3-band" : "24-band" };
}

async function requestWasapiBridgeStatus(): Promise<WasapiBridgeStatus> {
  let response: Response;
  try {
    response = await fetch(`${WASAPI_BRIDGE_URL}/status`, { cache: "no-store" });
  } catch {
    throw new Error("Windows WASAPI bridge is not running. Start opxy-wasapi-bridge.ps1, then retry.");
  }
  if (!response.ok) {
    throw new Error(`Windows WASAPI bridge returned HTTP ${response.status}.`);
  }

  const payload: unknown = await response.json();
  if (!isRecord(payload)) throw new Error("Windows WASAPI bridge returned an invalid status response.");
  if (payload.ready !== true) {
    throw new Error(typeof payload.error === "string" ? payload.error : "Windows WASAPI bridge is not ready.");
  }
  if (payload.inputChannels !== 8) {
    throw new Error(`Windows WASAPI bridge reports ${String(payload.inputChannels)} channels; 8 are required.`);
  }
  if (typeof payload.sampleRate !== "number" || !Number.isFinite(payload.sampleRate)) {
    throw new Error("Windows WASAPI bridge returned an invalid sample rate.");
  }
  if (typeof payload.sampleSize !== "number" || !Number.isFinite(payload.sampleSize)) {
    throw new Error("Windows WASAPI bridge returned an invalid sample size.");
  }

  return {
    ready: true,
    inputChannels: 8,
    sampleRate: payload.sampleRate,
    sampleSize: payload.sampleSize,
    source: typeof payload.source === "string" ? payload.source : "Windows WASAPI bridge",
  };
}

export class WindowsWasapiBridgeAnalyzer implements AudioAnalyzer {
  private snapshot: AudioSnapshot = {
    inputChannels: 8,
    channels: Array.from({ length: 8 }, () => ({ ...EMPTY_FEATURE })),
    spectrumResolution: "24-band",
  };
  private readonly controller = new AbortController();
  private timer: number | null = null;
  private polling = false;
  private failures = 0;
  private error = "";
  private disconnectNotified = false;
  private closed = false;
  onDisconnect: (() => void) | null = null;

  private constructor(private readonly status: WasapiBridgeStatus) {}

  get lastError(): string {
    return this.error;
  }

  static async connect(): Promise<WindowsWasapiBridgeAnalyzer> {
    const analyzer = new WindowsWasapiBridgeAnalyzer(await requestWasapiBridgeStatus());
    analyzer.startPolling();
    return analyzer;
  }

  get deviceId(): string {
    return "";
  }

  get diagnostics(): AudioCaptureDiagnostics {
    return {
      source: this.status.source,
      trackLabel: "OP-XY Windows audio endpoint",
      trackChannels: this.status.inputChannels,
      trackSampleRate: this.status.sampleRate,
      trackSampleSize: this.status.sampleSize,
    };
  }

  private startPolling() {
    void this.pollSnapshot();
    this.timer = window.setInterval(() => { void this.pollSnapshot(); }, WASAPI_POLL_INTERVAL_MS);
  }

  private async pollSnapshot() {
    if (this.closed || this.polling) return;
    this.polling = true;
    try {
      const response = await fetch(`${WASAPI_BRIDGE_URL}/snapshot`, {
        cache: "no-store",
        signal: this.controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.snapshot = parseWasapiBridgeSnapshot(await response.json() as unknown);
      this.failures = 0;
      this.error = "";
    } catch (error) {
      if (this.closed) return;
      this.failures += 1;
      this.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      if (this.failures >= WASAPI_FAILURE_LIMIT && !this.disconnectNotified) {
        this.disconnectNotified = true;
        console.error("Windows WASAPI bridge stopped responding.", this.error);
        this.onDisconnect?.();
      }
    } finally {
      this.polling = false;
    }
  }

  read(): AudioSnapshot {
    return this.snapshot;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.controller.abort();
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export async function listAudioInputs(): Promise<AudioInputDevice[]> {
  if (!navigator.mediaDevices?.enumerateDevices) {
    throw new Error("This browser cannot list audio input devices.");
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((device) => device.kind === "audioinput")
    .map((device, index) => ({
      deviceId: device.deviceId,
      label: device.label || `Audio input ${index + 1}`,
    }));
}
