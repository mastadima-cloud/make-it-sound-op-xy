import { useEffect, useRef } from "react";
import type { AudioSnapshot } from "./audio";

type FrequencyBand = "low" | "mid" | "high";

const BANDS: ReadonlyArray<{
  name: FrequencyBand;
  color: string;
  speed: number;
  thickness: number;
}> = [
  { name: "low", color: "215,244,90", speed: 0.12, thickness: 3.2 },
  { name: "mid", color: "93,220,211", speed: 0.2, thickness: 2.2 },
  { name: "high", color: "199,132,255", speed: 0.31, thickness: 1.4 },
];

interface FrequencyVisualizerProps {
  snapshot: AudioSnapshot;
  pulse: number;
}

export default function FrequencyVisualizer({ snapshot, pulse }: FrequencyVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const snapshotRef = useRef(snapshot);
  const pulseTimeRef = useRef(Number.NEGATIVE_INFINITY);
  const previousPulseRef = useRef(pulse);

  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);

  useEffect(() => {
    if (pulse !== previousPulseRef.current) {
      pulseTimeRef.current = performance.now();
      previousPulseRef.current = pulse;
    }
  }, [pulse]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    let width = 0;
    let height = 0;
    let frame = 0;
    const startTime = performance.now();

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
      context.clearRect(0, 0, width, height);
      const elapsed = (time - startTime) / 1000;
      const channels = snapshotRef.current.channels.slice(0, snapshotRef.current.inputChannels);
      const centerX = width / 2;
      const centerY = height / 2;
      const maxRadius = Math.hypot(width, height) * 0.76;
      const pulseAge = (time - pulseTimeRef.current) / 1000;
      const impulse = Math.max(0, 1 - pulseAge / 2.5);
      const segments = 128;

      for (let bandIndex = 0; bandIndex < BANDS.length; bandIndex += 1) {
        const band = BANDS[bandIndex];
        const weightedEnergy = channels.reduce(
          (sum, channel) => sum + channel.rms * channel[band.name],
          0,
        ) / Math.max(1, channels.length);
        const audioEnergy = Math.min(1, Math.sqrt(weightedEnergy) * 10);
        const energy = Math.max(audioEnergy, impulse * (0.72 - bandIndex * 0.1));
        if (energy < 0.01) continue;

        const glowRadius = maxRadius * (0.22 + ((elapsed * band.speed) % 0.72));
        const glow = context.createRadialGradient(centerX, centerY, 20, centerX, centerY, glowRadius);
        glow.addColorStop(0, `rgba(${band.color},${energy * 0.12})`);
        glow.addColorStop(0.48, `rgba(${band.color},${energy * 0.045})`);
        glow.addColorStop(1, `rgba(${band.color},0)`);
        context.fillStyle = glow;
        context.fillRect(0, 0, width, height);

        for (let wave = 0; wave < 3; wave += 1) {
          const phase = (elapsed * band.speed + wave / 3) % 1;
          const radius = 24 + phase * maxRadius;
          const opacity = energy * (1 - phase) * 0.78;
          if (opacity < 0.012) continue;

          context.beginPath();
          for (let segment = 0; segment <= segments; segment += 1) {
            const angle = (segment / segments) * Math.PI * 2;
            const channelIndex = Math.min(
              channels.length - 1,
              Math.floor((segment / segments) * channels.length),
            );
            const channel = channels[channelIndex];
            const localEnergy = channel
              ? Math.sqrt(channel.rms * channel[band.name])
              : 0;
            const waveShape = Math.sin(angle * 8 + elapsed * (1.4 + band.speed * 8));
            const radiusOffset = waveShape * localEnergy * (18 + energy * 42);
            const pointRadius = radius + radiusOffset;
            const x = centerX + Math.cos(angle) * pointRadius;
            const y = centerY + Math.sin(angle) * pointRadius;
            if (segment === 0) context.moveTo(x, y);
            else context.lineTo(x, y);
          }
          context.closePath();
          context.strokeStyle = `rgba(${band.color},${opacity})`;
          context.lineWidth = band.thickness + energy * 3.2;
          context.stroke();
        }
      }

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
