import React, { useState, useEffect, useRef } from 'react';
import {
  VideoMetadata,
  LoadingState,
  AudioMode,
  AudioDownloadFormat,
  AudioBitrate,
  VideoResolution,
  TranscriptionStyle,
  TranscriptionLanguage,
  TranscriptionResult,
} from '../types';
import {
  Play,
  Pause,
  Download,
  RefreshCw,
  Music2,
  Film,
  Scissors,
  AlertCircle,
  CheckCircle2,
  Clock,
  X,
  FileText,
  Copy,
  Check,
} from 'lucide-react';
import { transcribeYouTubeVideo } from '../services/geminiService';
import {
  downloadAudioDirectly,
  downloadVideoDirectly,
  DownloadedAudioResult,
} from '../services/extractionService';
import ClipStudio from './ClipStudio';

interface AudioGeneratorProps {
  metadata: VideoMetadata;
}

const BAR_HEIGHTS = [38, 72, 55, 92, 64, 85, 45, 96, 58, 78, 42, 68];

const FORMAT_OPTIONS: Array<{ value: AudioDownloadFormat; label: string; hint: string }> = [
  { value: 'mp3', label: 'MP3', hint: 'Compatible partout' },
  { value: 'm4a', label: 'M4A', hint: 'Audio MP4 / AAC' },
  { value: 'webm', label: 'WebM', hint: 'Audio Opus natif' },
];

const QUALITY_OPTIONS: Array<{ value: AudioBitrate; label: string }> = [
  { value: '128', label: '128 kbps' },
  { value: '192', label: '192 kbps' },
  { value: '320', label: '320 kbps' },
];

const VIDEO_RESOLUTION_OPTIONS: Array<{
  value: VideoResolution;
  height: number;
  label: string;
  hint: string;
}> = [
  { value: '360', height: 360, label: '360p', hint: 'Léger & rapide' },
  { value: '480', height: 480, label: '480p', hint: 'Qualité standard' },
  { value: '720', height: 720, label: '720p HD', hint: 'Recommandé' },
  { value: '1080', height: 1080, label: '1080p', hint: 'Full HD' },
];

const TRANSCRIPTION_STYLES: Array<{ value: TranscriptionStyle; label: string; hint: string }> = [
  { value: 'clean', label: 'Texte fluide', hint: 'Paragraphes propres sans codes temporels' },
  { value: 'timestamps', label: 'Avec horodatage', hint: 'Repères [MM:SS] par segment' },
];

const LANGUAGE_OPTIONS: Array<{ value: TranscriptionLanguage; label: string }> = [
  { value: 'auto', label: 'Automatique' },
  { value: 'fr', label: 'Français' },
  { value: 'en', label: 'Anglais' },
  { value: 'es', label: 'Espagnol' },
];

