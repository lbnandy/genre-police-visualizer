'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('buildLyricSweepTimeline preserves AM-Light metadata fields alongside sweep timings', async () => {
  const { buildLyricSweepTimeline } = await import('../renderer/lyric-motion.mjs');
  const lines = [
    {
      atMs: 1000,
      endMs: 4200,
      mainEndMs: 3500,
      text: 'Hello world',
      translation: '你好世界',
      bgText: '(ooh)',
      bgStartMs: 3300,
      bgEndMs: 4200,
      isDuetSecondary: false,
      hasWordSync: true,
      syllables: [{ text: 'Hello ', startMs: 1000, endMs: 2000 }],
      units: [{ text: 'Hello', space: false, startMs: 1000, endMs: 2000 }]
    },
    {
      atMs: 5000,
      endMs: 8000,
      text: 'Second line',
      isDuetSecondary: true,
      hasWordSync: false
    }
  ];

  const timeline = buildLyricSweepTimeline(lines, 15000);
  assert.equal(timeline.length, 2);
  assert.equal(timeline[0].endMs, 4200);
  assert.equal(timeline[0].mainEndMs, 3500);
  assert.equal(timeline[0].bgText, '(ooh)');
  assert.equal(timeline[0].bgStartMs, 3300);
  assert.equal(timeline[0].bgEndMs, 4200);
  assert.equal(timeline[0].isDuetSecondary, false);
  assert.equal(timeline[0].hasWordSync, true);
  assert.equal(timeline[0].units.length, 1);
  assert.equal(timeline[1].isDuetSecondary, true);
  assert.equal(timeline[1].endMs, 8000);
});

test('unitSweepProgressAt interpolates simple units and piecewise multi-syllable subSpans', async () => {
  const { unitSweepProgressAt } = await import('../renderer/lyric-motion.mjs');

  const simple = { startMs: 1000, endMs: 2000 };
  assert.equal(unitSweepProgressAt(simple, 900), 0);
  assert.equal(unitSweepProgressAt(simple, 1000), 0);
  assert.equal(unitSweepProgressAt(simple, 1500), 0.5);
  assert.equal(unitSweepProgressAt(simple, 2000), 1);
  assert.equal(unitSweepProgressAt(simple, 2500), 1);

  // Merged multi-syllable English word: "beau" (0..0.45 in 1000..1200ms), pause (1200..1400ms), "tiful" (0.45..1.0 in 1400..2000ms)
  const piecewise = {
    startMs: 1000,
    endMs: 2000,
    subSpans: [
      { fracStart: 0, fracEnd: 0.45, startMs: 1000, endMs: 1200 },
      { fracStart: 0.45, fracEnd: 1.0, startMs: 1400, endMs: 2000 }
    ]
  };
  assert.ok(Math.abs(unitSweepProgressAt(piecewise, 1100) - 0.225) < 1e-6);
  // In the breath pause between syllable 1 and syllable 2, progress holds cleanly at 0.45.
  assert.ok(Math.abs(unitSweepProgressAt(piecewise, 1300) - 0.45) < 1e-6);
  // Midpoint of second syllable: 0.45 + 0.55 * 0.5 = 0.725.
  assert.ok(Math.abs(unitSweepProgressAt(piecewise, 1700) - 0.725) < 1e-6);
});

