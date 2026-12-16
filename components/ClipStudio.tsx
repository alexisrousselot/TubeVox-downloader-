import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Loader2,
  MoveHorizontal,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  RotateCcw,
  Scissors,
  Sparkles,
  Subtitles,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  CaptionCue,
  ClipCropMode,
  ClipSegment,
  SubtitlePosition,
  SubtitlePreset,
  SubtitleSize,
  SubtitleStyleConfig,
  VideoMetadata,
} from '../types';
import {
  analyzeVideoForClips,
  buildPreviewVideoUrl,
  distributeWordsAcrossSpan,
  exportVerticalClip,
  generateClipCaptions,
} from '../services/clipService';
import type { DownloadedAudioResult } from '../services/extractionService';
import ClipTimeline, { formatShortClock, formatTimecode } from './ClipTimeline';

interface ClipStudioProps {
  metadata: VideoMetadata;
}

const TARGET_DURATIONS = [15, 30, 45, 60] as const;

const SUBTITLE_PRESETS: Array<{ value: SubtitlePreset; label: string }> = [
  { value: 'bold-pop', label: 'Pop' },
  { value: 'highlight-box', label: 'Encadré' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'cinema', label: 'Cinéma' },
];

const HIGHLIGHT_COLORS: Array<{ value: string; label: string }> = [
  { value: '#FACC15', label: 'Jaune' },
  { value: '#22D3EE', label: 'Cyan' },
  { value: '#4ADE80', label: 'Vert' },
  { value: '#FB7185', label: 'Rose' },
  { value: '#FFFFFF', label: 'Blanc' },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
}

function createInitialClip(durationSeconds: number, targetDuration: number, title: string): ClipSegment {
  const total = Math.max(15, durationSeconds || 60);
  const end = Number(Math.min(total, targetDuration).toFixed(1));
  return {
    id: 'clip-1',
    title: title ? title.slice(0, 46) : 'Extrait 1',
    summary: 'Ajustez le début, la fin et le cadrage sur la timeline.',
    start: 0,
    end: Math.max(5, end),
    focusX: 50,
    cropMode: 'fill',
    dynamicPan: true,
    panKeyframes: [],
  };
}

function computeLiveFocusX(clip: ClipSegment, relativeTime: number): number {
  const t = Math.max(0, relativeTime);
  if (clip.panKeyframes.length >= 2) {
    const sorted = [...clip.panKeyframes].sort((a, b) => a.time - b.time);
    if (t <= sorted[0].time) return sorted[0].x;
    const last = sorted[sorted.length - 1];
    if (t >= last.time) return last.x;
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i];
      const b = sorted[i + 1];
      if (t >= a.time && t <= b.time) {
        const dt = Math.max(0.001, b.time - a.time);
        const ratio = (t - a.time) / dt;
        return a.x + (b.x - a.x) * ratio;
      }
    }
  }
  if (clip.dynamicPan) {
    return Math.max(0, Math.min(100, clip.focusX + 6.5 * Math.sin(t * 0.55)));
  }
  return clip.focusX;
}

