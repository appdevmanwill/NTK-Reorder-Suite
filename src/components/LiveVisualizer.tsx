import React, { useEffect, useRef } from 'react';
import {
  Activity,
  AudioWaveform,
  BarChart3,
  Disc,
  Gauge,
  Minus,
} from 'lucide-react';
import type { VisualizerStyle } from '../types';
import type { VisualizerFrame } from '../audio/soundEngineer';

interface LiveVisualizerProps {
  style: VisualizerStyle;
  onStyleChange: (next: VisualizerStyle) => void;
  active: boolean;
  isPaused: boolean;
  db: number;
  level: number;
  isClipping: boolean;
  getFrame: () => VisualizerFrame;
  compact?: boolean;
}

const VIZ_OPTIONS: Array<{ id: VisualizerStyle; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'waveform', label: 'Waveform', icon: AudioWaveform },
  { id: 'spectrum', label: 'Spectrum', icon: BarChart3 },
  { id: 'vu', label: 'LED VU', icon: Gauge },
  { id: 'oscilloscope', label: 'Ribbon', icon: Activity },
  { id: 'radial', label: 'Radial', icon: Disc },
  { id: 'minimal', label: 'Minimal', icon: Minus },
];

export const LiveVisualizer: React.FC<LiveVisualizerProps> = ({
  style,
  onStyleChange,
  active,
  isPaused,
  db,
  level,
  isClipping,
  getFrame,
  compact = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const waveHistoryRef = useRef<number[]>(new Array(96).fill(0.04));
  const peakCapsRef = useRef<number[]>(new Array(32).fill(0));
  const peakHoldDbRef = useRef<number>(-60);

  useEffect(() => {
    if (db > peakHoldDbRef.current) {
      peakHoldDbRef.current = db;
    } else {
      peakHoldDbRef.current = Math.max(-60, peakHoldDbRef.current - 0.35);
    }
  }, [db]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let rafId = 0;

    const renderFrame = () => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = canvas.getBoundingClientRect();
      const targetW = Math.max(160, Math.round(rect.width * dpr));
      const targetH = Math.max(40, Math.round(rect.height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const frame = active && !isPaused ? getFrame() : null;
      const instantLevel = frame ? Math.max(level, frame.level) : isPaused ? 0.04 : 0.02;

      const isDark = document.documentElement.classList.contains('dark');
      const primaryColor = isClipping ? '#EF4444' : active && !isPaused ? '#3B82F6' : isDark ? '#475569' : '#94A3B8';
      const glowColor = isClipping ? 'rgba(239,68,68,0.45)' : 'rgba(56,189,248,0.35)';

      if (style === 'waveform') {
        const hist = waveHistoryRef.current;
        if (active && !isPaused) {
          hist.shift();
          hist.push(Math.max(0.04, Math.min(1, instantLevel)));
        }
        const barW = w / hist.length;
        for (let i = 0; i < hist.length; i++) {
          const amp = hist[i];
          const barH = Math.max(4 * dpr, amp * (h * 0.86));
          const x = i * barW;
          const y = (h - barH) / 2;
          ctx.fillStyle = amp > 0.88 ? '#EF4444' : amp > 0.7 ? '#F59E0B' : primaryColor;
          ctx.beginPath();
          ctx.roundRect(x + 1, y, Math.max(2 * dpr, barW - 2.2), barH, 2 * dpr);
          ctx.fill();
        }
      } else if (style === 'spectrum') {
        const bars = 32;
        const caps = peakCapsRef.current;
        const barW = w / bars;
        for (let i = 0; i < bars; i++) {
          let val = 0.05;
          if (frame) {
            const binStart = Math.floor((i / bars) * (frame.frequency.length * 0.65));
            const binEnd = Math.max(binStart + 1, Math.floor(((i + 1) / bars) * (frame.frequency.length * 0.65)));
            let sum = 0;
            for (let b = binStart; b < binEnd; b++) sum += frame.frequency[b] || 0;
            val = Math.max(0.05, sum / ((binEnd - binStart) * 255));
          }
          caps[i] = val >= caps[i] ? val : Math.max(0.05, caps[i] - 0.015);
          const barH = val * (h - 8 * dpr);
          const x = i * barW;
          const y = h - barH;
          const grad = ctx.createLinearGradient(0, h, 0, 0);
          grad.addColorStop(0, '#2563EB');
          grad.addColorStop(0.65, '#38BDF8');
          grad.addColorStop(1, '#F59E0B');
          ctx.fillStyle = frame ? grad : primaryColor;
          ctx.beginPath();
          ctx.roundRect(x + 1.5, y, Math.max(3, barW - 3), barH, 2 * dpr);
          ctx.fill();

          // Peak cap
          const capY = h - caps[i] * (h - 8 * dpr) - 3 * dpr;
          ctx.fillStyle = caps[i] > 0.82 ? '#EF4444' : isDark ? '#E2E8F0' : '#0F172A';
          ctx.fillRect(x + 1.5, Math.max(0, capY), Math.max(3, barW - 3), 2 * dpr);
        }
      } else if (style === 'vu') {
        const segs = 28;
        const segW = w / segs;
        const activeSegs = Math.round(instantLevel * segs);
        for (let i = 0; i < segs; i++) {
          const lit = i < activeSegs && active && !isPaused;
          const ratio = i / segs;
          const onColor = ratio > 0.85 ? '#EF4444' : ratio > 0.65 ? '#F59E0B' : '#10B981';
          const offColor = isDark ? 'rgba(51,65,85,0.45)' : 'rgba(203,213,225,0.75)';
          ctx.fillStyle = lit ? onColor : offColor;
          ctx.beginPath();
          ctx.roundRect(i * segW + 2, h * 0.22, Math.max(3, segW - 4), h * 0.56, 3 * dpr);
          ctx.fill();
        }
      } else if (style === 'oscilloscope') {
        ctx.lineWidth = 2.4 * dpr;
        ctx.strokeStyle = primaryColor;
        ctx.shadowColor = glowColor;
        ctx.shadowBlur = frame ? 8 * dpr : 0;
        ctx.beginPath();
        const td = frame?.timeDomain;
        const len = td ? td.length : 64;
        for (let i = 0; i < len; i++) {
          const v = td ? (td[i] - 128) / 128 : 0;
          const x = (i / (len - 1)) * w;
          const y = h / 2 + v * (h * 0.44);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.shadowBlur = 0;
      } else if (style === 'radial') {
        const cx = w / 2;
        const cy = h / 2;
        const baseR = Math.min(w, h) * 0.22;
        const maxExtra = Math.min(w, h) * 0.22;
        const spikes = 36;
        for (let i = 0; i < spikes; i++) {
          const angle = (i / spikes) * Math.PI * 2 - Math.PI / 2;
          const binVal = frame
            ? (frame.frequency[Math.floor((i / spikes) * (frame.frequency.length * 0.5))] || 0) / 255
            : 0.08;
          const r2 = baseR + Math.max(0.06, binVal) * maxExtra;
          ctx.strokeStyle = binVal > 0.78 ? '#F59E0B' : primaryColor;
          ctx.lineWidth = 2.6 * dpr;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(angle) * baseR, cy + Math.sin(angle) * baseR);
          ctx.lineTo(cx + Math.cos(angle) * r2, cy + Math.sin(angle) * r2);
          ctx.stroke();
        }
      } else {
        // Minimal clean strip
        ctx.fillStyle = isDark ? '#1E293B' : '#E2E8F0';
        ctx.beginPath();
        ctx.roundRect(0, h * 0.36, w, h * 0.28, 999);
        ctx.fill();
        ctx.fillStyle = primaryColor;
        ctx.beginPath();
        ctx.roundRect(0, h * 0.36, Math.max(8 * dpr, w * instantLevel), h * 0.28, 999);
        ctx.fill();
      }

      if (active && !isPaused) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    renderFrame();
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [style, active, isPaused, level, isClipping, getFrame]);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
        <span className="truncate font-medium">
          {active
            ? isPaused
              ? 'Paused — ready to resume'
              : isClipping
                ? 'Peak clipping — lower mic boost'
                : level > 0.08
                  ? 'Clean voice signal active'
                  : 'Listening cleanly…'
            : 'Audio level preview'}
        </span>
        <span className="font-mono tabular-nums shrink-0">
          {active ? `${db} dB · Pk ${Math.round(peakHoldDbRef.current)} dB` : '-- dB'}
        </span>
      </div>

      <canvas
        ref={canvasRef}
        aria-label={`Live audio visualizer (${style})`}
        className={`w-full rounded-xl bg-white/70 dark:bg-slate-950/75 border border-slate-200/80 dark:border-slate-800/90 ${
          compact ? 'h-11' : style === 'minimal' ? 'h-9' : 'h-16 sm:h-20'
        }`}
      />

      {!compact && (
        <div
          role="group"
          aria-label="Visualizer style"
          className="flex items-center gap-1 overflow-x-auto no-scrollbar pt-0.5"
        >
          {VIZ_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const selected = style === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onStyleChange(opt.id)}
                className={`inline-flex items-center gap-1 px-2 py-1 min-h-[26px] rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  selected
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-500 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="w-3 h-3" aria-hidden="true" />
                {opt.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
