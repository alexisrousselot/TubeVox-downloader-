export interface ServerCaptionWord {
  text: string;
  start: number;
  end: number;
}

export interface ServerCaptionCue {
  id: string;
  start: number;
  end: number;
  text: string;
  words: ServerCaptionWord[];
}

export interface ServerPanKeyframe {
  time: number;
  x: number;
}

export interface ServerSubtitleStyle {
  preset: 'bold-pop' | 'highlight-box' | 'minimal' | 'cinema';
  highlightColor: string;
  position: 'top' | 'center' | 'bottom';
  fontSize: 'sm' | 'md' | 'lg';
  uppercase: boolean;
}

export interface ServerClipSuggestion {
  id: string;
  title: string;
  summary: string;
  start: number;
  end: number;
  focusX: number;
  cropMode: 'fill' | 'fit-blur';
  dynamicPan: boolean;
  panKeyframes: ServerPanKeyframe[];
}

export function parseClockToSeconds(clock: string): number {
  const parts = clock.trim().split(':').map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  return parts[0] || 0;
}

export function distributeWords(text: string, start: number, end: number): ServerCaptionWord[] {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const safeEnd = Math.max(end, start + 0.35);
  const span = safeEnd - start;
  const weights = tokens.map((t) => Math.max(2, t.replace(/[^a-zA-Z0-9À-ÿ]/g, '').length));
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);

  let cursor = start;
  return tokens.map((word, idx) => {
    const ratio = weights[idx] / totalWeight;
    const wordEnd = idx === tokens.length - 1 ? safeEnd : Number((cursor + span * ratio).toFixed(3));
    const entry: ServerCaptionWord = {
      text: word,
      start: Number(cursor.toFixed(3)),
      end: Math.max(wordEnd, Number((cursor + 0.05).toFixed(3))),
    };
    cursor = entry.end;
    return entry;
  });
}

/**
 * Parses Gemini timestamped transcript lines ([MM:SS.s - MM:SS.s] text or [MM:SS] text)
 * into short, punchy 3-5 word dynamic captions with interpolated per-word timing.
 */
export function parseTimestampedTranscript(raw: string, maxDuration: number): ServerCaptionCue[] {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const rawSegments: Array<{ start: number; end: number | null; text: string }> = [];

  const rangeRegex = /^\[?(\d{1,2}:\d{2}(?::\d{2})?(?:\.\d{1,3})?)\s*[-–—>]+\s*(\d{1,2}:\d{2}(?::\d{2})?(?:\.\d{1,3})?)\]?\s*(.+)$/;
  const singleRegex = /^\[?(\d{1,2}:\d{2}(?::\d{2})?(?:\.\d{1,3})?)\]?\s*[-:]?\s*(.+)$/;

  for (const line of lines) {
    const rm = line.match(rangeRegex);
    if (rm) {
      const start = parseClockToSeconds(rm[1]);
      const end = parseClockToSeconds(rm[2]);
      const text = rm[3].replace(/^[-–—:]\s*/, '').trim();
      if (text) {
        rawSegments.push({ start, end: end > start ? end : null, text });
      }
      continue;
    }

    const sm = line.match(singleRegex);
    if (sm) {
      const start = parseClockToSeconds(sm[1]);
      const text = sm[2].replace(/^[-–—:]\s*/, '').trim();
      if (text) {
        rawSegments.push({ start, end: null, text });
      }
    }
  }

  rawSegments.sort((a, b) => a.start - b.start);

  const cues: ServerCaptionCue[] = [];
  let cueCounter = 1;

  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i];
    const nextStart = i + 1 < rawSegments.length ? rawSegments[i + 1].start : null;
    const words = seg.text.split(/\s+/).filter(Boolean);
    const estDuration = Math.max(1.2, Math.min(8, words.length * 0.42));

    let segEnd = seg.end ?? (nextStart && nextStart > seg.start ? Math.min(nextStart, seg.start + estDuration + 1.5) : seg.start + estDuration);
    if (maxDuration > 0) {
      if (seg.start >= maxDuration) continue;
      segEnd = Math.min(segEnd, maxDuration);
    }
    if (segEnd <= seg.start + 0.15) {
      segEnd = seg.start + 0.8;
    }

    // Split longer lines into dynamic 4-word captions
    const chunkSize = words.length > 5 ? 4 : words.length;
    const chunks: string[][] = [];
    for (let w = 0; w < words.length; w += chunkSize) {
      chunks.push(words.slice(w, w + chunkSize));
    }
    // Merge tiny 1-word orphan into previous chunk if possible
    if (chunks.length > 1 && chunks[chunks.length - 1].length === 1) {
      const last = chunks.pop()!;
      chunks[chunks.length - 1].push(...last);
    }

    const totalChars = Math.max(1, words.join('').length);
    let cursor = seg.start;
    const totalSpan = segEnd - seg.start;

    chunks.forEach((chunkWords, idx) => {
      const chunkText = chunkWords.join(' ');
      const weight = Math.max(1, chunkWords.join('').length) / totalChars;
      const chunkEnd =
        idx === chunks.length - 1
          ? Number(segEnd.toFixed(3))
          : Number((cursor + totalSpan * weight).toFixed(3));
      const safeStart = Number(cursor.toFixed(3));
      const safeEnd = Math.max(chunkEnd, Number((safeStart + 0.35).toFixed(3)));

      cues.push({
        id: `cap-${cueCounter++}`,
        start: safeStart,
        end: safeEnd,
        text: chunkText,
        words: distributeWords(chunkText, safeStart, safeEnd),
      });
      cursor = safeEnd;
    });
  }

  return cues;
}

