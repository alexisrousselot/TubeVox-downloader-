import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  buildCropXExpression,
  buildDynamicAssContent,
  buildFallbackClips,
  normalizeJsonCaptions,
  type ServerCaptionCue,
  type ServerClipSuggestion,
  type ServerPanKeyframe,
  type ServerSubtitleStyle,
} from './server/clipUtils.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function getCliArg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  const eqPrefix = `${name}=`;
  const eqArg = process.argv.find((arg) => arg.startsWith(eqPrefix));
  return eqArg ? eqArg.slice(eqPrefix.length) : undefined;
}

const PORT = Number(getCliArg('--port') || getCliArg('-p') || process.env.PORT) || 3000;
const HOST = getCliArg('--host') || '0.0.0.0';

const ALLOWED_QUALITIES = new Set(['128', '192', '320']);
const ALLOWED_FORMATS = new Set(['mp3', 'm4a', 'mp4', 'webm']);
const ALLOWED_RESOLUTIONS = new Set([360, 480, 720, 1080]);
const RANGE_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB chunks to avoid YouTube Range throttling
const MAX_TRANSCRIBE_SECONDS = 1800; // 30 minutes max per transcription
const MAX_TRANSCRIBE_BYTES = 15 * 1024 * 1024; // 15 MB safety cap
const CACHE_TTL_MS = 10 * 60 * 1000;

interface YouTubeAudioFormat {
  url: string;
  mimeType: string;
  bitrate: number;
  contentLength?: number;
  audioSampleRate?: string;
}

interface YouTubeVideoFormat {
  url: string;
  mimeType: string;
  bitrate: number;
  height: number;
  fps?: number;
  qualityLabel?: string;
  contentLength?: number;
  hasAudio: boolean;
}

interface ResolvedYouTubeVideo {
  id: string;
  title: string;
  author: string;
  durationSeconds: number;
  formats: YouTubeAudioFormat[];
  videoFormats: YouTubeVideoFormat[];
  cachedAt: number;
}

const audioCache = new Map<string, ResolvedYouTubeVideo>();

const LOCAL_VIDEO_TTL_MS = 20 * 60 * 1000;
const MAX_LOCAL_VIDEO_CACHE = 6;
const localVideoCache = new Map<string, { path: string; createdAt: number; height: number }>();
const localVideoInflight = new Map<string, Promise<string>>();

function pruneLocalVideoCache() {
  const now = Date.now();
  for (const [key, entry] of localVideoCache.entries()) {
    if (now - entry.createdAt > LOCAL_VIDEO_TTL_MS || !fs.existsSync(entry.path)) {
      fs.promises.unlink(entry.path).catch(() => {});
      localVideoCache.delete(key);
    }
  }
  while (localVideoCache.size > MAX_LOCAL_VIDEO_CACHE) {
    const oldestKey = localVideoCache.keys().next().value;
    if (!oldestKey) break;
    const entry = localVideoCache.get(oldestKey);
    if (entry) {
      fs.promises.unlink(entry.path).catch(() => {});
    }
    localVideoCache.delete(oldestKey);
  }
}

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

async function callGeminiWithRetry<T>(
  fn: () => Promise<T>,
  signal?: AbortSignal,
  maxAttempts = 3
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) {
      throw new Error('Requête annulée.');
    }
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const status = (err as { status?: number })?.status;
      const msg = (err as { message?: string })?.message || '';
      const isTransient = status === 503 || status === 500 || msg.includes('UNAVAILABLE') || msg.includes('high demand');
      if (!isTransient || attempt === maxAttempts) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 1200 * attempt));
    }
  }
  throw lastErr;
}

async function extractCompactMp3ForTranscription(
  format: YouTubeAudioFormat,
  signal: AbortSignal
): Promise<Buffer> {
  const headers: Record<string, string> = { 'User-Agent': 'Mozilla/5.0' };
  if (format.contentLength && format.contentLength > 0) {
    headers['Range'] = `bytes=0-${format.contentLength - 1}`;
  }

  const upstreamRes = await fetch(format.url, {
    headers,
    signal,
  });

  if (!upstreamRes.ok || !upstreamRes.body) {
    throw new Error(`UPSTREAM_${upstreamRes.status}`);
  }

  return new Promise<Buffer>((resolve, reject) => {
    const ffmpeg = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        'pipe:0',
        '-vn',
        '-t',
        String(MAX_TRANSCRIBE_SECONDS),
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '32k',
        '-f',
        'mp3',
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let stderrOutput = '';
    let settled = false;

    const finish = (err: Error | null, result?: Buffer) => {
      if (settled) return;
      settled = true;
      if (err) {
        if (!ffmpeg.killed) ffmpeg.kill('SIGKILL');
        reject(err);
      } else {
        resolve(result || Buffer.alloc(0));
      }
    };

    const onAbort = () => finish(new Error('Transcription annulée.'));
    signal.addEventListener('abort', onAbort, { once: true });

    ffmpeg.stdout.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_TRANSCRIBE_BYTES) {
        finish(new Error("L'audio dépasse la taille maximale autorisée pour la transcription."));
        return;
      }
      chunks.push(chunk);
    });

    ffmpeg.stderr.on('data', (chunk: Buffer) => {
      stderrOutput += chunk.toString();
    });

    ffmpeg.on('error', (err) => finish(err));

    ffmpeg.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (settled) return;
      if (code !== 0 && chunks.length === 0) {
        finish(new Error(stderrOutput.trim() || `Échec FFmpeg (code ${code})`));
        return;
      }
      finish(null, Buffer.concat(chunks));
    });

    const nodeStream = Readable.fromWeb(upstreamRes.body as unknown as NodeReadableStream);
    nodeStream.on('error', (err) => {
      if (!signal.aborted) {
        console.error('Transcription stream error:', err);
      }
      ffmpeg.stdin.end();
    });
    ffmpeg.stdin.on('error', () => {
      // Ignore EPIPE when ffmpeg finishes at -t limit
    });

    nodeStream.pipe(ffmpeg.stdin);
  });
}

function extractVideoId(inputUrl: string): string | null {
  try {
    const trimmed = inputUrl.trim();
    if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
      return trimmed;
    }
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();

    if (host === 'youtu.be') {
      const id = parsed.pathname.split('/').filter(Boolean)[0];
      return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }

    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const vParam = parsed.searchParams.get('v');
      if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) {
        return vParam;
      }

      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && ['embed', 'v', 'shorts', 'live'].includes(parts[0])) {
        const candidate = parts[1];
        return /^[a-zA-Z0-9_-]{11}$/.test(candidate) ? candidate : null;
      }
    }
  } catch {
    // Fallback regex check
  }

  const match = inputUrl.match(/(?:youtu\.be\/|v\/|u\/\w\/|embed\/|shorts\/|live\/|watch\?v=|&v=)([a-zA-Z0-9_-]{11})/);
  return match ? match[1] : null;
}

function sanitizeFilename(name: string): string {
  const cleaned = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\-_ ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || 'youtube-audio';
}

async function fetchVisitorData(clientName: string, clientVersion: string): Promise<string | undefined> {
  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0',
      },
      body: JSON.stringify({
        context: {
          client: { clientName, clientVersion },
        },
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { responseContext?: { visitorData?: string } };
    return data.responseContext?.visitorData;
  } catch {
    return undefined;
  }
}