test('computeSyllableRevealProgress aligns real syllable timing onto measured pixel bounds', async () => {
  const { computeSyllableRevealProgress } = await import('../renderer/lyric-motion.mjs');
  const units = [
    { text: 'Hello', pixelLeft: 0, pixelRight: 100, start: 0, end: 0.25, startMs: 1000, endMs: 1400 },
    { text: 'world', pixelLeft: 120, pixelRight: 280, start: 0.3, end: 0.7, startMs: 1600, endMs: 2400 },
    { text: 'now', pixelLeft: 300, pixelRight: 400, start: 0.75, end: 1.0, startMs: 2400, endMs: 2800 }
  ];

  // Before line start
  const before = computeSyllableRevealProgress(units, 900, 400);
  assert.deepEqual(before, { progress: 0, activeUnitIndex: -1, activeUnitLocalProgress: 0 });

  // Halfway through "Hello" (pixel 50 / 400 = 0.125)
  const midFirst = computeSyllableRevealProgress(units, 1200, 400);
  assert.ok(Math.abs(midFirst.progress - 0.125) < 1e-6);
  assert.equal(midFirst.activeUnitIndex, 0);
  assert.ok(Math.abs(midFirst.activeUnitLocalProgress - 0.5) < 1e-6);

  // Gap between "Hello" and "world": holds at pixel 100 / 400 = 0.25 with no active bouncing unit
  const gap = computeSyllableRevealProgress(units, 1500, 400);
  assert.ok(Math.abs(gap.progress - 0.25) < 1e-6);
  assert.equal(gap.activeUnitIndex, -1);

  // Quarter way through "world": (120 + 160 * 0.25) / 400 = 160 / 400 = 0.4
  const inSecond = computeSyllableRevealProgress(units, 1800, 400);
  assert.ok(Math.abs(inSecond.progress - 0.4) < 1e-6);
  assert.equal(inSecond.activeUnitIndex, 1);
  assert.ok(Math.abs(inSecond.activeUnitLocalProgress - 0.25) < 1e-6);

  // After final word completes
  const done = computeSyllableRevealProgress(units, 2900, 400);
  assert.deepEqual(done, { progress: 1, activeUnitIndex: -1, activeUnitLocalProgress: 1 });
});

test('buildInterludeUnits and computeInterludeReveal sweep the three dots sequentially', async () => {
  const { buildInterludeUnits, computeInterludeReveal } = await import('../renderer/lyric-motion.mjs');
  const units = buildInterludeUnits();
  const dots = units.filter((u) => !u.space);
  assert.equal(dots.length, 3);
  assert.deepEqual(dots.map((d) => d.text), ['•', '•', '•']);

  const atFirstDotMid = computeInterludeReveal(dots, 1 / 6);
  assert.equal(atFirstDotMid.activeUnitIndex, 0);
  assert.ok(Math.abs(atFirstDotMid.activeUnitLocalProgress - 0.5) < 1e-6);
  assert.ok(Math.abs(atFirstDotMid.dotProgress[0] - 0.5) < 1e-6);
  assert.equal(atFirstDotMid.dotProgress[1], 0);
  assert.equal(atFirstDotMid.dotProgress[2], 0);

  const atSecondDotMid = computeInterludeReveal(dots, 0.5);
  assert.equal(atSecondDotMid.activeUnitIndex, 1);
  assert.equal(atSecondDotMid.dotProgress[0], 1);
  assert.ok(Math.abs(atSecondDotMid.dotProgress[1] - 0.5) < 1e-6);
  assert.equal(atSecondDotMid.dotProgress[2], 0);

  const atEnd = computeInterludeReveal(dots, 1);
  assert.equal(atEnd.progress, 1);
  assert.equal(atEnd.activeUnitIndex, -1);
});

test('stepLyricsDisplay applies 100ms headstart, 250ms line hysteresis, and 800ms monotonic word clamp', async () => {
  const {
    createLyricsDisplayState,
    stepLyricsDisplay,
    resetOnPauseResume
  } = await import('../renderer/lyric-motion.mjs');

  const state = createLyricsDisplayState([
    { atMs: 2000, endMs: 5000, text: 'Line zero' },
    { atMs: 5000, endMs: 8000, text: 'Line one' }
  ], 15000);

  // Initial step inside line 0 (triggerLineChange is false on first frame)
  const first = stepLyricsDisplay(state, 2500);
  assert.equal(first.mode, 'line');
  assert.equal(first.lineIndex, 0);
  assert.equal(first.lineKey, 'line:0');
  assert.equal(first.wordTimeMs, 2600);
  assert.equal(first.triggerLineChange, false);

  // 100ms headstart activates line 1 right at playhead = 4900ms (tLine = 5000ms)
  const handoff = stepLyricsDisplay(state, 4900);
  assert.equal(handoff.lineIndex, 1);
  assert.equal(handoff.lineKey, 'line:1');
  assert.equal(handoff.triggerLineChange, true);

  // Small < 250ms backward jitter right across the boundary must NOT flip back to line 0
  const jitterBack = stepLyricsDisplay(state, 4700);
  assert.equal(jitterBack.lineIndex, 1);
  assert.equal(jitterBack.triggerLineChange, false);

  // Advance inside line 1 to 6200ms (wordTimeMs = 6300ms), then drop back 500ms (< 800ms) -> wordTimeMs clamped!
  const midLine1 = stepLyricsDisplay(state, 6200);
  assert.equal(midLine1.wordTimeMs, 6300);

  const smallBack = stepLyricsDisplay(state, 5700);
  assert.equal(smallBack.lineIndex, 1);
  assert.equal(smallBack.wordTimeMs, 6300);

  // Large backward jump (> 800ms) resets monotonic word clamps immediately
  const largeBack = stepLyricsDisplay(state, 5100);
  assert.equal(largeBack.lineIndex, 1);
  assert.equal(largeBack.wordTimeMs, 5200);

  // Pause/resume reset clears both word clamp and line hysteresis immediately
  stepLyricsDisplay(state, 6000);
  resetOnPauseResume(state);
  const afterReset = stepLyricsDisplay(state, 5700);
  assert.equal(afterReset.wordTimeMs, 5800);
});