export function normalizeJsonCaptions(
  rawCaptions: Array<{ start?: number; end?: number; text?: string }>,
  maxDuration: number
): ServerCaptionCue[] {
  const cleaned = rawCaptions
    .map((c) => ({
      start: Math.max(0, Number(c.start) || 0),
      end: Number(c.end) || 0,
      text: (c.text || '').replace(/\s+/g, ' ').trim(),
    }))
    .filter((c) => c.text.length > 0 && (maxDuration <= 0 || c.start < maxDuration))
    .sort((a, b) => a.start - b.start);

  const cues: ServerCaptionCue[] = [];
  let cueCounter = 1;

  for (let i = 0; i < cleaned.length; i++) {
    const seg = cleaned[i];
    const nextStart = i + 1 < cleaned.length ? cleaned[i + 1].start : null;
    const words = seg.text.split(/\s+/).filter(Boolean);
    const estDur = Math.max(1.0, Math.min(6, words.length * 0.42));

    let segEnd =
      seg.end > seg.start + 0.1
        ? seg.end
        : nextStart && nextStart > seg.start
          ? Math.min(nextStart, seg.start + estDur)
          : seg.start + estDur;

    if (maxDuration > 0) {
      segEnd = Math.min(segEnd, maxDuration);
    }
    if (segEnd <= seg.start + 0.15) {
      segEnd = seg.start + 0.6;
    }

    const chunkSize = words.length > 5 ? 4 : words.length;
    const chunks: string[][] = [];
    for (let w = 0; w < words.length; w += chunkSize) {
      chunks.push(words.slice(w, w + chunkSize));
    }
    if (chunks.length > 1 && chunks[chunks.length - 1].length === 1) {
      const last = chunks.pop()!;
      chunks[chunks.length - 1].push(...last);
    }

    const totalChars = Math.max(1, words.join('').length);
    let cursor = seg.start;
    const totalSpan = segEnd - seg.start;

    chunks.forEach((chunkWords, idx) => {
      const chunkText = chunkWords.join(' ');
      const weight = Math.max(1, chunkWords.join('').length) / totalChars;
      const chunkEnd =
        idx === chunks.length - 1
          ? Number(segEnd.toFixed(3))
          : Number((cursor + totalSpan * weight).toFixed(3));
      const safeStart = Number(cursor.toFixed(3));
      const safeEnd = Math.max(chunkEnd, Number((safeStart + 0.3).toFixed(3)));

      cues.push({
        id: `cap-${cueCounter++}`,
        start: safeStart,
        end: safeEnd,
        text: chunkText,
        words: distributeWords(chunkText, safeStart, safeEnd),
      });
      cursor = safeEnd;
    });
  }

  return cues;
}