async function attemptInnertubeResolve(
  videoId: string,
  mode: 'vr' | 'ios' | 'vr-direct' | 'vr-alt'
): Promise<ResolvedYouTubeVideo> {
  let visitorData: string | undefined;
  if (mode === 'vr') {
    visitorData = await fetchVisitorData('ANDROID_VR', '1.60.19');
  } else if (mode === 'ios') {
    visitorData = await fetchVisitorData('IOS', '20.10.4');
  } else if (mode === 'vr-alt') {
    visitorData = await fetchVisitorData('ANDROID_VR', '1.61.48');
  }

  const client =
    mode === 'ios'
      ? {
          clientName: 'IOS',
          clientVersion: '20.10.4',
          deviceMake: 'Apple',
          deviceModel: 'iPhone16,2',
          osName: 'iPhone',
          osVersion: '18.3.2.22D82',
          hl: 'fr',
          gl: 'FR',
          ...(visitorData ? { visitorData } : {}),
        }
      : {
          clientName: 'ANDROID_VR',
          clientVersion: mode === 'vr-alt' ? '1.61.48' : '1.60.19',
          deviceMake: 'Oculus',
          deviceModel: 'Quest 3',
          osName: 'Android',
          osVersion: '12L',
          androidSdkVersion: 32,
          hl: 'fr',
          gl: 'FR',
          ...(visitorData ? { visitorData } : {}),
        };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'Mozilla/5.0',
  };
  if (visitorData) {
    headers['X-Goog-Visitor-Id'] = visitorData;
  }
  if (process.env.YOUTUBE_COOKIES) {
    headers['Cookie'] = process.env.YOUTUBE_COOKIES;
  }

  const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      videoId,
      context: { client },
      contentCheckOk: true,
      racyCheckOk: true,
    }),
    signal: AbortSignal.timeout(5500),
  });

  if (!res.ok) {
    throw new Error(`YouTube player request failed (${res.status})`);
  }

  const json = (await res.json()) as {
    playabilityStatus?: { status?: string; reason?: string };
    videoDetails?: { title?: string; author?: string; lengthSeconds?: string };
    streamingData?: {
      formats?: Array<{
        url?: string;
        mimeType?: string;
        bitrate?: number;
        width?: number;
        height?: number;
        fps?: number;
        qualityLabel?: string;
        contentLength?: string;
      }>;
      adaptiveFormats?: Array<{
        url?: string;
        mimeType?: string;
        bitrate?: number;
        width?: number;
        height?: number;
        fps?: number;
        qualityLabel?: string;
        contentLength?: string;
        audioSampleRate?: string;
      }>;
    };
  };

  const adaptive = json.streamingData?.adaptiveFormats || [];
  const progressive = json.streamingData?.formats || [];

  const audioFormats: YouTubeAudioFormat[] = adaptive
    .filter((f) => typeof f.url === 'string' && f.url.length > 0 && f.mimeType?.startsWith('audio/'))
    .map((f) => ({
      url: f.url as string,
      mimeType: f.mimeType || 'audio/webm',
      bitrate: Number(f.bitrate) || 0,
      contentLength: f.contentLength ? Number(f.contentLength) : undefined,
      audioSampleRate: f.audioSampleRate,
    }))
    .sort((a, b) => b.bitrate - a.bitrate);

  const parseResolutionHeight = (f: { qualityLabel?: string; width?: number; height?: number }): number => {
    if (f.qualityLabel) {
      const m = f.qualityLabel.match(/^(\d{3,4})p/i);
      if (m) return Number(m[1]);
    }
    if (f.width && f.height) {
      return Math.min(f.width, f.height);
    }
    return Number(f.height) || 0;
  };

  const adaptiveVideos: YouTubeVideoFormat[] = adaptive
    .filter((f) => typeof f.url === 'string' && f.url.length > 0 && f.mimeType?.startsWith('video/mp4'))
    .map((f) => ({
      url: f.url as string,
      mimeType: f.mimeType || 'video/mp4',
      bitrate: Number(f.bitrate) || 0,
      height: parseResolutionHeight(f),
      fps: f.fps ? Number(f.fps) : undefined,
      qualityLabel: f.qualityLabel,
      contentLength: f.contentLength ? Number(f.contentLength) : undefined,
      hasAudio: false,
    }))
    .filter((f) => f.height > 0);

  const progressiveVideos: YouTubeVideoFormat[] = progressive
    .filter((f) => typeof f.url === 'string' && f.url.length > 0 && f.mimeType?.startsWith('video/mp4'))
    .map((f) => ({
      url: f.url as string,
      mimeType: f.mimeType || 'video/mp4',
      bitrate: Number(f.bitrate) || 0,
      height: parseResolutionHeight(f),
      fps: f.fps ? Number(f.fps) : undefined,
      qualityLabel: f.qualityLabel,
      contentLength: f.contentLength ? Number(f.contentLength) : undefined,
      hasAudio: true,
    }))
    .filter((f) => f.height > 0);

  const videoFormats = [...adaptiveVideos, ...progressiveVideos].sort((a, b) => {
    if (b.height !== a.height) return b.height - a.height;
    const aAvc = a.mimeType.includes('avc1') ? 1 : 0;
    const bAvc = b.mimeType.includes('avc1') ? 1 : 0;
    if (bAvc !== aAvc) return bAvc - aAvc;
    if (a.hasAudio !== b.hasAudio) return a.hasAudio ? 1 : -1;
    return b.bitrate - a.bitrate;
  });

  if (audioFormats.length === 0 && progressiveVideos.length === 0) {
    const reason = json.playabilityStatus?.reason || json.playabilityStatus?.status || 'Flux audio indisponible';
    throw new Error(reason);
  }

  return {
    id: videoId,
    title: json.videoDetails?.title || 'YouTube Video',
    author: json.videoDetails?.author || 'YouTube',
    durationSeconds: Number(json.videoDetails?.lengthSeconds) || 0,
    formats: audioFormats,
    videoFormats,
    cachedAt: Date.now(),
  };
}

async function resolveYouTubeAudio(videoId: string, forceRefresh = false): Promise<ResolvedYouTubeVideo> {
  const cached = audioCache.get(videoId);
  if (!forceRefresh && cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
    return cached;
  }

  let lastError: unknown;
  for (let wave = 0; wave < 4; wave++) {
    try {
      const resolved = await Promise.any([
        attemptInnertubeResolve(videoId, 'vr'),
        attemptInnertubeResolve(videoId, 'vr-direct'),
        attemptInnertubeResolve(videoId, 'ios'),
        attemptInnertubeResolve(videoId, 'vr-alt'),
      ]);
      audioCache.set(videoId, resolved);
      return resolved;
    } catch (err) {
      lastError = err;
      if (wave < 3) {
        await new Promise((r) => setTimeout(r, 250 * (wave + 1)));
      }
    }
  }

  const msg =
    lastError instanceof AggregateError && lastError.errors?.[0] instanceof Error
      ? lastError.errors[0].message
      : lastError instanceof Error
        ? lastError.message
        : 'Impossible de récupérer le flux audio de cette vidéo.';

  throw new Error(msg);
}

function selectAudioFormat(formats: YouTubeAudioFormat[], preferredFormat: string): YouTubeAudioFormat {
  if (preferredFormat === 'm4a') {
    const mp4 = formats.find((f) => f.mimeType.includes('audio/mp4'));
    if (mp4) return mp4;
  }
  if (preferredFormat === 'webm') {
    const webm = formats.find((f) => f.mimeType.includes('audio/webm'));
    if (webm) return webm;
  }
  return formats[0];
}

