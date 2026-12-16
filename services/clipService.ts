import type {
  CaptionWord,
  ClipAnalysisResult,
  ClipExportRequest,
  TranscriptionLanguage,
} from '../types';
import type { DownloadedAudioResult } from './extractionService';

export const buildPreviewVideoUrl = (videoId: string): string => {
  const params = new URLSearchParams({ videoId });
  return `/api/youtube/preview?${params.toString()}`;
};

export const analyzeVideoForClips = async (
  videoId: string,
  targetDuration: number,
  clipCount = 4,
  language: TranscriptionLanguage = 'auto',
  signal?: AbortSignal
): Promise<ClipAnalysisResult> => {
  const response = await fetch('/api/youtube/clip-analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      videoId,
      targetDuration,
      clipCount,
      language,
    }),
    signal,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "Impossible d'analyser la vidéo pour le découpage.");
  }

  return data as ClipAnalysisResult;
};

export const generateClipCaptions = async (
  videoId: string,
  start: number,
  end: number,
  language: TranscriptionLanguage = 'auto',
  signal?: AbortSignal
): Promise<import('../types').CaptionCue[]> => {
  const response = await fetch('/api/youtube/clip-captions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoId, start, end, language }),
    signal,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || 'Impossible de générer les sous-titres de cet extrait.');
  }

  return Array.isArray(data.captions) ? data.captions : [];
};

const sanitizeClipTitle = (title: string): string =>
  title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\-_ ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 70) || 'clip-vertical';

export const exportVerticalClip = async (
  payload: ClipExportRequest,
  onProgress?: (loadedBytes: number, totalBytes: number | null) => void,
  signal?: AbortSignal
): Promise<DownloadedAudioResult> => {
  const response = await fetch('/api/youtube/clip-export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "Échec de l'export du clip vertical.");
    }
    throw new Error(`Erreur lors de l'export du clip (${response.status}).`);
  }

  const mimeType = response.headers.get('content-type') || 'video/mp4';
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
    throw new Error('Le fichier vidéo exporté est vide. Veuillez réessayer.');
  }

  const blob = new Blob(chunks as BlobPart[], { type: mimeType });
  return {
    blobUrl: URL.createObjectURL(blob),
    filename: `${sanitizeClipTitle(payload.title)}-9x16-${payload.quality}p.mp4`,
    sizeBytes: loadedBytes,
    mimeType,
  };
};

export function distributeWordsAcrossSpan(text: string, start: number, end: number): CaptionWord[] {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const safeEnd = Math.max(end, start + 0.3);
  const totalDuration = safeEnd - start;
  const weights = tokens.map((t) => Math.max(2, t.replace(/[^a-zA-Z0-9À-ÿ]/g, '').length));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);

  let cursor = start;
  return tokens.map((word, idx) => {
    const fraction = weights[idx] / totalWeight;
    const wordEnd = idx === tokens.length - 1 ? safeEnd : Number((cursor + totalDuration * fraction).toFixed(3));
    const entry: CaptionWord = {
      text: word,
      start: Number(cursor.toFixed(3)),
      end: wordEnd,
    };
    cursor = wordEnd;
    return entry;
  });
}
