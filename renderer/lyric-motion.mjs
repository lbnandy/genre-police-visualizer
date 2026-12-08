const DENSE_SCRIPT = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u;
const clamp01 = (value) => Math.max(0, Math.min(1, Number(value) || 0));
const smoothstep01 = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

const ROUNDED_LYRIC_MODES = new Set(['future-bass', 'kawaii-bass', 'house', 'trance', 'rnb', 'pop', 'j-pop']);
const HARD_LYRIC_MODES = new Set(['hardcore', 'hardstyle', 'metal', 'dubstep', 'trap', 'breakbeat', 'phonk']);

export const LYRIC_ANIMATION_HEADSTART_MS = 100;
export const LYRIC_SWEEP_HEADSTART_MS = 100;
export const LYRIC_INTERLUDE_MIN_MS = 7000;
export const LYRIC_MAX_END_TIME_OFFSET_MS = 500;
export const LYRIC_INTERLUDE_TEXT = '• • •';

const LINE_AFTERGLOW_MS = 320;
const LAST_LINE_AFTERGLOW_MS = 850;
const LINE_HYSTERESIS_MS = 250;
const WORD_CLAMP_BACKWARD_MS = 800;
const INTERLUDE_ENTER_LATCHED_MS = 100;
const INTERLUDE_ENTER_FRESH_MS = 220;
const INTERLUDE_EXIT_LATCHED_MS = 450;
const INTERLUDE_EXIT_FRESH_MS = 550;
const INTERLUDE_FADE_IN_MS = 420;
const INTERLUDE_FADE_OUT_MS = 350;

const graphemes = (text) => {
  if (typeof Intl?.Segmenter === 'function') {
    return [...new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(text)]
      .map((entry) => entry.segment);
  }
  return Array.from(text);
};

export function splitLyricUnits(text = '') {
  const value = String(text);
  if (!value) return [];
  if (DENSE_SCRIPT.test(value)) return graphemes(value);
  return value.match(/\s+|[^\s]+/gu) || [];
}

export function buildLyricUnitTimeline(text = '') {
  const chunks = splitLyricUnits(text);
  const weighted = chunks.map((chunk) => {
    const space = /^\s+$/u.test(chunk);
    const length = Math.max(1, graphemes(chunk).length);
    return { text: chunk, space, weight: length * (space ? 0.42 : 1) };
  });
  const total = Math.max(1, weighted.reduce((sum, unit) => sum + unit.weight, 0));
  let cursor = 0;
  return weighted.map((unit) => {
    const start = cursor / total;
    cursor += unit.weight;
    return { ...unit, start, end: cursor / total };
  });
}

export function buildInterludeUnits() {
  return [
    { text: '•', space: false, weight: 1, start: 0, end: 1 / 3, dotIndex: 0 },
    { text: ' ', space: true, weight: 0.42, start: 1 / 3, end: 1 / 3 },
    { text: '•', space: false, weight: 1, start: 1 / 3, end: 2 / 3, dotIndex: 1 },
    { text: ' ', space: true, weight: 0.42, start: 2 / 3, end: 2 / 3 },
    { text: '•', space: false, weight: 1, start: 2 / 3, end: 1, dotIndex: 2 }
  ];
}

export function lyricLineInkWidth({
  firstLeft = 0,
  lastLeft = 0,
  lastWidth = 0,
  containerWidth = 1,
  multiline = false
} = {}) {
  const limit = Math.max(1, Number(containerWidth) || 1);
  const measured = multiline
    ? limit
    : Math.max(1, (Number(lastLeft) || 0) - (Number(firstLeft) || 0) + (Number(lastWidth) || 0));
  return Math.min(measured, limit);
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) * 0.5;
}

function estimatedVocalDuration(text = '') {
  const weight = buildLyricUnitTimeline(text)
    .filter((unit) => !unit.space)
    .reduce((sum, unit) => sum + unit.weight, 0);
  return Math.max(1450, Math.min(6500, 900 + weight * 120));
}

export function lyricVisualLeadMs(sweepDurationMs = 0, interludeAfterLine = false) {
  if (interludeAfterLine) return 220;
  const duration = Math.max(800, Number(sweepDurationMs) || 3200);
  // A short visual lead hides the line-change transition and compensates for
  // the typical difference between a line timestamp and audible vocal onset.
  // Sustained lines receive less lead so they do not finish too early.
  return Math.round(Math.max(180, Math.min(360, 360 - Math.max(0, duration - 4800) * 0.05)));
}

