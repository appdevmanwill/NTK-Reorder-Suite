import React, { useState } from 'react';
import { HelpCircle, RotateCcw, Sliders, Volume2, VolumeX } from 'lucide-react';
import type { SoundChannelKey, StemLevels } from '../types';
import {
  DEFAULT_STEM_LEVELS,
  normalizeStemLevels,
  SOUND_CHANNELS,
  SOUND_MIX_PRESETS,
} from '../audio/stemMixerEngine';

interface LiveInstrumentMixerProps {
  levels: StemLevels;
  onChange: (next: StemLevels) => void;
}

export const LiveInstrumentMixer: React.FC<LiveInstrumentMixerProps> = ({ levels, onChange }) => {
  const norm = normalizeStemLevels(levels);
  const [soloKey, setSoloKey] = useState<SoundChannelKey | null>(null);
  const [mutedMap, setMutedMap] = useState<Partial<Record<SoundChannelKey, boolean>>>({});

  const updateChannel = (key: SoundChannelKey, value: number) => {
    setMutedMap((prev) => ({ ...prev, [key]: value <= 0.001 }));
    if (soloKey && soloKey !== key && value > 0) setSoloKey(null);
    onChange({ ...norm, [key]: value });
  };

  const toggleMute = (key: SoundChannelKey) => {
    const nextMute = !mutedMap[key];
    setMutedMap((prev) => ({ ...prev, [key]: nextMute }));
    onChange({ ...norm, [key]: nextMute ? 0 : norm[key] === 0 ? 1 : norm[key] });
  };

  const toggleSolo = (key: SoundChannelKey) => {
    const nextSolo = soloKey === key ? null : key;
    setSoloKey(nextSolo);
    if (!nextSolo) {
      setMutedMap({});
      onChange({ ...DEFAULT_STEM_LEVELS });
    } else {
      const next: StemLevels = { ...DEFAULT_STEM_LEVELS };
      SOUND_CHANNELS.forEach((ch) => {
        next[ch.key] = ch.key === nextSolo ? Math.max(1, norm[nextSolo]) : 0;
      });
      onChange(next);
    }
  };

  return (
    <section
      aria-label="Live Input Instrument & Voice Mixer"
      className="pt-4 mt-4 border-t border-slate-200/80 dark:border-slate-800 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sliders className="w-4 h-4 text-blue-600 dark:text-sky-400" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Live Input Instrument &amp; Voice Balance (8-Channel)
          </h3>
          <span
            title="Lower drums, keyboard, trumpet, or backup singers while recording & monitoring live."
            className="text-slate-400 hover:text-slate-600 cursor-help"
          >
            <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
          </span>
        </div>

        <button
          type="button"
          onClick={() => {
            setSoloKey(null);
            setMutedMap({});
            onChange({ ...DEFAULT_STEM_LEVELS });
          }}
          className="inline-flex items-center gap-1 px-2.5 py-1 min-h-[30px] text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          All 100%
        </button>
      </div>

      {/* Quick Presets */}
      <div className="flex flex-wrap gap-1.5">
        {SOUND_MIX_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => {
              setSoloKey(null);
              setMutedMap({});
              onChange({ ...preset.levels });
            }}
            className="px-2.5 py-1 min-h-[28px] text-[11px] font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500 cursor-pointer"
          >
            {preset.label}
          </button>
        ))}
      </div>

      {/* Compact 8-Channel Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
        {SOUND_CHANNELS.map((ch) => {
          const val = norm[ch.key];
          const pct = Math.round(val * 100);
          const isMuted = Boolean(mutedMap[ch.key]) || pct === 0;
          const isSolo = soloKey === ch.key;
          const isReduced = pct > 0 && pct < 95;
          return (
            <div
              key={ch.key}
              className={`p-2.5 rounded-xl border transition-colors ${
                isSolo
                  ? 'bg-blue-50/70 dark:bg-blue-950/35 border-blue-400 dark:border-blue-700'
                  : 'bg-slate-50 dark:bg-slate-950/70 border-slate-200/80 dark:border-slate-800'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {ch.label}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => updateChannel(ch.key, isReduced ? 1 : 0.25)}
                    className={`px-1.5 min-h-[24px] rounded text-[10px] font-semibold border cursor-pointer ${
                      isReduced
                        ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {isReduced ? '100%' : 'Low'}
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleMute(ch.key)}
                    aria-label={`Mute ${ch.label}`}
                    className={`min-w-[24px] min-h-[24px] rounded text-[10px] font-semibold border cursor-pointer ${
                      isMuted
                        ? 'bg-red-600 text-white border-red-600'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleSolo(ch.key)}
                    aria-label={`Solo ${ch.label}`}
                    className={`min-w-[24px] min-h-[24px] rounded text-[10px] font-semibold border cursor-pointer ${
                      isSolo
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    S
                  </button>
                </div>
              </div>
              <div className="mt-2 flex items-center gap-2">
                {isMuted ? (
                  <VolumeX className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5 text-blue-600 dark:text-sky-400 shrink-0" />
                )}
                <input
                  type="range"
                  min={0}
                  max={1.6}
                  step={0.05}
                  value={val}
                  aria-label={`Live ${ch.label} level`}
                  onChange={(e) => updateChannel(ch.key, Number(e.target.value))}
                  className="studio-slider flex-1"
                />
                <span className="w-9 text-right text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  {pct}%
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