export function buildFallbackClips(
  durationSeconds: number,
  targetDuration: number,
  clipCount: number,
  videoTitle: string
): ServerClipSuggestion[] {
  const safeDuration = Math.max(15, durationSeconds || 60);
  const clipLen = Math.min(targetDuration, safeDuration);
  const count = Math.max(1, Math.min(clipCount, Math.floor(safeDuration / Math.max(10, clipLen * 0.6)) || 1));

  if (count === 1 || safeDuration <= clipLen + 4) {
    return [
      {
        id: 'clip-1',
        title: videoTitle.slice(0, 48) || 'Extrait principal',
        summary: 'Extrait vertical prêt à ajuster sur la timeline.',
        start: 0,
        end: Number(clipLen.toFixed(1)),
        focusX: 50,
        cropMode: 'fill',
        dynamicPan: true,
        panKeyframes: [],
      },
    ];
  }

  const maxStart = Math.max(0, safeDuration - clipLen);
  const step = maxStart / (count - 1);
  const labels = ['Introduction dynamique', 'Moment fort', 'Passage clé', 'Séquence marquante', 'Conclusion', 'Bonus'];

  return Array.from({ length: count }, (_, idx) => {
    const start = Number(Math.min(maxStart, idx * step).toFixed(1));
    const end = Number(Math.min(safeDuration, start + clipLen).toFixed(1));
    return {
      id: `clip-${idx + 1}`,
      title: labels[idx] || `Extrait ${idx + 1}`,
      summary: `Segment vertical de ${Math.round(end - start)}s sélectionné automatiquement.`,
      start,
      end,
      focusX: 50,
      cropMode: 'fill',
      dynamicPan: true,
      panKeyframes: [],
    };
  });
}

function formatAssTime(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = Math.floor(clamped % 60);
  const centis = Math.min(99, Math.floor((clamped - Math.floor(clamped)) * 100));
  return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

export function hexToAssBgr(hex: string): string {
  const clean = hex.replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    return '&H0015CCFA&'; // Default bright yellow (#FACC15)
  }
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  return `&H00${b}${g}${r}&`.toUpperCase();
}

function escapeAssText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\r?\n/g, '\\N');
}