function normalizeOptionalLineFields(line, atMs) {
  const preserved = {};
  if (Number.isFinite(Number(line.endMs)) && line.endMs != null) {
    preserved.endMs = Math.max(atMs, Number(line.endMs));
  }
  if (Number.isFinite(Number(line.mainEndMs)) && line.mainEndMs != null) {
    preserved.mainEndMs = Math.max(atMs, Number(line.mainEndMs));
  }
  if (typeof line.bgText === 'string' && line.bgText) {
    preserved.bgText = line.bgText;
  }
  if (Number.isFinite(Number(line.bgStartMs)) && line.bgStartMs != null) {
    preserved.bgStartMs = Math.max(0, Number(line.bgStartMs));
  }
  if (Number.isFinite(Number(line.bgEndMs)) && line.bgEndMs != null) {
    preserved.bgEndMs = Math.max(0, Number(line.bgEndMs));
  }
  if (typeof line.isDuetSecondary === 'boolean') {
    preserved.isDuetSecondary = line.isDuetSecondary;
  }
  if (typeof line.hasWordSync === 'boolean') {
    preserved.hasWordSync = line.hasWordSync;
  }
  if (typeof line.hasExplicitEnd === 'boolean') {
    preserved.hasExplicitEnd = line.hasExplicitEnd;
  }
  if (Array.isArray(line.syllables)) {
    preserved.syllables = line.syllables;
  }
  if (Array.isArray(line.units)) {
    preserved.units = line.units;
  }
  return preserved;
}

export function buildLyricSweepTimeline(lines = [], trackDurationMs = 0) {
  const normalized = Array.isArray(lines)
    ? lines.map((line) => {
      const atMs = Math.max(0, Number(line.atMs) || 0);
      return {
        ...line,
        ...normalizeOptionalLineFields(line, atMs),
        atMs
      };
    })
    : [];
  if (!normalized.length) return [];
  const gaps = normalized.slice(0, -1).map((line, index) => Math.max(0, normalized[index + 1].atMs - line.atMs));
  // Long gaps are likely instrumental passages and must not teach the local
  // timing model that a normal lyric line takes ten or twenty seconds.
  const ordinaryGaps = gaps.filter((gap) => gap >= 850 && gap <= 6500);
  const globalTypical = median(ordinaryGaps) || 3200;

  return normalized.map((line, index) => {
    const nextAt = normalized[index + 1]?.atMs;
    const available = nextAt != null
      ? Math.max(800, nextAt - line.atMs)
      : trackDurationMs > line.atMs
        ? Math.max(800, trackDurationMs - line.atMs)
        : globalTypical;
    const nearby = gaps
      .slice(Math.max(0, index - 3), Math.min(gaps.length, index + 4))
      .filter((gap) => gap >= 850 && gap <= 6500);
    const typical = median(nearby) || globalTypical;
    const vocalEstimate = estimatedVocalDuration(line.text);
    // A 7-9 second line is common in rock/metal when the last word is held.
    // Treating every such gap as an instrumental break makes the sweep finish
    // while the singer is still sustaining the line. Reserve the shortened
    // sweep for clearly longer gaps; without word timestamps, late is less
    // distracting than falsely declaring a sung line complete.
    const interludeThreshold = Math.max(9000, typical * 2.15, vocalEstimate * 1.75);
    const interludeAfterLine = available > interludeThreshold;
    const sweepDurationMs = interludeAfterLine
      ? Math.min(available, Math.max(1450, Math.min(6500, Math.max(vocalEstimate, typical * 0.96))))
      : available;
    return {
      ...line,
      sweepDurationMs,
      interludeAfterLine,
      visualLeadMs: lyricVisualLeadMs(sweepDurationMs, interludeAfterLine)
    };
  });
}

