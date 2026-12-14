import type {
  AudioBitrate,
  AudioDownloadFormat,
  VideoMetadata,
  VideoResolution,
} from '../types';

export const getVideoIdFromUrl = (url: string): string | null => {
  const regExp = /(?:youtu\.be\/|v\/|u\/\w\/|embed\/|shorts\/|live\/|watch\?v=|&v=)([a-zA-Z0-9_-]{11})/;
  const match = url.match(regExp);
  return match ? match[1] : null;
};

export const fetchVideoMetadata = async (url: string): Promise<VideoMetadata> => {
  const response = await fetch('/api/youtube/metadata', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || "Impossible d'analyser cette URL YouTube.");
  }

  return data as VideoMetadata;
};

export const buildDirectDownloadUrl = (
  videoId: string,
  format: AudioDownloadFormat,
  quality: AudioBitrate,
  title: string,
  inline = false
): string => {
  const params = new URLSearchParams({
    videoId,
    format,
    quality,
    title,
  });
  if (inline) {
    params.set('inline', '1');
  }
  return `/api/youtube/download?${params.toString()}`;
};

export const buildDirectVideoDownloadUrl = (
  videoId: string,
  resolution: VideoResolution,
  title: string
): string => {
  const params = new URLSearchParams({
    videoId,
    format: 'mp4',
    resolution,
    title,
  });
  return `/api/youtube/download?${params.toString()}`;
};

export interface DownloadedAudioResult {
  blobUrl: string;
  filename: string;
  sizeBytes: number;
  mimeType: string;
}

const sanitizeTitleForFile = (title: string): string =>
  title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\-_ ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'youtube-media';

async function streamDownloadToBlob(
  url: string,
  fallbackMime: string,
  onProgress?: (loadedBytes: number, totalBytes: number | null) => void,
  signal?: AbortSignal
): Promise<{ blobUrl: string; sizeBytes: number; mimeType: string }> {
  const response = await fetch(url, { signal });

  if (!response.ok) {
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || 'Échec du téléchargement.');
    }
    throw new Error(`Erreur lors du téléchargement (${response.status}).`);
  }

  const mimeType = response.headers.get('content-type') || fallbackMime;
  const totalHeader = response.headers.get('content-length');
  const totalBytes = totalHeader ? Number(totalHeader) : null;

  const chunks: Uint8Array[] = [];
  let loadedBytes = 0;

  if (response.body) {
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loadedBytes += value.byteLength;
        onProgress?.(loadedBytes, totalBytes);
      }
    }
  } else {
    const buf = new Uint8Array(await response.arrayBuffer());
    chunks.push(buf);
    loadedBytes = buf.byteLength;
    onProgress?.(loadedBytes, totalBytes);
  }

  if (loadedBytes === 0) {
    throw new Error('Le fichier téléchargé est vide. Veuillez réessayer.');
  }

  const blob = new Blob(chunks as BlobPart[], { type: mimeType });
  return {
    blobUrl: URL.createObjectURL(blob),
    sizeBytes: loadedBytes,
    mimeType,
  };
}

export const downloadAudioDirectly = async (
  videoId: string,
  format: AudioDownloadFormat,
  quality: AudioBitrate,
  title: string,
  onProgress?: (loadedBytes: number, totalBytes: number | null) => void,
  signal?: AbortSignal
): Promise<DownloadedAudioResult> => {
  const url = buildDirectDownloadUrl(videoId, format, quality, title, false);
  const fallbackMime = format === 'mp3' ? 'audio/mpeg' : format === 'm4a' ? 'audio/mp4' : 'audio/webm';
  const { blobUrl, sizeBytes, mimeType } = await streamDownloadToBlob(url, fallbackMime, onProgress, signal);

  const ext = mimeType.includes('mpeg')
    ? 'mp3'
    : mimeType.includes('mp4')
      ? 'm4a'
      : mimeType.includes('webm')
        ? 'webm'
        : format;

  return {
    blobUrl,
    filename: `${sanitizeTitleForFile(title)}.${ext}`,
    sizeBytes,
    mimeType,
  };
};

export const downloadVideoDirectly = async (
  videoId: string,
  resolution: VideoResolution,
  title: string,
  onProgress?: (loadedBytes: number, totalBytes: number | null) => void,
  signal?: AbortSignal
): Promise<DownloadedAudioResult> => {
  const url = buildDirectVideoDownloadUrl(videoId, resolution, title);
  const { blobUrl, sizeBytes, mimeType } = await streamDownloadToBlob(url, 'video/mp4', onProgress, signal);

  return {
    blobUrl,
    filename: `${sanitizeTitleForFile(title)}-${resolution}p.mp4`,
    sizeBytes,
    mimeType,
  };
};