import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Sliders,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  PublicAppConfig,
  RecordingItem,
  SeparatedStems,
  SoundChannelKey,
  StemLevels,
} from '../types';
import { formatDuration } from '../audio/audioMath';
import {
  DEFAULT_STEM_LEVELS,
  levelToSurgicalDb,
  normalizeStemLevels,
  SOUND_CHANNELS,
  SOUND_MIX_PRESETS,
} from '../audio/stemMixerEngine';

interface StemMixerSectionProps {
  recording: RecordingItem;
  config: PublicAppConfig;
  stemLevels: StemLevels;
  onStemLevelsChange: (next: StemLevels) => void;
  onPauseMainPlayer?: () => void;
}

type AiTrackId = 'vocals' | 'drums' | 'bass' | 'piano' | 'guitar' | 'other';

const PUBLIC_HF_SPACES = [
  {
    label: 'Public Demucs (abidlabs-music-separation)',
    url: 'https://abidlabs-music-separation.hf.space',
  },
  {
    label: 'Public HTDemucs 6-Stem / 4-Stem (akhaliq-demucs)',
    url: 'https://akhaliq-demucs.hf.space',
  },
];

interface AiAudioNodes {
  ctx: AudioContext;
  vocalsLeadGain: GainNode;
  vocalsBackupGain: GainNode;
  drumsGain: GainNode;
  bassGain: GainNode;
  pianoGain?: GainNode;
  guitarGain?: GainNode;
  otherMasterGain: GainNode;
  otherKeysLow: BiquadFilterNode;
  otherKeysMid: BiquadFilterNode;
  otherGuitarBand: BiquadFilterNode;
  otherTrumpetCore: BiquadFilterNode;
  otherTrumpetBite: BiquadFilterNode;
  otherAirShelf: BiquadFilterNode;
}