export function lyricUnitMotion(progress, unit, mode = 'electronic') {
  const duration = Math.max(0.001, unit.end - unit.start);
  const raw = (progress - unit.start) / duration;
  const phase = Math.max(0, Math.min(1, raw));
  const active = raw >= 0 && raw <= 1;
  const wave = active ? Math.sin(phase * Math.PI) : 0;
  const softWave = wave * wave * (3 - 2 * wave);
  const rounded = ROUNDED_LYRIC_MODES.has(mode);
  const hard = HARD_LYRIC_MODES.has(mode);
  const lift = rounded ? 3.8 : hard ? 2.6 : 3.2;
  const grow = rounded ? 0.065 : hard ? 0.038 : 0.05;
  return {
    active,
    y: softWave ? -lift * softWave : 0,
    scaleX: 1 + grow * softWave * 0.54,
    scaleY: 1 + grow * softWave,
    brightness: 1 + softWave * (rounded ? 0.42 : 0.32),
    glow: softWave * (rounded ? 9 : 7)
  };
}

export function unitSweepProgressAt(unit, timeMs) {
  if (!unit) return 0;
  const startMs = Number(unit.startMs);
  const endMs = Number(unit.endMs);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 0;
  if (timeMs <= startMs) return 0;
  if (timeMs >= endMs) return 1;
  const subSpans = Array.isArray(unit.subSpans) ? unit.subSpans : null;
  if (subSpans && subSpans.length > 1) {
    for (const seg of subSpans) {
      const segStart = Number(seg?.startMs);
      const segEnd = Number(seg?.endMs);
      if (!Number.isFinite(segStart) || !Number.isFinite(segEnd)) continue;
      const fracStart = clamp01(seg.fracStart);
      const fracEnd = clamp01(seg.fracEnd);
      if (timeMs < segStart) {
        return fracStart;
      }
      if (timeMs <= segEnd) {
        const dur = Math.max(12, segEnd - segStart);
        const local = clamp01((timeMs - segStart) / dur);
        return clamp01(fracStart + (fracEnd - fracStart) * local);
      }
    }
    return 1;
  }
  const dur = Math.max(25, endMs - startMs);
  return clamp01((timeMs - startMs) / dur);
}

export function computeUnitVisualStates(units = [], wordTimeMs = 0, mode = 'electronic') {
  if (!Array.isArray(units) || !units.length) return [];
  const rounded = ROUNDED_LYRIC_MODES.has(mode);
  const hard = HARD_LYRIC_MODES.has(mode);
  const baseLift = rounded ? 3.8 : hard ? 2.6 : 3.2;
  const baseGrow = rounded ? 0.065 : hard ? 0.038 : 0.05;
  const baseBrightness = rounded ? 0.42 : 0.32;
  const baseGlow = rounded ? 9 : 7;

  return units.map((unit, index) => {
    if (!unit || unit.space) {
      return {
        index,
        sweepProgress: 0,
        opacity: 0,
        mask: 'none',
        active: false,
        y: 0,
        scaleX: 1,
        scaleY: 1,
        brightness: 1,
        glow: 0
      };
    }
    const startMs = Number(unit.startMs);
    const endMs = Number(unit.endMs);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
      return {
        index,
        sweepProgress: 0,
        opacity: 0,
        mask: 'none',
        active: false,
        y: 0,
        scaleX: 1,
        scaleY: 1,
        brightness: 1,
        glow: 0
      };
    }

    const p = unitSweepProgressAt(unit, wordTimeMs);
    let opacity = 0;
    let mask = 'none';
    if (p <= 0.002) {
      opacity = 0;
      mask = 'none';
    } else if (p >= 0.996) {
      opacity = 1;
      mask = 'none';
    } else {
      const charCount = Math.max(1, [...String(unit.text || '')].length);
      const featherPct = charCount <= 1
        ? 36
        : Math.max(16, Math.min(40, Math.round(48 / Math.sqrt(charCount))));
      const totalTravel = 100 + featherPct;
      const edgeCenter = -featherPct * 0.5 + p * totalTravel;
      const lo = edgeCenter - featherPct * 0.5;
      const hi = edgeCenter + featherPct * 0.5;
      opacity = 1;
      mask = `linear-gradient(90deg, #000 ${lo.toFixed(1)}%, transparent ${hi.toFixed(1)}%)`;
    }

    const dur = Math.max(60, endMs - startMs);
    const isEmphasized = Boolean(unit.isSustained || unit.isExplicitEmphasis || dur >= 450);
    const riseMs = Math.min(dur * 0.45, 160);
    const riseDenom = Math.max(20, riseMs);

    let envelope = 0;
    if (wordTimeMs >= startMs && wordTimeMs <= endMs) {
      const rise = smoothstep01((wordTimeMs - startMs) / riseDenom);
      envelope = isEmphasized
        ? rise
        : rise * (0.72 + 0.28 * Math.sin(p * Math.PI));
    } else if (wordTimeMs > endMs) {
      const afterMs = wordTimeMs - endMs;
      const releaseMs = isEmphasized ? 210 : 145;
      if (afterMs < releaseMs) {
        const endRise = smoothstep01((endMs - startMs) / riseDenom);
        const releaseStart = endRise * (isEmphasized ? 1 : 0.72);
        envelope = releaseStart * (1 - smoothstep01(afterMs / releaseMs));
      }
    }

    const active = envelope > 0.004;
    const lift = isEmphasized ? baseLift * 1.28 : baseLift;
    const grow = isEmphasized ? baseGrow * 1.28 : baseGrow;
    return {
      index,
      sweepProgress: p,
      opacity,
      mask,
      active,
      y: active ? -lift * envelope : 0,
      scaleX: active ? 1 + grow * envelope * 0.5 : 1,
      scaleY: active ? 1 + grow * envelope : 1,
      brightness: active ? 1 + envelope * baseBrightness * (isEmphasized ? 1.2 : 1) : 1,
      glow: active ? envelope * baseGlow * (isEmphasized ? 1.25 : 1) : 0
    };
  });
}