const ClipStudio: React.FC<ClipStudioProps> = ({ metadata }) => {
  const [targetDuration, setTargetDuration] = useState<number>(30);
  const [videoDuration, setVideoDuration] = useState<number>(Math.max(15, metadata.durationSeconds || 60));

  const [clips, setClips] = useState<ClipSegment[]>(() => [
    createInitialClip(metadata.durationSeconds || 60, 30, metadata.title),
  ]);
  const [activeClipId, setActiveClipId] = useState<string>('clip-1');
  const [captions, setCaptions] = useState<CaptionCue[]>([]);

  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStyleConfig>({
    enabled: true,
    preset: 'bold-pop',
    highlightColor: '#FACC15',
    position: 'bottom',
    fontSize: 'md',
    uppercase: true,
  });

  const [rightTab, setRightTab] = useState<'style' | 'text'>('style');
  const [exportQuality, setExportQuality] = useState<'720' | '1080'>('720');

  // Playback state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isVideoReady, setIsVideoReady] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [loopClip, setLoopClip] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);

  // AI analysis state
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isCaptioningSlice, setIsCaptioningSlice] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [analysisTruncated, setAnalysisTruncated] = useState(false);
  const analyzeAbortRef = useRef<AbortController | null>(null);
  const sliceCaptionAbortRef = useRef<AbortController | null>(null);

  // Export state
  const [isExporting, setIsExporting] = useState(false);
  const [exportBytes, setExportBytes] = useState<{ loaded: number; total: number | null }>({
    loaded: 0,
    total: null,
  });
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportedClip, setExportedClip] = useState<DownloadedAudioResult | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  const previewUrl = useMemo(() => buildPreviewVideoUrl(metadata.id), [metadata.id]);

  const activeClip = useMemo(
    () => clips.find((c) => c.id === activeClipId) || clips[0],
    [clips, activeClipId]
  );

  // Reset state when a new YouTube URL is loaded
  useEffect(() => {
    analyzeAbortRef.current?.abort();
    exportAbortRef.current?.abort();
    const initialDur = Math.max(15, metadata.durationSeconds || 60);
    setVideoDuration(initialDur);
    const first = createInitialClip(initialDur, targetDuration, metadata.title);
    setClips([first]);
    setActiveClipId(first.id);
    setCaptions([]);
    setIsVideoReady(false);
    setVideoError(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setIsAnalyzing(false);
    setAnalyzeError(null);
    setAnalysisTruncated(false);
    setIsExporting(false);
    setExportError(null);
    setExportBytes({ loaded: 0, total: null });
    setExportedClip((prev) => {
      if (prev) URL.revokeObjectURL(prev.blobUrl);
      return null;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metadata.id]);

  useEffect(() => {
    return () => {
      analyzeAbortRef.current?.abort();
      sliceCaptionAbortRef.current?.abort();
      exportAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (exportedClip) URL.revokeObjectURL(exportedClip.blobUrl);
    };
  }, [exportedClip]);

  // 60fps playhead sync + clip loop boundary enforcement
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;

    const tick = () => {
      const vid = videoRef.current;
      if (vid) {
        const t = vid.currentTime;
        if (t >= activeClip.end) {
          if (loopClip) {
            vid.currentTime = activeClip.start;
            setCurrentTime(activeClip.start);
          } else {
            vid.pause();
            setIsPlaying(false);
            setCurrentTime(activeClip.end);
            return;
          }
        } else {
          setCurrentTime(t);
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, activeClip.start, activeClip.end, loopClip]);

  const seekVideo = (time: number) => {
    const clamped = Math.max(0, Math.min(videoDuration, time));
    setCurrentTime(clamped);
    if (videoRef.current) {
      videoRef.current.currentTime = clamped;
    }
  };

  const handleTogglePlay = () => {
    const vid = videoRef.current;
    if (!vid) return;
    if (isPlaying) {
      vid.pause();
      setIsPlaying(false);
      return;
    }
    if (vid.currentTime < activeClip.start || vid.currentTime >= activeClip.end - 0.1) {
      vid.currentTime = activeClip.start;
      setCurrentTime(activeClip.start);
    }
    vid
      .play()
      .then(() => setIsPlaying(true))
      .catch(() => setVideoError("Impossible de lancer la lecture de l'aperçu."));
  };

  const handleSelectClip = (clipId: string) => {
    const found = clips.find((c) => c.id === clipId);
    if (!found) return;
    setActiveClipId(clipId);
    setExportError(null);
    seekVideo(found.start);
  };

  const updateActiveClip = (patch: Partial<ClipSegment>) => {
    setClips((prev) => prev.map((c) => (c.id === activeClip.id ? { ...c, ...patch } : c)));
  };

  const handleAddManualClip = () => {
    const nextIdx = clips.length + 1;
    const start = Math.max(0, Math.min(Math.max(0, videoDuration - 10), Number(currentTime.toFixed(1))));
    const end = Number(Math.min(videoDuration, start + targetDuration).toFixed(1));
    const newClip: ClipSegment = {
      id: `clip-manual-${Date.now()}`,
      title: `Extrait ${nextIdx}`,
      summary: `Extrait manuel de ${Math.round(end - start)}s.`,
      start,
      end: Math.max(start + 3, end),
      focusX: 50,
      cropMode: 'fill',
      dynamicPan: true,
      panKeyframes: [],
    };
    setClips((prev) => [...prev, newClip]);
    setActiveClipId(newClip.id);
    seekVideo(newClip.start);
  };

  const handleDeleteClip = (clipId: string) => {
    if (clips.length <= 1) return;
    const remaining = clips.filter((c) => c.id !== clipId);
    setClips(remaining);
    if (activeClipId === clipId) {
      setActiveClipId(remaining[0].id);
      seekVideo(remaining[0].start);
    }
  };

  const handleAddPanKeyframe = () => {
    const relTime = Number(Math.max(0, Math.min(activeClip.end - activeClip.start, currentTime - activeClip.start)).toFixed(1));
    const existing = activeClip.panKeyframes.filter((k) => Math.abs(k.time - relTime) >= 0.4);
    const updated = [...existing, { time: relTime, x: activeClip.focusX }].sort((a, b) => a.time - b.time);
    updateActiveClip({ panKeyframes: updated, dynamicPan: false });
  };

  const handleRemovePanKeyframe = (index: number) => {
    const updated = activeClip.panKeyframes.filter((_, i) => i !== index);
    updateActiveClip({ panKeyframes: updated });
  };

  const handleAnalyzeClips = async () => {
    analyzeAbortRef.current?.abort();
    const controller = new AbortController();
    analyzeAbortRef.current = controller;

    setIsAnalyzing(true);
    setAnalyzeError(null);

    try {
      const result = await analyzeVideoForClips(
        metadata.id,
        targetDuration,
        4,
        'auto',
        controller.signal
      );
      if (result.durationSeconds > 0) {
        setVideoDuration(result.durationSeconds);
      }
      if (result.clips.length > 0) {
        setClips(result.clips);
        setActiveClipId(result.clips[0].id);
        seekVideo(result.clips[0].start);
      }
      setCaptions(result.captions);
      setAnalysisTruncated(Boolean(result.truncated));
      setIsAnalyzing(false);
    } catch (err) {
      setIsAnalyzing(false);
      if (controller.signal.aborted) return;
      setAnalyzeError(
        err instanceof Error ? err.message : "Échec de l'analyse automatique de la vidéo."
      );
    }
  };

  const handleCancelAnalyze = () => {
    analyzeAbortRef.current?.abort();
    setIsAnalyzing(false);
  };

  const handleGenerateActiveClipCaptions = async () => {
    sliceCaptionAbortRef.current?.abort();
    const controller = new AbortController();
    sliceCaptionAbortRef.current = controller;

    setIsCaptioningSlice(true);
    setAnalyzeError(null);

    try {
      const sliceCues = await generateClipCaptions(
        metadata.id,
        activeClip.start,
        activeClip.end,
        'auto',
        controller.signal
      );
      setCaptions((prev) => {
        const outside = prev.filter((c) => c.end <= activeClip.start || c.start >= activeClip.end);
        return [...outside, ...sliceCues].sort((a, b) => a.start - b.start);
      });
      setIsCaptioningSlice(false);
      setRightTab('text');
    } catch (err) {
      setIsCaptioningSlice(false);
      if (controller.signal.aborted) return;
      setAnalyzeError(
        err instanceof Error ? err.message : 'Échec de la génération des sous-titres pour cet extrait.'
      );
    }
  };

  // Caption editing helpers
  const clipCaptions = useMemo(
    () =>
      captions
        .filter((c) => c.end > activeClip.start && c.start < activeClip.end)
        .sort((a, b) => a.start - b.start),
    [captions, activeClip.start, activeClip.end]
  );

  const handleUpdateCaptionText = (cueId: string, nextText: string) => {
    setCaptions((prev) =>
      prev.map((c) =>
        c.id === cueId
          ? {
              ...c,
              text: nextText,
              words: distributeWordsAcrossSpan(nextText, c.start, c.end),
            }
          : c
      )
    );
  };

  const handleDeleteCaption = (cueId: string) => {
    setCaptions((prev) => prev.filter((c) => c.id !== cueId));
  };

  const handleAddCaptionAtPlayhead = () => {
    const start = Number(Math.max(activeClip.start, Math.min(activeClip.end - 0.8, currentTime)).toFixed(2));
    const end = Number(Math.min(activeClip.end, start + 2.2).toFixed(2));
    const defaultText = 'Nouveau sous-titre';
    const newCue: CaptionCue = {
      id: `cap-user-${Date.now()}`,
      start,
      end,
      text: defaultText,
      words: distributeWordsAcrossSpan(defaultText, start, end),
    };
    setCaptions((prev) => [...prev, newCue].sort((a, b) => a.start - b.start));
    setRightTab('text');
  };

  // Export vertical 9:16 MP4
  const triggerSave = (blobUrl: string, filename: string) => {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleExportVerticalClip = async () => {
    exportAbortRef.current?.abort();
    const controller = new AbortController();
    exportAbortRef.current = controller;

    videoRef.current?.pause();
    setIsPlaying(false);
    setIsExporting(true);
    setExportError(null);
    setExportBytes({ loaded: 0, total: null });
    setExportedClip((prev) => {
      if (prev) URL.revokeObjectURL(prev.blobUrl);
      return null;
    });

    try {
      const result = await exportVerticalClip(
        {
          videoId: metadata.id,
          title: activeClip.title || metadata.title,
          start: activeClip.start,
          end: activeClip.end,
          quality: exportQuality,
          cropMode: activeClip.cropMode,
          focusX: activeClip.focusX,
          dynamicPan: activeClip.dynamicPan,
          panKeyframes: activeClip.panKeyframes,
          subtitlesEnabled: subtitleStyle.enabled,
          subtitleStyle: {
            preset: subtitleStyle.preset,
            highlightColor: subtitleStyle.highlightColor,
            position: subtitleStyle.position,
            fontSize: subtitleStyle.fontSize,
            uppercase: subtitleStyle.uppercase,
          },
          captions: clipCaptions,
        },
        (loaded, total) => setExportBytes({ loaded, total }),
        controller.signal
      );

      setExportedClip(result);
      setIsExporting(false);
      triggerSave(result.blobUrl, result.filename);
    } catch (err) {
      setIsExporting(false);
      if (controller.signal.aborted) return;
      setExportError(
        err instanceof Error ? err.message : "Échec de l'export du clip vertical MP4."
      );
    }
  };

  const handleCancelExport = () => {
    exportAbortRef.current?.abort();
    setIsExporting(false);
    setExportBytes({ loaded: 0, total: null });
  };

  // Live preview calculations
  const relativeTime = Math.max(0, currentTime - activeClip.start);
  const liveFocusX = computeLiveFocusX(activeClip, relativeTime);

  const activeCue = useMemo(
    () => clipCaptions.find((c) => currentTime >= c.start && currentTime <= c.end) || null,
    [clipCaptions, currentTime]
  );

  // Sample caption preview when user has subtitles ON but hasn't generated captions yet
  const previewWords = useMemo(() => {
    if (activeCue) {
      return activeCue.words.map((w) => ({
        text: subtitleStyle.uppercase ? w.text.toUpperCase() : w.text,
        active: currentTime >= w.start && currentTime <= w.end,
      }));
    }
    if (captions.length === 0) {
      const demo = ['Sous-titres', 'dynamiques', 'en', 'direct'];
      return demo.map((t, i) => ({
        text: subtitleStyle.uppercase ? t.toUpperCase() : t,
        active: i === 1,
      }));
    }
    return null;
  }, [activeCue, captions.length, currentTime, subtitleStyle.uppercase]);

  const subtitlePositionClass =
    subtitleStyle.position === 'top'
      ? 'top-[12%]'
      : subtitleStyle.position === 'center'
        ? 'top-1/2 -translate-y-1/2'
        : 'bottom-[15%]';

  const subtitleSizeClass =
    subtitleStyle.fontSize === 'sm'
      ? 'text-[15px] leading-snug'
      : subtitleStyle.fontSize === 'lg'
        ? 'text-[22px] leading-tight'
        : 'text-[18px] leading-tight';

  const exportProgressPct =
    exportBytes.total && exportBytes.total > 0
      ? Math.min(100, Math.round((exportBytes.loaded / exportBytes.total) * 100))
      : null;

  return (
    <div className="space-y-5">
      {/* Top Studio Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-gray-800">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-white truncate">{metadata.title}</h3>
          <p className="text-xs text-gray-400 mt-0.5">
            {metadata.author || 'YouTube'} · Format sortie 9:16 vertical ·{' '}
            <span className="font-mono tabular-nums">{formatShortClock(videoDuration)}</span>
            {captions.length > 0 && ` · ${captions.length} sous-titres synchronisés`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Target clip duration segmented selector */}
          <div className="flex items-center gap-1 bg-gray-950 border border-gray-800 rounded-lg p-1">
            <span className="text-[11px] text-gray-500 px-2 whitespace-nowrap">Durée cible</span>
            {TARGET_DURATIONS.map((sec) => (
              <button
                key={sec}
                type="button"
                disabled={isAnalyzing}
                onClick={() => setTargetDuration(sec)}
                className={`px-2.5 py-1 rounded-md text-xs font-mono tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                  targetDuration === sec
                    ? 'bg-gray-800 text-white font-semibold'
                    : 'text-gray-400 hover:text-gray-200'
                }`}
              >
                {sec}s
              </button>
            ))}
          </div>

          {isAnalyzing ? (
            <button
              type="button"
              onClick={handleCancelAnalyze}
              className="px-4 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-gray-200 text-xs font-medium flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
              <span>Analyse en cours...</span>
              <X className="w-3.5 h-3.5 text-gray-400" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleAnalyzeClips}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{captions.length > 0 ? 'Relancer découpage & sous-titres IA' : 'Découpage & sous-titres auto (IA)'}</span>
            </button>
          )}
        </div>
      </div>

      {analyzeError && (
        <div className="flex items-start gap-2 text-xs text-red-300 bg-red-950/40 p-3 rounded-lg border border-red-900/50">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{analyzeError}</span>
        </div>
      )}

      {analysisTruncated && (
        <div className="text-xs text-amber-300 bg-amber-950/30 border border-amber-900/50 rounded-lg px-3 py-2">
          L&apos;analyse automatique couvre les 30 premières minutes de la vidéo. Vous pouvez découper manuellement n&apos;importe quel autre passage sur la timeline.
        </div>
      )}

      {/* Main 3-Column Studio Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN: Clips & Framing Controls */}
        <div className="xl:col-span-3 space-y-6">
          {/* Clips list */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-gray-300 tracking-wide">
                Extraits ({clips.length})
              </h4>
              <button
                type="button"
                onClick={handleAddManualClip}
                className="text-xs text-indigo-400 hover:text-indigo-300 font-medium flex items-center gap-1 transition-colors whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Ajouter</span>
              </button>
            </div>

            <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
              {clips.map((clip, idx) => {
                const isSelected = clip.id === activeClip.id;
                const dur = Math.max(0, clip.end - clip.start);
                return (
                  <div
                    key={clip.id}
                    onClick={() => handleSelectClip(clip.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleSelectClip(clip.id);
                      }
                    }}
                    className={`group rounded-lg p-3 border transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-gray-800/80 border-indigo-500/80'
                        : 'bg-gray-950/50 border-gray-800/80 hover:border-gray-700 hover:bg-gray-800/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white truncate">
                          {idx + 1}. {clip.title}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-gray-400 mt-0.5">
                          {formatShortClock(clip.start)} – {formatShortClock(clip.end)} · {Math.round(dur)}s
                        </div>
                      </div>
                      {clips.length > 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteClip(clip.id);
                          }}
                          title="Supprimer cet extrait"
                          className="p-1 text-gray-500 hover:text-red-400 opacity-0 group-hover:opacity-100 transition-opacity"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    {clip.summary && (
                      <p className="text-[11px] text-gray-400 line-clamp-2 mt-1.5 leading-relaxed">
                        {clip.summary}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="h-px bg-gray-800" />

          {/* Vertical Framing / Reframe Controls */}
          <div className="space-y-4">
            <h4 className="text-xs font-semibold text-gray-300 flex items-center gap-1.5">
              <MoveHorizontal className="w-3.5 h-3.5 text-indigo-400" />
              <span>Cadrage paysage → 9:16</span>
            </h4>

            {/* Crop mode segmented buttons */}
            <div className="grid grid-cols-2 gap-1.5 p-1 bg-gray-950 border border-gray-800 rounded-lg">
              {(
                [
                  { value: 'fill', label: 'Plein écran 9:16' },
                  { value: 'fit-blur', label: 'Fond flouté' },
                ] as Array<{ value: ClipCropMode; label: string }>
              ).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => updateActiveClip({ cropMode: opt.value })}
                  className={`py-1.5 px-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    activeClip.cropMode === opt.value
                      ? 'bg-gray-800 text-white'
                      : 'text-gray-400 hover:text-gray-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {activeClip.cropMode === 'fill' && (
              <div className="space-y-3.5">
                <div>
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="text-gray-400">Position horizontale</span>
                    <span className="font-mono tabular-nums text-gray-200">{Math.round(activeClip.focusX)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={activeClip.focusX}
                    onChange={(e) => updateActiveClip({ focusX: Number(e.target.value) })}
                    className="w-full accent-indigo-500 cursor-pointer"
                  />
                  <div className="grid grid-cols-3 gap-1.5 mt-2">
                    {[
                      { label: 'Gauche', val: 20 },
                      { label: 'Centre', val: 50 },
                      { label: 'Droite', val: 80 },
                    ].map((pos) => (
                      <button
                        key={pos.label}
                        type="button"
                        onClick={() => updateActiveClip({ focusX: pos.val })}
                        className={`py-1 rounded-md text-[11px] font-medium border transition-colors ${
                          Math.abs(activeClip.focusX - pos.val) <= 3
                            ? 'bg-indigo-600/20 border-indigo-500 text-white'
                            : 'bg-gray-950 border-gray-800 text-gray-400 hover:text-gray-200'
                        }`}
                      >
                        {pos.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Dynamic gentle movement toggle */}
                <label className="flex items-center justify-between gap-2 text-xs text-gray-300 cursor-pointer">
                  <span>Mouvement dynamique léger</span>
                  <input
                    type="checkbox"
                    checked={activeClip.dynamicPan && activeClip.panKeyframes.length < 2}
                    disabled={activeClip.panKeyframes.length >= 2}
                    onChange={(e) => updateActiveClip({ dynamicPan: e.target.checked })}
                    className="rounded accent-indigo-500 w-4 h-4 cursor-pointer"
                  />
                </label>

                {/* Pan keyframes */}
                <div className="space-y-2 pt-1">
                  <button
                    type="button"
                    onClick={handleAddPanKeyframe}
                    className="w-full py-2 px-3 rounded-lg bg-gray-800 hover:bg-gray-700 text-xs text-gray-200 font-medium flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5 text-amber-400" />
                    <span>Point de cadrage à +{relativeTime.toFixed(1)}s</span>
                  </button>

                  {activeClip.panKeyframes.length > 0 && (
                    <div className="space-y-1">
                      {activeClip.panKeyframes.map((kf, idx) => (
                        <div
                          key={`${kf.time}-${idx}`}
                          className="flex items-center justify-between text-[11px] bg-gray-950 border border-gray-800 rounded-md px-2.5 py-1.5"
                        >
                          <button
                            type="button"
                            onClick={() => seekVideo(activeClip.start + kf.time)}
                            className="font-mono tabular-nums text-gray-300 hover:text-white"
                          >
                            +{kf.time.toFixed(1)}s · X {Math.round(kf.x)}%
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemovePanKeyframe(idx)}
                            className="text-gray-500 hover:text-red-400"
                            title="Retirer ce point"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                      {activeClip.panKeyframes.length === 1 && (
                        <p className="text-[11px] text-gray-500">
                          Ajoutez un 2e point plus loin dans le clip pour créer un panoramique fluide.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* CENTER COLUMN: 9:16 Vertical Preview & Visual Timeline */}
        <div className="xl:col-span-5 flex flex-col items-center space-y-5">
          {/* 9:16 Vertical Monitor */}
          <div className="relative w-[264px] sm:w-[292px] aspect-[9/16] bg-black rounded-2xl overflow-hidden border border-gray-800 shadow-2xl">
            {activeClip.cropMode === 'fit-blur' && (
              <img
                src={metadata.thumbnail}
                alt=""
                aria-hidden="true"
                className="absolute inset-0 w-full h-full object-cover scale-110 blur-xl brightness-50 pointer-events-none"
              />
            )}

            <video
              ref={videoRef}
              src={previewUrl}
              playsInline
              muted={isMuted}
              preload="auto"
              onLoadedMetadata={(e) => {
                const dur = e.currentTarget.duration;
                if (Number.isFinite(dur) && dur > 0) {
                  setVideoDuration(dur);
                }
                setIsVideoReady(true);
                setVideoError(null);
                e.currentTarget.currentTime = activeClip.start;
                setCurrentTime(activeClip.start);
              }}
              onTimeUpdate={(e) => {
                if (!isPlaying) {
                  setCurrentTime(e.currentTarget.currentTime);
                }
              }}
              onPause={() => setIsPlaying(false)}
              onError={() => {
                setVideoError("Impossible de charger le flux d'aperçu vidéo.");
                setIsVideoReady(false);
              }}
              onClick={handleTogglePlay}
              style={
                activeClip.cropMode === 'fill'
                  ? { objectPosition: `${liveFocusX}% 50%` }
                  : undefined
              }
              className={
                activeClip.cropMode === 'fill'
                  ? 'w-full h-full object-cover cursor-pointer'
                  : 'relative z-10 w-full h-full object-contain cursor-pointer'
              }
            />

            {/* Loading / Error overlay on monitor */}
            {!isVideoReady && !videoError && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-gray-950/85 px-6 text-center">
                <Loader2 className="w-7 h-7 text-indigo-400 animate-spin mb-2.5" />
                <p className="text-xs text-gray-200 font-medium">Préparation de l&apos;aperçu vidéo...</p>
                <p className="text-[11px] text-gray-500 mt-1">Quelques secondes au premier chargement</p>
              </div>
            )}

            {videoError && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-gray-950/90 px-6 text-center">
                <AlertCircle className="w-6 h-6 text-red-400 mb-2" />
                <p className="text-xs text-red-300">{videoError}</p>
              </div>
            )}

            {/* Live Dynamic Subtitles Overlay */}
            {subtitleStyle.enabled && previewWords && (
              <div
                className={`absolute left-3 right-3 z-20 pointer-events-none flex justify-center ${subtitlePositionClass}`}
              >
                <div
                  className={`text-center font-extrabold tracking-tight px-3 py-1.5 rounded-lg max-w-full ${subtitleSizeClass} ${
                    subtitleStyle.preset === 'highlight-box'
                      ? 'bg-black/75'
                      : subtitleStyle.preset === 'cinema'
                        ? 'bg-black/60 font-semibold'
                        : ''
                  }`}
                  style={
                    subtitleStyle.preset === 'bold-pop'
                      ? {
                          textShadow:
                            '0 2px 0 #000, 2px 0 0 #000, -2px 0 0 #000, 0 -2px 0 #000, 0 4px 10px rgba(0,0,0,0.9)',
                        }
                      : subtitleStyle.preset === 'minimal'
                        ? { textShadow: '0 2px 8px rgba(0,0,0,0.95)' }
                        : undefined
                  }
                >
                  {previewWords.map((w, idx) => (
                    <span
                      key={`${w.text}-${idx}`}
                      style={w.active ? { color: subtitleStyle.highlightColor } : { color: '#FFFFFF' }}
                      className={`inline-block mx-1 transition-transform duration-75 ${
                        w.active && (subtitleStyle.preset === 'bold-pop' || subtitleStyle.preset === 'highlight-box')
                          ? 'scale-110'
                          : 'scale-100'
                      }`}
                    >
                      {w.text}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Transport Bar */}
          <div className="w-full flex items-center justify-between gap-2 bg-gray-950/70 border border-gray-800 rounded-xl px-3.5 py-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleTogglePlay}
                disabled={!isVideoReady}
                className="w-9 h-9 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white flex items-center justify-center transition-colors"
                title={isPlaying ? 'Pause' : 'Lire'}
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
              </button>
              <button
                type="button"
                onClick={() => seekVideo(activeClip.start)}
                disabled={!isVideoReady}
                className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-gray-800 disabled:opacity-40 transition-colors"
                title="Revenir au début du clip"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setLoopClip((v) => !v)}
                className={`p-2 rounded-lg transition-colors ${
                  loopClip ? 'text-indigo-400 bg-indigo-500/10' : 'text-gray-500 hover:text-gray-300'
                }`}
                title="Lire l'extrait en boucle"
              >
                <Repeat className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setIsMuted((m) => !m)}
                className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-gray-800 transition-colors"
                title={isMuted ? 'Activer le son' : 'Couper le son'}
              >
                {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
            </div>

            <div className="text-xs font-mono tabular-nums text-gray-300">
              <span>{formatTimecode(currentTime)}</span>
              <span className="text-gray-600 mx-1">/</span>
              <span className="text-gray-400">{formatTimecode(videoDuration)}</span>
            </div>
          </div>

          {/* Interactive Timeline */}
          <div className="w-full bg-gray-950/50 border border-gray-800/80 rounded-xl p-4">
            <ClipTimeline
              duration={videoDuration}
              currentTime={currentTime}
              clips={clips}
              activeClip={activeClip}
              onSeek={seekVideo}
              onChangeRange={(start, end) => updateActiveClip({ start, end })}
              onSelectClip={handleSelectClip}
            />
          </div>
        </div>

        {/* RIGHT COLUMN: Dynamic Subtitles Editor & Export */}
        <div className="xl:col-span-4 flex flex-col justify-between bg-gray-950/50 border border-gray-800 rounded-xl p-5 space-y-5">
          <div className="space-y-4">
            {/* Subtitles header + tab switcher */}
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-semibold text-gray-200 flex items-center gap-1.5">
                <Subtitles className="w-4 h-4 text-indigo-400" />
                <span>Sous-titres dynamiques</span>
              </h4>

              <div className="flex items-center gap-1 p-0.5 bg-gray-900 border border-gray-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => setRightTab('style')}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                    rightTab === 'style' ? 'bg-gray-800 text-white' : 'text-gray-400 hover:text-gray-200'
                  }`}
                >
                  Style
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab('text')}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                    rightTab === 'text' ? 'bg-gray-800 text-white' : 'text-gray-400 hover:text-gray-200'
                  }`}
                >
                  Texte ({clipCaptions.length})
                </button>
              </div>
            </div>

            {rightTab === 'style' ? (
              <div className="space-y-4">
                {/* Enable subtitles toggle */}
                <label className="flex items-center justify-between gap-2 text-xs text-gray-300 cursor-pointer">
                  <span>Incruster les sous-titres sur la vidéo</span>
                  <input
                    type="checkbox"
                    checked={subtitleStyle.enabled}
                    onChange={(e) => setSubtitleStyle((s) => ({ ...s, enabled: e.target.checked }))}
                    className="rounded accent-indigo-500 w-4 h-4 cursor-pointer"
                  />
                </label>

                {/* Preset grid */}
                <div>
                  <span className="block text-xs text-gray-400 mb-1.5">Style d&apos;animation</span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {SUBTITLE_PRESETS.map((p) => (
                      <button
                        key={p.value}
                        type="button"
                        disabled={!subtitleStyle.enabled}
                        onClick={() => setSubtitleStyle((s) => ({ ...s, preset: p.value }))}
                        className={`py-2 px-3 rounded-lg text-xs font-medium border transition-colors disabled:opacity-40 ${
                          subtitleStyle.preset === p.value
                            ? 'bg-indigo-600/20 border-indigo-500 text-white'
                            : 'bg-gray-900 border-gray-800 text-gray-400 hover:text-gray-200'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Highlight color */}
                <div>
                  <span className="block text-xs text-gray-400 mb-1.5">Couleur du mot actif</span>
                  <div className="flex items-center gap-2">
                    {HIGHLIGHT_COLORS.map((c) => (
                      <button
                        key={c.value}
                        type="button"
                        disabled={!subtitleStyle.enabled}
                        onClick={() => setSubtitleStyle((s) => ({ ...s, highlightColor: c.value }))}
                        title={c.label}
                        className={`w-7 h-7 rounded-full border-2 transition-transform disabled:opacity-40 ${
                          subtitleStyle.highlightColor === c.value
                            ? 'border-white scale-110'
                            : 'border-gray-700 hover:scale-105'
                        }`}
                        style={{ backgroundColor: c.value }}
                      />
                    ))}
                  </div>
                </div>

                {/* Position & Size */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <span className="block text-xs text-gray-400 mb-1.5">Position</span>
                    <div className="grid grid-cols-3 gap-1 bg-gray-900 border border-gray-800 rounded-lg p-1">
                      {(
                        [
                          { value: 'top', label: 'Haut' },
                          { value: 'center', label: 'Milieu' },
                          { value: 'bottom', label: 'Bas' },
                        ] as Array<{ value: SubtitlePosition; label: string }>
                      ).map((pos) => (
                        <button
                          key={pos.value}
                          type="button"
                          disabled={!subtitleStyle.enabled}
                          onClick={() => setSubtitleStyle((s) => ({ ...s, position: pos.value }))}
                          className={`py-1 rounded text-[11px] font-medium transition-colors disabled:opacity-40 ${
                            subtitleStyle.position === pos.value
                              ? 'bg-gray-800 text-white'
                              : 'text-gray-400 hover:text-gray-200'
                          }`}
                        >
                          {pos.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <span className="block text-xs text-gray-400 mb-1.5">Taille</span>
                    <div className="grid grid-cols-3 gap-1 bg-gray-900 border border-gray-800 rounded-lg p-1">
                      {(
                        [
                          { value: 'sm', label: 'S' },
                          { value: 'md', label: 'M' },
                          { value: 'lg', label: 'L' },
                        ] as Array<{ value: SubtitleSize; label: string }>
                      ).map((sz) => (
                        <button
                          key={sz.value}
                          type="button"
                          disabled={!subtitleStyle.enabled}
                          onClick={() => setSubtitleStyle((s) => ({ ...s, fontSize: sz.value }))}
                          className={`py-1 rounded text-[11px] font-medium transition-colors disabled:opacity-40 ${
                            subtitleStyle.fontSize === sz.value
                              ? 'bg-gray-800 text-white'
                              : 'text-gray-400 hover:text-gray-200'
                          }`}
                        >
                          {sz.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Uppercase toggle */}
                <label className="flex items-center justify-between gap-2 text-xs text-gray-300 cursor-pointer">
                  <span>Texte en majuscules</span>
                  <input
                    type="checkbox"
                    disabled={!subtitleStyle.enabled}
                    checked={subtitleStyle.uppercase}
                    onChange={(e) => setSubtitleStyle((s) => ({ ...s, uppercase: e.target.checked }))}
                    className="rounded accent-indigo-500 w-4 h-4 cursor-pointer"
                  />
                </label>

                {captions.length === 0 && (
                  <button
                    type="button"
                    disabled={isCaptioningSlice || isAnalyzing}
                    onClick={handleGenerateActiveClipCaptions}
                    className="w-full py-2 px-3 rounded-lg bg-gray-800 hover:bg-gray-700 disabled:opacity-50 text-xs text-gray-200 font-medium flex items-center justify-center gap-1.5 transition-colors"
                  >
                    {isCaptioningSlice ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                        <span>Sous-titrage de l&apos;extrait en cours...</span>
                      </>
                    ) : (
                      <>
                        <Subtitles className="w-3.5 h-3.5 text-indigo-400" />
                        <span>Sous-titrer rapidement cet extrait ({Math.round(activeClip.end - activeClip.start)}s)</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={isCaptioningSlice || isAnalyzing}
                    onClick={handleGenerateActiveClipCaptions}
                    className="text-xs text-indigo-400 hover:text-indigo-300 disabled:opacity-50 font-medium flex items-center gap-1"
                  >
                    {isCaptioningSlice ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>{isCaptioningSlice ? 'Génération...' : 'Auto-sous-titrer cet extrait'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleAddCaptionAtPlayhead}
                    className="text-xs text-gray-300 hover:text-white font-medium flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Ajouter</span>
                  </button>
                </div>

                {clipCaptions.length === 0 ? (
                  <div className="py-8 text-center border border-dashed border-gray-800 rounded-lg px-4 space-y-2">
                    <p className="text-xs text-gray-400">Aucun sous-titre sur cet extrait.</p>
                    <button
                      type="button"
                      onClick={handleGenerateActiveClipCaptions}
                      disabled={isCaptioningSlice || isAnalyzing}
                      className="text-xs text-indigo-400 hover:text-indigo-300 font-medium"
                    >
                      {isCaptioningSlice ? 'Sous-titrage en cours...' : 'Générer les sous-titres de cet extrait'}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                    {clipCaptions.map((cue) => {
                      const isCurrent = activeCue?.id === cue.id;
                      return (
                        <div
                          key={cue.id}
                          className={`flex items-center gap-2 p-2 rounded-lg border transition-colors ${
                            isCurrent
                              ? 'bg-indigo-500/15 border-indigo-500/60'
                              : 'bg-gray-900 border-gray-800'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => seekVideo(cue.start)}
                            className="text-[11px] font-mono tabular-nums text-gray-400 hover:text-white shrink-0"
                            title="Aller à ce moment"
                          >
                            {formatShortClock(cue.start)}
                          </button>
                          <input
                            type="text"
                            value={cue.text}
                            onChange={(e) => handleUpdateCaptionText(cue.id, e.target.value)}
                            className="flex-1 min-w-0 bg-transparent text-xs text-gray-100 focus:outline-none focus:bg-gray-800/80 rounded px-1.5 py-0.5"
                          />
                          <button
                            type="button"
                            onClick={() => handleDeleteCaption(cue.id)}
                            className="text-gray-500 hover:text-red-400 shrink-0"
                            title="Supprimer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Export Section */}
          <div className="pt-4 border-t border-gray-800 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-gray-400">Qualité export 9:16</span>
              <div className="flex items-center gap-1 p-0.5 bg-gray-900 border border-gray-800 rounded-lg">
                {(
                  [
                    { value: '720', label: '720×1280' },
                    { value: '1080', label: '1080×1920' },
                  ] as const
                ).map((q) => (
                  <button
                    key={q.value}
                    type="button"
                    disabled={isExporting}
                    onClick={() => setExportQuality(q.value)}
                    className={`px-2.5 py-1 rounded text-[11px] font-mono tabular-nums transition-colors ${
                      exportQuality === q.value
                        ? 'bg-gray-800 text-white'
                        : 'text-gray-400 hover:text-gray-200'
                    }`}
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            </div>

            {exportError && (
              <div className="flex items-start gap-2 text-xs text-red-300 bg-red-950/40 p-2.5 rounded-lg border border-red-900/50">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{exportError}</span>
              </div>
            )}

            {isExporting ? (
              <div className="space-y-2.5">
                <div className="bg-gray-900 border border-gray-800 rounded-lg p-3 text-center space-y-2">
                  <div className="flex items-center justify-center gap-2 text-xs text-gray-200">
                    <RefreshCw className="w-3.5 h-3.5 text-indigo-400 animate-spin" />
                    <span>
                      {exportBytes.loaded > 0
                        ? `Téléchargement... ${formatBytes(exportBytes.loaded)}${exportProgressPct !== null ? ` (${exportProgressPct}%)` : ''}`
                        : 'Rendu vidéo 9:16 + incrustation des sous-titres...'}
                    </span>
                  </div>
                  {exportProgressPct !== null && (
                    <div className="w-full h-1.5 bg-gray-800 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-indigo-500 transition-all duration-200"
                        style={{ width: `${exportProgressPct}%` }}
                      />
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleCancelExport}
                  className="w-full py-2.5 rounded-xl bg-gray-800 hover:bg-gray-700 text-gray-200 text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Annuler le rendu</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={handleExportVerticalClip}
                  className="w-full py-3 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors shadow-lg shadow-indigo-600/20"
                >
                  <Scissors className="w-4 h-4" />
                  <span>Exporter le clip 9:16 ({Math.round(activeClip.end - activeClip.start)}s)</span>
                </button>

                {exportedClip && (
                  <div className="flex items-center justify-between gap-2 bg-green-950/30 border border-green-900/50 rounded-lg px-3 py-2">
                    <div className="flex items-center gap-1.5 text-xs text-green-400 min-w-0">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">Prêt ({formatBytes(exportedClip.sizeBytes)})</span>
                    </div>
                    <a
                      href={exportedClip.blobUrl}
                      download={exportedClip.filename}
                      className="text-xs font-medium text-white bg-green-600 hover:bg-green-500 px-2.5 py-1 rounded-md flex items-center gap-1 shrink-0 transition-colors"
                    >
                      <Download className="w-3 h-3" />
                      <span>Enregistrer</span>
                    </a>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ClipStudio;