function selectVideoFormat(
  videoFormats: YouTubeVideoFormat[],
  targetHeight: number,
  hasAudioTracks: boolean
): YouTubeVideoFormat | null {
  if (videoFormats.length === 0) return null;

  const eligible = hasAudioTracks
    ? videoFormats
    : videoFormats.filter((f) => f.hasAudio);

  if (eligible.length === 0) return null;

  // Prefer H.264 (avc1) for universal MP4 playback compatibility
  const avcEligible = eligible.filter((f) => f.mimeType.includes('avc1'));
  const pool = avcEligible.length > 0 ? avcEligible : eligible;

  const withinTarget = pool.filter((f) => f.height <= targetHeight);
  if (withinTarget.length > 0) {
    return withinTarget[0];
  }

  // Fallback to lowest available resolution if all streams exceed targetHeight
  return pool[pool.length - 1];
}

async function downloadStreamToFile(
  url: string,
  contentLength: number | undefined,
  destPath: string,
  signal: AbortSignal
): Promise<void> {
  const fileStream = fs.createWriteStream(destPath);
  const closeStream = () =>
    new Promise<void>((resolve) => {
      if (fileStream.closed) {
        resolve();
        return;
      }
      fileStream.end(() => resolve());
    });

  try {
    if (!contentLength || contentLength <= 0) {
      const upstreamRes = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal,
      });
      if (!upstreamRes.ok || !upstreamRes.body) {
        throw new Error(`UPSTREAM_${upstreamRes.status}`);
      }
      const nodeStream = Readable.fromWeb(upstreamRes.body as unknown as NodeReadableStream);
      await pipeline(nodeStream, fileStream);
      return;
    }

    let offset = 0;
    while (offset < contentLength) {
      if (signal.aborted) {
        throw new Error('Téléchargement annulé.');
      }
      const end = Math.min(offset + RANGE_CHUNK_BYTES - 1, contentLength - 1);
      const upstreamRes = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0',
          Range: `bytes=${offset}-${end}`,
        },
        signal,
      });

      if (!upstreamRes.ok || !upstreamRes.body) {
        throw new Error(`UPSTREAM_${upstreamRes.status}`);
      }

      const nodeStream = Readable.fromWeb(upstreamRes.body as unknown as NodeReadableStream);
      let chunkBytes = 0;

      for await (const chunk of nodeStream) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        chunkBytes += buf.length;
        if (!fileStream.write(buf)) {
          await new Promise<void>((resolve, reject) => {
            const onDrain = () => {
              fileStream.off('error', onErr);
              resolve();
            };
            const onErr = (err: Error) => {
              fileStream.off('drain', onDrain);
              reject(err);
            };
            fileStream.once('drain', onDrain);
            fileStream.once('error', onErr);
          });
        }
      }

      // If upstream ignored Range and returned the full file with 200 OK
      if (upstreamRes.status === 200) {
        break;
      }

      if (chunkBytes === 0) {
        break;
      }
      offset += chunkBytes;
    }

    await closeStream();
  } catch (err) {
    fileStream.destroy();
    throw err;
  }
}

async function runFfmpeg(args: string[], signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    ff.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const onAbort = () => {
      if (!ff.killed) ff.kill('SIGKILL');
      reject(new Error('Téléchargement annulé.'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    ff.on('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    ff.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `Échec FFmpeg (code ${code})`));
    });
  });
}

