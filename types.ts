export enum LoadingState {
  IDLE = 'IDLE',
  ANALYZING = 'ANALYZING',
  GENERATING = 'GENERATING',
  DOWNLOADING = 'DOWNLOADING',
  COMPLETE = 'COMPLETE',
  ERROR = 'ERROR',
}

export interface VideoMetadata {
  id: string;
  title: string;
  author?: string;
  durationSeconds?: number;
  thumbnail: string;
  fallbackThumbnail?: string;
  url: string;
  description: string;
  audioReady?: boolean;
  videoQualities?: number[];
}

export type AudioDownloadFormat = 'mp3' | 'm4a' | 'webm';
export type AudioBitrate = '128' | '192' | '320';
export type VideoResolution = '360' | '480' | '720' | '1080';

export enum AudioMode {
  CLIP_STUDIO = 'CLIP_STUDIO',
  ORIGINAL = 'ORIGINAL',
  VIDEO = 'VIDEO',
  TRANSCRIPTION = 'TRANSCRIPTION',
}

export type TranscriptionStyle = 'clean' | 'timestamps';
export type TranscriptionLanguage = 'auto' | 'fr' | 'en' | 'es';

export interface TranscriptionResult {
  transcript: string;
  wordCount: number;
  charCount: number;
  truncated?: boolean;
}

export interface CaptionWord {
  text: string;
  start: number;
  end: number;
}

export interface CaptionCue {
  id: string;
  start: number;
  end: number;
  text: string;
  words: CaptionWord[];
}

export interface PanKeyframe {
  time: number; // seconds relative to clip start
  x: number; // horizontal focus percentage 0..100
}

export type ClipCropMode = 'fill' | 'fit-blur';

export interface ClipSegment {
  id: string;
  title: string;
  summary: string;
  start: number;
  end: number;
  focusX: number;
  cropMode: ClipCropMode;
  dynamicPan: boolean;
  panKeyframes: PanKeyframe[];
}

export type SubtitlePreset = 'bold-pop' | 'highlight-box' | 'minimal' | 'cinema';
export type SubtitlePosition = 'top' | 'center' | 'bottom';
export type SubtitleSize = 'sm' | 'md' | 'lg';

export interface SubtitleStyleConfig {
  enabled: boolean;
  preset: SubtitlePreset;
  highlightColor: string;
  position: SubtitlePosition;
  fontSize: SubtitleSize;
  uppercase: boolean;
}

export interface ClipAnalysisResult {
  clips: ClipSegment[];
  captions: CaptionCue[];
  durationSeconds: number;
  truncated?: boolean;
}

export interface ClipExportRequest {
  videoId: string;
  title: string;
  start: number;
  end: number;
  quality: '720' | '1080';
  cropMode: ClipCropMode;
  focusX: number;
  dynamicPan: boolean;
  panKeyframes: PanKeyframe[];
  subtitlesEnabled: boolean;
  subtitleStyle: Omit<SubtitleStyleConfig, 'enabled'>;
  captions: CaptionCue[];
}