export function computeSyllableRevealProgress(units = [], timeMs = 0, lyricTextWidth = 1) {
  if (!Array.isArray(units) || !units.length) {
    return { progress: 0, activeUnitIndex: -1, activeUnitLocalProgress: 0 };
  }
  const width = Number(lyricTextWidth);
  const usePixels = Number.isFinite(width) && width > 0;
  let maxProgress = 0;
  let activeUnitIndex = -1;
  let activeUnitLocalProgress = 0;
  let timedCount = 0;
  let completedCount = 0;

  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index];
    if (!unit || unit.space) continue;
    const startMs = Number(unit.startMs);
    const endMs = Number(unit.endMs);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
    timedCount += 1;

    let unitStart;
    let unitEnd;
    if (usePixels && Number.isFinite(unit.pixelLeft) && Number.isFinite(unit.pixelRight)) {
      unitStart = clamp01(unit.pixelLeft / width);
      unitEnd = clamp01(unit.pixelRight / width);
    } else {
      unitStart = clamp01(unit.start);
      unitEnd = clamp01(unit.end ?? unitStart);
    }
    if (unitEnd < unitStart) unitEnd = unitStart;

    const local = unitSweepProgressAt(unit, timeMs);
    if (local >= 1) {
      completedCount += 1;
      if (unitEnd > maxProgress) maxProgress = unitEnd;
    } else if (local > 0) {
      const pos = unitStart + (unitEnd - unitStart) * local;
      if (pos >= maxProgress) {
        maxProgress = pos;
        activeUnitIndex = index;
        activeUnitLocalProgress = local;
      } else if (activeUnitIndex < 0) {
        activeUnitIndex = index;
        activeUnitLocalProgress = local;
      }
    }
  }

  if (timedCount > 0 && completedCount === timedCount) {
    return { progress: 1, activeUnitIndex: -1, activeUnitLocalProgress: 1 };
  }
  return {
    progress: clamp01(maxProgress),
    activeUnitIndex,
    activeUnitLocalProgress: clamp01(activeUnitLocalProgress)
  };
}

export function computeInterludeReveal(units = [], interludeProgress = 0) {
  const p = clamp01(interludeProgress);
  const dotProgress = [
    clamp01(p * 3),
    clamp01(p * 3 - 1),
    clamp01(p * 3 - 2)
  ];
  const dots = Array.isArray(units) ? units.filter((u) => u && !u.space) : [];
  if (p <= 0) {
    return { progress: 0, activeUnitIndex: dots.length ? 0 : -1, activeUnitLocalProgress: 0, dotProgress };
  }
  if (p >= 1) {
    return { progress: 1, activeUnitIndex: -1, activeUnitLocalProgress: 1, dotProgress };
  }
  const activeDot = Math.min(2, Math.floor(p * 3));
  const segP = dotProgress[activeDot];
  const dot = dots[activeDot];
  const reveal = dot && Number.isFinite(dot.start) && Number.isFinite(dot.end)
    ? clamp01(dot.start + (dot.end - dot.start) * segP)
    : p;
  return {
    progress: reveal,
    activeUnitIndex: activeDot < dots.length ? activeDot : -1,
    activeUnitLocalProgress: segP,
    dotProgress
  };
}