async function ensureLocalMp4(videoId: string, targetHeight: number): Promise<string> {
  pruneLocalVideoCache();
  const cacheKey = `${videoId}:${targetHeight}`;
  const existing = localVideoCache.get(cacheKey);
  if (existing && Date.now() - existing.createdAt < LOCAL_VIDEO_TTL_MS && fs.existsSync(existing.path)) {
    return existing.path;
  }

  const inflight = localVideoInflight.get(cacheKey);
  if (inflight) {
    return inflight;
  }

  const buildPromise = (async () => {
    let resolved = await resolveYouTubeAudio(videoId);
    const jobId = crypto.randomBytes(6).toString('hex');
    const videoPath = path.join(os.tmpdir(), `tubevox-srcv-${jobId}.mp4`);
    const audioPath = path.join(os.tmpdir(), `tubevox-srca-${jobId}.m4a`);
    const outPath = path.join(os.tmpdir(), `tubevox-cache-${videoId}-${targetHeight}-${jobId}.mp4`);

    const cleanupTemp = () => {
      fs.promises.unlink(videoPath).catch(() => {});
      fs.promises.unlink(audioPath).catch(() => {});
    };

    const internalAbort = new AbortController();

    const downloadSources = async (resData: ResolvedYouTubeVideo) => {
      const videoFmt = selectVideoFormat(
        resData.videoFormats,
        targetHeight,
        resData.formats.length > 0
      );
      if (!videoFmt) {
        throw new Error('Aucun flux vidéo MP4 disponible pour cette vidéo.');
      }
      if (videoFmt.hasAudio) {
        await downloadStreamToFile(videoFmt.url, videoFmt.contentLength, videoPath, internalAbort.signal);
        return { videoFmt, audioFmt: null as YouTubeAudioFormat | null };
      }
      const audioFmt = selectAudioFormat(resData.formats, 'm4a');
      await Promise.all([
        downloadStreamToFile(videoFmt.url, videoFmt.contentLength, videoPath, internalAbort.signal),
        downloadStreamToFile(audioFmt.url, audioFmt.contentLength, audioPath, internalAbort.signal),
      ]);
      return { videoFmt, audioFmt };
    };

    try {
      let pair: { videoFmt: YouTubeVideoFormat; audioFmt: YouTubeAudioFormat | null };
      try {
        pair = await downloadSources(resolved);
      } catch (err) {
        if (err instanceof Error && (err.message === 'UPSTREAM_403' || err.message === 'UPSTREAM_410')) {
          resolved = await resolveYouTubeAudio(videoId, true);
          pair = await downloadSources(resolved);
        } else {
          throw err;
        }
      }

      const ffArgs =
        pair.videoFmt.hasAudio || !pair.audioFmt
          ? [
              '-hide_banner',
              '-loglevel',
              'error',
              '-y',
              '-i',
              videoPath,
              '-c:v',
              'copy',
              '-c:a',
              'copy',
              '-movflags',
              '+faststart',
              outPath,
            ]
          : [
              '-hide_banner',
              '-loglevel',
              'error',
              '-y',
              '-i',
              videoPath,
              '-i',
              audioPath,
              '-map',
              '0:v:0',
              '-map',
              '1:a:0',
              '-c:v',
              'copy',
              ...(pair.audioFmt.mimeType.includes('audio/mp4') ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']),
              '-movflags',
              '+faststart',
              outPath,
            ];

      await runFfmpeg(ffArgs, internalAbort.signal);
      cleanupTemp();

      localVideoCache.set(cacheKey, {
        path: outPath,
        createdAt: Date.now(),
        height: pair.videoFmt.height,
      });
      pruneLocalVideoCache();
      return outPath;
    } catch (err) {
      cleanupTemp();
      fs.promises.unlink(outPath).catch(() => {});
      throw err;
    }
  })();

  localVideoInflight.set(cacheKey, buildPromise);
  try {
    return await buildPromise;
  } finally {
    localVideoInflight.delete(cacheKey);
  }
}

function getApiErrorDetails(error: unknown): { status: number; message: string } {
  const err = error as { status?: number; code?: number; message?: string };
  const rawMessage = err?.message || 'An unexpected error occurred while processing the request.';
  const status = typeof err?.status === 'number' ? err.status : 500;

  if (status === 401 || status === 403 || rawMessage.includes('API_KEY_INVALID') || rawMessage.includes('PERMISSION_DENIED')) {
    return {
      status: 403,
      message: 'API authentication failed. Please verify the Gemini API key in Settings > Secrets.',
    };
  }
  if (status === 429 || rawMessage.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message: 'Rate limit reached. Please wait a moment and try again.',
    };
  }
  return {
    status: status >= 400 && status < 600 ? status : 500,
    message: rawMessage,
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  app.post('/api/youtube/metadata', async (req: Request, res: Response) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ error: 'Veuillez entrer une URL YouTube.' });
      return;
    }

    const videoId = extractVideoId(rawUrl);
    if (!videoId) {
      res.status(400).json({ error: "Impossible de trouver un identifiant vidéo YouTube valide dans cette URL." });
      return;
    }

    const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;

    const oembedPromise = (async () => {
      try {
        const oembedRes = await fetch(
          `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
          { signal: AbortSignal.timeout(5000) }
        );
        if (oembedRes.ok) {
          return (await oembedRes.json()) as { title?: string; author_name?: string };
        }
      } catch {
        // Ignore oEmbed failure
      }
      return null;
    })();

    const audioResolvePromise = resolveYouTubeAudio(videoId).catch(() => null);

    const [oembed, resolved] = await Promise.all([oembedPromise, audioResolvePromise]);

    const title = resolved?.title || oembed?.title || 'Vidéo YouTube';
    const author = resolved?.author || oembed?.author_name || 'YouTube';
    const durationSeconds = resolved?.durationSeconds || 0;
    const standardHeights = [360, 480, 720, 1080];
    const videoQualities = resolved
      ? standardHeights.filter((h) => resolved.videoFormats.some((f) => Math.abs(f.height - h) <= 20))
      : [];

    res.json({
      id: videoId,
      title,
      author,
      durationSeconds,
      thumbnail: `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`,
      fallbackThumbnail: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
      url: canonicalUrl,
      description: `Vidéo « ${title} » par ${author}. Téléchargez directement la piste audio, la vidéo MP4 ou générez une transcription textuelle.`,
      audioReady: Boolean(resolved),
      videoQualities,
    });
  });

  app.get('/api/youtube/download', async (req: Request, res: Response) => {
    const rawVideoId = typeof req.query.videoId === 'string' ? req.query.videoId.trim() : '';
    const videoId = extractVideoId(rawVideoId);
    if (!videoId) {
      res.status(400).json({ error: 'Identifiant vidéo YouTube invalide.' });
      return;
    }

    const requestedFormat = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'mp3';
    const format = ALLOWED_FORMATS.has(requestedFormat) ? requestedFormat : 'mp3';

    const requestedQuality = typeof req.query.quality === 'string' ? req.query.quality : '192';
    const quality = ALLOWED_QUALITIES.has(requestedQuality) ? requestedQuality : '192';

    const requestedResolutionNum = Number(req.query.resolution);
    const targetResolution = ALLOWED_RESOLUTIONS.has(requestedResolutionNum) ? requestedResolutionNum : 720;

    const isInline = req.query.inline === '1';

    let resolved: ResolvedYouTubeVideo;
    try {
      resolved = await resolveYouTubeAudio(videoId);
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Erreur inconnue';
      console.error('YouTube resolve error:', detail);
      res.status(503).json({
        error:
          "YouTube bloque temporairement l'extraction directe pour cette vidéo depuis le serveur. Veuillez réessayer dans quelques secondes.",
        detail,
      });
      return;
    }

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    const customTitle = typeof req.query.title === 'string' && req.query.title.trim()
      ? req.query.title.trim()
      : resolved.title;
    const safeName = sanitizeFilename(customTitle);

    // MP4 Video (video + audio muxed into faststart MP4)
    if (format === 'mp4') {
      const jobId = crypto.randomBytes(8).toString('hex');
      const videoPath = path.join(os.tmpdir(), `tubevox-vid-${jobId}.mp4`);
      const audioPath = path.join(os.tmpdir(), `tubevox-aud-${jobId}.m4a`);
      const outPath = path.join(os.tmpdir(), `tubevox-mp4-${jobId}.mp4`);

      const cleanup = () => {
        fs.promises.unlink(videoPath).catch(() => {});
        fs.promises.unlink(audioPath).catch(() => {});
        fs.promises.unlink(outPath).catch(() => {});
      };

      const fetchVideoAndAudio = async (resolvedData: ResolvedYouTubeVideo) => {
        const videoFmt = selectVideoFormat(
          resolvedData.videoFormats,
          targetResolution,
          resolvedData.formats.length > 0
        );
        if (!videoFmt) {
          throw new Error('NO_VIDEO_FORMAT');
        }

        if (videoFmt.hasAudio) {
          await downloadStreamToFile(videoFmt.url, videoFmt.contentLength, videoPath, abortController.signal);
          return { videoFmt, audioFmt: null as YouTubeAudioFormat | null };
        }

        const audioFmt = selectAudioFormat(resolvedData.formats, 'm4a');
        await Promise.all([
          downloadStreamToFile(videoFmt.url, videoFmt.contentLength, videoPath, abortController.signal),
          downloadStreamToFile(audioFmt.url, audioFmt.contentLength, audioPath, abortController.signal),
        ]);
        return { videoFmt, audioFmt };
      };

      try {
        let pair: { videoFmt: YouTubeVideoFormat; audioFmt: YouTubeAudioFormat | null };
        try {
          pair = await fetchVideoAndAudio(resolved);
        } catch (err) {
          if (err instanceof Error && (err.message === 'UPSTREAM_403' || err.message === 'UPSTREAM_410')) {
            resolved = await resolveYouTubeAudio(videoId, true);
            pair = await fetchVideoAndAudio(resolved);
          } else {
            throw err;
          }
        }

        if (abortController.signal.aborted) {
          cleanup();
          return;
        }

        const ffmpegArgs = pair.videoFmt.hasAudio || !pair.audioFmt
          ? [
              '-hide_banner',
              '-loglevel',
              'error',
              '-y',
              '-i',
              videoPath,
              '-c:v',
              'copy',
              '-c:a',
              'copy',
              '-movflags',
              '+faststart',
              '-metadata',
              `title=${resolved.title}`,
              '-metadata',
              `artist=${resolved.author}`,
              outPath,
            ]
          : [
              '-hide_banner',
              '-loglevel',
              'error',
              '-y',
              '-i',
              videoPath,
              '-i',
              audioPath,
              '-map',
              '0:v:0',
              '-map',
              '1:a:0',
              '-c:v',
              'copy',
              ...(pair.audioFmt.mimeType.includes('audio/mp4') ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']),
              '-movflags',
              '+faststart',
              '-metadata',
              `title=${resolved.title}`,
              '-metadata',
              `artist=${resolved.author}`,
              outPath,
            ];

        await runFfmpeg(ffmpegArgs, abortController.signal);

        if (abortController.signal.aborted) {
          cleanup();
          return;
        }

        const stat = await fs.promises.stat(outPath);
        const filename = `${safeName}-${pair.videoFmt.height}p.mp4`;
        res.status(200);
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Content-Length', String(stat.size));
        if (!isInline) {
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
          );
        }
        res.setHeader('Cache-Control', 'no-store');

        const readStream = fs.createReadStream(outPath);
        readStream.on('close', cleanup);
        readStream.on('error', (err) => {
          console.error('MP4 video read stream error:', err);
          cleanup();
          if (!res.headersSent) {
            res.status(500).json({ error: 'Erreur lors de la lecture du fichier vidéo MP4.' });
          } else {
            res.end();
          }
        });
        readStream.pipe(res);
        return;
      } catch (err) {
        cleanup();
        if (abortController.signal.aborted) return;
        console.error('MP4 video download error:', err);
        const msg =
          err instanceof Error && err.message === 'NO_VIDEO_FORMAT'
            ? 'Aucun flux vidéo MP4 compatible trouvé pour cette vidéo.'
            : 'Impossible de préparer la vidéo MP4. Veuillez réessayer ou choisir une résolution inférieure.';
        if (!res.headersSent) {
          res.status(502).json({ error: msg });
        } else {
          res.end();
        }
        return;
      }
    }

    let selected = selectAudioFormat(resolved.formats, format);
    const clientSentRange = Boolean(isInline && typeof req.headers.range === 'string' && format === 'webm');
    const buildUpstreamHeaders = (fmt: YouTubeAudioFormat): Record<string, string> => {
      const h: Record<string, string> = { 'User-Agent': 'Mozilla/5.0' };
      if (clientSentRange && typeof req.headers.range === 'string') {
        h['Range'] = req.headers.range;
      } else if (fmt.contentLength && fmt.contentLength > 0) {
        h['Range'] = `bytes=0-${fmt.contentLength - 1}`;
      }
      return h;
    };

    let upstreamRes: globalThis.Response;
    try {
      upstreamRes = await fetch(selected.url, {
        headers: buildUpstreamHeaders(selected),
        signal: abortController.signal,
      });

      // Retry once with fresh stream URL if cached link expired
      if (upstreamRes.status === 403 || upstreamRes.status === 410) {
        resolved = await resolveYouTubeAudio(videoId, true);
        selected = selectAudioFormat(resolved.formats, format);
        upstreamRes = await fetch(selected.url, {
          headers: buildUpstreamHeaders(selected),
          signal: abortController.signal,
        });
      }
    } catch (err) {
      if (abortController.signal.aborted) return;
      console.error('Upstream fetch failed:', err);
      res.status(502).json({ error: 'Impossible de se connecter au flux audio YouTube. Veuillez réessayer.' });
      return;
    }

    if (!upstreamRes.ok || !upstreamRes.body) {
      res.status(502).json({
        error: `Le flux audio YouTube a renvoyé une erreur (${upstreamRes.status}). Veuillez réessayer.`,
      });
      return;
    }

    if (format === 'mp3') {
      const filename = `${safeName}.mp3`;
      res.setHeader('Content-Type', 'audio/mpeg');
      if (!isInline) {
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
        );
      }
      res.setHeader('Cache-Control', 'no-store');

      const ffmpeg = spawn(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          'pipe:0',
          '-vn',
          '-c:a',
          'libmp3lame',
          '-b:a',
          `${quality}k`,
          '-id3v2_version',
          '3',
          '-metadata',
          `title=${resolved.title}`,
          '-metadata',
          `artist=${resolved.author}`,
          '-f',
          'mp3',
          'pipe:1',
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] }
      );

      let stderrOutput = '';
      ffmpeg.stderr.on('data', (chunk: Buffer) => {
        stderrOutput += chunk.toString();
      });

      ffmpeg.on('error', (err) => {
        console.error('FFmpeg spawn error:', err);
        if (!res.headersSent) {
          res.status(500).json({ error: 'Erreur lors de la conversion MP3 sur le serveur.' });
        } else {
          res.end();
        }
      });

      res.on('close', () => {
        if (!res.writableEnded && !ffmpeg.killed) {
          ffmpeg.kill('SIGKILL');
        }
      });

      const nodeStream = Readable.fromWeb(upstreamRes.body as unknown as NodeReadableStream);
      nodeStream.on('error', (err) => {
        if (!abortController.signal.aborted) {
          console.error('Upstream audio stream error:', err);
        }
        ffmpeg.stdin.end();
      });
      ffmpeg.stdin.on('error', () => {
        // Ignore EPIPE when client disconnects early
      });

      nodeStream.pipe(ffmpeg.stdin);
      ffmpeg.stdout.pipe(res);

      ffmpeg.on('close', (code) => {
        if (code && code !== 0 && !abortController.signal.aborted) {
          console.error('FFmpeg exited with code', code, stderrOutput);
        }
      });
      return;
    }

    // M4A audio: remux fragmented DASH into a standard faststart M4A container
    if (format === 'm4a') {
      const isSourceMp4 = selected.mimeType.includes('audio/mp4');
      const filename = `${safeName}.m4a`;
      const jobId = crypto.randomBytes(8).toString('hex');
      const inPath = path.join(os.tmpdir(), `tubevox-in-${jobId}.${isSourceMp4 ? 'm4a' : 'webm'}`);
      const outPath = path.join(os.tmpdir(), `tubevox-out-${jobId}.m4a`);

      const cleanup = () => {
        fs.promises.unlink(inPath).catch(() => {});
        fs.promises.unlink(outPath).catch(() => {});
      };

      try {
        const nodeStream = Readable.fromWeb(upstreamRes.body as unknown as NodeReadableStream);
        await pipeline(nodeStream, fs.createWriteStream(inPath));

        if (abortController.signal.aborted) {
          cleanup();
          return;
        }

        const ffmpegArgs = [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-i',
          inPath,
          '-vn',
          ...(isSourceMp4 ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']),
          '-movflags',
          '+faststart',
          '-metadata',
          `title=${resolved.title}`,
          '-metadata',
          `artist=${resolved.author}`,
          outPath,
        ];

        await runFfmpeg(ffmpegArgs, abortController.signal);

        const stat = await fs.promises.stat(outPath);
        res.status(200);
        res.setHeader('Content-Type', 'audio/mp4');
        res.setHeader('Content-Length', String(stat.size));
        if (!isInline) {
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
          );
        }
        res.setHeader('Cache-Control', 'no-store');

        const readStream = fs.createReadStream(outPath);
        readStream.on('close', cleanup);
        readStream.on('error', (err) => {
          console.error('M4A read stream error:', err);
          cleanup();
          if (!res.headersSent) {
            res.status(500).json({ error: 'Erreur lors de la lecture du fichier audio.' });
          } else {
            res.end();
          }
        });
        readStream.pipe(res);
        return;
      } catch (err) {
        cleanup();
        if (abortController.signal.aborted) return;
        console.error('M4A remux error:', err);
        if (!res.headersSent) {
          res.status(500).json({ error: 'Impossible de préparer le fichier audio M4A. Veuillez réessayer.' });
        } else {
          res.end();
        }
        return;
      }
    }

    // Native WebM direct stream
    const isMp4 = selected.mimeType.includes('audio/mp4');
    const ext = isMp4 ? 'm4a' : 'webm';
    const contentType = isMp4 ? 'audio/mp4' : 'audio/webm';
    const filename = `${safeName}.${ext}`;

    res.status(clientSentRange ? upstreamRes.status : 200);
    res.setHeader('Content-Type', contentType);
    const contentLength = upstreamRes.headers.get('content-length');
    if (contentLength) {
      res.setHeader('Content-Length', contentLength);
    }
    if (clientSentRange) {
      const contentRange = upstreamRes.headers.get('content-range');
      if (contentRange) {
        res.setHeader('Content-Range', contentRange);
      }
    }
    res.setHeader('Accept-Ranges', 'bytes');
    if (!isInline) {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
      );
    }
    res.setHeader('Cache-Control', 'no-store');

    const nodeStream = Readable.fromWeb(upstreamRes.body as unknown as NodeReadableStream);
    nodeStream.on('error', (err) => {
      if (!abortController.signal.aborted) {
        console.error('Direct audio proxy error:', err);
      }
      res.end();
    });
    nodeStream.pipe(res);
  });

  app.post('/api/youtube/transcribe', async (req: Request, res: Response) => {
    const rawVideoId = typeof req.body?.videoId === 'string' ? req.body.videoId.trim() : '';
    const videoId = extractVideoId(rawVideoId);
    if (!videoId) {
      res.status(400).json({ error: 'Identifiant vidéo YouTube invalide.' });
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: "La clé API Gemini n'est pas configurée sur le serveur." });
      return;
    }

    const style = req.body?.style === 'timestamps' ? 'timestamps' : 'clean';
    const language = typeof req.body?.language === 'string' ? req.body.language : 'auto';

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    let resolved: ResolvedYouTubeVideo;
    try {
      resolved = await resolveYouTubeAudio(videoId);
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Erreur inconnue';
      console.error('YouTube resolve error (transcribe):', detail);
      res.status(503).json({
        error:
          "YouTube bloque temporairement l'accès au flux audio de cette vidéo depuis le serveur. Veuillez réessayer dans quelques secondes.",
      });
      return;
    }

    // Use the lowest-bitrate audio track for fastest transcription download
    const pickSmallestFormat = (formats: YouTubeAudioFormat[]) =>
      formats[formats.length - 1] || formats[0];

    const selected = pickSmallestFormat(resolved.formats);
    let mp3Buffer: Buffer;
    try {
      try {
        mp3Buffer = await extractCompactMp3ForTranscription(selected, abortController.signal);
      } catch (err) {
        if (err instanceof Error && (err.message === 'UPSTREAM_403' || err.message === 'UPSTREAM_410')) {
          resolved = await resolveYouTubeAudio(videoId, true);
          const refreshed = pickSmallestFormat(resolved.formats);
          mp3Buffer = await extractCompactMp3ForTranscription(refreshed, abortController.signal);
        } else {
          throw err;
        }
      }
    } catch (err) {
      if (abortController.signal.aborted) return;
      console.error('Audio extraction for transcription failed:', err);
      res.status(502).json({
        error:
          err instanceof Error && !err.message.startsWith('UPSTREAM_')
            ? err.message
            : "Impossible d'extraire l'audio de cette vidéo pour la transcription.",
      });
      return;
    }

    if (mp3Buffer.length === 0) {
      res.status(502).json({ error: "L'audio extrait est vide. Veuillez réessayer." });
      return;
    }

    const languageInstruction =
      language === 'fr'
        ? 'Transcribe in French.'
        : language === 'en'
          ? 'Transcribe in English.'
          : language === 'es'
            ? 'Transcribe in Spanish.'
            : 'Transcribe in the original spoken language of the audio.';

    const styleInstruction =
      style === 'timestamps'
        ? 'Include timestamps in [MM:SS] format at the start of each paragraph or speaker/topic change.'
        : 'Format as clean, well-punctuated paragraphs without timestamps.';

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: 'audio/mp3',
                data: mp3Buffer.toString('base64'),
              },
            },
            {
              text: `Transcribe this audio accurately and verbatim. ${languageInstruction} ${styleInstruction} Return only the transcription text without introductory remarks.`,
            },
          ],
        },
      });

      const transcript = response.text?.trim();
      if (!transcript) {
        res.status(502).json({ error: "Aucune parole n'a pu être transcrite à partir de cet audio." });
        return;
      }

      const wordCount = transcript.split(/\s+/).filter(Boolean).length;
      const truncated = resolved.durationSeconds > MAX_TRANSCRIBE_SECONDS;

      res.json({
        transcript,
        wordCount,
        charCount: transcript.length,
        truncated,
      });
    } catch (error) {
      if (abortController.signal.aborted) return;
      console.error('Gemini Transcription Error:', error);
      const details = getApiErrorDetails(error);
      res.status(details.status).json({ error: details.message });
    }
  });

  // Preview video endpoint with native HTTP Range seeking for the Clip Studio
  app.get('/api/youtube/preview', async (req: Request, res: Response) => {
    const rawVideoId = typeof req.query.videoId === 'string' ? req.query.videoId.trim() : '';
    const videoId = extractVideoId(rawVideoId);
    if (!videoId) {
      res.status(400).json({ error: 'Identifiant vidéo YouTube invalide.' });
      return;
    }

    try {
      const filePath = await ensureLocalMp4(videoId, 480);
      res.sendFile(filePath, {
        headers: {
          'Content-Type': 'video/mp4',
          'Cache-Control': 'private, max-age=600',
        },
      });
    } catch (err) {
      console.error('Preview MP4 preparation failed:', err);
      if (!res.headersSent) {
        res.status(502).json({
          error: "Impossible de charger l'aperçu vidéo pour le montage. Veuillez réessayer.",
        });
      }
    }
  });

  // Dynamic Clip & Word-Timed Subtitle Analyzer
  app.post('/api/youtube/clip-analyze', async (req: Request, res: Response) => {
    const rawVideoId = typeof req.body?.videoId === 'string' ? req.body.videoId.trim() : '';
    const videoId = extractVideoId(rawVideoId);
    if (!videoId) {
      res.status(400).json({ error: 'Identifiant vidéo YouTube invalide.' });
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: "La clé API Gemini n'est pas configurée sur le serveur." });
      return;
    }

    const rawDuration = Number(req.body?.targetDuration);
    const targetDuration = Number.isFinite(rawDuration) ? Math.max(10, Math.min(90, Math.round(rawDuration))) : 30;
    const rawCount = Number(req.body?.clipCount);
    const clipCount = Number.isFinite(rawCount) ? Math.max(1, Math.min(6, Math.round(rawCount))) : 4;
    const language = typeof req.body?.language === 'string' ? req.body.language : 'auto';

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    let resolved: ResolvedYouTubeVideo;
    try {
      resolved = await resolveYouTubeAudio(videoId);
    } catch (err) {
      console.error('YouTube resolve error (clip-analyze):', err);
      res.status(503).json({
        error: "YouTube bloque temporairement l'accès à cette vidéo. Veuillez réessayer dans quelques secondes.",
      });
      return;
    }

    const pickSmallestFormat = (formats: YouTubeAudioFormat[]) => formats[formats.length - 1] || formats[0];
    const selected = pickSmallestFormat(resolved.formats);

    let mp3Buffer: Buffer;
    try {
      try {
        mp3Buffer = await extractCompactMp3ForTranscription(selected, abortController.signal);
      } catch (err) {
        if (err instanceof Error && (err.message === 'UPSTREAM_403' || err.message === 'UPSTREAM_410')) {
          resolved = await resolveYouTubeAudio(videoId, true);
          mp3Buffer = await extractCompactMp3ForTranscription(
            pickSmallestFormat(resolved.formats),
            abortController.signal
          );
        } else {
          throw err;
        }
      }
    } catch (err) {
      if (abortController.signal.aborted) return;
      console.error('Audio extraction failed for clip analysis:', err);
      res.status(502).json({
        error: "Impossible d'extraire l'audio de cette vidéo pour l'analyse des clips.",
      });
      return;
    }

    const languageInstruction =
      language === 'fr'
        ? 'Transcribe in French.'
        : language === 'en'
          ? 'Transcribe in English.'
          : language === 'es'
            ? 'Transcribe in Spanish.'
            : 'Transcribe in the original spoken language of the audio.';

    const effectiveDuration = Math.min(resolved.durationSeconds || 180, MAX_TRANSCRIBE_SECONDS);

    try {
      const analysisRes = await callGeminiWithRetry(
        () =>
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: 'audio/mp3',
                    data: mp3Buffer.toString('base64'),
                  },
                },
                {
                  text:
                    `You are a vertical short-form video editor analyzing the audio of "${resolved.title}" (duration: ${effectiveDuration} seconds).\n` +
                    `Step 1 (clips): Select the ${clipCount} most engaging, self-contained moments ideal for vertical 9:16 clips (TikTok/Reels/Shorts). ` +
                    `Each clip must be roughly ${targetDuration} seconds long (acceptable range: ${Math.max(8, targetDuration - 10)}s to ${Math.min(effectiveDuration, targetDuration + 12)}s), starting and ending cleanly on phrase boundaries without exceeding ${effectiveDuration}s. ` +
                    `Write each clip's title and concise 1-sentence summary in French.\n` +
                    `Step 2 (captions): Produce accurate, verbatim timestamped subtitle segments ONLY for the time ranges covered by your selected clips (do not transcribe outside the selected clips). ` +
                    `${languageInstruction} Keep each caption short and punchy (3 to 5 words per segment) with precise start and end timestamps in seconds (relative to the full video start at 0s).`,
                },
              ],
            },
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  clips: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        title: { type: Type.STRING },
                        summary: { type: Type.STRING },
                        start: { type: Type.NUMBER },
                        end: { type: Type.NUMBER },
                      },
                      required: ['title', 'summary', 'start', 'end'],
                    },
                  },
                  captions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        start: { type: Type.NUMBER },
                        end: { type: Type.NUMBER },
                        text: { type: Type.STRING },
                      },
                      required: ['start', 'end', 'text'],
                    },
                  },
                },
                required: ['clips', 'captions'],
              },
            },
          }),
        abortController.signal
      );

      if (abortController.signal.aborted) return;

      let captions: ServerCaptionCue[] = [];
      let clips: ServerClipSuggestion[] = [];

      try {
        const parsed = JSON.parse((analysisRes.text || '{}').trim()) as {
          clips?: Array<{ title?: string; summary?: string; start?: number; end?: number }>;
          captions?: Array<{ start?: number; end?: number; text?: string }>;
        };

        if (Array.isArray(parsed.captions)) {
          captions = normalizeJsonCaptions(parsed.captions, effectiveDuration);
        }

        if (Array.isArray(parsed.clips)) {
          clips = parsed.clips
            .map((c, idx): ServerClipSuggestion | null => {
              const start = Math.max(0, Math.min(effectiveDuration - 5, Number(c.start) || 0));
              const rawEnd = Number(c.end) || start + targetDuration;
              const end = Math.max(start + 5, Math.min(effectiveDuration, rawEnd));
              if (end <= start + 3) return null;
              return {
                id: `clip-${idx + 1}`,
                title: (c.title || `Extrait ${idx + 1}`).trim().slice(0, 72),
                summary: (c.summary || 'Moment clé détecté automatiquement.').trim().slice(0, 160),
                start: Number(start.toFixed(1)),
                end: Number(end.toFixed(1)),
                focusX: 50,
                cropMode: 'fill',
                dynamicPan: true,
                panKeyframes: [],
              };
            })
            .filter((c): c is ServerClipSuggestion => c !== null)
            .slice(0, clipCount);
        }
      } catch (parseErr) {
        console.warn('Could not parse clip analysis JSON, using fallback:', parseErr);
      }

      if (clips.length === 0) {
        clips = buildFallbackClips(effectiveDuration, targetDuration, clipCount, resolved.title);
      }

      res.json({
        clips,
        captions,
        durationSeconds: resolved.durationSeconds || effectiveDuration,
        truncated: resolved.durationSeconds > MAX_TRANSCRIBE_SECONDS,
      });
    } catch (error) {
      if (abortController.signal.aborted) return;
      console.error('Clip analyze Gemini error:', error);
      const details = getApiErrorDetails(error);
      res.status(details.status).json({ error: details.message });
    }
  });

  // Fast single-clip dynamic subtitle generator (only processes the selected clip slice)
  app.post('/api/youtube/clip-captions', async (req: Request, res: Response) => {
    const rawVideoId = typeof req.body?.videoId === 'string' ? req.body.videoId.trim() : '';
    const videoId = extractVideoId(rawVideoId);
    if (!videoId) {
      res.status(400).json({ error: 'Identifiant vidéo YouTube invalide.' });
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: "La clé API Gemini n'est pas configurée sur le serveur." });
      return;
    }

    const start = Math.max(0, Number(req.body?.start) || 0);
    const end = Number(req.body?.end) || 0;
    const clipDuration = end - start;
    if (!Number.isFinite(clipDuration) || clipDuration < 1 || clipDuration > 180) {
      res.status(400).json({ error: 'Plage du clip invalide (1s à 180s).' });
      return;
    }

    const language = typeof req.body?.language === 'string' ? req.body.language : 'auto';
    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    try {
      const sourcePath = await ensureLocalMp4(videoId, 480);
      if (abortController.signal.aborted) return;

      const sliceMp3 = await new Promise<Buffer>((resolve, reject) => {
        const ff = spawn(
          'ffmpeg',
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-ss',
            start.toFixed(3),
            '-t',
            clipDuration.toFixed(3),
            '-i',
            sourcePath,
            '-vn',
            '-ac',
            '1',
            '-ar',
            '16000',
            '-c:a',
            'libmp3lame',
            '-b:a',
            '32k',
            '-f',
            'mp3',
            'pipe:1',
          ],
          { stdio: ['ignore', 'pipe', 'pipe'] }
        );
        const chunks: Buffer[] = [];
        let stderr = '';
        ff.stdout.on('data', (c: Buffer) => chunks.push(c));
        ff.stderr.on('data', (c: Buffer) => {
          stderr += c.toString();
        });
        const onAbort = () => {
          if (!ff.killed) ff.kill('SIGKILL');
          reject(new Error('Annulé.'));
        };
        abortController.signal.addEventListener('abort', onAbort, { once: true });
        ff.on('error', (err) => {
          abortController.signal.removeEventListener('abort', onAbort);
          reject(err);
        });
        ff.on('close', (code) => {
          abortController.signal.removeEventListener('abort', onAbort);
          if (code === 0 || chunks.length > 0) resolve(Buffer.concat(chunks));
          else reject(new Error(stderr.trim() || `FFmpeg error ${code}`));
        });
      });

      const languageInstruction =
        language === 'fr'
          ? 'Transcribe in French.'
          : language === 'en'
            ? 'Transcribe in English.'
            : language === 'es'
              ? 'Transcribe in Spanish.'
              : 'Transcribe in the original spoken language of the audio.';

      const captionRes = await callGeminiWithRetry(
        () =>
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: 'audio/mp3',
                    data: sliceMp3.toString('base64'),
                  },
                },
                {
                  text:
                    `Transcribe this ${clipDuration.toFixed(1)}-second audio clip into short, punchy subtitle segments (2 to 5 words each) with precise start and end timestamps in seconds starting from 0. ` +
                    `${languageInstruction}`,
                },
              ],
            },
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  captions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        start: { type: Type.NUMBER },
                        end: { type: Type.NUMBER },
                        text: { type: Type.STRING },
                      },
                      required: ['start', 'end', 'text'],
                    },
                  },
                },
                required: ['captions'],
              },
            },
          }),
        abortController.signal
      );

      if (abortController.signal.aborted) return;

      const parsed = JSON.parse((captionRes.text || '{}').trim()) as {
        captions?: Array<{ start?: number; end?: number; text?: string }>;
      };
      const shifted = (parsed.captions || []).map((c) => ({
        start: Number(((Number(c.start) || 0) + start).toFixed(3)),
        end: Number(((Number(c.end) || 0) + start).toFixed(3)),
        text: c.text || '',
      }));

      const captions = normalizeJsonCaptions(shifted, end + 0.5).map((c, idx) => ({
        ...c,
        id: `cap-slice-${Date.now()}-${idx}`,
      }));

      res.json({ captions });
    } catch (error) {
      if (abortController.signal.aborted) return;
      console.error('Single-clip captions error:', error);
      const details = getApiErrorDetails(error);
      res.status(details.status).json({ error: details.message });
    }
  });

  // Vertical 9:16 MP4 Clip Renderer (Dynamic Crop + Keyframed Pan + Burned Dynamic ASS Subtitles)
  app.post('/api/youtube/clip-export', async (req: Request, res: Response) => {
    const rawVideoId = typeof req.body?.videoId === 'string' ? req.body.videoId.trim() : '';
    const videoId = extractVideoId(rawVideoId);
    if (!videoId) {
      res.status(400).json({ error: 'Identifiant vidéo YouTube invalide.' });
      return;
    }

    const start = Math.max(0, Number(req.body?.start) || 0);
    const end = Number(req.body?.end) || 0;
    const clipDuration = end - start;

    if (!Number.isFinite(clipDuration) || clipDuration < 1 || clipDuration > 180) {
      res.status(400).json({
        error: 'La durée du clip doit être comprise entre 1 seconde et 3 minutes.',
      });
      return;
    }

    const quality = req.body?.quality === '1080' ? '1080' : '720';
    const outW = quality === '1080' ? 1080 : 720;
    const outH = quality === '1080' ? 1920 : 1280;
    const cropMode = req.body?.cropMode === 'fit-blur' ? 'fit-blur' : 'fill';
    const focusX = Math.max(0, Math.min(100, Number(req.body?.focusX ?? 50)));
    const dynamicPan = Boolean(req.body?.dynamicPan);
    const panKeyframes: ServerPanKeyframe[] = Array.isArray(req.body?.panKeyframes)
      ? req.body.panKeyframes
          .filter((k: unknown): k is ServerPanKeyframe =>
            Boolean(k && typeof k === 'object' && Number.isFinite((k as ServerPanKeyframe).time) && Number.isFinite((k as ServerPanKeyframe).x))
          )
          .slice(0, 24)
      : [];

    const subtitlesEnabled = Boolean(req.body?.subtitlesEnabled);
    const rawStyle = req.body?.subtitleStyle || {};
    const style: ServerSubtitleStyle = {
      preset: ['bold-pop', 'highlight-box', 'minimal', 'cinema'].includes(rawStyle.preset)
        ? rawStyle.preset
        : 'bold-pop',
      highlightColor: typeof rawStyle.highlightColor === 'string' ? rawStyle.highlightColor : '#FACC15',
      position: ['top', 'center', 'bottom'].includes(rawStyle.position) ? rawStyle.position : 'bottom',
      fontSize: ['sm', 'md', 'lg'].includes(rawStyle.fontSize) ? rawStyle.fontSize : 'md',
      uppercase: Boolean(rawStyle.uppercase),
    };

    const captions: ServerCaptionCue[] = Array.isArray(req.body?.captions)
      ? req.body.captions.slice(0, 600)
      : [];

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    const jobId = crypto.randomBytes(8).toString('hex');
    const assPath = path.join(os.tmpdir(), `tubevox-sub-${jobId}.ass`);
    const outPath = path.join(os.tmpdir(), `tubevox-clip-${jobId}.mp4`);

    const cleanup = () => {
      fs.promises.unlink(assPath).catch(() => {});
      fs.promises.unlink(outPath).catch(() => {});
    };

    try {
      const sourcePath = await ensureLocalMp4(videoId, quality === '1080' ? 1080 : 720);
      if (abortController.signal.aborted) {
        cleanup();
        return;
      }

      let hasAssSubtitles = false;
      if (subtitlesEnabled && captions.length > 0) {
        const assContent = buildDynamicAssContent({
          captions,
          clipStart: start,
          clipEnd: end,
          width: outW,
          height: outH,
          style,
        });
        if (assContent.includes('Dialogue:')) {
          await fs.promises.writeFile(assPath, assContent, 'utf8');
          hasAssSubtitles = true;
        }
      }

      const escapedAssPath = assPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
      const assFilter = hasAssSubtitles ? `,ass='${escapedAssPath}'` : '';

      const ffmpegArgs: string[] = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-ss',
        start.toFixed(3),
        '-t',
        clipDuration.toFixed(3),
        '-i',
        sourcePath,
      ];

      if (cropMode === 'fit-blur') {
        const filterComplex =
          `[0:v]split=2[bg][fg];` +
          `[bg]scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},boxblur=24:6,eq=brightness=-0.14[bgb];` +
          `[fg]scale=${outW}:-2:force_original_aspect_ratio=decrease[fgs];` +
          `[bgb][fgs]overlay=(W-w)/2:(H-h)/2,setsar=1${assFilter}[vout]`;
        ffmpegArgs.push('-filter_complex', filterComplex, '-map', '[vout]', '-map', '0:a?');
      } else {
        const xExpr = buildCropXExpression(focusX, dynamicPan, panKeyframes);
        const vf = `scale=${outW}:${outH}:force_original_aspect_ratio=increase,setsar=1,crop=${outW}:${outH}:x='${xExpr}':y='(ih-oh)/2'${assFilter}`;
        ffmpegArgs.push('-vf', vf, '-map', '0:v:0', '-map', '0:a?');
      }

      ffmpegArgs.push(
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '22',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        outPath
      );

      await runFfmpeg(ffmpegArgs, abortController.signal);

      if (abortController.signal.aborted) {
        cleanup();
        return;
      }

      const stat = await fs.promises.stat(outPath);
      const rawTitle = typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim() : `clip-${videoId}`;
      const filename = `${sanitizeFilename(rawTitle)}-9x16-${quality}p.mp4`;

      res.status(200);
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
      );
      res.setHeader('Cache-Control', 'no-store');

      const readStream = fs.createReadStream(outPath);
      readStream.on('close', cleanup);
      readStream.on('error', (err) => {
        console.error('Clip export read stream error:', err);
        cleanup();
        if (!res.headersSent) {
          res.status(500).json({ error: 'Erreur lors de la lecture du clip vertical exporté.' });
        } else {
          res.end();
        }
      });
      readStream.pipe(res);
    } catch (err) {
      cleanup();
      if (abortController.signal.aborted) return;
      console.error('Clip export failed:', err);
      if (!res.headersSent) {
        res.status(500).json({
          error: "Impossible d'exporter ce clip vertical. Veuillez réessayer ou réduire la durée/qualité.",
        });
      } else {
        res.end();
      }
    }
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.status(200).json({ ok: true });
  });

  if (process.env.NODE_ENV !== 'production') {
    let viteMiddleware: ((req: Request, res: Response, next: NextFunction) => void) | null = null;
    const viteReady = import('vite')
      .then(({ createServer: createViteServer }) =>
        createViteServer({
          server: { middlewareMode: true, hmr: false },
          appType: 'spa',
        })
      )
      .then((vite) => {
        viteMiddleware = vite.middlewares;
        return vite;
      });

    app.use(async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!viteMiddleware) {
          await viteReady;
        }
        if (viteMiddleware) {
          viteMiddleware(req, res, next);
          return;
        }
        next();
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method === 'GET' && !req.path.startsWith('/api')) {
        res.sendFile(path.join(distPath, 'index.html'));
        return;
      }
      next();
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`Server listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