test('stepLyricsDisplay detects >= 7s intro and mid-track interludes with AM-Light hysteresis', async () => {
  const { createLyricsDisplayState, stepLyricsDisplay } = await import('../renderer/lyric-motion.mjs');
  const state = createLyricsDisplayState([
    { atMs: 10000, endMs: 14000, text: 'First verse' },
    { atMs: 24000, endMs: 28000, text: 'After break' }
  ], 35000);

  // Intro >= 7000ms shows '• • •' interlude
  const intro = stepLyricsDisplay(state, 4000);
  assert.equal(intro.mode, 'interlude');
  assert.equal(intro.lineIndex, -1);
  assert.equal(intro.lineKey, 'interlude:intro');
  assert.equal(intro.text, '• • •');
  assert.equal(intro.interlude.visible, true);
  assert.ok(intro.interludeProgress > 0 && intro.interludeProgress < 1);

  // Latched intro stays visible at firstStart - 500ms (9500 < 9550) and exits at firstStart - 450ms (9550)
  const stillIntro = stepLyricsDisplay(state, 9500);
  assert.equal(stillIntro.mode, 'interlude');

  const preWarmLine0 = stepLyricsDisplay(state, 9560);
  assert.equal(preWarmLine0.mode, 'line');
  assert.equal(preWarmLine0.lineIndex, 0);
  assert.equal(preWarmLine0.lineProgress, 0);
  assert.equal(preWarmLine0.triggerLineChange, true);

  // Fresh entry to mid-track interlude requires prevEnd + 220ms (14220ms), NOT 14150ms
  const beforeFreshEnter = stepLyricsDisplay(state, 14150);
  assert.equal(beforeFreshEnter.mode, 'line');
  assert.equal(beforeFreshEnter.lineIndex, 0);

  const midInterlude = stepLyricsDisplay(state, 14250);
  assert.equal(midInterlude.mode, 'interlude');
  assert.equal(midInterlude.lineIndex, 0);
  assert.equal(midInterlude.lineKey, 'interlude:0');
  assert.equal(midInterlude.interlude.visible, true);

  // While latched, a small drop down to prevEnd + 110ms (14110ms) stays in interlude (enter latched = +100ms)
  // Note: 14250 -> 14110 is < 250ms so line hysteresis also keeps it stable; test explicit seek to 14150 via fresh state
  const latchedExitHold = stepLyricsDisplay(state, 23500); // 24000 - 500 < 24000 - 450
  assert.equal(latchedExitHold.mode, 'interlude');

  const exitedMidInterlude = stepLyricsDisplay(state, 23560); // >= 24000 - 450
  assert.equal(exitedMidInterlude.mode, 'line');
  assert.equal(exitedMidInterlude.lineIndex, 1);
  assert.equal(exitedMidInterlude.lineProgress, 0);
  assert.equal(exitedMidInterlude.triggerLineChange, true);
});