function lineBgTimeRange(line) {
  const bgStart = Number(line?.bgStartMs);
  const bgEnd = Number(line?.bgEndMs);
  if (Number.isFinite(bgStart) && Number.isFinite(bgEnd) && bgEnd > bgStart) {
    return [bgStart, bgEnd];
  }
  return null;
}

function lineMainEndMs(line, atMs, vocalEndMs) {
  const explicitMain = Number(line?.mainEndMs);
  if (line?.mainEndMs != null && Number.isFinite(explicitMain) && explicitMain > 0) {
    return Math.max(atMs, explicitMain);
  }
  if (line?.bgText || lineBgTimeRange(line)) {
    let mainLastEnd = -Infinity;
    const sources = Array.isArray(line?.syllables) && line.syllables.length
      ? line.syllables
      : Array.isArray(line?.units) ? line.units : [];
    for (const item of sources) {
      if (!item || item.space) continue;
      const itemEnd = Number(item.endMs);
      if (Number.isFinite(itemEnd) && itemEnd > mainLastEnd) {
        mainLastEnd = itemEnd;
      }
    }
    if (Number.isFinite(mainLastEnd) && vocalEndMs > mainLastEnd + 50) {
      return Math.max(atMs, mainLastEnd);
    }
  }
  return vocalEndMs;
}

function lineIsBgActiveAt(line, tLineMs, mainEndMs, vocalEndMs) {
  const bg = lineBgTimeRange(line);
  if (bg) {
    return tLineMs >= bg[0] && tLineMs < bg[1];
  }
  if (line?.bgText) {
    return vocalEndMs > mainEndMs + 50 && tLineMs >= mainEndMs && tLineMs < vocalEndMs;
  }
  return false;
}

function lineVocalActivityAt(line, timeMs) {
  if (!line?.hasWordSync || !Array.isArray(line.units) || !line.units.length) {
    return { singingNow: false, lastStartedMs: -Infinity };
  }
  let singingNow = false;
  let lastStartedMs = -Infinity;
  for (const unit of line.units) {
    if (!unit || unit.space) continue;
    const startMs = Number(unit.startMs);
    const endMs = Number(unit.endMs);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
    if (timeMs >= startMs && timeMs < endMs) {
      singingNow = true;
    }
    if (startMs <= timeMs && startMs > lastStartedMs) {
      lastStartedMs = startMs;
    }
  }
  return { singingNow, lastStartedMs };
}

export function createLyricsDisplayState(lines = [], trackDurationMs = 0) {
  const timeline = buildLyricSweepTimeline(lines, trackDurationMs);
  const preparedLines = timeline.map((line) => {
    const atMs = Math.max(0, Number(line.atMs) || 0);
    const bgRange = lineBgTimeRange(line);
    const rawEndMs = line.endMs != null && Number.isFinite(Number(line.endMs)) && Number(line.endMs) > atMs
      ? Number(line.endMs)
      : atMs + Math.max(250, Number(line.sweepDurationMs) || 4000);
    const vocalStartMs = bgRange ? Math.min(atMs, bgRange[0]) : atMs;
    const vocalEndMs = bgRange ? Math.max(rawEndMs, bgRange[1]) : rawEndMs;
    const mainEndMs = lineMainEndMs(line, atMs, vocalEndMs);
    const hasWordSync = Boolean(
      line.hasWordSync
      && Array.isArray(line.units)
      && line.units.some((unit) => unit && !unit.space && Number.isFinite(Number(unit.startMs)) && Number.isFinite(Number(unit.endMs)))
    );
    const hasExplicitEnd = Boolean(line.hasExplicitEnd);
    const hasSyntheticLrcEnd = !hasWordSync
      && !hasExplicitEnd
      && (line.hasExplicitEnd === false || line.hasWordSync === false);
    return {
      ...line,
      atMs,
      vocalStartMs,
      vocalEndMs,
      mainEndMs,
      hasWordSync,
      hasExplicitEnd,
      hasSyntheticLrcEnd
    };
  });

  return {
    lines: preparedLines,
    trackDurationMs: Math.max(0, Number(trackDurationMs) || 0),
    lineStates: preparedLines.map(() => ({ maxWordTimeMs: -1 })),
    lastPlayheadMs: -1,
    lastLinePlayheadMs: -1,
    interludeLatched: null,
    primaryActiveIdx: -1,
    secondaryActiveIdx: -1,
    lastAnchorIdx: 0,
    lastLineKey: '',
    initialized: false,
    interlude: {
      visible: false,
      afterLineIdx: -1,
      progress: 0,
      scaleAlpha: 0,
      text: LYRIC_INTERLUDE_TEXT
    }
  };
}

