import React, { useRef, useState } from 'react';
import {
  Activity,
  BookmarkPlus,
  CircleDot,
  HelpCircle,
  LayoutGrid,
  RotateCcw,
  Sliders,
  SlidersVertical,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  CustomStudioPreset,
  EqSettings,
  EqVisualStyle,
  StemLevels,
  StudioPresetId,
} from '../types';
import { clampEqGain, createStudioPreset, STUDIO_PRESETS } from '../audio/audioMath';

interface EqualizerConsoleProps {
  settings: EqSettings;
  eqStyle: EqVisualStyle;
  onEqStyleChange: (next: EqVisualStyle) => void;
  onChange: (next: EqSettings) => void;
  customPresets?: CustomStudioPreset[];
  liveStemLevels?: StemLevels;
  onSaveCustomPreset?: (name: string) => void;
  onLoadCustomPreset?: (preset: CustomStudioPreset) => void;
  onDeleteCustomPreset?: (id: string) => void;
  isRecording: boolean;
  isClipping?: boolean;
}

const PRESET_ORDER: StudioPresetId[] = [
  'office-voice',
  'cut-rumble',
  'soften-instruments',
  'broadcast',
  'flat',
];

const EQ_STYLES: Array<{
  id: EqVisualStyle;
  label: string;
  tip: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'knobs', label: 'Knobs', tip: 'Circular dials — drag up/down or scroll wheel', icon: CircleDot },
  { id: 'faders', label: 'Faders', tip: 'Vertical slide up/down console sliders', icon: SlidersVertical },
  { id: 'curve', label: 'Curve Graph', tip: 'Drag glowing points across the tone curve', icon: Activity },
  { id: 'simple', label: 'Simple 3-Tone', tip: 'Easy Bass · Voice · Treble for beginners', icon: Sparkles },
  { id: 'rack', label: 'LED Rack', tip: 'Click/drag illuminated vertical meter columns', icon: LayoutGrid },
  { id: 'classic', label: 'Classic', tip: 'Compact classic horizontal bars', icon: Sliders },
];

const RotaryKnob: React.FC<{
  label: string;
  role: string;
  value: number;
  onChange: (next: number) => void;
}> = ({ label, role, value, onChange }) => {
  const dragStartRef = useRef<{ y: number; startVal: number } | null>(null);
  const norm = (value - -18) / (12 - -18); // 0..1
  const deg = -135 + norm * 270;

  return (
    <div className="flex flex-col items-center gap-1.5 p-2 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800 select-none">
      <span className="text-[11px] font-mono font-semibold text-slate-800 dark:text-slate-100">{label}</span>
      <div
        role="slider"
        tabIndex={0}
        aria-label={`${label} ${role} knob`}
        aria-valuemin={-18}
        aria-valuemax={12}
        aria-valuenow={value}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragStartRef.current = { y: e.clientY, startVal: value };
        }}
        onPointerMove={(e) => {
          if (!dragStartRef.current) return;
          const dy = dragStartRef.current.y - e.clientY;
          onChange(clampEqGain(dragStartRef.current.startVal + dy * 0.18));
        }}
        onPointerUp={() => {
          dragStartRef.current = null;
        }}
        onDoubleClick={() => onChange(0)}
        onWheel={(e) => {
          e.preventDefault();
          onChange(clampEqGain(value + (e.deltaY < 0 ? 1 : -1)));
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
            e.preventDefault();
            onChange(clampEqGain(value + 0.5));
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
            e.preventDefault();
            onChange(clampEqGain(value - 0.5));
          }
        }}
        title="Drag up/down, scroll wheel, or double-click to reset to 0 dB"
        className="relative w-12 h-12 rounded-full bg-gradient-to-b from-slate-200 to-slate-300 dark:from-slate-700 dark:to-slate-900 border border-slate-300 dark:border-slate-600 shadow-inner flex items-center justify-center cursor-ns-resize focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 touch-none"
      >
        <svg viewBox="0 0 48 48" className="absolute inset-0 w-full h-full -rotate-[225deg] pointer-events-none">
          <circle
            cx="24"
            cy="24"
            r="20"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeDasharray="94 126"
            className="text-slate-300/60 dark:text-slate-800"
          />
          <circle
            cx="24"
            cy="24"
            r="20"
            fill="none"
            stroke="#3B82F6"
            strokeWidth="3"
            strokeLinecap="round"
            strokeDasharray={`${Math.max(4, norm * 94)} 126`}
          />
        </svg>
        <div
          className="w-8 h-8 rounded-full bg-white dark:bg-slate-800 border border-slate-300/80 dark:border-slate-600 shadow-sm flex items-start justify-center pt-1"
          style={{ transform: `rotate(${deg}deg)` }}
        >
          <span className="w-1 h-2.5 rounded-full bg-blue-600 dark:bg-sky-400" />
        </div>
      </div>
      <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300 font-medium">
        {value > 0 ? `+${value}` : value} dB
      </span>
      <span className="text-[10px] text-slate-400 dark:text-slate-500 truncate max-w-[78px]">{role}</span>
    </div>
  );
};

