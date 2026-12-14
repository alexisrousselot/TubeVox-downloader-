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