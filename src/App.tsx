import { useEffect, useMemo, useRef, useState } from "react";
import {
  listAudioInputs,
  createAudioDrivenCCValues,
  USBAudioAnalyzer,
  WindowsWasapiBridgeAnalyzer,
  type AudioAnalyzer,
  type AudioChannelFeature,
  type AudioCaptureDiagnostics,
  type AudioInputDevice,
  type AudioSnapshot,
  type SoundEnhancerPreset,
  SPECTRUM_BAND_COUNT,
} from "./audio";
import { MidiController, requestMidiAccess } from "./midi";
import {
  DEFAULT_TRACK_SETTINGS,
  TRACKS,
  type TrackCCControl,
  type TrackSettingsMap,
} from "./types";
import FrequencyVisualizer from "./FrequencyVisualizer";

const EMPTY_FEATURE: AudioChannelFeature = {
  rms: 0,
  centroidHz: 0,
  low: 0,
  mid: 0,
  high: 0,
  spectrum: Array(SPECTRUM_BAND_COUNT).fill(0),
};

const SOUND_ENHANCER_DESCRIPTIONS: Record<SoundEnhancerPreset, string> = {
  off: "No processing and no app audio output.",
  warm: "Adds low-end body with gentle compression.",
  punch: "Stronger compression and saturation for a denser, punchier sound.",
  bright: "Pushes the high end forward with moderate compression.",
};

function emptyAudioSnapshot(): AudioSnapshot {
  return { inputChannels: 0, channels: Array.from({ length: 8 }, () => ({ ...EMPTY_FEATURE })) };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isReservedTrackCC(cc: number): boolean {
  return cc === 7 || cc === 9 || cc === 10 || (cc >= 80 && cc <= 86) || cc === 90 || cc >= 120;
}

function averageAudioFeature(channels: AudioChannelFeature[]): AudioChannelFeature {
  if (channels.length === 0) return EMPTY_FEATURE;
  const total = channels.reduce(
    (sum, channel) => ({
      rms: sum.rms + channel.rms,
      centroidHz: sum.centroidHz + channel.centroidHz,
      low: sum.low + channel.low,
      mid: sum.mid + channel.mid,
      high: sum.high + channel.high,
      spectrum: sum.spectrum.map((magnitude, index) => magnitude + channel.spectrum[index]),
    }),
    { ...EMPTY_FEATURE, spectrum: Array(SPECTRUM_BAND_COUNT).fill(0) },
  );
  return {
    rms: total.rms / channels.length,
    centroidHz: total.centroidHz / channels.length,
    low: total.low / channels.length,
    mid: total.mid / channels.length,
    high: total.high / channels.length,
    spectrum: total.spectrum.map((magnitude) => magnitude / channels.length),
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "The requested device operation failed.";
}

function audioErrorText(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "SecurityError") {
      return "Audio access was blocked. Allow microphone/audio input permission for this app or site, then try again.";
    }
    if (error.name === "NotFoundError") {
      return "No selected audio input was found. Check that OP-XY appears as an input in your operating system, then refresh inputs.";
    }
    if (error.name === "NotReadableError") {
      return "The operating system refused to open the input. Check microphone privacy and sound-input settings, and close other apps using OP-XY audio.";
    }
  }
  return errorText(error);
}

