import React from 'react';
import { Headphones, RotateCcw, Sliders, ShieldCheck } from 'lucide-react';
import type { EqSettings, StudioPresetId } from '../types';
import { clampEqGain, createStudioPreset, STUDIO_PRESETS } from '../audio/audioMath';

interface EqualizerConsoleProps {
  settings: EqSettings;
  onChange: (next: EqSettings) => void;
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

export const EqualizerConsole: React.FC<EqualizerConsoleProps> = ({
  settings,
  onChange,
  isRecording,
  isClipping = false,
}) => {
  const handleBandChange = (bandId: string, gain: number) => {
    const nextBands = settings.bands.map((b) =>
      b.id === bandId ? { ...b, gain: clampEqGain(gain) } : b
    );
    onChange({ ...settings, bands: nextBands });
  };

  const applyPreset = (presetId: StudioPresetId) => {
    onChange(createStudioPreset(presetId, {
      inputGain: settings.inputGain,
      bakeLiveEq: settings.bakeLiveEq,
      headphoneMonitor: settings.headphoneMonitor,
      monitorVolume: settings.monitorVolume,
      autoGainControl: settings.autoGainControl,
    }));
  };

  return (
    <section
      aria-label="Live Sound Engineering Console"
      className="pt-5 mt-5 border-t border-slate-200 dark:border-slate-800 space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Sliders className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            Live 7-Band Equalizer & Sound Control
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Shape voice clarity, reduce room rumble, or soften background instruments in real time.
          </p>
        </div>
        <button
          type="button"
          onClick={() => applyPreset('flat')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-medium text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          Reset Flat
        </button>
      </div>

      {/* Studio Presets */}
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
              className={`px-3 py-1.5 min-h-[36px] text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {preset.name}
            </button>
          );
        })}
      </div>

      {/* 7-Band EQ Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-7 gap-3 pt-1">
        {settings.bands.map((band) => (
          <div
            key={band.id}
            className="flex sm:flex-col items-center justify-between gap-2 py-2 sm:py-3 px-3 sm:px-2 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800"
          >
            <div className="sm:text-center min-w-[78px] sm:min-w-0">
              <div className="text-xs font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                {band.label}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight truncate max-w-[110px] sm:max-w-full">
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

            <div className="text-xs font-mono tabular-nums text-right sm:text-center w-14 sm:w-auto font-medium text-slate-700 dark:text-slate-300">
              {band.gain > 0 ? `+${band.gain}` : band.gain} dB
            </div>
          </div>
        ))}
      </div>

      {/* Input Gain, Noise Gate, Dynamics & Safety Controls */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="eq-input-gain" className="font-medium text-slate-700 dark:text-slate-300">
              Mic Volume Boost
            </label>
            <span className={`font-mono tabular-nums font-medium ${isClipping ? 'text-red-600 dark:text-red-400' : 'text-slate-600 dark:text-slate-400'}`}>
              {Math.round(settings.inputGain * 100)}%{isClipping ? ' · Too Loud' : ''}
            </span>
          </div>
          <input
            id="eq-input-gain"
            type="range"
            min={0.2}
            max={3.0}
            step={0.05}
            value={settings.inputGain}
            onChange={(e) => onChange({ ...settings, inputGain: Number(e.target.value) })}
            className="studio-slider w-full"
          />

          <div className="flex items-center justify-between text-xs pt-1">
            <label htmlFor="eq-gate-threshold" className="font-medium text-slate-700 dark:text-slate-300">
              Noise Gate Cutoff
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
        </div>

        <div className="space-y-2.5 text-xs">
          <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
            <span className="text-slate-700 dark:text-slate-300">Noise Gate (silence quiet room noise)</span>
            <input
              type="checkbox"
              checked={settings.noiseGateEnabled}
              onChange={(e) => onChange({ ...settings, noiseGateEnabled: e.target.checked })}
              className="h-4 w-4 rounded accent-blue-600"
            />
          </label>

          <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
            <span className="text-slate-700 dark:text-slate-300">Even Out Volume (Compressor / Limiter)</span>
            <input
              type="checkbox"
              checked={settings.compressorEnabled}
              onChange={(e) => onChange({ ...settings, compressorEnabled: e.target.checked })}
              className="h-4 w-4 rounded accent-blue-600"
            />
          </label>

          <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
            <span className="text-slate-700 dark:text-slate-300">Browser Auto-Gain Control (off = smoother live sound)</span>
            <input
              type="checkbox"
              disabled={isRecording}
              checked={settings.autoGainControl}
              onChange={(e) => onChange({ ...settings, autoGainControl: e.target.checked })}
              className="h-4 w-4 rounded accent-blue-600"
            />
          </label>

          <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
            <span className="text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <Headphones className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
              Hear Live Mix (Headphones Only)
            </span>
            <input
              type="checkbox"
              checked={settings.headphoneMonitor}
              onChange={(e) => onChange({ ...settings, headphoneMonitor: e.target.checked })}
              className="h-4 w-4 rounded accent-blue-600"
            />
          </label>

          {settings.headphoneMonitor && (
            <div className="py-1 space-y-1">
              <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
                <label htmlFor="monitor-vol">Live Monitor Volume</label>
                <span className="font-mono tabular-nums">
                  {Math.round((settings.monitorVolume ?? 0.9) * 100)}%
                </span>
              </div>
              <input
                id="monitor-vol"
                type="range"
                min={0}
                max={1.2}
                step={0.05}
                value={settings.monitorVolume ?? 0.9}
                onChange={(e) => onChange({ ...settings, monitorVolume: Number(e.target.value) })}
                className="studio-slider w-full"
              />
            </div>
          )}

          <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
            <span className="text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
              Bake EQ Live (keep raw backup too)
            </span>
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

      {settings.headphoneMonitor && (
        <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 rounded-lg px-3 py-2">
          Studio Direct Monitoring is active (browser echo-canceling is bypassed for smooth, clear sound). Wear headphones to prevent speaker feedback.
        </p>
      )}
    </section>
  );
};