test('stepLyricsDisplay smoothly hands off < 7s gaps without blanking', async () => {
  const { createLyricsDisplayState, stepLyricsDisplay } = await import('../renderer/lyric-motion.mjs');
  const state = createLyricsDisplayState([
    { atMs: 1000, endMs: 3000, text: 'Line A' },
    { atMs: 7000, endMs: 10000, text: 'Line B' }
  ], 15000);

  // At playhead 3100 (tLine = 3200 < 3000 + 320): Line A stays active during 320ms afterglow
  const afterglow = stepLyricsDisplay(state, 3100);
  assert.equal(afterglow.mode, 'line');
  assert.equal(afterglow.lineIndex, 0);

  // At playhead 3300 (tLine = 3400 >= 3320): gap is 4000ms (< 7000ms), so Line B pre-activates at progress 0
  const preActiveB = stepLyricsDisplay(state, 3300);
  assert.equal(preActiveB.mode, 'line');
  assert.equal(preActiveB.lineIndex, 1);
  assert.equal(preActiveB.lineProgress, 0);
  assert.equal(preActiveB.triggerLineChange, true);
});

test('stepLyricsDisplay handles overlapping duets, trailing x-bg vocal hold, and 500ms early handoff', async () => {
  const { createLyricsDisplayState, stepLyricsDisplay } = await import('../renderer/lyric-motion.mjs');
  const state = createLyricsDisplayState([
    {
      atMs: 1000,
      endMs: 6000,
      mainEndMs: 4000,
      text: 'Main lead vocal',
      bgText: '(echo tail)',
      bgStartMs: 3800,
      bgEndMs: 6000
    },
    {
      atMs: 3000,
      endMs: 5500,
      text: 'Overlapping duet line',
      isDuetSecondary: true
    },
    {
      atMs: 4800,
      endMs: 7500,
      text: 'Third overlapping line'
    }
  ], 12000);

  // At playhead 3200 (tLine=3300): both line 0 and line 1 are active; line 0's mainEndMs - 500 = 3500 -> anchor stays on 0
  const bothEarly = stepLyricsDisplay(state, 3200);
  assert.deepEqual(bothEarly.activeLines, [0, 1]);
  assert.equal(bothEarly.lineIndex, 0);

  // At playhead 3450 (tLine=3550 >= mainEndMs - 500 = 3500): anchor hands off smoothly to line 1 while both remain active
  const handedOff = stepLyricsDisplay(state, 3450);
  assert.deepEqual(handedOff.activeLines, [0, 1]);
  assert.equal(handedOff.lineIndex, 1);
  assert.equal(handedOff.triggerLineChange, true);

  // When 3rd line enters at playhead 4800 (tLine=4900), line 0's trailing x-bg (up to 6000) is still singing,
  // and line 1 (non-bg) is eligible for 500ms early release (5500 - 500 = 5000) once 3rd line starts.
  const thirdOverlap = stepLyricsDisplay(state, 5050); // tLine = 5150 > 5000 (line 1 early released)
  assert.equal(thirdOverlap.mode, 'line');
  assert.equal(thirdOverlap.lineIndex, 2);
});

test('stepLyricsDisplay never triggers an interlude during trailing x-bg vocals', async () => {
  const { createLyricsDisplayState, stepLyricsDisplay } = await import('../renderer/lyric-motion.mjs');
  const state = createLyricsDisplayState([
    {
      atMs: 1000,
      endMs: 9000,
      mainEndMs: 4000,
      text: 'Main line',
      bgText: '(long backing vocal)',
      bgStartMs: 4000,
      bgEndMs: 9000
    },
    {
      atMs: 14000,
      endMs: 18000,
      text: 'Next line'
    }
  ], 22000);

  // Main vocal ended at 4000 and next line starts at 14000 (10s after main),
  // but trailing x-bg sings until 9000 -> true gap is only 5000ms (< 7000ms), so NO interlude!
  const duringBg = stepLyricsDisplay(state, 6500);
  assert.equal(duringBg.mode, 'line');
  assert.equal(duringBg.lineIndex, 0);
  assert.equal(duringBg.interlude.visible, false);

  const afterBg = stepLyricsDisplay(state, 10000);
  assert.equal(afterBg.mode, 'line');
  assert.equal(afterBg.interlude.visible, false);
  assert.equal(afterBg.lineIndex, 1);
  assert.equal(afterBg.lineProgress, 0);
});