function diagnosticError(error: unknown): string {
  if (error instanceof DOMException) {
    const constraint = "constraint" in error && error.constraint ? ` · constraint=${error.constraint}` : "";
    return `${error.name}: ${error.message}${constraint}`;
  }
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

function formatAudioDiagnostics(info: AudioCaptureDiagnostics): string {
  const details = [
    `source=${info.source}`,
    `track="${info.trackLabel}"`,
    `channels=${info.trackChannels ?? "unknown"}`,
    `channelRange=${info.trackChannelRange ?? "unknown"}`,
    `channelRequest=${info.channelCountRequest ?? "n/a"}`,
    `deviceSelection=${info.deviceSelection ?? "n/a"}`,
    `sampleRate=${info.trackSampleRate ?? "unknown"}`,
    `sampleSize=${info.trackSampleSize ?? "unknown"}`,
  ];
  if (info.contextState && info.contextSampleRate) {
    details.push(`AudioContext=${info.contextState}@${info.contextSampleRate}Hz`);
  }
  return details.join(" · ");
}

function App() {
  const windowsAudioBridgeAvailable = window.opxyDesktop?.platform === "win32" || /Windows/i.test(navigator.userAgent);
  const [access, setAccess] = useState<MIDIAccess | null>(null);
  const [outputs, setOutputs] = useState<MIDIOutput[]>([]);
  const [selectedOutputId, setSelectedOutputId] = useState("");
  const [audioInputs, setAudioInputs] = useState<AudioInputDevice[]>([]);
  const [selectedAudioId, setSelectedAudioId] = useState("");
  const [audioDeviceMessage, setAudioDeviceMessage] = useState("Checking audio inputs…");
  const [diagnosticLog, setDiagnosticLog] = useState<string[]>([]);
  const [audioMonitoring, setAudioMonitoring] = useState(false);
  const [audioCaptureSource, setAudioCaptureSource] = useState<"chrome" | "wasapi" | null>(null);
  const [audioSnapshot, setAudioSnapshot] = useState<AudioSnapshot>(emptyAudioSnapshot);
  const [soundEnhancerPreset, setSoundEnhancerPreset] = useState<SoundEnhancerPreset>("off");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsMessage, setSettingsMessage] = useState(
    "Choose a MIDI output. The button changes track controls only; it never generates or sends notes.",
  );
  const [feedback, setFeedback] = useState("");
  const [audioBusy, setAudioBusy] = useState(false);
  const [audioDevicesBusy, setAudioDevicesBusy] = useState(false);
  const [eqEnabled, setEqEnabled] = useState(true);
  const [eqValue, setEqValue] = useState(64);
  const [trackSettings, setTrackSettings] = useState<TrackSettingsMap>(DEFAULT_TRACK_SETTINGS);

  const midiControllerRef = useRef<MidiController | null>(null);
  const audioAnalyzerRef = useRef<AudioAnalyzer | null>(null);
  const soundEnhancerAnalyzerRef = useRef<USBAudioAnalyzer | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);
  const audioAutoStartAttemptedRef = useRef(false);
  const soundEnhancerRequestRef = useRef(0);

  const output = useMemo(
    () => outputs.find((candidate) => candidate.id === selectedOutputId && candidate.state === "connected") ?? null,
    [outputs, selectedOutputId],
  );

  function addDiagnostic(message: string) {
    const entry = `${new Date().toISOString()} ${message}`;
    console.info("[OP-XY diagnostic]", message);
    setDiagnosticLog((current) => [...current, entry].slice(-30));
  }

  async function refreshAudioInputs(showProgress = true): Promise<AudioInputDevice[]> {
    if (showProgress) setAudioDevicesBusy(true);
    try {
      const devices = await listAudioInputs();
      setAudioInputs(devices);
      addDiagnostic(`Audio inputs (${devices.length}): ${devices.map((device) => device.label).join(" | ") || "none"}`);
      setAudioDeviceMessage(
        devices.length
          ? `The app exposes ${devices.length} audio input(s). If names are hidden, allow audio access and refresh.`
          : "No audio inputs are exposed. Check OS sound settings, reconnect OP-XY, then refresh.",
      );
      return devices;
    } catch (error) {
      addDiagnostic(`Audio device enumeration failed: ${diagnosticError(error)}`);
      setAudioDeviceMessage(`Could not list audio inputs: ${audioErrorText(error)}`);
      return [];
    } finally {
      if (showProgress) setAudioDevicesBusy(false);
    }
  }

  if (!midiControllerRef.current) {
    midiControllerRef.current = new MidiController((error) => {
      setFeedback("MIDI ERROR");
      setSettingsMessage(error);
      addDiagnostic(`MIDI control send failed: ${error}`);
    });
  }

  useEffect(() => {
    addDiagnostic(
      `Page ready: secureContext=${window.isSecureContext}; WebAudio=${Boolean(window.AudioContext)}; getUserMedia=${Boolean(navigator.mediaDevices?.getUserMedia)}; WebMIDI=${typeof navigator.requestMIDIAccess === "function"}`,
    );
    let active = true;
    const refresh = () => {
      if (active) void refreshAudioInputs(false);
    };
    refresh();
    navigator.mediaDevices?.addEventListener("devicechange", refresh);
    return () => {
      active = false;
      navigator.mediaDevices?.removeEventListener("devicechange", refresh);
    };
  }, []);

  useEffect(() => {
    if (!access) return;
    const refresh = () => {
      const currentOutputs = Array.from(access.outputs.values());
      setOutputs(currentOutputs);
      addDiagnostic(`MIDI outputs: ${currentOutputs.map((item) => `${item.name || "unnamed"} (${item.state})`).join(" | ") || "none"}`);
      if (selectedOutputId && !currentOutputs.some((item) => item.id === selectedOutputId && item.state === "connected")) {
        setFeedback("MIDI LOST");
        setSettingsMessage("MIDI device disconnected. Reconnect it in settings.");
        addDiagnostic("Selected MIDI output is no longer connected.");
      }
    };

    access.onstatechange = refresh;
    refresh();
    return () => {
      access.onstatechange = null;
    };
  }, [access, selectedOutputId]);

  useEffect(() => {
    if (!audioMonitoring) return;
    const timer = window.setInterval(() => {
      const analyzer = audioAnalyzerRef.current;
      if (analyzer) setAudioSnapshot(analyzer.read());
    }, 100);
    return () => window.clearInterval(timer);
  }, [audioMonitoring]);

  useEffect(() => () => {
    if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
    if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    const analyzer = audioAnalyzerRef.current;
    const soundEnhancerAnalyzer = soundEnhancerAnalyzerRef.current;
    if (analyzer) void analyzer.close().catch((error: unknown) => console.error("Could not close USB audio input.", error));
    if (soundEnhancerAnalyzer) {
      void soundEnhancerAnalyzer.close().catch((error: unknown) => console.error("Could not close sound enhancer monitor.", error));
    }
  }, []);

  function flashFeedback(label: string) {
    setFeedback(label);
    if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback("");
      feedbackTimerRef.current = null;
    }, 1_300);
  }

  async function closeSoundEnhancerMonitor() {
    const analyzer = soundEnhancerAnalyzerRef.current;
    soundEnhancerAnalyzerRef.current = null;
    if (analyzer) await analyzer.close();
  }

  async function openSoundEnhancerMonitor(
    preset: Exclude<SoundEnhancerPreset, "off">,
    requestId?: number,
  ): Promise<boolean> {
    const selectedInput = audioInputs.find((device) => device.deviceId === selectedAudioId);
    const analyzer = await USBAudioAnalyzer.connect(selectedAudioId || undefined, selectedInput?.label);
    if (requestId !== undefined && requestId !== soundEnhancerRequestRef.current) {
      await analyzer.close();
      return false;
    }
    analyzer.setSoundEnhancer(preset);
    soundEnhancerAnalyzerRef.current = analyzer;
    analyzer.onDisconnect = () => {
      if (soundEnhancerAnalyzerRef.current !== analyzer) return;
      soundEnhancerAnalyzerRef.current = null;
      void analyzer.close().catch((error: unknown) => {
        addDiagnostic(`Could not close disconnected sound enhancer monitor: ${diagnosticError(error)}`);
      });
      setSoundEnhancerPreset("off");
      setSettingsMessage("The sound-enhancer input disconnected. Eight-channel analysis is still active; reconnect the input to use effects.");
      addDiagnostic("Sound enhancer monitor input ended unexpectedly.");
      flashFeedback("FX LOST");
    };
    addDiagnostic(`Sound enhancer monitor opened: ${formatAudioDiagnostics(analyzer.diagnostics)}; preset=${preset}`);
    return true;
  }

  async function selectSoundEnhancer(preset: SoundEnhancerPreset) {
    const requestId = soundEnhancerRequestRef.current + 1;
    soundEnhancerRequestRef.current = requestId;
    setSoundEnhancerPreset(preset);
    const analyzer = audioAnalyzerRef.current;
    if (analyzer instanceof USBAudioAnalyzer) {
      analyzer.setSoundEnhancer(preset);
      await closeSoundEnhancerMonitor();
      addDiagnostic(`Sound enhancer preset changed to ${preset} on the active Chrome audio stream.`);
      setSettingsMessage(preset === "off"
        ? "Sound enhancer is off."
        : `${preset.toUpperCase()} enhancer active. Processed audio is sent to the computer's default audio output; use headphones.`);
      return;
    }

    if (preset === "off") {
      await closeSoundEnhancerMonitor();
      addDiagnostic("Sound enhancer turned off.");
      setSettingsMessage("Sound enhancer is off.");
      return;
    }

    if (audioMonitoring && audioCaptureSource === "wasapi") {
      try {
        const existing = soundEnhancerAnalyzerRef.current;
        if (existing) existing.setSoundEnhancer(preset);
        else if (!await openSoundEnhancerMonitor(preset, requestId)) return;
        addDiagnostic(`Sound enhancer preset changed to ${preset} while Windows WASAPI analysis remains active.`);
        setSettingsMessage(
          `${preset.toUpperCase()} enhancer active through a separate Chrome audio monitor. Eight-channel WASAPI analysis is unchanged; use headphones.`,
        );
      } catch (error) {
        if (requestId !== soundEnhancerRequestRef.current) return;
        setSoundEnhancerPreset("off");
        const detail = audioErrorText(error);
        addDiagnostic(`Sound enhancer monitor failed: ${diagnosticError(error)}`);
        setSettingsMessage(`Eight-channel analysis remains active, but the sound enhancer could not open its audio monitor: ${detail}`);
        flashFeedback("FX ERROR");
      }
      return;
    }

    setSettingsMessage(
      `${preset.toUpperCase()} preset selected. Tap Make it sound to start audio capture and hear the processed signal through the computer's default output.`,
    );
    addDiagnostic(`Sound enhancer preset selected: ${preset}; waiting for audio capture.`);
  }

  function beginHold() {
    suppressClickRef.current = false;
    if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      suppressClickRef.current = true;
      setSettingsOpen(true);
    }, 650);
  }

  function endHold() {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }

  function handleButtonClick() {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    makeItSound();
  }

  async function connectMidi() {
    setSettingsMessage("Requesting MIDI access…");
    addDiagnostic("Web MIDI access requested.");
    const result = await requestMidiAccess();
    if (!result.ok) {
      addDiagnostic(`Web MIDI unavailable: ${result.reason}`);
      setSettingsMessage(result.reason);
      return;
    }

    const availableOutputs = Array.from(result.access.outputs.values());
    addDiagnostic(`Web MIDI granted; outputs=${availableOutputs.map((item) => item.name || "unnamed").join(" | ") || "none"}`);
    setAccess(result.access);
    setOutputs(availableOutputs);
    const firstOutput = availableOutputs.find((item) => item.state === "connected");
    if (firstOutput) {
      setSelectedOutputId(firstOutput.id);
      setSettingsMessage(`MIDI ready · ${firstOutput.name || "Output connected"}`);
    } else {
      setSettingsMessage("MIDI access granted. Connect the OP-XY with a data-capable USB-C cable.");
    }
  }

  async function startAudioMonitor(source: "chrome" | "wasapi" = "chrome") {
    setAudioBusy(true);
    setAudioMonitoring(false);
    setAudioCaptureSource(source);
    setAudioSnapshot(emptyAudioSnapshot());
    setSettingsMessage(source === "chrome" ? "Requesting USB audio input permission…" : "Connecting to Windows WASAPI audio…");
    const selectedInput = audioInputs.find((device) => device.deviceId === selectedAudioId);
    let permission = "unknown";
    if (source === "chrome") {
      try {
        permission = (await navigator.permissions.query({ name: "microphone" as PermissionName })).state;
      } catch {
        addDiagnostic("Microphone permission state is not available from the Permissions API.");
      }
      addDiagnostic(
        `Chrome audio capture requested: input=${selectedInput?.label || "system default"}; microphonePermission=${permission}; requestedChannels=8 (exact, ideal fallback); echoCancellation=false; noiseSuppression=false; autoGainControl=false`,
      );
    } else {
      addDiagnostic("Windows WASAPI bridge requested on http://127.0.0.1:47831.");
    }
    try {
      if (source === "wasapi" && window.opxyDesktop?.platform === "win32") {
        await window.opxyDesktop.startWasapiBridge();
        addDiagnostic("Packaged Windows WASAPI helper started.");
      }
      await closeSoundEnhancerMonitor();
      const previous = audioAnalyzerRef.current;
      if (previous) await previous.close();
      audioAnalyzerRef.current = null;

      const analyzer = source === "wasapi"
        ? await WindowsWasapiBridgeAnalyzer.connect()
        : await USBAudioAnalyzer.connect(selectedAudioId || undefined, selectedInput?.label);
      audioAnalyzerRef.current = analyzer;
      if (source === "chrome" && analyzer instanceof USBAudioAnalyzer) {
        analyzer.setSoundEnhancer(soundEnhancerPreset);
      }
      analyzer.onDisconnect = () => {
        if (audioAnalyzerRef.current !== analyzer) return;
        const failureReason = analyzer instanceof WindowsWasapiBridgeAnalyzer && analyzer.lastError
          ? analyzer.lastError
          : "No further bridge error details were reported.";
        audioAnalyzerRef.current = null;
        void analyzer.close().catch((error: unknown) => {
          addDiagnostic(`Could not close disconnected audio analyzer: ${diagnosticError(error)}`);
        });
        setAudioMonitoring(false);
        setAudioCaptureSource(null);
        setAudioSnapshot(emptyAudioSnapshot());
        void closeSoundEnhancerMonitor().catch((error: unknown) => {
          addDiagnostic(`Could not close sound enhancer monitor after input disconnect: ${diagnosticError(error)}`);
        });
        if (source === "wasapi" && window.opxyDesktop?.platform === "win32") {
          void window.opxyDesktop.stopWasapiBridge().catch((error: unknown) => {
            addDiagnostic(`Could not stop packaged WASAPI helper: ${diagnosticError(error)}`);
          });
        }
        setSettingsMessage(source === "wasapi"
          ? `Windows WASAPI bridge stopped responding: ${failureReason}`
          : "USB audio input disconnected. Reconnect it and restart analysis.");
        if (source === "wasapi") setAudioDeviceMessage(`WASAPI bridge stopped: ${failureReason}`);
        addDiagnostic(source === "wasapi"
          ? `Windows WASAPI bridge stopped responding: ${failureReason}`
          : "Audio input track ended unexpectedly.");
        flashFeedback("AUDIO LOST");
      };
      const snapshot = analyzer.read();
      const captureInfo = analyzer.diagnostics;
      addDiagnostic(`Audio capture opened: ${formatAudioDiagnostics(captureInfo)}`);
      addDiagnostic(
        `Initial audio levels: channels=${snapshot.inputChannels}; maxRms=${Math.max(0, ...snapshot.channels.map((channel) => channel.rms)).toFixed(5)}`,
      );
      setAudioSnapshot(snapshot);
      setAudioMonitoring(true);
      setAudioCaptureSource(source);
      if (source === "wasapi") {
        setAudioDeviceMessage(`Windows WASAPI bridge · ${captureInfo.trackChannels} channels · ${captureInfo.trackSampleRate} Hz.`);
      } else {
        try {
          const devices = await listAudioInputs();
          setAudioInputs(devices);
          const actualDeviceId = analyzer.deviceId;
          if (actualDeviceId) setSelectedAudioId(actualDeviceId);
          const activeDevice = devices.find((device) => device.deviceId === actualDeviceId);
          setAudioDeviceMessage(
            `Capturing ${activeDevice?.label || "system default input"} · Chrome reports ${snapshot.inputChannels} channel(s).`,
          );
        } catch (error) {
          setAudioDeviceMessage(`Audio is active, but Chrome could not list inputs: ${audioErrorText(error)}`);
        }
      }

      setSettingsMessage(
        snapshot.inputChannels >= 8
          ? `${source === "wasapi" ? "Windows WASAPI bridge" : "Audio input"} detected eight channels. Route OP-XY tracks to separate USB channels for per-track analysis.`
          : `Only ${snapshot.inputChannels} input channel(s) are available. Confirm OP-XY System → USB is set to 8-channel output and refresh inputs.`,
      );
      if (source === "wasapi" && soundEnhancerPreset !== "off") {
        try {
          await openSoundEnhancerMonitor(soundEnhancerPreset);
          setSettingsMessage(
            `${snapshot.inputChannels} channel(s) analyzed by Windows WASAPI. ${soundEnhancerPreset.toUpperCase()} processing is monitored separately through the computer's default audio output; use headphones.`,
          );
        } catch (error) {
          setSoundEnhancerPreset("off");
          const detail = audioErrorText(error);
          addDiagnostic(`Sound enhancer monitor failed: ${diagnosticError(error)}`);
          setSettingsMessage(`Audio analysis is active, but the sound enhancer could not open its audio monitor: ${detail}`);
          flashFeedback("FX ERROR");
        }
      } else if (source === "chrome" && soundEnhancerPreset !== "off") {
        setSettingsMessage(
          `${snapshot.inputChannels} input channel(s) detected. ${soundEnhancerPreset.toUpperCase()} processing is monitored through the computer's default audio output; use headphones.`,
        );
      }
    } catch (error) {
      try {
        await closeSoundEnhancerMonitor();
      } catch (closeError) {
        addDiagnostic(`Could not close sound enhancer monitor after capture failure: ${diagnosticError(closeError)}`);
      }
      if (source === "wasapi" && window.opxyDesktop?.platform === "win32") {
        try {
          await window.opxyDesktop.stopWasapiBridge();
        } catch (stopError) {
          addDiagnostic(`Could not stop packaged WASAPI helper: ${diagnosticError(stopError)}`);
        }
      }
      setAudioMonitoring(false);
      setAudioCaptureSource(null);
      const detail = audioErrorText(error);
      addDiagnostic(`Audio capture failed: ${diagnosticError(error)}`);
      setAudioDeviceMessage(source === "wasapi"
        ? `Could not connect to Windows WASAPI bridge: ${detail}`
        : `Could not open the selected input: ${detail}`);
      setSettingsMessage(`Could not start audio analysis: ${detail}`);
      flashFeedback("AUDIO ERROR");
    } finally {
      setAudioBusy(false);
    }
  }

  async function stopAudioMonitor() {
    const analyzer = audioAnalyzerRef.current;
    const soundEnhancerAnalyzer = soundEnhancerAnalyzerRef.current;
    const stoppedSource = audioCaptureSource;
    audioAnalyzerRef.current = null;
    soundEnhancerAnalyzerRef.current = null;
    setAudioMonitoring(false);
    setAudioCaptureSource(null);
    setAudioSnapshot(emptyAudioSnapshot());
    addDiagnostic("Audio monitoring stopped by user.");
    try {
      if (analyzer) await analyzer.close();
      if (soundEnhancerAnalyzer) await soundEnhancerAnalyzer.close();
      if (stoppedSource === "wasapi" && window.opxyDesktop?.platform === "win32") {
        await window.opxyDesktop.stopWasapiBridge();
      }
      setSettingsMessage("USB audio analysis stopped.");
    } catch (error) {
      setSettingsMessage(`Could not stop audio input cleanly: ${errorText(error)}`);
    }
  }

  async function copyDiagnostics() {
    let permission = "unknown";
    try {
      permission = (await navigator.permissions.query({ name: "microphone" as PermissionName })).state;
    } catch {
      permission = "not reported";
    }

    const selectedInput = audioInputs.find((device) => device.deviceId === selectedAudioId);
    const currentSnapshot = audioAnalyzerRef.current?.read() ?? audioSnapshot;
    const currentLevels = currentSnapshot.channels
      .map((channel, index) => `ch${index + 1}=${channel.rms.toFixed(5)}`)
      .join(" ");
    const report = [
      `secureContext=${window.isSecureContext}`,
      `WebAudio=${Boolean(window.AudioContext)}`,
      `getUserMedia=${Boolean(navigator.mediaDevices?.getUserMedia)}`,
      `microphonePermission=${permission}`,
      `selectedInput=${selectedInput?.label || "system default"}`,
      `audioMonitoring=${audioMonitoring}`,
      `audioCaptureSource=${audioCaptureSource || "stopped"}`,
      `soundEnhancerPreset=${soundEnhancerPreset}`,
      `soundEnhancerMonitor=${Boolean(soundEnhancerAnalyzerRef.current)}`,
      `spectrumResolution=${currentSnapshot.spectrumResolution || "unknown"}`,
      `inputChannels=${currentSnapshot.inputChannels}`,
      `channelRms=${currentLevels}`,
      `audioStatus=${audioDeviceMessage}`,
      `midiOutput=${output ? `${output.name || "unnamed"} (${output.state})` : "not connected"}`,
      "",
      ...diagnosticLog,
    ].join("\n");

    try {
      if (window.opxyDesktop?.copyText) {
        await window.opxyDesktop.copyText(report);
      } else {
        if (!navigator.clipboard?.writeText) throw new Error("Clipboard access is unavailable in this browser context.");
        await navigator.clipboard.writeText(report);
      }
      setSettingsMessage("Diagnostic report copied. Paste it into the chat.");
    } catch (error) {
      setSettingsMessage(`Could not copy diagnostics: ${errorText(error)} Select the log below and copy it manually.`);
      addDiagnostic(`Copy diagnostics failed: ${diagnosticError(error)}`);
    }
  }

  function updateTrack(trackId: number, patch: Partial<TrackSettingsMap[number]>) {
    setTrackSettings((current) => ({
      ...current,
      [trackId]: { ...current[trackId], ...patch },
    }));
  }

  function updateTrackCC(trackId: number, slot: number, patch: Partial<TrackCCControl>) {
    if (patch.cc !== undefined && patch.cc !== null && isReservedTrackCC(patch.cc)) {
      setSettingsMessage(
        `CC ${patch.cc} is reserved for volume, pan, mute, global OP-XY, or MIDI channel controls.`,
      );
      return;
    }
    setTrackSettings((current) => ({
      ...current,
      [trackId]: {
        ...current[trackId],
        controls: current[trackId].controls.map((control, index) => (
          index === slot ? { ...control, ...patch } : control
        )),
      },
    }));
  }

  function makeItSound() {
    if (!audioAnalyzerRef.current && !audioBusy && !audioAutoStartAttemptedRef.current) {
      audioAutoStartAttemptedRef.current = true;
      const source = window.opxyDesktop?.platform === "win32" ? "wasapi" : "chrome";
      addDiagnostic(`Starting ${source} audio analysis from the Make it sound button.`);
      void startAudioMonitor(source);
    }

    if (!output) {
      flashFeedback("MIDI IN SETUP");
      setSettingsMessage("Connect and select the OP-XY MIDI output before making sound.");
      addDiagnostic("Make it sound pressed, but no connected MIDI output is selected.");
      return;
    }
    const analyzer = audioAnalyzerRef.current;
    const snapshot = analyzer?.read() ?? emptyAudioSnapshot();
    const fullAudioAnalysis = Boolean(analyzer && snapshot.inputChannels >= 8);
    const audioStatus = fullAudioAnalysis
      ? "Eight-channel audio analysis applied."
      : analyzer
        ? `Only ${snapshot.inputChannels} input channel(s) are active; available channels guide their tracks, others use random values.`
        : "Audio capture is unavailable; this pass uses randomized values without spectrum guidance.";

    const randomizedSettings: TrackSettingsMap = { ...trackSettings };
    for (const track of TRACKS) {
      const feature = snapshot.channels[track.id - 1] ?? EMPTY_FEATURE;
      randomizedSettings[track.id] = {
        ...trackSettings[track.id],
        controls: trackSettings[track.id].controls.map((control) => ({
          ...control,
          value: control.cc === null
            ? control.value
            : createAudioDrivenCCValues([feature])[0],
        })),
      };
    }
    setTrackSettings(randomizedSettings);

    const randomizedEqValue = eqEnabled
      ? createAudioDrivenCCValues([averageAudioFeature(snapshot.channels)])[0]
      : null;
    if (randomizedEqValue !== null) setEqValue(randomizedEqValue);
    const sent = midiControllerRef.current?.sendControls(output, randomizedSettings, randomizedEqValue) ?? false;
    if (sent) {
      flashFeedback(fullAudioAnalysis ? "SOUND MORPHED" : "RANDOMIZED");
      setSettingsMessage(`${audioStatus} Updated per-track MIDI controls. No notes were generated or sent.`);
      addDiagnostic(`Button press randomized per-track controls; audioMode=${fullAudioAnalysis ? "8-channel spectrum" : "random fallback"}; output=${output.name || "unnamed"}`);
    }
  }

  function updateChannelCount(trackId: number, value: number) {
    const bounded = Math.max(1, Math.min(16, value || 1));
    updateTrack(trackId, { channel: bounded });
  }

  const maxLevel = Math.max(0, ...audioSnapshot.channels.map((channel) => channel.rms));

  return (
    <main className={`one-button-shell ${audioMonitoring ? "is-listening" : ""} ${maxLevel > 0.015 ? "has-signal" : ""}`}>
      <FrequencyVisualizer snapshot={audioSnapshot} />
      <button
        type="button"
        className={`sound-button ${feedback ? "is-active" : ""}`}
        aria-label="Make it sound. Press and hold for settings."
        onPointerDown={beginHold}
        onPointerUp={endHold}
        onPointerLeave={endHold}
        onPointerCancel={endHold}
        onContextMenu={(event) => event.preventDefault()}
        onClick={handleButtonClick}
      >
        <span className="sound-button-core" aria-hidden="true" />
        <span className="sound-button-center">
          <span className="sound-symbol" aria-hidden="true">XY</span>
          <span className="sound-label">{feedback || "MAKE IT SOUND"}</span>
          <span className="sound-spectrum" aria-hidden="true">
            {audioSnapshot.channels.map((channel, index) => (
              <i
                key={index}
                style={{ height: `${Math.max(3, Math.min(22, channel.rms * 650))}px` }}
              />
            ))}
          </span>
          <span className="sound-hint">TAP START · HOLD SETTINGS</span>
        </span>
      </button>

      {settingsOpen && (
        <div
          className="settings-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSettingsOpen(false);
          }}
        >
          <section className="settings-sheet" role="dialog" aria-modal="true" aria-labelledby="settings-title">
            <header className="settings-header">
              <div>
                <span className="settings-eyebrow">MAKE IT SOUND</span>
                <h1 id="settings-title">Settings</h1>
              </div>
              <button type="button" className="settings-close" aria-label="Close settings" onClick={() => setSettingsOpen(false)}>
                ×
              </button>
            </header>

            <p className="settings-instructions">
              Hold the main button to open this panel. Choose MIDI and USB audio here; the home screen stays a single button.
            </p>

            <section className="settings-section">
              <div className="settings-section-heading">
                <span>01</span>
                <h2>MIDI output</h2>
              </div>
              <div className="settings-device-row">
                <label className="settings-field">
                  <span>OUTPUT DEVICE</span>
                  <select
                    value={selectedOutputId}
                    onChange={(event) => setSelectedOutputId(event.target.value)}
                  >
                    <option value="">Select MIDI output</option>
                    {outputs.map((candidate) => (
                      <option key={candidate.id} value={candidate.id} disabled={candidate.state !== "connected"}>
                        {candidate.name || "Unnamed MIDI output"}{candidate.state !== "connected" ? " · disconnected" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" className="settings-action" onClick={connectMidi}>
                  {access ? "REFRESH" : "CONNECT MIDI"}
                </button>
              </div>
            </section>

            <section className="settings-section">
              <div className="settings-section-heading">
                <span>02</span>
                <h2>Listen to the OP-XY</h2>
              </div>
              <p className="settings-help">
                Set OP-XY System → USB to configurable 8-channel audio and route each synth track to its own USB channel.
                Select its audio input and start audio analysis. The Windows desktop app starts its bundled WASAPI
                helper automatically; in a browser, run opxy-wasapi-bridge.ps1 manually if only stereo is exposed.
              </p>
              <div className="settings-device-row">
                <label className="settings-field">
                  <span>USB AUDIO INPUT</span>
                  <select
                    value={selectedAudioId}
                    disabled={audioMonitoring || audioBusy}
                    onChange={(event) => setSelectedAudioId(event.target.value)}
                  >
                    <option value="">System default input</option>
                    {audioInputs.filter((device) => device.deviceId).map((device, index) => (
                      <option
                        key={`${device.deviceId}-${index}`}
                        value={device.deviceId}
                      >
                        {device.label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="settings-actions-group">
                  <button
                    type="button"
                    className="settings-action"
                    disabled={audioDevicesBusy}
                    onClick={() => { void refreshAudioInputs(); }}
                  >
                    {audioDevicesBusy ? "SCANNING…" : "REFRESH INPUTS"}
                  </button>
                  <button
                    type="button"
                    className={`settings-action ${audioMonitoring && audioCaptureSource === "chrome" ? "is-active" : ""}`}
                    disabled={audioBusy}
                    onClick={() => {
                      void (audioMonitoring && audioCaptureSource === "chrome"
                        ? stopAudioMonitor()
                        : startAudioMonitor("chrome"));
                    }}
                  >
                    {audioBusy ? "WAIT…" : audioMonitoring && audioCaptureSource === "chrome" ? "STOP AUDIO TEST" : "START AUDIO TEST"}
                  </button>
                </div>
              </div>
              {windowsAudioBridgeAvailable && (
                <div className="settings-actions-group">
                  <button
                    type="button"
                    className={`settings-action ${audioMonitoring && audioCaptureSource === "wasapi" ? "is-active" : ""}`}
                    disabled={audioBusy}
                    onClick={() => {
                      void (audioMonitoring && audioCaptureSource === "wasapi"
                        ? stopAudioMonitor()
                        : startAudioMonitor("wasapi"));
                    }}
                  >
                    {audioBusy && audioCaptureSource === "wasapi"
                      ? "WAIT…"
                      : audioMonitoring && audioCaptureSource === "wasapi"
                        ? "STOP WINDOWS TEST"
                        : "USE WINDOWS 8-CHANNEL CAPTURE"}
                  </button>
                </div>
              )}
              <p className="audio-device-message" role="status" aria-live="polite">{audioDeviceMessage}</p>
              <div className={`audio-channel-status ${audioSnapshot.inputChannels >= 8 && maxLevel > 0.001 ? "channels-ready" : ""}`}>
                {audioMonitoring
                  ? `${audioSnapshot.inputChannels} input channel(s) · ${audioSnapshot.inputChannels >= 8 ? "8-channel input" : "8 required"} · ${maxLevel > 0.001 ? "signal detected" : "no signal detected — check OP-XY routing/volume"}`
                  : "No active audio stream. Start the audio test to capture the synth."}
              </div>
              <p className="frequency-key">
                {audioSnapshot.spectrumResolution === "3-band"
                  ? "Older WASAPI bridge format detected: the five visual layers are approximated from low / mid / high bands."
                  : "Per channel: spectral centroid, RMS level, and low / mid / high energy."}
              </p>
              <div className="audio-readouts">
                {TRACKS.map((track, index) => {
                  const feature = audioSnapshot.channels[index];
                  const available = index < audioSnapshot.inputChannels;
                  return (
                    <div className="audio-readout" key={track.id}>
                      <span className="audio-readout-id">{String(track.id).padStart(2, "0")}</span>
                      <span className="audio-readout-name">{track.name}</span>
                      <span className="audio-readout-value">
                        {available && feature.centroidHz > 0 ? `${(feature.centroidHz / 1000).toFixed(1)} kHz` : "—"}
                      </span>
                      <span
                        className="audio-band-bars"
                        aria-label={`Low ${Math.round(feature.low * 100)}%, mid ${Math.round(feature.mid * 100)}%, high ${Math.round(feature.high * 100)}%`}
                        title={`Low ${Math.round(feature.low * 100)}% · Mid ${Math.round(feature.mid * 100)}% · High ${Math.round(feature.high * 100)}%`}
                      >
                        <i className="low-band" style={{ height: `${Math.max(1, feature.low * 18)}px` }} />
                        <i className="mid-band" style={{ height: `${Math.max(1, feature.mid * 18)}px` }} />
                        <i className="high-band" style={{ height: `${Math.max(1, feature.high * 18)}px` }} />
                      </span>
                      <span className="audio-meter">
                        <i style={{ width: `${available ? Math.min(100, feature.rms * 500) : 0}%` }} />
                      </span>
                    </div>
                  );
                })}
              </div>
              <details className="diagnostic-panel">
                <summary>Device diagnostics · {diagnosticLog.length} events</summary>
                <div className="diagnostic-content">
                  <p>Local-only log: device list, permissions, capture results, channel count, signal levels, and MIDI status.</p>
                  <button type="button" className="settings-action" onClick={() => { void copyDiagnostics(); }}>
                    COPY DIAGNOSTICS
                  </button>
                  <pre>{diagnosticLog.join("\n") || "No diagnostic events yet."}</pre>
                </div>
              </details>
            </section>

            <section className="settings-section">
              <div className="settings-section-heading">
                <span>03</span>
                <h2>Sound enhancer</h2>
              </div>
              <p className="settings-help">
                Soundgoodizer-inspired app-side processing: compression, tone shaping, and soft saturation. It affects
                only audio monitored through this app; it does not change OP-XY's internal sound or send MIDI effects.
                Processed audio plays through your computer's default output. Use headphones and avoid routing that
                output back into OP-XY.
              </p>
              <div className="sound-enhancer-options" role="group" aria-label="Sound enhancer preset">
                {([
                  ["off", "OFF"],
                  ["warm", "WARM"],
                  ["punch", "PUNCH"],
                  ["bright", "BRIGHT"],
                ] as const).map(([preset, label]) => (
                  <button
                    key={preset}
                    type="button"
                    className={`settings-action ${soundEnhancerPreset === preset ? "is-active" : ""}`}
                    aria-pressed={soundEnhancerPreset === preset}
                    disabled={audioBusy}
                    onClick={() => { void selectSoundEnhancer(preset); }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="sound-enhancer-status" role="status">
                {SOUND_ENHANCER_DESCRIPTIONS[soundEnhancerPreset]}{" "}
                {soundEnhancerPreset !== "off" &&
                  (audioMonitoring ? "Processed monitor is active." : "Select it, then start audio capture to hear it.")}
              </p>
            </section>

            <section className="settings-section">
              <div className="settings-section-heading">
                <span>04</span>
                <h2>Eight track controls</h2>
              </div>
              <p className="settings-help">
                CC 46 is the documented track parameter; the other three slots accept custom CC numbers supported by your OP-XY setup. Active values randomize on every press from that track’s sound.
              </p>
              <label className="eq-toggle">
                <input type="checkbox" checked={eqEnabled} onChange={(event) => setEqEnabled(event.target.checked)} />
                <span>Randomize documented EQ · CC 90 · MIDI channels 1–4 · last value {eqValue}</span>
              </label>
              <div className="track-settings-table">
                <div className="track-settings-table-head">
                  <span>TRACK</span>
                  <span>MIDI CH</span>
                  <span>VOL</span>
                  <span>PAN</span>
                  <span>CC A</span>
                  <span>CC B</span>
                  <span>CC C</span>
                  <span>CC D</span>
                </div>
                {TRACKS.map((track) => {
                  const configuration = trackSettings[track.id];
                  return (
                    <div className="track-settings-row" key={track.id}>
                      <span className="track-settings-name">
                        <i className={track.role} />{track.name}
                      </span>
                      <label className="sr-only" htmlFor={`channel-${track.id}`}>MIDI channel for {track.name}</label>
                      <input
                        id={`channel-${track.id}`}
                        type="number"
                        min={1}
                        max={16}
                        value={configuration.channel}
                        onChange={(event) => updateChannelCount(track.id, Number(event.target.value))}
                      />
                      <label className="sr-only" htmlFor={`volume-${track.id}`}>Volume for {track.name}</label>
                      <input
                        id={`volume-${track.id}`}
                        type="number"
                        min={0}
                        max={127}
                        value={configuration.volume}
                        onChange={(event) => updateTrack(track.id, { volume: clamp(Number(event.target.value) || 0, 0, 127) })}
                      />
                      <label className="sr-only" htmlFor={`pan-${track.id}`}>Pan for {track.name}</label>
                      <input
                        id={`pan-${track.id}`}
                        type="number"
                        min={0}
                        max={127}
                        value={configuration.pan}
                        onChange={(event) => updateTrack(track.id, { pan: clamp(Number(event.target.value) || 0, 0, 127) })}
                      />
                      {configuration.controls.map((control, index) => (
                        <label className="track-cc-control" key={`${track.id}-${index}`}>
                          <span className="sr-only">CC {String.fromCharCode(65 + index)} for {track.name}</span>
                          <input
                            type="number"
                            min={0}
                            max={127}
                            placeholder={index === 0 ? "46" : "off"}
                            value={control.cc ?? ""}
                            onChange={(event) => {
                              const raw = event.target.value;
                              updateTrackCC(
                                track.id,
                                index,
                                { cc: raw === "" ? null : clamp(Number(raw), 0, 127) },
                              );
                            }}
                          />
                          <output aria-label={`CC ${String.fromCharCode(65 + index)} value for ${track.name}`}>
                            {control.cc === null ? "—" : control.value}
                          </output>
                        </label>
                      ))}
                    </div>
                  );
                })}
              </div>
            </section>

            <p className="settings-message" role="status">{settingsMessage}</p>
          </section>
        </div>
      )}
    </main>
  );
}

export default App;