export function resetWordClamps(state) {
  if (!state) return;
  for (const lineState of state.lineStates) {
    lineState.maxWordTimeMs = -1;
  }
  state.lastPlayheadMs = -1;
  state.lastLinePlayheadMs = -1;
}

export function resetOnPauseResume(state) {
  resetWordClamps(state);
}

export function stepLyricsDisplay(state, rawPlayheadMs = 0) {
  if (!state || !Array.isArray(state.lines) || !state.lines.length) {
    return {
      mode: 'empty',
      lineIndex: -1,
      lineKey: 'empty',
      line: null,
      text: '',
      translation: '',
      wordTimeMs: 0,
      lineProgress: 0,
      hasWordSync: false,
      interludeProgress: 0,
      interlude: {
        visible: false,
        afterLineIdx: -1,
        progress: 0,
        scaleAlpha: 0,
        text: LYRIC_INTERLUDE_TEXT
      },
      activeLines: [],
      triggerLineChange: false
    };
  }

  const playheadMs = Math.max(0, Number(rawPlayheadMs) || 0);
  const lines = state.lines;

  if (state.lastPlayheadMs >= 0 && playheadMs + WORD_CLAMP_BACKWARD_MS < state.lastPlayheadMs) {
    for (const lineState of state.lineStates) {
      lineState.maxWordTimeMs = -1;
    }
    state.lastPlayheadMs = playheadMs;
  } else if (state.lastPlayheadMs < 0 || playheadMs > state.lastPlayheadMs) {
    state.lastPlayheadMs = playheadMs;
  }

  let linePlayheadMs;
  if (
    state.lastLinePlayheadMs >= 0
    && playheadMs < state.lastLinePlayheadMs
    && (state.lastLinePlayheadMs - playheadMs) < LINE_HYSTERESIS_MS
  ) {
    linePlayheadMs = state.lastLinePlayheadMs;
  } else {
    state.lastLinePlayheadMs = playheadMs;
    linePlayheadMs = playheadMs;
  }

  const tLineMs = linePlayheadMs + LYRIC_ANIMATION_HEADSTART_MS;

  let interludeVis = false;
  let interludeAfter = -1;
  let interludeProg = 0;
  let interludeEnv = 0;

  const firstStartMs = lines[0].vocalStartMs;
  const introLatched = state.interludeLatched !== null && state.interludeLatched.afterLineIdx === -1;
  const introExitMs = introLatched
    ? firstStartMs - INTERLUDE_EXIT_LATCHED_MS
    : firstStartMs - INTERLUDE_EXIT_FRESH_MS;

  if (firstStartMs >= LYRIC_INTERLUDE_MIN_MS && linePlayheadMs < introExitMs) {
    interludeVis = true;
    interludeAfter = -1;
    const span = Math.max(100, introExitMs);
    interludeProg = clamp01(linePlayheadMs / span);
    const rem = Math.max(0, introExitMs - linePlayheadMs);
    interludeEnv = rem < INTERLUDE_FADE_OUT_MS ? clamp01(rem / INTERLUDE_FADE_OUT_MS) : 1;
  } else {
    let maxPrevEndMs = 0;
    for (let k = 0; k < lines.length - 1; k += 1) {
      maxPrevEndMs = Math.max(maxPrevEndMs, lines[k].vocalEndMs);
      const prevEndMs = maxPrevEndMs;
      const nextStartMs = lines[k + 1].vocalStartMs;
      const gapMs = nextStartMs - prevEndMs;
      if (gapMs < LYRIC_INTERLUDE_MIN_MS) continue;
      const wasThis = state.interludeLatched !== null && state.interludeLatched.afterLineIdx === k;
      const enterMs = wasThis
        ? prevEndMs + INTERLUDE_ENTER_LATCHED_MS
        : prevEndMs + INTERLUDE_ENTER_FRESH_MS;
      const exitMs = wasThis
        ? nextStartMs - INTERLUDE_EXIT_LATCHED_MS
        : nextStartMs - INTERLUDE_EXIT_FRESH_MS;
      if (linePlayheadMs >= enterMs && linePlayheadMs < exitMs) {
        interludeVis = true;
        interludeAfter = k;
        const effSpan = Math.max(100, exitMs - prevEndMs);
        interludeProg = clamp01((linePlayheadMs - prevEndMs) / effSpan);
        const into = linePlayheadMs - prevEndMs;
        const rem = Math.max(0, exitMs - linePlayheadMs);
        interludeEnv = clamp01(Math.min(into / INTERLUDE_FADE_IN_MS, rem / INTERLUDE_FADE_OUT_MS));
        break;
      }
    }
  }

  state.interludeLatched = interludeVis ? { afterLineIdx: interludeAfter } : null;
  state.interlude = {
    visible: interludeVis,
    afterLineIdx: interludeAfter,
    progress: interludeProg,
    scaleAlpha: interludeEnv,
    text: LYRIC_INTERLUDE_TEXT
  };

  let active1 = -1;
  let active2 = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineStartMs = line.vocalStartMs;
    if (tLineMs < lineStartMs) {
      if (line.atMs > tLineMs + 10000) break;
      continue;
    }
    const nextLine = lines[i + 1];
    const lineEndMs = (
      line.hasSyntheticLrcEnd
      && !line.interludeAfterLine
      && (!nextLine || (nextLine.vocalStartMs - line.vocalEndMs) < LYRIC_INTERLUDE_MIN_MS)
    )
      ? Math.max(line.vocalEndMs, line.atMs + Math.max(250, Number(line.sweepDurationMs) || 4000))
      : line.vocalEndMs;
    let effectiveEndMs;
    if (nextLine) {
      const ns = nextLine.vocalStartMs;
      if (lineEndMs <= ns + 50) {
        effectiveEndMs = Math.min(lineEndMs + LINE_AFTERGLOW_MS, ns);
      } else {
        const thirdLine = lines[i + 2];
        const thirdEntered = Boolean(thirdLine && tLineMs >= thirdLine.vocalStartMs);
        if (thirdEntered) {
          const bgRange = lineBgTimeRange(line);
          let bgHoldEndMs = -Infinity;
          if (bgRange) {
            bgHoldEndMs = bgRange[1];
          } else if (line.bgText && lineEndMs > line.mainEndMs + 50) {
            bgHoldEndMs = lineEndMs;
          }
          effectiveEndMs = Math.max(
            lineEndMs - LYRIC_MAX_END_TIME_OFFSET_MS,
            ns,
            bgHoldEndMs
          );
        } else {
          effectiveEndMs = lineEndMs;
        }
      }
    } else {
      effectiveEndMs = lineEndMs + LAST_LINE_AFTERGLOW_MS;
    }

    if (tLineMs < effectiveEndMs) {
      if (active1 < 0) {
        active1 = i;
      } else if (active2 < 0) {
        active2 = i;
      } else {
        active1 = active2;
        active2 = i;
      }
    }
  }

  if (active1 < 0 && !interludeVis) {
    if (tLineMs < firstStartMs) {
      active1 = 0;
    } else {
      let maxPrevEndMs = 0;
      for (let k = 0; k < lines.length - 1; k += 1) {
        maxPrevEndMs = Math.max(maxPrevEndMs, lines[k].vocalEndMs);
        const prevEndMs = maxPrevEndMs;
        const nextStartMs = lines[k + 1].vocalStartMs;
        if (tLineMs >= prevEndMs && tLineMs < nextStartMs) {
          const gapMs = nextStartMs - prevEndMs;
          if (gapMs < LYRIC_INTERLUDE_MIN_MS || linePlayheadMs >= nextStartMs - INTERLUDE_EXIT_LATCHED_MS) {
            active1 = k + 1;
          }
          break;
        }
      }
    }
  }

  const rawWordTimeMs = playheadMs + LYRIC_SWEEP_HEADSTART_MS;

  let anchorIdx;
  if (interludeVis) {
    anchorIdx = interludeAfter < 0 ? 0 : Math.min(interludeAfter + 1, lines.length - 1);
  } else if (active1 >= 0 && active2 >= 0) {
    if (tLineMs >= lines[active1].mainEndMs - LYRIC_MAX_END_TIME_OFFSET_MS) {
      anchorIdx = active2;
    } else {
      const act1 = lineVocalActivityAt(lines[active1], rawWordTimeMs);
      const act2 = lineVocalActivityAt(lines[active2], rawWordTimeMs);
      if (act1.singingNow !== act2.singingNow) {
        anchorIdx = act2.singingNow ? active2 : active1;
      } else if (!act1.singingNow && !act2.singingNow
        && Number.isFinite(act1.lastStartedMs) && Number.isFinite(act2.lastStartedMs)) {
        anchorIdx = act2.lastStartedMs > act1.lastStartedMs ? active2 : active1;
      } else {
        anchorIdx = active1;
      }
    }
  } else if (active1 >= 0) {
    anchorIdx = active1;
  } else {
    let lastPast = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (tLineMs >= lines[i].atMs) {
        lastPast = i;
      } else {
        break;
      }
    }
    anchorIdx = lastPast >= 0 ? lastPast : 0;
  }

  let anchorWordTimeMs = rawWordTimeMs;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineState = state.lineStates[i];
    const bgActive = !interludeVis && lineIsBgActiveAt(line, tLineMs, line.mainEndMs, line.vocalEndMs);
    const isSel = !interludeVis && (active1 === i || active2 === i || bgActive);
    if (isSel) {
      const clamped = (
        lineState.maxWordTimeMs >= 0
        && rawWordTimeMs < lineState.maxWordTimeMs
        && (lineState.maxWordTimeMs - rawWordTimeMs) < WORD_CLAMP_BACKWARD_MS
      )
        ? lineState.maxWordTimeMs
        : rawWordTimeMs;
      lineState.maxWordTimeMs = clamped;
      if (i === anchorIdx) anchorWordTimeMs = clamped;
    } else {
      if (playheadMs + WORD_CLAMP_BACKWARD_MS < line.vocalStartMs) {
        lineState.maxWordTimeMs = -1;
      }
    }
  }

  const lineKey = interludeVis
    ? (interludeAfter < 0 ? 'interlude:intro' : `interlude:${interludeAfter}`)
    : `line:${anchorIdx}`;
  const triggerLineChange = state.initialized && state.lastLineKey !== lineKey;

  state.primaryActiveIdx = active1;
  state.secondaryActiveIdx = active2;
  state.lastAnchorIdx = anchorIdx;
  state.lastLineKey = lineKey;
  state.initialized = true;

  const activeLines = [active1, active2].filter((idx) => idx >= 0);

  if (interludeVis) {
    return {
      mode: 'interlude',
      lineIndex: interludeAfter,
      lineKey,
      line: null,
      text: LYRIC_INTERLUDE_TEXT,
      translation: '',
      wordTimeMs: rawWordTimeMs,
      lineProgress: interludeProg,
      hasWordSync: false,
      interludeProgress: interludeProg,
      interlude: { ...state.interlude },
      activeLines,
      triggerLineChange
    };
  }

  const currentLine = lines[anchorIdx];
  const lineSpanMs = currentLine.hasWordSync || currentLine.hasExplicitEnd
    ? Math.max(250, currentLine.mainEndMs - currentLine.atMs)
    : Math.max(250, Number(currentLine.sweepDurationMs) || (currentLine.mainEndMs - currentLine.atMs));
  const lineProgress = anchorWordTimeMs <= currentLine.atMs
    ? 0
    : clamp01((anchorWordTimeMs - currentLine.atMs) / lineSpanMs);

  return {
    mode: 'line',
    lineIndex: anchorIdx,
    lineKey,
    line: currentLine,
    text: currentLine.text || '',
    translation: currentLine.translation || '',
    wordTimeMs: anchorWordTimeMs,
    lineProgress,
    hasWordSync: currentLine.hasWordSync,
    interludeProgress: 0,
    interlude: { ...state.interlude },
    activeLines,
    triggerLineChange
  };
}
