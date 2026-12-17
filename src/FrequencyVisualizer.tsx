import { useEffect, useRef } from "react";
import type { AudioSnapshot } from "./audio";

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
    let levels = new Float32Array(0);
    let peaks = new Float32Array(0);

    const resize = () => {
      const bounds = canvas.getBoundingClientRect();
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      width = bounds.width;
      height = bounds.height;
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

      const barCount = Math.max(36, Math.min(96, Math.floor(width / 18)));
      levels = new Float32Array(barCount);
      peaks = new Float32Array(barCount);
    };

    const sampleSpectrum = (position: number, channels: AudioSnapshot["channels"]) => {
      const lowIndex = Math.floor(position);
      const highIndex = Math.min(23, lowIndex + 1);
      const fraction = position - lowIndex;
      let total = 0;
      let activeChannels = 0;

      for (let channelIndex = 0; channelIndex < snapshotRef.current.inputChannels; channelIndex += 1) {
        const channel = channels[channelIndex];
        if (!channel || channel.rms < 0.001) continue;
        const low = channel.spectrum[lowIndex] ?? 0;
        const high = channel.spectrum[highIndex] ?? low;
        const magnitude = low + (high - low) * fraction;
        total += Math.sqrt(channel.rms * magnitude);
        activeChannels += 1;
      }

      return activeChannels > 0 ? Math.min(1, (total / activeChannels) * 10) : 0;
    };

    const draw = (time: number) => {
      const delta = previousTime ? Math.min((time - previousTime) / 1000, 0.05) : 1 / 60;
      previousTime = time;
      context.clearRect(0, 0, width, height);

      const channels = snapshotRef.current.channels;
      const activeChannels = channels
        .slice(0, snapshotRef.current.inputChannels)
        .filter((channel) => channel.rms >= 0.001).length;
      const barCount = levels.length;
      const centerY = height * 0.54;
      const barWidth = width / barCount;
      const strokeWidth = Math.max(2, barWidth * 0.48);
      const gradient = context.createLinearGradient(0, 0, width, 0);
      gradient.addColorStop(0, "#d7f45a");
      gradient.addColorStop(0.38, "#63ddd0");
      gradient.addColorStop(0.7, "#7596ff");
      gradient.addColorStop(1, "#d395ff");

      context.globalCompositeOperation = "lighter";
      context.lineCap = "round";
      context.strokeStyle = gradient;
      context.shadowBlur = 12;
      context.shadowColor = "rgba(133, 211, 199, 0.35)";
      context.lineWidth = strokeWidth;

      for (let index = 0; index < barCount; index += 1) {
        const position = (index / Math.max(1, barCount - 1)) * 23;
        const measured = sampleSpectrum(position, channels);
        const idleMotion = 0.14 + (Math.sin(time * 0.0007 + index * 0.31) + 1) * 0.25;
        const target = activeChannels > 0 ? measured : idleMotion;
        const easing = target > levels[index] ? 0.42 : 0.12;
        levels[index] += (target - levels[index]) * easing;
        peaks[index] = Math.max(levels[index], peaks[index] - delta * 0.24);

        const amplitude = height * (0.04 + levels[index] * 0.64);
        const x = (index + 0.5) * barWidth;
        context.beginPath();
        context.moveTo(x, centerY - amplitude);
        context.lineTo(x, centerY + amplitude);
        context.stroke();

        const peakY = centerY - height * (0.04 + peaks[index] * 0.64);
        context.globalAlpha = 0.28;
        context.fillStyle = gradient;
        context.fillRect(x - strokeWidth / 2, peakY - 1, strokeWidth, 2);
        context.fillRect(x - strokeWidth / 2, centerY * 2 - peakY - 1, strokeWidth, 2);
        context.globalAlpha = 1;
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