function formatDuration(seconds?: number): string | null {
  if (!seconds || seconds <= 0) return null;
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(0)} Ko`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
}

const AudioGenerator: React.FC<AudioGeneratorProps> = ({ metadata }) => {
  const [mode, setMode] = useState<AudioMode>(AudioMode.CLIP_STUDIO);
  const [status, setStatus] = useState<LoadingState>(LoadingState.IDLE);
  const [error, setError] = useState<string | null>(null);
  const [thumbnailSrc, setThumbnailSrc] = useState(metadata.thumbnail);

  // Direct Original Audio State
  const [downloadFormat, setDownloadFormat] = useState<AudioDownloadFormat>('mp3');
  const [downloadQuality, setDownloadQuality] = useState<AudioBitrate>('192');
  const [downloadedAudio, setDownloadedAudio] = useState<DownloadedAudioResult | null>(null);
  const [downloadBytes, setDownloadBytes] = useState<{ loaded: number; total: number | null }>({
    loaded: 0,
    total: null,
  });
  const [isOriginalPlaying, setIsOriginalPlaying] = useState(false);
  const originalAudioRef = useRef<HTMLAudioElement | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);

  // Direct MP4 Video State
  const [videoResolution, setVideoResolution] = useState<VideoResolution>('720');
  const [downloadedVideo, setDownloadedVideo] = useState<DownloadedAudioResult | null>(null);
  const [videoDownloadBytes, setVideoDownloadBytes] = useState<{ loaded: number; total: number | null }>({
    loaded: 0,
    total: null,
  });
  const [isDownloadingVideo, setIsDownloadingVideo] = useState(false);
  const videoElementRef = useRef<HTMLVideoElement | null>(null);
  const videoAbortRef = useRef<AbortController | null>(null);

  // Transcription State
  const [transcriptionStyle, setTranscriptionStyle] = useState<TranscriptionStyle>('clean');
  const [transcriptionLanguage, setTranscriptionLanguage] = useState<TranscriptionLanguage>('auto');
  const [transcription, setTranscription] = useState<TranscriptionResult | null>(null);
  const [copied, setCopied] = useState(false);
  const transcribeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    downloadAbortRef.current?.abort();
    videoAbortRef.current?.abort();
    transcribeAbortRef.current?.abort();
    setDownloadedAudio((prev) => {
      if (prev) URL.revokeObjectURL(prev.blobUrl);
      return null;
    });
    setDownloadedVideo((prev) => {
      if (prev) URL.revokeObjectURL(prev.blobUrl);
      return null;
    });
    if (metadata.videoQualities && metadata.videoQualities.length > 0) {
      if (metadata.videoQualities.includes(720)) {
        setVideoResolution('720');
      } else {
        const highest = metadata.videoQualities[metadata.videoQualities.length - 1];
        setVideoResolution(String(highest) as VideoResolution);
      }
    } else {
      setVideoResolution('720');
    }
    setTranscription(null);
    setCopied(false);
    setIsOriginalPlaying(false);
    setIsDownloadingVideo(false);
    setDownloadBytes({ loaded: 0, total: null });
    setVideoDownloadBytes({ loaded: 0, total: null });
    setStatus(LoadingState.IDLE);
    setError(null);
    setThumbnailSrc(metadata.thumbnail);
  }, [metadata]);

  useEffect(() => {
    return () => {
      downloadAbortRef.current?.abort();
      videoAbortRef.current?.abort();
      transcribeAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (downloadedAudio) URL.revokeObjectURL(downloadedAudio.blobUrl);
    };
  }, [downloadedAudio]);

  useEffect(() => {
    return () => {
      if (downloadedVideo) URL.revokeObjectURL(downloadedVideo.blobUrl);
    };
  }, [downloadedVideo]);

  const handleModeSwitch = (nextMode: AudioMode) => {
    originalAudioRef.current?.pause();
    videoElementRef.current?.pause();
    setIsOriginalPlaying(false);
    setMode(nextMode);
    setError(null);
  };

  const triggerBrowserSave = (blobUrl: string, filename: string) => {
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleDirectDownload = async () => {
    downloadAbortRef.current?.abort();
    const controller = new AbortController();
    downloadAbortRef.current = controller;

    originalAudioRef.current?.pause();
    setIsOriginalPlaying(false);
    setStatus(LoadingState.DOWNLOADING);
    setError(null);
    setDownloadBytes({ loaded: 0, total: null });

    setDownloadedAudio((prev) => {
      if (prev) URL.revokeObjectURL(prev.blobUrl);
      return null;
    });

    try {
      const result = await downloadAudioDirectly(
        metadata.id,
        downloadFormat,
        downloadQuality,
        metadata.title,
        (loaded, total) => setDownloadBytes({ loaded, total }),
        controller.signal
      );

      setDownloadedAudio(result);
      setStatus(LoadingState.COMPLETE);
      triggerBrowserSave(result.blobUrl, result.filename);
    } catch (err) {
      if (controller.signal.aborted) {
        setStatus(LoadingState.IDLE);
        return;
      }
      const message = err instanceof Error ? err.message : "Échec du téléchargement de l'audio.";
      setError(message);
      setStatus(LoadingState.ERROR);
    }
  };

  const handleCancelDownload = () => {
    downloadAbortRef.current?.abort();
    setStatus(LoadingState.IDLE);
    setDownloadBytes({ loaded: 0, total: null });
  };

  const handleDirectVideoDownload = async () => {
    videoAbortRef.current?.abort();
    const controller = new AbortController();
    videoAbortRef.current = controller;

    videoElementRef.current?.pause();
    setIsDownloadingVideo(true);
    setError(null);
    setVideoDownloadBytes({ loaded: 0, total: null });

    setDownloadedVideo((prev) => {
      if (prev) URL.revokeObjectURL(prev.blobUrl);
      return null;
    });

    try {
      const result = await downloadVideoDirectly(
        metadata.id,
        videoResolution,
        metadata.title,
        (loaded, total) => setVideoDownloadBytes({ loaded, total }),
        controller.signal
      );

      setDownloadedVideo(result);
      setIsDownloadingVideo(false);
      triggerBrowserSave(result.blobUrl, result.filename);
    } catch (err) {
      setIsDownloadingVideo(false);
      if (controller.signal.aborted) {
        return;
      }
      const message = err instanceof Error ? err.message : 'Échec du téléchargement de la vidéo MP4.';
      setError(message);
    }
  };

  const handleCancelVideoDownload = () => {
    videoAbortRef.current?.abort();
    setIsDownloadingVideo(false);
    setVideoDownloadBytes({ loaded: 0, total: null });
  };

  const handleSelectVideoResolution = (nextResolution: VideoResolution) => {
    if (nextResolution === videoResolution) return;
    videoElementRef.current?.pause();
    setDownloadedVideo((prev) => {
      if (prev) URL.revokeObjectURL(prev.blobUrl);
      return null;
    });
    setError(null);
    setVideoResolution(nextResolution);
  };

  const handleToggleOriginalPlayback = () => {
    if (!originalAudioRef.current) return;
    if (isOriginalPlaying) {
      originalAudioRef.current.pause();
    } else {
      originalAudioRef.current.play().catch((err) => {
        console.error('Audio playback failed:', err);
        setError('Impossible de lire cet audio dans ce navigateur.');
      });
    }
  };

  const handleStartTranscription = async () => {
    transcribeAbortRef.current?.abort();
    const controller = new AbortController();
    transcribeAbortRef.current = controller;

    setStatus(LoadingState.GENERATING);
    setError(null);
    setCopied(false);

    try {
      const result = await transcribeYouTubeVideo(
        metadata.id,
        transcriptionStyle,
        transcriptionLanguage,
        controller.signal
      );
      setTranscription(result);
      setStatus(LoadingState.COMPLETE);
    } catch (err) {
      if (controller.signal.aborted) {
        setStatus(LoadingState.IDLE);
        return;
      }
      const message = err instanceof Error ? err.message : 'Échec de la transcription textuelle.';
      setError(message);
      setStatus(LoadingState.ERROR);
    }
  };

  const handleCancelTranscription = () => {
    transcribeAbortRef.current?.abort();
    setStatus(LoadingState.IDLE);
  };

  const handleCopyTranscript = async () => {
    if (!transcription?.transcript) return;
    try {
      await navigator.clipboard.writeText(transcription.transcript);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Impossible de copier automatiquement dans le presse-papiers.');
    }
  };

  const handleDownloadTranscriptTxt = () => {
    if (!transcription?.transcript) return;
    const safeTitle =
      (metadata.title || 'transcription')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9\-_ ]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80) || 'transcription';

    const blob = new Blob([transcription.transcript], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    triggerBrowserSave(url, `${safeTitle}-transcription.txt`);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const formattedDuration = formatDuration(metadata.durationSeconds);

  const handleSelectFormat = (nextFormat: AudioDownloadFormat) => {
    if (nextFormat === downloadFormat) return;
    originalAudioRef.current?.pause();
    setIsOriginalPlaying(false);
    setDownloadedAudio((prev) => {
      if (prev) URL.revokeObjectURL(prev.blobUrl);
      return null;
    });
    setError(null);
    setDownloadFormat(nextFormat);
  };

  const handleSelectQuality = (nextQuality: AudioBitrate) => {
    if (nextQuality === downloadQuality) return;
    originalAudioRef.current?.pause();
    setIsOriginalPlaying(false);
    setDownloadedAudio((prev) => {
      if (prev) URL.revokeObjectURL(prev.blobUrl);
      return null;
    });
    setError(null);
    setDownloadQuality(nextQuality);
  };

  const renderOriginalConfig = () => (
    <div className="space-y-6">
      <div>
        <label className="block text-sm font-medium text-gray-300 mb-2">
          Format audio
        </label>
        <div className="grid grid-cols-3 gap-2">
          {FORMAT_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              disabled={status === LoadingState.DOWNLOADING}
              onClick={() => handleSelectFormat(opt.value)}
              className={`px-3 py-3 rounded-xl text-left transition-all border disabled:opacity-50 ${
                downloadFormat === opt.value
                  ? 'bg-indigo-600/20 border-indigo-500 text-white'
                  : 'bg-gray-800/50 border-gray-700 text-gray-400 hover:bg-gray-800 hover:border-gray-600'
              }`}
            >
              <div className="font-semibold text-sm">{opt.label}</div>
              <div className="text-[11px] opacity-70 mt-0.5">{opt.hint}</div>
            </button>
          ))}
        </div>
      </div>

      {downloadFormat === 'mp3' && (
        <div>
          <label className="block text-sm font-medium text-gray-300 mb-2">
            Qualité MP3
          </label>
          <div className="grid grid-cols-3 gap-2">
            {QUALITY_OPTIONS.map((q) => (
              <button
                key={q.value}
                type="button"
                disabled={status === LoadingState.DOWNLOADING}
                onClick={() => handleSelectQuality(q.value)}
                className={`py-2.5 px-3 rounded-xl text-sm font-medium transition-all border disabled:opacity-50 ${
                  downloadQuality === q.value
                    ? 'bg-indigo-600/20 border-indigo-500 text-white'
                    : 'bg-gray-800/50 border-gray-700 text-gray-400 hover:bg-gray-800 hover:border-gray-600'
                }`}
              >
                {q.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="bg-gray-950/60 border border-gray-800 rounded-xl p-4 text-xs text-gray-400 leading-relaxed">
        L&apos;audio est extrait et converti directement par l&apos;application, sans redirection ni site externe. Une fois prêt, le fichier est téléchargé sur votre appareil et disponible à l&apos;écoute ici.
      </div>
    </div>
  );

  const renderOriginalDownloadPanel = () => {
    const isDownloading = status === LoadingState.DOWNLOADING;
    const progressPct =
      downloadBytes.total && downloadBytes.total > 0
        ? Math.min(100, Math.round((downloadBytes.loaded / downloadBytes.total) * 100))
        : null;

    return (
      <div className="flex flex-col justify-between h-full">
        <div className="space-y-4">
          <div className="h-32 flex items-center justify-center bg-gray-900 rounded-xl border border-dashed border-gray-800 relative overflow-hidden">
            {downloadedAudio ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-indigo-900/10 px-4">
                <div className="flex gap-1.5 h-10 items-end mb-2">
                  {BAR_HEIGHTS.map((height, i) => (
                    <div
                      key={i}
                      className={`w-2 bg-indigo-500 rounded-full ${isOriginalPlaying ? 'animate-music-bar' : 'opacity-60'}`}
                      style={{
                        height: `${height}%`,
                        animationDelay: `${i * 0.08}s`,
                      }}
                    />
                  ))}
                </div>
                <div className="flex items-center gap-1.5 text-xs text-green-400">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Prêt ({formatBytes(downloadedAudio.sizeBytes)})</span>
                </div>
              </div>
            ) : isDownloading ? (
              <div className="text-center px-6 w-full">
                <RefreshCw className="w-6 h-6 text-indigo-400 animate-spin mx-auto mb-2" />
                <p className="text-xs font-medium text-gray-200">
                  {downloadBytes.loaded > 0
                    ? `Téléchargement... ${formatBytes(downloadBytes.loaded)}${progressPct !== null ? ` (${progressPct}%)` : ''}`
                    : downloadFormat === 'mp3'
                      ? 'Extraction et conversion en MP3...'
                      : 'Extraction du flux audio...'}
                </p>
                {progressPct !== null && (
                  <div className="w-full max-w-xs mx-auto h-1.5 bg-gray-800 rounded-full overflow-hidden mt-3">
                    <div
                      className="h-full bg-indigo-500 transition-all duration-200"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                )}
              </div>
            ) : (
              <div className="text-center px-4">
                <div className="w-12 h-12 rounded-full bg-gray-800 flex items-center justify-center mx-auto mb-2">
                  <Music2 className="w-5 h-5 text-indigo-400" />
                </div>
                <p className="text-xs text-gray-400">
                  Cliquez ci-dessous pour extraire et télécharger directement en {downloadFormat.toUpperCase()}
                </p>
              </div>
            )}
          </div>

          {downloadedAudio && (
            <audio
              ref={originalAudioRef}
              src={downloadedAudio.blobUrl}
              controls
              onPlay={() => setIsOriginalPlaying(true)}
              onPause={() => setIsOriginalPlaying(false)}
              onEnded={() => setIsOriginalPlaying(false)}
              className="w-full h-10"
            />
          )}
        </div>

        <div className="mt-6 space-y-3">
          {error && (
            <div className="flex items-start gap-2 text-xs text-red-300 bg-red-950/40 p-3 rounded-lg border border-red-900/50">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {isDownloading ? (
            <button
              type="button"
              onClick={handleCancelDownload}
              className="w-full bg-gray-800 hover:bg-gray-700 text-gray-200 py-3 rounded-xl font-medium transition-all flex items-center justify-center gap-2"
            >
              <X className="w-4 h-4" />
              Annuler
            </button>
          ) : !downloadedAudio ? (
            <button
              type="button"
              onClick={handleDirectDownload}
              className="w-full bg-indigo-600 hover:bg-indigo-500 text-white py-3 rounded-xl font-medium transition-all shadow-lg shadow-indigo-600/20 flex items-center justify-center gap-2"
            >
              <Download className="w-4 h-4" />
              Télécharger en {downloadFormat.toUpperCase()}
              {downloadFormat === 'mp3' ? ` (${downloadQuality} kbps)` : ''}
            </button>
          ) : (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={handleToggleOriginalPlayback}
                  className="bg-gray-800 hover:bg-gray-700 text-white py-3 rounded-xl font-medium transition-all flex items-center justify-center gap-2"
                >
                  {isOriginalPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  {isOriginalPlaying ? 'Pause' : 'Écouter'}
                </button>
                <a
                  href={downloadedAudio.blobUrl}
                  download={downloadedAudio.filename}
                  className="bg-green-600 hover:bg-green-500 text-white py-3 rounded-xl font-medium transition-all shadow-lg shadow-green-600/20 flex items-center justify-center gap-2"
                >
                  <Download className="w-4 h-4" />
                  Enregistrer
                </a>
              </div>
              <button
                type="button"
                onClick={handleDirectDownload}
                className="w-full text-xs text-gray-400 hover:text-gray-200 py-1.5 transition-colors flex items-center justify-center gap-1.5"
              >
                <RefreshCw className="w-3 h-3" />
                Extraire à nouveau ({downloadFormat.toUpperCase()})
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderVideoConfig = () => {
    const availableHeights = metadata.videoQualities && metadata.videoQualities.length > 0
      ? metadata.videoQualities
      : null;

    return (
      <div className="space-y-6">
        <div>
          <label className="block text-sm font-medium text-gray-300 mb-2">
            Qualité vidéo MP4
          </label>
          <div className="grid grid-cols-2 gap-2">
            {VIDEO_RESOLUTION_OPTIONS.map((opt) => {
              const isUnavailable = availableHeights ? !availableHeights.includes(opt.height) : false;
              const isSelected = videoResolution === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={isDownloadingVideo || isUnavailable}
                  onClick={() => handleSelectVideoResolution(opt.value)}
                  className={`px-3.5 py-3 rounded-xl text-left transition-all border disabled:opacity-40 disabled:cursor-not-allowed ${
                    isSelected
                      ? 'bg-indigo-600/20 border-indigo-500 text-white'
                      : 'bg-gray-800/50 border-gray-700 text-gray-400 hover:bg-gray-800 hover:border-gray-600'
                  }`}
                >
                  <div className="font-semibold text-sm">{opt.label}</div>
                  <div className="text-[11px] opacity-70 mt-0.5">
                    {isUnavailable ? 'Indisponible' : opt.hint}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="bg-gray-950/60 border border-gray-800 rounded-xl p-4 text-xs text-gray-400 leading-relaxed">
          La vidéo (H.264) et la piste audio sont assemblées directement sur le serveur en un fichier <span className="text-gray-200 font-medium">.MP4</span> prêt à lire sur tous vos appareils, sans redirection externe.
        </div>
      </div>
    );
  };

  const renderVideoDownloadPanel = () => {
    const progressPct =
      videoDownloadBytes.total && videoDownloadBytes.total > 0
        ? Math.min(100, Math.round((videoDownloadBytes.loaded / videoDownloadBytes.total) * 100))
        : null;

    return (
      <div className="flex flex-col justify-between h-full">
        <div className="space-y-3">
          {downloadedVideo ? (
            <div className="space-y-2.5">
              <video
                ref={videoElementRef}
                src={downloadedVideo.blobUrl}
                controls
                playsInline
                className="w-full max-h-60 rounded-xl bg-black border border-gray-800"
              />
              <div className="flex items-center justify-center gap-1.5 text-xs text-green-400">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Vidéo MP4 {videoResolution}p prête ({formatBytes(downloadedVideo.sizeBytes)})</span>
              </div>
            </div>
          ) : isDownloadingVideo ? (
            <div className="h-44 flex flex-col items-center justify-center bg-gray-900 rounded-xl border border-dashed border-gray-800 px-6 text-center">
              <RefreshCw className="w-6 h-6 text-indigo-400 animate-spin mx-auto mb-2.5" />
              <p className="text-xs font-medium text-gray-200">
                {videoDownloadBytes.loaded > 0
                  ? `Téléchargement MP4... ${formatBytes(videoDownloadBytes.loaded)}${progressPct !== null ? ` (${progressPct}%)` : ''}`
                  : `Extraction et assemblage vidéo MP4 (${videoResolution}p)...`}
              </p>
              {videoDownloadBytes.loaded === 0 && (
                <p className="text-[11px] text-gray-500 mt-1">
                  Cela peut prendre quelques secondes pour les vidéos HD.
                </p>
              )}
              {progressPct !== null && (
                <div className="w-full max-w-xs mx-auto h-1.5 bg-gray-800 rounded-full overflow-hidden mt-3">
                  <div
                    className="h-full bg-indigo-500 transition-all duration-200"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="h-44 flex flex-col items-center justify-center bg-gray-900 rounded-xl border border-dashed border-gray-800 px-4 text-center">
              <div className="w-12 h-12 rounded-full bg-gray-800 flex items-center justify-center mx-auto mb-2">
                <Film className="w-5 h-5 text-indigo-400" />
              </div>
              <p className="text-xs text-gray-400">
                Cliquez ci-dessous pour télécharger la vidéo complète en MP4 ({videoResolution}p)
              </p>
            </div>
          )}
        </div>

        <div className="mt-6 space-y-3">
          {error && (
            <div className="flex items-start gap-2 text-xs text-red-300 bg-red-950/40 p-3 rounded-lg border border-red-900/50">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {isDownloadingVideo ? (
            <button
              type="button"
              onClick={handleCancelVideoDownload}
              className="w-full bg-gray-800 hover:bg-gray-700 text-gray-200 py-3 rounded-xl font-medium transition-all flex items-center justify-center gap-2"
            >
              <X className="w-4 h-4" />
              Annuler
            </button>
          ) : !downloadedVideo ? (
            <button
              type="button"
              onClick={handleDirectVideoDownload}
              className="w-full bg-indigo-600 hover:bg-indigo-500 text-white py-3 rounded-xl font-medium transition-all shadow-lg shadow-indigo-600/20 flex items-center justify-center gap-2"
            >
              <Download className="w-4 h-4" />
              Télécharger la vidéo MP4 ({videoResolution}p)
            </button>
          ) : (
            <div className="space-y-2">
              <a
                href={downloadedVideo.blobUrl}
                download={downloadedVideo.filename}
                className="w-full bg-green-600 hover:bg-green-500 text-white py-3 rounded-xl font-medium transition-all shadow-lg shadow-green-600/20 flex items-center justify-center gap-2"
              >
                <Download className="w-4 h-4" />
                Enregistrer la vidéo MP4
              </a>
              <button
                type="button"
                onClick={handleDirectVideoDownload}
                className="w-full text-xs text-gray-400 hover:text-gray-200 py-1.5 transition-colors flex items-center justify-center gap-1.5"
              >
                <RefreshCw className="w-3 h-3" />
                Télécharger à nouveau ({videoResolution}p)
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderTranscriptionConfig = () => {
    const isTranscribing = status === LoadingState.GENERATING;
    return (
      <div className="space-y-6">
        <div>
          <label className="block text-sm font-medium text-gray-300 mb-2">
            Format de transcription
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {TRANSCRIPTION_STYLES.map((opt) => (
              <button
                key={opt.value}
                type="button"
                disabled={isTranscribing}
                onClick={() => setTranscriptionStyle(opt.value)}
                className={`px-4 py-3 rounded-xl text-left transition-all border disabled:opacity-50 ${
                  transcriptionStyle === opt.value
                    ? 'bg-indigo-600/20 border-indigo-500 text-white'
                    : 'bg-gray-800/50 border-gray-700 text-gray-400 hover:bg-gray-800 hover:border-gray-600'
                }`}
              >
                <div className="font-medium text-sm">{opt.label}</div>
                <div className="text-xs opacity-70 mt-0.5">{opt.hint}</div>
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-300 mb-2">
            Langue parlée
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {LANGUAGE_OPTIONS.map((lang) => (
              <button
                key={lang.value}
                type="button"
                disabled={isTranscribing}
                onClick={() => setTranscriptionLanguage(lang.value)}
                className={`py-2.5 px-3 rounded-xl text-sm font-medium transition-all border disabled:opacity-50 ${
                  transcriptionLanguage === lang.value
                    ? 'bg-indigo-600/20 border-indigo-500 text-white'
                    : 'bg-gray-800/50 border-gray-700 text-gray-400 hover:bg-gray-800 hover:border-gray-600'
                }`}
              >
                {lang.label}
              </button>
            ))}
          </div>
        </div>

        <div className="bg-gray-950/60 border border-gray-800 rounded-xl p-4 text-xs text-gray-400 leading-relaxed">
          La piste audio est extraite directement depuis la vidéo puis transcrite en texte grâce à Gemini (jusqu&apos;à 30 minutes par vidéo).
        </div>
      </div>
    );
  };

  const renderTranscriptionPanel = () => {
    const isTranscribing = status === LoadingState.GENERATING;

    return (
      <div className="flex flex-col justify-between h-full">
        <div className="space-y-3">
          {transcription ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-gray-400">
                <span>
                  {transcription.wordCount} mots &middot; {transcription.charCount} caractères
                </span>
                {transcription.truncated && (
                  <span className="text-amber-400">Limité aux 30 premières minutes</span>
                )}
              </div>
              <div className="bg-gray-900 border border-gray-800 rounded-xl p-4 max-h-64 overflow-y-auto text-sm text-gray-200 leading-relaxed whitespace-pre-wrap select-text">
                {transcription.transcript}
              </div>
            </div>
          ) : isTranscribing ? (
            <div className="h-44 flex flex-col items-center justify-center bg-gray-900 rounded-xl border border-dashed border-gray-800 px-6 text-center">
              <RefreshCw className="w-6 h-6 text-indigo-400 animate-spin mb-3" />
              <p className="text-sm font-medium text-gray-200">
                Extraction de l&apos;audio et transcription en cours...
              </p>
              <p className="text-xs text-gray-500 mt-1">
                Cela peut prendre quelques secondes selon la durée de la vidéo.
              </p>
            </div>
          ) : (
            <div className="h-44 flex flex-col items-center justify-center bg-gray-900 rounded-xl border border-dashed border-gray-800 px-4 text-center">
              <div className="w-12 h-12 rounded-full bg-gray-800 flex items-center justify-center mb-2">
                <FileText className="w-5 h-5 text-indigo-400" />
              </div>
              <p className="text-xs text-gray-400">
                La transcription complète de la vidéo apparaîtra ici
              </p>
            </div>
          )}
        </div>

        <div className="mt-6 space-y-3">
          {error && (
            <div className="flex items-start gap-2 text-xs text-red-300 bg-red-950/40 p-3 rounded-lg border border-red-900/50">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {isTranscribing ? (
            <button
              type="button"
              onClick={handleCancelTranscription}
              className="w-full bg-gray-800 hover:bg-gray-700 text-gray-200 py-3 rounded-xl font-medium transition-all flex items-center justify-center gap-2"
            >
              <X className="w-4 h-4" />
              Annuler
            </button>
          ) : !transcription ? (
            <button
              type="button"
              onClick={handleStartTranscription}
              className="w-full bg-indigo-600 hover:bg-indigo-500 text-white py-3 rounded-xl font-medium transition-all shadow-lg shadow-indigo-600/20 flex items-center justify-center gap-2"
            >
              <FileText className="w-4 h-4" />
              Lancer la transcription
            </button>
          ) : (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={handleCopyTranscript}
                  className="bg-gray-800 hover:bg-gray-700 text-white py-3 rounded-xl font-medium transition-all flex items-center justify-center gap-2"
                >
                  {copied ? <Check className="w-4 h-4 text-green-400" /> : <Copy className="w-4 h-4" />}
                  {copied ? 'Copié !' : 'Copier'}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadTranscriptTxt}
                  className="bg-green-600 hover:bg-green-500 text-white py-3 rounded-xl font-medium transition-all shadow-lg shadow-green-600/20 flex items-center justify-center gap-2"
                >
                  <Download className="w-4 h-4" />
                  Télécharger .TXT
                </button>
              </div>
              <button
                type="button"
                onClick={handleStartTranscription}
                className="w-full text-xs text-gray-400 hover:text-gray-200 py-1.5 transition-colors flex items-center justify-center gap-1.5"
              >
                <RefreshCw className="w-3 h-3" />
                Relancer la transcription
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="bg-gray-900 rounded-2xl border border-gray-800 overflow-hidden shadow-2xl">
      {/* Tab Navigation */}
      <div className="flex border-b border-gray-800 overflow-x-auto">
        <button
          type="button"
          onClick={() => handleModeSwitch(AudioMode.CLIP_STUDIO)}
          className={`flex-1 py-4 px-3 text-sm font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
            mode === AudioMode.CLIP_STUDIO
              ? 'bg-gray-800/50 text-white border-b-2 border-indigo-500'
              : 'text-gray-400 hover:text-gray-200 hover:bg-gray-800/30'
          }`}
        >
          <Scissors className="w-4 h-4 shrink-0" />
          <span>Studio Clip 9:16</span>
        </button>
        <button
          type="button"
          onClick={() => handleModeSwitch(AudioMode.ORIGINAL)}
          className={`flex-1 py-4 px-3 text-sm font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
            mode === AudioMode.ORIGINAL
              ? 'bg-gray-800/50 text-white border-b-2 border-indigo-500'
              : 'text-gray-400 hover:text-gray-200 hover:bg-gray-800/30'
          }`}
        >
          <Music2 className="w-4 h-4 shrink-0" />
          <span>Audio</span>
        </button>
        <button
          type="button"
          onClick={() => handleModeSwitch(AudioMode.VIDEO)}
          className={`flex-1 py-4 px-3 text-sm font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
            mode === AudioMode.VIDEO
              ? 'bg-gray-800/50 text-white border-b-2 border-indigo-500'
              : 'text-gray-400 hover:text-gray-200 hover:bg-gray-800/30'
          }`}
        >
          <Film className="w-4 h-4 shrink-0" />
          <span>Vidéo MP4</span>
        </button>
        <button
          type="button"
          onClick={() => handleModeSwitch(AudioMode.TRANSCRIPTION)}
          className={`flex-1 py-4 px-3 text-sm font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
            mode === AudioMode.TRANSCRIPTION
              ? 'bg-gray-800/50 text-white border-b-2 border-indigo-500'
              : 'text-gray-400 hover:text-gray-200 hover:bg-gray-800/30'
          }`}
        >
          <FileText className="w-4 h-4 shrink-0" />
          <span>Transcription</span>
        </button>
      </div>

      {mode === AudioMode.CLIP_STUDIO ? (
        <div className="p-5 md:p-7">
          <ClipStudio metadata={metadata} />
        </div>
      ) : (
        <div className="p-6 md:p-8 grid grid-cols-1 lg:grid-cols-2 gap-8">
          {/* Left Column: Configuration */}
          <div>
            {mode === AudioMode.VIDEO
              ? renderVideoConfig()
              : mode === AudioMode.TRANSCRIPTION
                ? renderTranscriptionConfig()
                : renderOriginalConfig()}
          </div>

          {/* Right Column: Preview & Action */}
          <div className="flex flex-col justify-between bg-gray-950/50 rounded-xl border border-gray-800/50 p-6">
            <div className="flex items-start gap-4 mb-6">
              <img
                src={thumbnailSrc}
                alt={metadata.title}
                onError={() => {
                  if (metadata.fallbackThumbnail && thumbnailSrc !== metadata.fallbackThumbnail) {
                    setThumbnailSrc(metadata.fallbackThumbnail);
                  }
                }}
                className="w-24 h-24 object-cover rounded-lg shadow-lg opacity-90 bg-gray-800 shrink-0"
              />
              <div className="min-w-0">
                <h4 className="text-white font-medium line-clamp-2">{metadata.title}</h4>
                <p className="text-xs text-gray-400 mt-1">
                  {metadata.author ? metadata.author : 'YouTube'}
                </p>
                {formattedDuration && (
                  <div className="mt-2 inline-flex items-center gap-1 text-xs text-gray-400 font-mono tabular-nums">
                    <Clock className="w-3 h-3" />
                    <span>{formattedDuration}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="flex-1">
              {mode === AudioMode.VIDEO
                ? renderVideoDownloadPanel()
                : mode === AudioMode.TRANSCRIPTION
                  ? renderTranscriptionPanel()
                  : renderOriginalDownloadPanel()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AudioGenerator;