export const EqualizerConsole: React.FC<EqualizerConsoleProps> = ({
  settings,
  eqStyle,
  onEqStyleChange,
  onChange,
  customPresets = [],
  onSaveCustomPreset,
  onLoadCustomPreset,
  onDeleteCustomPreset,
  isRecording,
  isClipping = false,
}) => {
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [showPresetForm, setShowPresetForm] = useState(false);
  const [activeCurveBandId, setActiveCurveBandId] = useState<string | null>(null);
  const curveSvgRef = useRef<SVGSVGElement | null>(null);

  const handleBandChange = (bandId: string, gain: number) => {
    const nextBands = settings.bands.map((b) =>
      b.id === bandId ? { ...b, gain: clampEqGain(gain) } : b
    );
    onChange({ ...settings, bands: nextBands });
  };

  const applyPreset = (presetId: StudioPresetId) => {
    onChange(
      createStudioPreset(presetId, {
        inputGain: settings.inputGain,
        bakeLiveEq: settings.bakeLiveEq,
        headphoneMonitor: settings.headphoneMonitor,
        monitorVolume: settings.monitorVolume,
        autoGainControl: settings.autoGainControl,
        autoNormalizerEnabled: settings.autoNormalizerEnabled,
        normalizerTargetDb: settings.normalizerTargetDb,
        bypassProcessing: settings.bypassProcessing,
      })
    );
  };

  const applySimpleTone = (group: 'bass' | 'voice' | 'treble', db: number) => {
    const clamped = clampEqGain(db);
    const targetIds =
      group === 'bass'
        ? ['b60', 'b150']
        : group === 'voice'
          ? ['b1k', 'b2k5']
          : ['b6k', 'b12k'];
    onChange({
      ...settings,
      bands: settings.bands.map((b) => (targetIds.includes(b.id) ? { ...b, gain: clamped } : b)),
    });
  };

  const avgGroup = (ids: string[]) => {
    const matches = settings.bands.filter((b) => ids.includes(b.id));
    if (matches.length === 0) return 0;
    return Math.round((matches.reduce((s, b) => s + b.gain, 0) / matches.length) * 2) / 2;
  };

  return (
    <section
      aria-label="Live Sound Engineering Equalizer"
      className="pt-4 mt-4 border-t border-slate-200/80 dark:border-slate-800 space-y-4"
    >
      {/* Header + 6 Visual Style Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2">
          <Sliders className="w-4 h-4 text-blue-600 dark:text-sky-400" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            7-Band Equalizer
          </h3>
          <span
            title="Shape voice clarity, cut low rumble, or soften music in real time. Double-click any dial to reset to 0 dB."
            className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-help"
          >
            <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {onSaveCustomPreset && (
            <button
              type="button"
              onClick={() => setShowPresetForm((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 min-h-[30px] text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
              Save Preset
            </button>
          )}
          <button
            type="button"
            onClick={() => applyPreset('flat')}
            className="inline-flex items-center gap-1 px-2.5 py-1 min-h-[30px] text-xs font-medium text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            Flat 0 dB
          </button>
        </div>
      </div>

      {/* Save Custom Venue/Mic Preset Inline Form */}
      {showPresetForm && onSaveCustomPreset && (
        <div className="flex items-center gap-2 p-2.5 rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900/60">
          <input
            type="text"
            value={presetNameDraft}
            onChange={(e) => setPresetNameDraft(e.target.value)}
            placeholder="Name your preset (e.g. Main Hall · Clear Voice)"
            className="flex-1 min-h-[34px] px-2.5 py-1 text-xs rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
          />
          <button
            type="button"
            onClick={() => {
              if (!presetNameDraft.trim()) return;
              onSaveCustomPreset(presetNameDraft.trim());
              setPresetNameDraft('');
              setShowPresetForm(false);
            }}
            className="px-3 py-1.5 min-h-[34px] rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 cursor-pointer"
          >
            Save
          </button>
        </div>
      )}

      {/* 6 EQ Visual Styles Bar */}
      <div
        role="group"
        aria-label="Equalizer display style"
        className="flex items-center gap-1 overflow-x-auto no-scrollbar pb-0.5"
      >
        {EQ_STYLES.map((st) => {
          const Icon = st.icon;
          const active = eqStyle === st.id;
          return (
            <button
              key={st.id}
              type="button"
              title={st.tip}
              onClick={() => onEqStyleChange(st.id)}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[30px] rounded-lg text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                active
                  ? 'bg-slate-900 dark:bg-sky-500 text-white dark:text-slate-950 font-semibold'
                  : 'bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <Icon className="w-3 h-3" aria-hidden="true" />
              {st.label}
            </button>
          );
        })}
      </div>

      {/* Studio & Saved Custom Presets */}
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Studio EQ presets">
        {PRESET_ORDER.map((presetId) => {
          const preset = STUDIO_PRESETS[presetId];
          const active = settings.preset === presetId;
          return (
            <button
              key={presetId}
              type="button"
              onClick={() => applyPreset(presetId)}
              title={preset.description}
              className={`px-2.5 py-1 min-h-[30px] text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {preset.name}
            </button>
          );
        })}
        {customPresets.map((cp) => (
          <div key={cp.id} className="inline-flex items-center rounded-lg border border-blue-200 dark:border-blue-800/70 bg-blue-50/70 dark:bg-blue-950/30 overflow-hidden">
            <button
              type="button"
              onClick={() => onLoadCustomPreset?.(cp)}
              className="px-2.5 py-1 min-h-[30px] text-xs font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40 cursor-pointer"
            >
              {cp.name}
            </button>
            {onDeleteCustomPreset && (
              <button
                type="button"
                aria-label={`Delete preset ${cp.name}`}
                onClick={() => onDeleteCustomPreset(cp.id)}
                className="px-1.5 min-h-[30px] text-blue-500 hover:text-red-600 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            )}
          </div>
        ))}
      </div>

      {/* STYLE 1: Circular Rotary Knobs */}
      {eqStyle === 'knobs' && (
        <div className="grid grid-cols-3 sm:grid-cols-7 gap-2">
          {settings.bands.map((band) => (
            <RotaryKnob
              key={band.id}
              label={band.label}
              role={band.role}
              value={band.gain}
              onChange={(val) => handleBandChange(band.id, val)}
            />
          ))}
        </div>
      )}

      {/* STYLE 2: Vertical Up/Down Graphic Faders */}
      {eqStyle === 'faders' && (
        <div className="grid grid-cols-7 gap-1.5 sm:gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-950/80 border border-slate-200/80 dark:border-slate-800">
          {settings.bands.map((band) => {
            const pct = ((band.gain + 18) / 30) * 100;
            return (
              <div key={band.id} className="flex flex-col items-center gap-1.5 select-none">
                <span className="text-[10px] font-mono tabular-nums font-semibold text-blue-600 dark:text-sky-400">
                  {band.gain > 0 ? `+${band.gain}` : band.gain}
                </span>
                <div
                  role="slider"
                  tabIndex={0}
                  aria-label={`${band.label} vertical fader`}
                  aria-valuemin={-18}
                  aria-valuemax={12}
                  aria-valuenow={band.gain}
                  onPointerDown={(e) => {
                    const el = e.currentTarget;
                    el.setPointerCapture(e.pointerId);
                    const updateFromY = (clientY: number) => {
                      const rect = el.getBoundingClientRect();
                      const ratio = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
                      handleBandChange(band.id, -18 + ratio * 30);
                    };
                    updateFromY(e.clientY);
                    const onMove = (ev: PointerEvent) => updateFromY(ev.clientY);
                    const onUp = () => {
                      window.removeEventListener('pointermove', onMove);
                      window.removeEventListener('pointerup', onUp);
                    };
                    window.addEventListener('pointermove', onMove);
                    window.addEventListener('pointerup', onUp);
                  }}
                  onDoubleClick={() => handleBandChange(band.id, 0)}
                  className="relative w-7 h-32 rounded-full bg-slate-200 dark:bg-slate-800/90 border border-slate-300 dark:border-slate-700 cursor-ns-resize touch-none flex justify-center"
                >
                  <div
                    className="absolute bottom-0 w-full rounded-b-full bg-blue-500/25 dark:bg-sky-500/25 pointer-events-none"
                    style={{ height: `${pct}%` }}
                  />
                  <div
                    className="absolute w-6 h-3.5 rounded bg-slate-900 dark:bg-white border border-white dark:border-slate-900 shadow pointer-events-none -translate-y-1/2"
                    style={{ bottom: `calc(${pct}% - 7px)` }}
                  />
                </div>
                <span className="text-[10px] font-mono font-semibold text-slate-700 dark:text-slate-200">
                  {band.label.replace(' Hz', 'Hz')}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* STYLE 3: Interactive EQ Curve Graph */}
      {eqStyle === 'curve' && (
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/85 border border-slate-200/80 dark:border-slate-800">
          <svg
            ref={curveSvgRef}
            viewBox="0 0 700 170"
            className="w-full h-40 select-none touch-none"
            onPointerMove={(e) => {
              if (!activeCurveBandId || !curveSvgRef.current) return;
              const rect = curveSvgRef.current.getBoundingClientRect();
              const ratio = 1 - Math.max(0, Math.min(1, (e.clientY - rect.top - 12) / (rect.height - 24)));
              handleBandChange(activeCurveBandId, -18 + ratio * 30);
            }}
            onPointerUp={() => setActiveCurveBandId(null)}
            onPointerLeave={() => setActiveCurveBandId(null)}
          >
            {/* 0 dB center line (y for 0 dB = 150 - (18/30)*130 = 72) */}
            <line x1="20" y1="72" x2="680" y2="72" stroke="currentColor" strokeDasharray="4 4" className="text-slate-300 dark:text-slate-700" />
            {(() => {
              const pts = settings.bands.map((b, idx) => {
                const x = 45 + (idx / (settings.bands.length - 1)) * 610;
                const y = 148 - ((b.gain + 18) / 30) * 128;
                return { ...b, x, y };
              });
              const d = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
              const areaD = `${d} L ${pts[pts.length - 1].x} 152 L ${pts[0].x} 152 Z`;
              return (
                <>
                  <path d={areaD} fill="rgba(59,130,246,0.14)" />
                  <path d={d} fill="none" stroke="#3B82F6" strokeWidth="3" strokeLinejoin="round" />
                  {pts.map((p) => (
                    <g
                      key={p.id}
                      className="cursor-grab active:cursor-grabbing"
                      onPointerDown={() => setActiveCurveBandId(p.id)}
                      onDoubleClick={() => handleBandChange(p.id, 0)}
                    >
                      <circle cx={p.x} cy={p.y} r="13" fill="rgba(59,130,246,0.18)" />
                      <circle cx={p.x} cy={p.y} r="6.5" fill="#2563EB" stroke="#FFFFFF" strokeWidth="2" />
                      <text x={p.x} y="166" textAnchor="middle" className="fill-slate-500 text-[11px] font-mono">
                        {p.label}
                      </text>
                      <text x={p.x} y={Math.max(13, p.y - 11)} textAnchor="middle" className="fill-slate-800 dark:fill-slate-100 text-[11px] font-mono font-semibold">
                        {p.gain > 0 ? `+${p.gain}` : p.gain}
                      </text>
                    </g>
                  ))}
                </>
              );
            })()}
          </svg>
        </div>
      )}

      {/* STYLE 4: Simple Novice 3-Tone */}
      {eqStyle === 'simple' && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {(
            [
              { id: 'bass', label: 'Warm Bass / Cut Rumble', ids: ['b60', 'b150'] },
              { id: 'voice', label: 'Voice Clarity', ids: ['b1k', 'b2k5'] },
              { id: 'treble', label: 'Crisp Treble / Air', ids: ['b6k', 'b12k'] },
            ] as const
          ).map((tone) => {
            const val = avgGroup([...tone.ids]);
            return (
              <div key={tone.id} className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/75 border border-slate-200 dark:border-slate-800 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-800 dark:text-slate-100">{tone.label}</span>
                  <span className="font-mono tabular-nums text-blue-600 dark:text-sky-400">
                    {val > 0 ? `+${val}` : val} dB
                  </span>
                </div>
                <input
                  type="range"
                  min={-18}
                  max={12}
                  step={0.5}
                  value={val}
                  onChange={(e) => applySimpleTone(tone.id, Number(e.target.value))}
                  className="studio-slider w-full"
                />
              </div>
            );
          })}
        </div>
      )}

      {/* STYLE 5: Illuminated Studio LED Rack */}
      {eqStyle === 'rack' && (
        <div className="grid grid-cols-7 gap-1.5 sm:gap-2 p-3 rounded-xl bg-slate-950 border border-slate-800 text-slate-200">
          {settings.bands.map((band) => {
            const litCount = Math.round(((band.gain + 18) / 30) * 10);
            return (
              <div key={band.id} className="flex flex-col items-center gap-1.5">
                <span className="text-[10px] font-mono tabular-nums text-sky-400">
                  {band.gain > 0 ? `+${band.gain}` : band.gain}
                </span>
                <div className="flex flex-col-reverse gap-1 w-full max-w-[34px]">
                  {Array.from({ length: 10 }, (_, idx) => {
                    const stepDb = -15 + idx * 3;
                    const lit = idx < litCount;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => handleBandChange(band.id, stepDb)}
                        aria-label={`Set ${band.label} to ${stepDb} dB`}
                        className={`h-2.5 w-full rounded-sm transition-colors cursor-pointer ${
                          lit
                            ? idx >= 8
                              ? 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.5)]'
                              : 'bg-sky-400 shadow-[0_0_6px_rgba(56,189,248,0.4)]'
                            : 'bg-slate-800 hover:bg-slate-700'
                        }`}
                      />
                    );
                  })}
                </div>
                <span className="text-[10px] font-mono text-slate-400">{band.label.replace(' Hz', '')}</span>
              </div>
            );
          })}
        </div>
      )}

      {/* STYLE 6: Classic Compact */}
      {eqStyle === 'classic' && (
        <div className="grid grid-cols-1 sm:grid-cols-7 gap-2.5">
          {settings.bands.map((band) => (
            <div
              key={band.id}
              className="flex sm:flex-col items-center justify-between gap-2 py-2 sm:py-2.5 px-3 sm:px-2 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800"
            >
              <div className="sm:text-center min-w-[74px] sm:min-w-0">
                <div className="text-xs font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                  {band.label}
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-[100px] sm:max-w-full">
                  {band.role}
                </div>
              </div>
              <input
                type="range"
                min={-18}
                max={12}
                step={0.5}
                value={band.gain}
                aria-label={`${band.label} ${band.role} gain in decibels`}
                onChange={(e) => handleBandChange(band.id, Number(e.target.value))}
                className="studio-slider flex-1 sm:w-full"
              />
              <div className="text-xs font-mono tabular-nums text-right sm:text-center w-12 sm:w-auto font-medium text-slate-700 dark:text-slate-300">
                {band.gain > 0 ? `+${band.gain}` : band.gain} dB
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Noise Cleanup, Gate Cutoff & Safety Switches */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 text-xs">
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <label htmlFor="eq-gate-threshold" className="font-medium text-slate-700 dark:text-slate-300">
              Noise Gate Cutoff {isClipping ? '· Input Too Loud' : ''}
            </label>
            <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
              {settings.noiseGateEnabled ? `${settings.noiseGateThreshold} dB` : 'Off'}
            </span>
          </div>
          <input
            id="eq-gate-threshold"
            type="range"
            min={-68}
            max={-20}
            step={1}
            disabled={!settings.noiseGateEnabled}
            value={settings.noiseGateThreshold}
            onChange={(e) => onChange({ ...settings, noiseGateThreshold: Number(e.target.value) })}
            className="studio-slider w-full disabled:opacity-40"
          />
          <label className="flex items-center justify-between gap-2 pt-1 cursor-pointer">
            <span className="text-slate-600 dark:text-slate-300">Auto-Normalize Speech Loudness</span>
            <input
              type="checkbox"
              checked={settings.autoNormalizerEnabled}
              onChange={(e) => onChange({ ...settings, autoNormalizerEnabled: e.target.checked })}
              className="h-4 w-4 rounded accent-blue-600"
            />
          </label>
        </div>

        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-1.5">
          <label className="flex items-center justify-between gap-2 py-0.5 cursor-pointer">
            <span className="text-slate-700 dark:text-slate-300">Noise Gate (silence fan/room hum)</span>
            <input
              type="checkbox"
              checked={settings.noiseGateEnabled}
              onChange={(e) => onChange({ ...settings, noiseGateEnabled: e.target.checked })}
              className="h-4 w-4 rounded accent-blue-600"
            />
          </label>
          <label className="flex items-center justify-between gap-2 py-0.5 cursor-pointer">
            <span className="text-slate-700 dark:text-slate-300">Compressor / Peak Limiter</span>
            <input
              type="checkbox"
              checked={settings.compressorEnabled}
              onChange={(e) => onChange({ ...settings, compressorEnabled: e.target.checked })}
              className="h-4 w-4 rounded accent-blue-600"
            />
          </label>
          <label className="flex items-center justify-between gap-2 py-0.5 cursor-pointer">
            <span className="text-slate-700 dark:text-slate-300">Browser AGC (keep off for smooth live audio)</span>
            <input
              type="checkbox"
              disabled={isRecording}
              checked={settings.autoGainControl}
              onChange={(e) => onChange({ ...settings, autoGainControl: e.target.checked })}
              className="h-4 w-4 rounded accent-blue-600"
            />
          </label>
          <label className="flex items-center justify-between gap-2 py-0.5 cursor-pointer">
            <span className="text-slate-700 dark:text-slate-300">Bake Live EQ &amp; Mix into File</span>
            <input
              type="checkbox"
              disabled={isRecording}
              checked={settings.bakeLiveEq}
              onChange={(e) => onChange({ ...settings, bakeLiveEq: e.target.checked })}
              className="h-4 w-4 rounded accent-blue-600"
            />
          </label>
        </div>
      </div>
    </section>
  );
};
