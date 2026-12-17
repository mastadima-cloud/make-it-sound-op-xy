import { useEffect, useRef } from "react";
import { getFrequencyLayerLevels, type AudioSnapshot } from "./audio";

const LAYERS = [
  { color: "215,244,90", baseline: 0.84, speed: 0.28 },
  { color: "105,223,174", baseline: 0.67, speed: 0.43 },
  { color: "93,220,211", baseline: 0.5, speed: 0.62 },
  { color: "115,154,255", baseline: 0.33, speed: 0.86 },
  { color: "199,132,255", baseline: 0.16, speed: 1.12 },
];

interface FrequencyVisualizerProps {
  snapshot: AudioSnapshot;
}

export default function FrequencyVisualizer({ snapshot }: FrequencyVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const snapshotRef = useRef(snapshot);

  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    let width = 0;
    let height = 0;
    let frame = 0;
    let previousTime = 0;
    const levels = new Float32Array(LAYERS.length);
    const peaks = new Float32Array(LAYERS.length);

    const resize = () => {
      const bounds = canvas.getBoundingClientRect();
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      width = bounds.width;
      height = bounds.height;
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    };

    const draw = (time: number) => {
      const delta = previousTime ? Math.min((time - previousTime) / 1000, 0.05) : 1 / 60;
      previousTime = time;
      context.clearRect(0, 0, width, height);

      const snapshot = snapshotRef.current;
      const channels = snapshot.channels.slice(0, snapshot.inputChannels);
      const channelLayers = channels.map((channel) => (
        getFrequencyLayerLevels({ inputChannels: 1, channels: [channel] })
      ));
      const measuredLayers = getFrequencyLayerLevels(snapshot);
      const pointCount = Math.max(100, Math.min(240, Math.floor(width / 5)));

      context.globalCompositeOperation = "lighter";
      context.lineCap = "round";
      context.lineJoin = "round";

      for (let layerIndex = 0; layerIndex < LAYERS.length; layerIndex += 1) {
        const layer = LAYERS[layerIndex];
        const target = measuredLayers[layerIndex];
        const attack = 1 - Math.exp(-delta * 15);
        const release = 1 - Math.exp(-delta * 4);
        levels[layerIndex] += (target - levels[layerIndex]) * (target > levels[layerIndex] ? attack : release);
        peaks[layerIndex] = Math.max(levels[layerIndex], peaks[layerIndex] - delta * 0.3);
        if (levels[layerIndex] < 0.004) continue;

        const baseline = height * layer.baseline;
        const energy = levels[layerIndex];
        const amplitude = height * (0.008 + energy * 0.18);
        const phase = time * 0.001 * layer.speed;
        const color = `rgba(${layer.color},`;
        const makeWave = (offset: number, strength: number) => {
          context.beginPath();
          for (let point = 0; point <= pointCount; point += 1) {
            const position = point / pointCount;
            const channelIndex = Math.min(
              channels.length - 1,
              Math.floor(position * channels.length),
            );
            const localEnergy = channelLayers[channelIndex]?.[layerIndex] ?? energy;
            const localAmplitude = amplitude * (0.32 + localEnergy * 0.68) * strength;
            const wave = (
              Math.sin(position * Math.PI * 2 * (1.4 + layerIndex * 0.55) + phase + offset) * 0.68
              + Math.sin(position * Math.PI * 2 * (3.1 + layerIndex * 0.75) - phase * 1.3 + offset) * 0.32
            );
            const y = baseline + wave * localAmplitude;
            const x = position * width;
            if (point === 0) context.moveTo(x, y);
            else context.lineTo(x, y);
          }
        };

        makeWave(0, 1);
        context.strokeStyle = `${color}${Math.min(0.82, 0.2 + energy * 0.8)})`;
        context.lineWidth = 1.5 + energy * 5;
        context.shadowBlur = 12 + energy * 26;
        context.shadowColor = `${color}${Math.min(0.7, 0.2 + energy * 0.6)})`;
        context.stroke();

        makeWave(0.9, 0.58);
        context.strokeStyle = `${color}${Math.min(0.4, 0.08 + energy * 0.35)})`;
        context.lineWidth = 1 + energy * 2.4;
        context.shadowBlur = 0;
        context.stroke();

        const peakY = baseline - height * peaks[layerIndex] * 0.18;
        context.fillStyle = `${color}${Math.min(0.6, 0.16 + energy * 0.5)})`;
        context.fillRect(width * 0.035, peakY, width * 0.018, 2);
      }

      context.globalCompositeOperation = "source-over";
      context.shadowBlur = 0;
      frame = window.requestAnimationFrame(draw);
    };

    resize();
    window.addEventListener("resize", resize);
    frame = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={canvasRef} className="frequency-visualizer" aria-hidden="true" />;
}
