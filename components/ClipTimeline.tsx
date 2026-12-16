import React, { useRef, useState } from 'react';
import type { ClipSegment } from '../types';

interface ClipTimelineProps {
  duration: number;
  currentTime: number;
  clips: ClipSegment[];
  activeClip: ClipSegment;
  onSeek: (time: number) => void;
  onChangeRange: (start: number, end: number) => void;
  onSelectClip: (clipId: string) => void;
}

export function formatTimecode(seconds: number): string {
  const clamped = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  const tenths = Math.floor((clamped - Math.floor(clamped)) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export function formatShortClock(seconds: number): string {
  const clamped = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

type DragMode = 'scrub' | 'start' | 'end' | 'move';

const ClipTimeline: React.FC<ClipTimelineProps> = ({
  duration,
  currentTime,
  clips,
  activeClip,
  onSeek,
  onChangeRange,
  onSelectClip,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragMode, setDragMode] = useState<DragMode | null>(null);
  const dragOriginRef = useRef<{
    pointerTime: number;
    initStart: number;
    initEnd: number;
  }>({ pointerTime: 0, initStart: 0, initEnd: 0 });

  const safeDuration = Math.max(1, duration);
  const minClipLen = Math.min(3, safeDuration);

  const clientXToTime = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Number((ratio * safeDuration).toFixed(2));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>, mode: DragMode) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const pointerTime = clientXToTime(e.clientX);
    setDragMode(mode);
    dragOriginRef.current = {
      pointerTime,
      initStart: activeClip.start,
      initEnd: activeClip.end,
    };
    if (mode === 'scrub') {
      onSeek(pointerTime);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragMode) return;
    const pointerTime = clientXToTime(e.clientX);
    const { pointerTime: originTime, initStart, initEnd } = dragOriginRef.current;

    if (dragMode === 'scrub') {
      onSeek(pointerTime);
      return;
    }

    if (dragMode === 'start') {
      const nextStart = Math.max(0, Math.min(initEnd - minClipLen, pointerTime));
      onChangeRange(Number(nextStart.toFixed(1)), initEnd);
      onSeek(nextStart);
      return;
    }

    if (dragMode === 'end') {
      const nextEnd = Math.min(safeDuration, Math.max(initStart + minClipLen, pointerTime));
      onChangeRange(initStart, Number(nextEnd.toFixed(1)));
      onSeek(nextEnd);
      return;
    }

    if (dragMode === 'move') {
      const span = initEnd - initStart;
      const delta = pointerTime - originTime;
      const nextStart = Math.max(0, Math.min(safeDuration - span, initStart + delta));
      const nextEnd = Math.min(safeDuration, nextStart + span);
      onChangeRange(Number(nextStart.toFixed(1)), Number(nextEnd.toFixed(1)));
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragMode) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if capture already released
      }
      setDragMode(null);
    }
  };

  const startPct = (activeClip.start / safeDuration) * 100;
  const endPct = (activeClip.end / safeDuration) * 100;
  const widthPct = Math.max(1.5, endPct - startPct);
  const playheadPct = Math.max(0, Math.min(100, (currentTime / safeDuration) * 100));
  const clipDuration = Math.max(0, activeClip.end - activeClip.start);

  const applySnapDuration = (targetSecs: number) => {
    const nextEnd = Math.min(safeDuration, activeClip.start + targetSecs);
    const nextStart =
      nextEnd - activeClip.start < Math.min(targetSecs, safeDuration)
        ? Math.max(0, nextEnd - targetSecs)
        : activeClip.start;
    onChangeRange(Number(nextStart.toFixed(1)), Number(nextEnd.toFixed(1)));
  };

  const setStartAtPlayhead = () => {
    const clamped = Math.max(0, Math.min(activeClip.end - minClipLen, currentTime));
    onChangeRange(Number(clamped.toFixed(1)), activeClip.end);
  };

  const setEndAtPlayhead = () => {
    const clamped = Math.min(safeDuration, Math.max(activeClip.start + minClipLen, currentTime));
    onChangeRange(activeClip.start, Number(clamped.toFixed(1)));
  };

  const tickMarks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className="space-y-3">
      {/* Header row with tabular timecodes */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-400">
        <div className="flex items-center gap-2 font-mono tabular-nums">
          <span className="text-gray-200">{formatTimecode(activeClip.start)}</span>
          <span aria-hidden="true">–</span>
          <span className="text-gray-200">{formatTimecode(activeClip.end)}</span>
          <span aria-hidden="true" className="text-gray-600">·</span>
          <span className="text-indigo-300 font-medium">{clipDuration.toFixed(1)}s</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={setStartAtPlayhead}
            className="px-2.5 py-1 rounded-md bg-gray-800 hover:bg-gray-700 text-gray-200 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0"
          >
            Début ici
          </button>
          <button
            type="button"
            onClick={setEndAtPlayhead}
            className="px-2.5 py-1 rounded-md bg-gray-800 hover:bg-gray-700 text-gray-200 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0"
          >
            Fin ici
          </button>
          <span className="w-px h-3.5 bg-gray-800 mx-0.5" aria-hidden="true" />
          {[15, 30, 45, 60].map((sec) => (
            <button
              key={sec}
              type="button"
              onClick={() => applySnapDuration(sec)}
              className={`px-2 py-1 rounded-md text-[11px] font-mono tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                Math.abs(clipDuration - sec) < 0.8
                  ? 'bg-indigo-600 text-white'
                  : 'bg-gray-800/70 text-gray-400 hover:text-gray-200 hover:bg-gray-800'
              }`}
            >
              {sec}s
            </button>
          ))}
        </div>
      </div>

      {/* Main interactive track */}
      <div
        ref={trackRef}
        onPointerDown={(e) => handlePointerDown(e, 'scrub')}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="relative h-12 bg-gray-900 border border-gray-800 rounded-xl select-none touch-none cursor-pointer overflow-hidden"
      >
        {/* Other suggested clips */}
        {clips
          .filter((c) => c.id !== activeClip.id)
          .map((c) => {
            const left = (c.start / safeDuration) * 100;
            const width = Math.max(1, ((c.end - c.start) / safeDuration) * 100);
            return (
              <button
                key={c.id}
                type="button"
                title={c.title}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectClip(c.id);
                }}
                style={{ left: `${left}%`, width: `${width}%` }}
                className="absolute top-2 bottom-2 rounded bg-gray-700/40 hover:bg-gray-600/60 border border-gray-600/40 transition-colors"
              />
            );
          })}

        {/* Active clip window */}
        <div
          onPointerDown={(e) => handlePointerDown(e, 'move')}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          style={{ left: `${startPct}%`, width: `${widthPct}%` }}
          className="absolute top-1 bottom-1 bg-indigo-500/25 border-y-2 border-indigo-400 rounded-md cursor-grab active:cursor-grabbing"
        >
          {/* Left trim handle */}
          <div
            onPointerDown={(e) => handlePointerDown(e, 'start')}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            title="Ajuster le début"
            className="absolute left-0 top-0 bottom-0 w-3 bg-indigo-500 hover:bg-indigo-400 rounded-l-md cursor-ew-resize flex items-center justify-center"
          >
            <div className="w-0.5 h-4 bg-white/80 rounded-full" />
          </div>

          {/* Right trim handle */}
          <div
            onPointerDown={(e) => handlePointerDown(e, 'end')}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            title="Ajuster la fin"
            className="absolute right-0 top-0 bottom-0 w-3 bg-indigo-500 hover:bg-indigo-400 rounded-r-md cursor-ew-resize flex items-center justify-center"
          >
            <div className="w-0.5 h-4 bg-white/80 rounded-full" />
          </div>

          {/* Pan keyframe diamonds */}
          {activeClip.panKeyframes.map((kf, idx) => {
            const relPct = clipDuration > 0 ? Math.max(4, Math.min(96, (kf.time / clipDuration) * 100)) : 50;
            return (
              <div
                key={`${kf.time}-${idx}`}
                title={`Point de cadrage (${Math.round(kf.x)}%) à +${kf.time.toFixed(1)}s`}
                style={{ left: `${relPct}%` }}
                className="absolute bottom-1 -translate-x-1/2 w-2 h-2 rotate-45 bg-amber-400 border border-gray-950 pointer-events-none"
              />
            );
          })}
        </div>

        {/* Playhead */}
        <div
          style={{ left: `${playheadPct}%` }}
          className="absolute top-0 bottom-0 w-0.5 bg-white shadow-[0_0_8px_rgba(255,255,255,0.8)] pointer-events-none"
        >
          <div className="w-2.5 h-2.5 -ml-[4px] bg-white rounded-full" />
        </div>
      </div>

      {/* Time ruler ticks */}
      <div className="flex justify-between text-[11px] font-mono tabular-nums text-gray-500 px-0.5">
        {tickMarks.map((ratio) => (
          <span key={ratio}>{formatShortClock(ratio * safeDuration)}</span>
        ))}
      </div>
    </div>
  );
};

export default ClipTimeline;
