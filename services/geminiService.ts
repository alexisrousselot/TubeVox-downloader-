import type {
  TranscriptionLanguage,
  TranscriptionResult,
  TranscriptionStyle,
} from '../types';

export const transcribeYouTubeVideo = async (
  videoId: string,
  style: TranscriptionStyle = 'clean',
  language: TranscriptionLanguage = 'auto',
  signal?: AbortSignal
): Promise<TranscriptionResult> => {
  const response = await fetch('/api/youtube/transcribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoId, style, language }),
    signal,
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || 'Échec de la transcription audio.');
  }

  if (!data.transcript) {
    throw new Error('Aucune transcription retournée par le serveur.');
  }

  return data as TranscriptionResult;
};