export function buildDynamicAssContent(params: {
  captions: ServerCaptionCue[];
  clipStart: number;
  clipEnd: number;
  width: number;
  height: number;
  style: ServerSubtitleStyle;
}): string {
  const { captions, clipStart, clipEnd, width, height, style } = params;
  const clipDuration = Math.max(0.5, clipEnd - clipStart);

  const fontSizePx =
    style.fontSize === 'sm'
      ? Math.round(width * 0.056)
      : style.fontSize === 'lg'
        ? Math.round(width * 0.084)
        : Math.round(width * 0.07);

  const alignment = style.position === 'top' ? 8 : style.position === 'center' ? 5 : 2;
  const marginV =
    style.position === 'top'
      ? Math.round(height * 0.13)
      : style.position === 'center'
        ? 0
        : Math.round(height * 0.16);
  const marginH = Math.round(width * 0.08);

  const highlightBgr = hexToAssBgr(style.highlightColor);
  const whiteBgr = '&H00FFFFFF&';

  let borderStyle = 1;
  let outline = Math.max(3, Math.round(fontSizePx * 0.11));
  let shadow = Math.max(2, Math.round(fontSizePx * 0.06));
  let outlineColour = '&H00000000&';
  let backColour = '&H80000000&';

  if (style.preset === 'highlight-box') {
    borderStyle = 3;
    outline = Math.max(10, Math.round(fontSizePx * 0.24));
    shadow = 0;
    outlineColour = '&H38000000&';
    backColour = '&H38000000&';
  } else if (style.preset === 'cinema') {
    borderStyle = 3;
    outline = Math.max(8, Math.round(fontSizePx * 0.2));
    shadow = 0;
    outlineColour = '&H55000000&';
    backColour = '&H55000000&';
  } else if (style.preset === 'minimal') {
    borderStyle = 1;
    outline = Math.max(2, Math.round(fontSizePx * 0.06));
    shadow = Math.max(2, Math.round(fontSizePx * 0.05));
    outlineColour = '&H40000000&';
    backColour = '&H60000000&';
  }

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Dynamic,Noto Sans,${fontSizePx},${whiteBgr},${highlightBgr},${outlineColour},${backColour},-1,0,0,0,100,100,0,0,${borderStyle},${outline},${shadow},${alignment},${marginH},${marginH},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const dialogues: string[] = [];
  const relevant = captions
    .filter((c) => c.end > clipStart && c.start < clipEnd && c.text.trim().length > 0)
    .sort((a, b) => a.start - b.start);

  for (const cue of relevant) {
    const relCueStart = Math.max(0, cue.start - clipStart);
    const relCueEnd = Math.min(clipDuration, cue.end - clipStart);
    if (relCueEnd - relCueStart < 0.05) continue;

    const rawWords =
      cue.words && cue.words.length > 0
        ? cue.words
        : distributeWords(cue.text, cue.start, cue.end);

    const words = rawWords.map((w) => ({
      text: style.uppercase ? w.text.toUpperCase() : w.text,
      start: Math.max(relCueStart, Math.min(relCueEnd, w.start - clipStart)),
      end: Math.max(relCueStart, Math.min(relCueEnd, w.end - clipStart)),
    }));

    if (words.length === 0) continue;

    const popTag =
      style.preset === 'bold-pop' || style.preset === 'highlight-box'
        ? `{\\c${highlightBgr}\\fscx112\\fscy112\\t(0,85,\\fscx100\\fscy100)}`
        : `{\\c${highlightBgr}}`;

    for (let i = 0; i < words.length; i++) {
      const wStart = words[i].start;
      const wEnd = i === words.length - 1 ? relCueEnd : Math.max(words[i].end, words[i + 1]?.start ?? words[i].end);
      if (wEnd - wStart < 0.03) continue;

      const renderedLine = words
        .map((w, idx) => {
          const safeWord = escapeAssText(w.text);
          if (idx === i) {
            return `${popTag}${safeWord}{\\r}`;
          }
          return safeWord;
        })
        .join(' ');

      dialogues.push(
        `Dialogue: 0,${formatAssTime(wStart)},${formatAssTime(wEnd)},Dynamic,,0,0,0,,${renderedLine}`
      );
    }
  }

  return [...header, ...dialogues, ''].join('\n');
}

export function buildCropXExpression(
  focusX: number,
  dynamicPan: boolean,
  panKeyframes: ServerPanKeyframe[]
): string {
  const clampedFocus = Math.max(0, Math.min(100, Number.isFinite(focusX) ? focusX : 50)) / 100;

  if (Array.isArray(panKeyframes) && panKeyframes.length >= 2) {
    const sorted = [...panKeyframes]
      .filter((k) => Number.isFinite(k.time) && Number.isFinite(k.x))
      .sort((a, b) => a.time - b.time)
      .map((k) => ({
        t: Number(Math.max(0, k.time).toFixed(3)),
        r: Number((Math.max(0, Math.min(100, k.x)) / 100).toFixed(4)),
      }));

    if (sorted.length >= 2) {
      const terms: string[] = [];
      terms.push(`lt(t\\,${sorted[0].t})*${sorted[0].r}`);
      for (let i = 0; i < sorted.length - 1; i++) {
        const a = sorted[i];
        const b = sorted[i + 1];
        const dt = Math.max(0.01, Number((b.t - a.t).toFixed(3)));
        const dr = Number((b.r - a.r).toFixed(4));
        terms.push(`between(t\\,${a.t}\\,${b.t})*(${a.r}+(${dr})*(t-${a.t})/${dt})`);
      }
      const last = sorted[sorted.length - 1];
      terms.push(`gt(t\\,${last.t})*${last.r}`);
      return `max(0\\,min(iw-ow\\,(iw-ow)*(${terms.join('+')})))`;
    }
  }

  if (dynamicPan) {
    return `(iw-ow)*max(0\\,min(1\\,${clampedFocus.toFixed(4)}+0.065*sin(t*0.55)))`;
  }

  return `(iw-ow)*${clampedFocus.toFixed(4)}`;
}