export const StemMixerSection: React.FC<StemMixerSectionProps> = ({
  recording,
  config,
  stemLevels,
  onStemLevelsChange,
  onPauseMainPlayer,
}) => {
  const normalizedLevels = normalizeStemLevels(stemLevels);
  const configuredSpaces = config.keys.filter((k) => k.pool === 'stems' && k.enabled && k.baseUrl);
  const defaultSpace = configuredSpaces[0]?.baseUrl || PUBLIC_HF_SPACES[0].url;

  const [spaceUrl, setSpaceUrl] = useState<string>(defaultSpace);
  const [isSplitting, setIsSplitting] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [errorNote, setErrorNote] = useState<string | null>(null);
  const [separated, setSeparated] = useState<SeparatedStems | null>(null);
  const [muted, setMuted] = useState<Record<SoundChannelKey, boolean>>({
    leadVoice: false,
    backupVoice: false,
    drums: false,
    bass: false,
    keyboard: false,
    trumpet: false,
    guitar: false,
    other: false,
  });
  const [soloKey, setSoloKey] = useState<SoundChannelKey | null>(null);

  // Synchronized multi-stem player state when real HF Demucs stems are returned
  const [stemsPlaying, setStemsPlaying] = useState(false);
  const [stemsCurrentTime, setStemsCurrentTime] = useState(0);
  const [stemsDuration, setStemsDuration] = useState(recording.durationSec || 1);
  const aiAudioRefs = useRef<Partial<Record<AiTrackId, HTMLAudioElement | null>>>({});
  const aiNodesRef = useRef<AiAudioNodes | null>(null);

  useEffect(() => {
    setSeparated(null);
    setStatusNote(null);
    setErrorNote(null);
    setStemsPlaying(false);
    setStemsCurrentTime(0);
    setStemsDuration(recording.durationSec || 1);
    setMuted({
      leadVoice: false,
      backupVoice: false,
      drums: false,
      bass: false,
      keyboard: false,
      trumpet: false,
      guitar: false,
      other: false,
    });
    setSoloKey(null);
    if (aiNodesRef.current) {
      aiNodesRef.current.ctx.close().catch(() => {});
      aiNodesRef.current = null;
    }
  }, [recording.id]);

  // Cleanup AI AudioContext on unmount
  useEffect(() => {
    return () => {
      if (aiNodesRef.current) {
        aiNodesRef.current.ctx.close().catch(() => {});
        aiNodesRef.current = null;
      }
    };
  }, []);

  const getEffectiveLevel = (key: SoundChannelKey): number => {
    if (soloKey && soloKey !== key) return 0;
    if (muted[key]) return 0;
    return normalizedLevels[key];
  };

  // Build Web Audio routing for separated HF Demucs stems (supports 4-stem and 6-stem!)
  const ensureAiStemGraph = () => {
    if (!separated || aiNodesRef.current) return;
    const vocalsEl = aiAudioRefs.current.vocals;
    const drumsEl = aiAudioRefs.current.drums;
    const bassEl = aiAudioRefs.current.bass;
    const otherEl = aiAudioRefs.current.other;
    if (!vocalsEl || !drumsEl || !bassEl || !otherEl) return;

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();

      // 1. Vocals stem -> Mid (Lead Voice) vs Side (Backup Voice) real splitter
      const vSource = ctx.createMediaElementSource(vocalsEl);
      const vSplit = ctx.createChannelSplitter(2);
      const vMid = ctx.createGain();
      vMid.gain.value = 0.5;
      const vSide = ctx.createGain();
      vSide.gain.value = 0.5;
      const vInv = ctx.createGain();
      vInv.gain.value = -1;
      vSource.connect(vSplit);
      vSplit.connect(vMid, 0);
      vSplit.connect(vMid, 1);
      vSplit.connect(vSide, 0);
      vSplit.connect(vInv, 1);
      vInv.connect(vSide);

      const vocalsLeadGain = ctx.createGain();
      const vocalsBackupGain = ctx.createGain();
      const vSideInvOut = ctx.createGain();
      vSideInvOut.gain.value = -1;
      const vMerge = ctx.createChannelMerger(2);

      vMid.connect(vocalsLeadGain);
      vSide.connect(vocalsBackupGain);
      vocalsBackupGain.connect(vSideInvOut);

      vocalsLeadGain.connect(vMerge, 0, 0);
      vocalsBackupGain.connect(vMerge, 0, 0);
      vocalsLeadGain.connect(vMerge, 0, 1);
      vSideInvOut.connect(vMerge, 0, 1);
      vMerge.connect(ctx.destination);

      // 2. Drums stem -> pure direct GainNode
      const drumsGain = ctx.createGain();
      ctx.createMediaElementSource(drumsEl).connect(drumsGain).connect(ctx.destination);

      // 3. Bass stem -> pure direct GainNode
      const bassGain = ctx.createGain();
      ctx.createMediaElementSource(bassEl).connect(bassGain).connect(ctx.destination);

      // 4. Optional 6-stem Piano (Keyboard) & Guitar pure direct GainNodes
      let pianoGain: GainNode | undefined;
      if (separated.pianoUrl && aiAudioRefs.current.piano) {
        pianoGain = ctx.createGain();
        ctx.createMediaElementSource(aiAudioRefs.current.piano).connect(pianoGain).connect(ctx.destination);
      }

      let guitarGain: GainNode | undefined;
      if (separated.guitarUrl && aiAudioRefs.current.guitar) {
        guitarGain = ctx.createGain();
        ctx.createMediaElementSource(aiAudioRefs.current.guitar).connect(guitarGain).connect(ctx.destination);
      }

      // 5. Other stem -> surgical Trumpet/Brass, Keyboard (if 4-stem), Guitar (if 4-stem) & Air sculpting
      const oSource = ctx.createMediaElementSource(otherEl);
      const makePeak = (freq: number, q: number) => {
        const f = ctx.createBiquadFilter();
        f.type = 'peaking';
        f.frequency.value = freq;
        f.Q.value = q;
        return f;
      };
      const otherKeysLow = makePeak(440, 1.7);
      const otherKeysMid = makePeak(1050, 1.8);
      const otherGuitarBand = makePeak(1550, 1.7);
      const otherTrumpetCore = makePeak(2350, 2.0);
      const otherTrumpetBite = makePeak(3900, 2.2);
      const otherAirShelf = ctx.createBiquadFilter();
      otherAirShelf.type = 'highshelf';
      otherAirShelf.frequency.value = 5400;
      const otherMasterGain = ctx.createGain();

      oSource
        .connect(otherKeysLow)
        .connect(otherKeysMid)
        .connect(otherGuitarBand)
        .connect(otherTrumpetCore)
        .connect(otherTrumpetBite)
        .connect(otherAirShelf)
        .connect(otherMasterGain)
        .connect(ctx.destination);

      aiNodesRef.current = {
        ctx,
        vocalsLeadGain,
        vocalsBackupGain,
        drumsGain,
        bassGain,
        pianoGain,
        guitarGain,
        otherMasterGain,
        otherKeysLow,
        otherKeysMid,
        otherGuitarBand,
        otherTrumpetCore,
        otherTrumpetBite,
        otherAirShelf,
      };
    } catch {
      // Fallback to basic element volume if WebAudio is unavailable
    }
  };

  // Sync all 8 individual sound controls to the AI Demucs Web Audio graph in real time
  useEffect(() => {
    const nodes = aiNodesRef.current;
    if (!nodes || !separated) return;
    const t = nodes.ctx.currentTime;

    const lead = getEffectiveLevel('leadVoice');
    const backup = getEffectiveLevel('backupVoice');
    const drums = getEffectiveLevel('drums');
    const bass = getEffectiveLevel('bass');
    const keyboard = getEffectiveLevel('keyboard');
    const trumpet = getEffectiveLevel('trumpet');
    const guitar = getEffectiveLevel('guitar');
    const other = getEffectiveLevel('other');

    nodes.vocalsLeadGain.gain.setTargetAtTime(lead, t, 0.025);
    nodes.vocalsBackupGain.gain.setTargetAtTime(backup, t, 0.025);
    nodes.drumsGain.gain.setTargetAtTime(drums, t, 0.025);
    nodes.bassGain.gain.setTargetAtTime(bass, t, 0.025);

    if (nodes.pianoGain) {
      nodes.pianoGain.gain.setTargetAtTime(keyboard, t, 0.025);
      nodes.otherKeysLow.gain.setTargetAtTime(0, t, 0.025);
      nodes.otherKeysMid.gain.setTargetAtTime(0, t, 0.025);
    } else {
      const kDb = levelToSurgicalDb(keyboard);
      nodes.otherKeysLow.gain.setTargetAtTime(kDb, t, 0.025);
      nodes.otherKeysMid.gain.setTargetAtTime(kDb * 0.85, t, 0.025);
    }

    if (nodes.guitarGain) {
      nodes.guitarGain.gain.setTargetAtTime(guitar, t, 0.025);
      nodes.otherGuitarBand.gain.setTargetAtTime(0, t, 0.025);
    } else {
      nodes.otherGuitarBand.gain.setTargetAtTime(levelToSurgicalDb(guitar), t, 0.025);
    }

    const tDb = levelToSurgicalDb(trumpet);
    nodes.otherTrumpetCore.gain.setTargetAtTime(tDb, t, 0.025);
    nodes.otherTrumpetBite.gain.setTargetAtTime(tDb * 0.85, t, 0.025);
    nodes.otherAirShelf.gain.setTargetAtTime(levelToSurgicalDb(other), t, 0.025);

    const otherAllMuted =
      trumpet <= 0.01 &&
      other <= 0.01 &&
      (nodes.pianoGain ? true : keyboard <= 0.01) &&
      (nodes.guitarGain ? true : guitar <= 0.01);
    nodes.otherMasterGain.gain.setTargetAtTime(otherAllMuted ? 0 : Math.max(0.2, other), t, 0.025);
  }, [normalizedLevels, muted, soloKey, separated]);

  const applyEffectiveToLiveDsp = (
    baseLevels: StemLevels,
    nextMuted: Record<SoundChannelKey, boolean>,
    nextSolo: SoundChannelKey | null
  ) => {
    const out: StemLevels = { ...baseLevels };
    SOUND_CHANNELS.forEach(({ key }) => {
      if (nextSolo && nextSolo !== key) out[key] = 0;
      else if (nextMuted[key]) out[key] = 0;
    });
    onStemLevelsChange(out);
  };

  const handleSliderChange = (key: SoundChannelKey, value: number) => {
    const nextMuted = { ...muted, [key]: value <= 0.001 };
    setMuted(nextMuted);
    if (soloKey && soloKey !== key && value > 0) {
      setSoloKey(null);
    }
    onStemLevelsChange({ ...normalizedLevels, [key]: value });
  };

  const handleQuickReduce = (key: SoundChannelKey) => {
    const current = normalizedLevels[key];
    const target = current > 0.45 ? 0.25 : 1;
    handleSliderChange(key, target);
  };

  const handleToggleMute = (key: SoundChannelKey) => {
    const nextMuted = { ...muted, [key]: !muted[key] };
    setMuted(nextMuted);
    if (!separated) {
      const nextBase = {
        ...normalizedLevels,
        [key]: nextMuted[key] ? 0 : normalizedLevels[key] === 0 ? 1 : normalizedLevels[key],
      };
      onStemLevelsChange(nextBase);
    }
  };

  const handleToggleSolo = (key: SoundChannelKey) => {
    const nextSolo = soloKey === key ? null : key;
    setSoloKey(nextSolo);
    if (!separated) {
      if (!nextSolo) {
        setMuted({
          leadVoice: false,
          backupVoice: false,
          drums: false,
          bass: false,
          keyboard: false,
          trumpet: false,
          guitar: false,
          other: false,
        });
        onStemLevelsChange({ ...DEFAULT_STEM_LEVELS });
      } else {
        const nextBase = { ...DEFAULT_STEM_LEVELS, [nextSolo]: Math.max(1, normalizedLevels[nextSolo]) };
        applyEffectiveToLiveDsp(nextBase, muted, nextSolo);
      }
    }
  };

  const handleApplyPreset = (levels: StemLevels) => {
    setSoloKey(null);
    const nextMuted = {} as Record<SoundChannelKey, boolean>;
    SOUND_CHANNELS.forEach(({ key }) => {
      nextMuted[key] = levels[key] <= 0.001;
    });
    setMuted(nextMuted);
    onStemLevelsChange({ ...levels });
  };

  const handleRunDemucsSplit = async () => {
    setIsSplitting(true);
    setErrorNote(null);
    setStatusNote('Sending audio to Hugging Face Gradio Demucs Space…');

    try {
      const form = new FormData();
      const ext = recording.mimeType.includes('wav') ? 'wav' : 'webm';
      form.append('audio', recording.audioBlob, `recording.${ext}`);
      if (spaceUrl.trim()) {
        form.append('spaceUrl', spaceUrl.trim());
      }

      const res = await fetch('/api/stems/separate', { method: 'POST', body: form });
      const data = (await res.json()) as {
        mode?: 'ai-demucs' | 'dsp-band-split';
        providerUsed?: string;
        spaceUrl?: string;
        message?: string;
        error?: string;
        stems?: {
          vocalsUrl: string;
          drumsUrl: string;
          bassUrl: string;
          otherUrl: string;
          pianoUrl?: string;
          guitarUrl?: string;
          stemCount?: 4 | 6;
        };
      };

      if (!res.ok) {
        throw new Error(data.error || 'Could not reach Hugging Face Demucs Space.');
      }

      if (data.mode === 'ai-demucs' && data.stems) {
        onPauseMainPlayer?.();
        if (aiNodesRef.current) {
          aiNodesRef.current.ctx.close().catch(() => {});
          aiNodesRef.current = null;
        }
        setSeparated({
          ...data.stems,
          spaceUrl: data.spaceUrl || spaceUrl.trim(),
          providerUsed: data.providerUsed || 'HF Gradio Demucs',
          separatedAt: Date.now(),
        });
        setStatusNote(
          `${data.stems.stemCount === 6 ? '6-stem AI Demucs (with isolated Piano & Guitar)' : '4-stem AI Demucs'} + Mid/Side Lead & Backup Voice + Brass isolation ready via ${data.providerUsed}.`
        );
      } else {
        setSeparated(null);
        setStatusNote(
          data.message ||
            'Public HF Space is busy or sleeping — all 8 individual sound controls are active right now in live Mid/Side + surgical DSP mode.'
        );
      }
    } catch (err) {
      setErrorNote(err instanceof Error ? err.message : 'Stem separation request failed.');
      setStatusNote('All 8 individual sound controls remain active in live DSP mode.');
    } finally {
      setIsSplitting(false);
    }
  };

  const getActiveAiAudioElements = (): HTMLAudioElement[] => {
    const keys: AiTrackId[] = ['vocals', 'drums', 'bass', 'piano', 'guitar', 'other'];
    return keys
      .map((k) => aiAudioRefs.current[k])
      .filter((el): el is HTMLAudioElement => Boolean(el));
  };

  const toggleSeparatedPlay = async () => {
    if (!separated) return;
    onPauseMainPlayer?.();
    ensureAiStemGraph();
    if (aiNodesRef.current?.ctx.state === 'suspended') {
      await aiNodesRef.current.ctx.resume().catch(() => {});
    }
    const elements = getActiveAiAudioElements();
    if (elements.length === 0) return;

    if (stemsPlaying) {
      elements.forEach((el) => el.pause());
      setStemsPlaying(false);
    } else {
      const targetTime = stemsCurrentTime >= stemsDuration - 0.1 ? 0 : stemsCurrentTime;
      elements.forEach((el) => {
        el.currentTime = targetTime;
      });
      await Promise.all(elements.map((el) => el.play().catch(() => {})));
      setStemsPlaying(true);
    }
  };

  const seekSeparated = (sec: number) => {
    const clamped = Math.max(0, Math.min(stemsDuration, sec));
    setStemsCurrentTime(clamped);
    getActiveAiAudioElements().forEach((el) => {
      el.currentTime = clamped;
    });
  };

  const getDownloadUrlForChannel = (key: SoundChannelKey): string | null => {
    if (!separated) return null;
    if (key === 'leadVoice' || key === 'backupVoice') return separated.vocalsUrl;
    if (key === 'drums') return separated.drumsUrl;
    if (key === 'bass') return separated.bassUrl;
    if (key === 'keyboard') return separated.pianoUrl || separated.otherUrl;
    if (key === 'guitar') return separated.guitarUrl || separated.otherUrl;
    return separated.otherUrl;
  };

  return (
    <section
      aria-label="Individual Sound & Stem Mixer"
      data-testid="stem-mixer-section"
      className="mt-5 space-y-4"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            8-Channel Individual Sound Mixer
          </h4>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Reduce drums, keyboard, trumpet, backup voice, or lead voice individually — works live during playback, WAV/MP3 export, and with Hugging Face Demucs.
          </p>
        </div>
        <button
          type="button"
          onClick={() => handleApplyPreset(DEFAULT_STEM_LEVELS)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          Reset All 100%
        </button>
      </div>

      {/* 1-Click Quick Mix Presets */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
          One-click quick reductions
        </div>
        <div className="flex flex-wrap gap-1.5">
          {SOUND_MIX_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => handleApplyPreset(preset.levels)}
              className="px-2.5 py-1.5 min-h-[32px] text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500 hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* 8 Individual Sound Controls: Lead Voice, Backup Voice, Drums, Bass, Keyboard, Trumpet, Guitar, Other */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {SOUND_CHANNELS.map((ch) => {
          const eff = getEffectiveLevel(ch.key);
          const isMuted = muted[ch.key] || (soloKey !== null && soloKey !== ch.key);
          const isSolo = soloKey === ch.key;
          const displayPct = Math.round(eff * 100);
          const isReduced = displayPct < 95 && displayPct > 0;
          const dlUrl = getDownloadUrlForChannel(ch.key);

          return (
            <div
              key={ch.key}
              data-testid={`stem-slider-card-${ch.key}`}
              className={`p-3.5 rounded-xl border transition-colors ${
                isSolo
                  ? 'bg-blue-50/50 dark:bg-blue-950/25 border-blue-300 dark:border-blue-800'
                  : 'bg-slate-50 dark:bg-slate-950/70 border-slate-200/80 dark:border-slate-800'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <label
                    htmlFor={`stem-${ch.key}`}
                    className="text-xs font-semibold text-slate-900 dark:text-slate-100 block truncate"
                  >
                    {ch.label}
                  </label>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    {ch.hint}
                  </p>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleQuickReduce(ch.key)}
                    title={isReduced ? `Restore ${ch.label} to 100%` : `Quickly lower ${ch.label} alone`}
                    className={`min-h-[28px] px-1.5 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer ${
                      isReduced
                        ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {isReduced ? '100%' : 'Low'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleMute(ch.key)}
                    aria-label={`${isMuted ? 'Unmute' : 'Mute'} ${ch.label}`}
                    aria-pressed={muted[ch.key]}
                    className={`min-h-[28px] min-w-[28px] px-1.5 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer ${
                      muted[ch.key]
                        ? 'bg-red-600 text-white border-red-600'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleSolo(ch.key)}
                    aria-label={`${isSolo ? 'Unsolo' : 'Solo'} ${ch.label}`}
                    aria-pressed={isSolo}
                    className={`min-h-[28px] min-w-[28px] px-1.5 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer ${
                      isSolo
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    S
                  </button>
                  {dlUrl && (
                    <a
                      href={dlUrl}
                      download={`${recording.title.replace(/[^a-zA-Z0-9_-]+/g, '_')}_${ch.key}.wav`}
                      aria-label={`Download isolated ${ch.label} track`}
                      className="min-h-[28px] min-w-[28px] flex items-center justify-center rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:text-blue-600"
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>

              <div className="mt-2.5 flex items-center gap-2.5">
                {isMuted || displayPct === 0 ? (
                  <VolumeX className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
                )}
                <input
                  id={`stem-${ch.key}`}
                  type="range"
                  min={0}
                  max={1.6}
                  step={0.05}
                  value={normalizedLevels[ch.key]}
                  aria-label={`${ch.label} volume`}
                  onChange={(e) => handleSliderChange(ch.key, Number(e.target.value))}
                  className="studio-slider flex-1"
                />
                <span className="w-10 text-right text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300 shrink-0">
                  {displayPct}%
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Optional Hugging Face Gradio Space Deep AI Separation Connector (only shown when Online AI Mode is enabled) */}
      {config.features.aiModeEnabled ? (
        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="hf-demucs-space-url"
              className="text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Deep AI Stem Separation · Hugging Face Gradio Space (Demucs 4-Stem / 6-Stem)
            </label>
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Active Engine:{' '}
              <strong className="text-slate-800 dark:text-slate-200">
                {separated
                  ? `HF Demucs ${separated.stemCount || 4}-Stem (${separated.providerUsed})`
                  : 'Live 8-Channel Mid/Side + DSP'}
              </strong>
            </span>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="hf-demucs-space-url"
              type="url"
              value={spaceUrl}
              onChange={(e) => setSpaceUrl(e.target.value)}
              placeholder="https://abidlabs-music-separation.hf.space"
              className="flex-1 min-h-[38px] px-3 py-1.5 text-xs font-mono rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
            />
            <button
              type="button"
              disabled={isSplitting}
              onClick={() => void handleRunDemucsSplit()}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[38px] text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap cursor-pointer"
            >
              {isSplitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {isSplitting ? 'Separating Stems…' : 'Deep Split via HF Demucs'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="text-slate-500 dark:text-slate-400">Free Spaces:</span>
            {PUBLIC_HF_SPACES.map((preset) => (
              <button
                key={preset.url}
                type="button"
                onClick={() => setSpaceUrl(preset.url)}
                className={`px-2 py-0.5 rounded-md border transition-colors cursor-pointer ${
                  spaceUrl === preset.url
                    ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-medium'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
          <span>
            <strong>100% Offline 8-Channel DSP Active:</strong> All 8 individual sliders run locally with zero internet required.
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Optional HF Demucs AI Split available when Online AI Mode is enabled in Manage
          </span>
        </div>
      )}

      {/* Synchronized AI Demucs Playback Transport */}
      {separated && (
        <div className="p-3.5 rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900/60 space-y-2">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void toggleSeparatedPlay()}
              aria-label={stemsPlaying ? 'Pause separated stem mix' : 'Play separated stem mix'}
              className="min-h-[38px] min-w-[38px] rounded-lg bg-blue-600 text-white flex items-center justify-center hover:bg-blue-700 shrink-0 cursor-pointer"
            >
              {stemsPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="font-semibold text-blue-900 dark:text-blue-200">
                  Synchronized AI Demucs Playback ({separated.stemCount || 4} AI Stems + 8-Channel Control)
                </span>
                <span className="font-mono tabular-nums text-blue-700 dark:text-blue-300">
                  {formatDuration(stemsCurrentTime)} / {formatDuration(stemsDuration)}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={stemsDuration || 1}
                step={0.1}
                value={stemsCurrentTime}
                aria-label="Demucs stem playback position"
                onChange={(e) => seekSeparated(Number(e.target.value))}
                className="studio-slider w-full"
              />
            </div>
          </div>

          {(
            [
              { id: 'vocals', url: separated.vocalsUrl },
              { id: 'drums', url: separated.drumsUrl },
              { id: 'bass', url: separated.bassUrl },
              { id: 'piano', url: separated.pianoUrl },
              { id: 'guitar', url: separated.guitarUrl },
              { id: 'other', url: separated.otherUrl },
            ] as Array<{ id: AiTrackId; url?: string }>
          )
            .filter((t): t is { id: AiTrackId; url: string } => Boolean(t.url))
            .map((track, idx) => (
              <audio
                key={track.id}
                ref={(el) => {
                  aiAudioRefs.current[track.id] = el;
                }}
                src={track.url}
                preload="auto"
                onLoadedMetadata={
                  idx === 0
                    ? (e) => {
                        if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
                          setStemsDuration(e.currentTarget.duration);
                        }
                      }
                    : undefined
                }
                onTimeUpdate={
                  idx === 0 ? (e) => setStemsCurrentTime(e.currentTarget.currentTime) : undefined
                }
                onEnded={idx === 0 ? () => setStemsPlaying(false) : undefined}
              />
            ))}
        </div>
      )}

      {statusNote && (
        <p className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-3 py-2">
          {statusNote}
        </p>
      )}
      {errorNote && (
        <p
          role="alert"
          className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-lg px-3 py-2"
        >
          {errorNote}
        </p>
      )}
    </section>
  );
};
