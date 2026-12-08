'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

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

test('computeUnitVisualStates drives centered-feather per-unit masks, subSpans, sustained lift, and overlapping release tails', async () => {
  const { computeUnitVisualStates } = await import('../renderer/lyric-motion.mjs');
  const units = [
    { text: '天', startMs: 12494, endMs: 12680 },
    { text: '国', startMs: 12680, endMs: 12860 },
    {
      text: 'beautiful',
      startMs: 13000,
      endMs: 14000,
      subSpans: [
        { fracStart: 0, fracEnd: 0.45, startMs: 13000, endMs: 13200 },
        { fracStart: 0.45, fracEnd: 1.0, startMs: 13400, endMs: 14000 }
      ]
    },
    { text: '夢', startMs: 14200, endMs: 15000, isSustained: true }
  ];

  // Before first unit starts: dark base, zero bleed, inactive
  const before = computeUnitVisualStates(units, 12490, 'j-pop');
  assert.equal(before[0].opacity, 0);
  assert.equal(before[0].mask, 'none');
  assert.equal(before[0].active, false);
  assert.equal(before[0].y, 0);

  // Midpoint of "天" [12494..12680] at 12587ms: centered 50% feather (32.0% -> 68.0%), next unit still dark
  const midFirst = computeUnitVisualStates(units, 12587, 'j-pop');
  assert.equal(midFirst[0].opacity, 1);
  assert.equal(midFirst[0].active, true);
  assert.ok(midFirst[0].y < -3.5);
  const gradMatch = midFirst[0].mask.match(/#000 (-?\d+\.\d+)%, transparent (-?\d+\.\d+)%/);
  assert.ok(gradMatch, `expected centered linear-gradient mask, got: ${midFirst[0].mask}`);
  const lo = Number(gradMatch[1]);
  const hi = Number(gradMatch[2]);
  assert.ok(Math.abs((lo + hi) * 0.5 - 50) < 0.2, `expected midpoint 50%, got ${(lo + hi) * 0.5}%`);
  assert.equal(midFirst[1].opacity, 0);
  assert.equal(midFirst[1].mask, 'none');

  // At exact endMs of "天" (12680ms): 100% solid bright immediately (mask: 'none')
  const endFirst = computeUnitVisualStates(units, 12680, 'j-pop');
  assert.equal(endFirst[0].opacity, 1);
  assert.equal(endFirst[0].mask, 'none');
  assert.equal(endFirst[0].active, true);

  // 70ms into "国" (12750ms): "天" smoothly releases without jumping up while "国" simultaneously rises and sweeps
  const overlap = computeUnitVisualStates(units, 12750, 'j-pop');
  assert.equal(overlap[0].opacity, 1);
  assert.equal(overlap[0].mask, 'none');
  assert.equal(overlap[0].active, true);
  assert.ok(overlap[0].y < 0 && overlap[0].y > endFirst[0].y, 'release tail decays smoothly from endMs level');
  assert.equal(overlap[1].opacity, 1);
  assert.notEqual(overlap[1].mask, 'none');
  assert.equal(overlap[1].active, true);
  assert.ok(overlap[1].y < 0);

  // After "天" 145ms release window expires (12830ms): settles back to rest while staying solid bright
  const settledFirst = computeUnitVisualStates(units, 12830, 'j-pop');
  assert.equal(settledFirst[0].opacity, 1);
  assert.equal(settledFirst[0].mask, 'none');
  assert.equal(settledFirst[0].active, false);
  assert.equal(settledFirst[0].y, 0);
  assert.equal(settledFirst[0].scaleX, 1);
  assert.equal(settledFirst[0].scaleY, 1);
  assert.equal(settledFirst[0].brightness, 1);

  // Piecewise subSpans unit "beautiful": holds sweep at 0.45 during breath pause [13200..13400]
  const pauseA = computeUnitVisualStates(units, 13250, 'j-pop');
  const pauseB = computeUnitVisualStates(units, 13350, 'j-pop');
  assert.ok(Math.abs(pauseA[2].sweepProgress - 0.45) < 1e-6);
  assert.equal(pauseA[2].mask, pauseB[2].mask);

  // Sustained unit "夢" [14200..15000] holds elevated emphasis boost (> normal peak) and releases over 210ms
  const sustainedHoldEarly = computeUnitVisualStates(units, 14450, 'j-pop')[3];
  const sustainedHoldLate = computeUnitVisualStates(units, 14950, 'j-pop')[3];
  assert.ok(sustainedHoldEarly.y < midFirst[0].y, 'sustained emphasis lifts higher than short syllable');
  assert.ok(Math.abs(sustainedHoldEarly.y - sustainedHoldLate.y) < 1e-6, 'sustained emphasis holds flat across full note');
  assert.ok(sustainedHoldLate.brightness > midFirst[0].brightness);

  const sustainedMidRelease = computeUnitVisualStates(units, 15105, 'j-pop')[3];
  assert.equal(sustainedMidRelease.active, true);
  assert.ok(sustainedMidRelease.y < -2);
  const sustainedAfterRelease = computeUnitVisualStates(units, 15220, 'j-pop')[3];
  assert.equal(sustainedAfterRelease.active, false);
  assert.equal(sustainedAfterRelease.y, 0);
});

test('stepLyricsDisplay switches call-and-response duets cleanly on each vocal entry without flickering in gaps', async () => {
  const { createLyricsDisplayState, stepLyricsDisplay } = await import('../renderer/lyric-motion.mjs');

  // Mirrors 天天天国地獄国 L12 ("天使と"...) and L13 ("悪魔と"...) alternating within overlapping line spans
  const state = createLyricsDisplayState([
    {
      atMs: 25000,
      endMs: 29500,
      mainEndMs: 29500,
      text: '天使と天国へ',
      hasWordSync: true,
      units: [
        { text: '天', space: false, startMs: 25000, endMs: 25250 },
        { text: '使', space: false, startMs: 25250, endMs: 25500 },
        { text: 'と', space: false, startMs: 25500, endMs: 25800 },
        { text: '天', space: false, startMs: 26750, endMs: 27000 },
        { text: '国', space: false, startMs: 27000, endMs: 27300 },
        { text: 'へ', space: false, startMs: 28250, endMs: 29500 }
      ]
    },
    {
      atMs: 25900,
      endMs: 29200,
      mainEndMs: 29200,
      text: '悪魔と地獄へ',
      isDuetSecondary: true,
      hasWordSync: true,
      units: [
        { text: '悪', space: false, startMs: 25900, endMs: 26150 },
        { text: '魔', space: false, startMs: 26150, endMs: 26400 },
        { text: 'と', space: false, startMs: 26400, endMs: 26650 },
        { text: '地', space: false, startMs: 27500, endMs: 27750 },
        { text: '獄', space: false, startMs: 27750, endMs: 28100 },
        { text: 'へ', space: false, startMs: 28800, endMs: 29200 }
      ]
    }
  ], 35000);

  // L12 sings "天使と" (playhead 25100 -> tWord 25200)
  const firstCall = stepLyricsDisplay(state, 25100);
  assert.equal(firstCall.lineIndex, 0);

  // L12 pauses (25800..26750) while L13 sings "悪魔と" (playhead 25850 -> tWord 25950)
  const firstResponse = stepLyricsDisplay(state, 25850);
  assert.deepEqual(firstResponse.activeLines, [0, 1]);
  assert.equal(firstResponse.lineIndex, 1);
  assert.equal(firstResponse.triggerLineChange, true);

  // Brief mutual gap (26650..26750): L13 started most recently (26400 > 25500), so stays on L13
  const mutualGap = stepLyricsDisplay(state, 26600);
  assert.equal(mutualGap.lineIndex, 1);
  assert.equal(mutualGap.triggerLineChange, false);

  // L12 resumes "天国" (playhead 26700 -> tWord 26800) while L13 pauses
  const secondCall = stepLyricsDisplay(state, 26700);
  assert.equal(secondCall.lineIndex, 0);
  assert.equal(secondCall.triggerLineChange, true);

  // L13 responds "地獄" (playhead 27450 -> tWord 27550) while L12 pauses
  const secondResponse = stepLyricsDisplay(state, 27450);
  assert.equal(secondResponse.lineIndex, 1);
  assert.equal(secondResponse.triggerLineChange, true);

  // When both sing simultaneously (playhead 28750 -> tWord 28850, L12 "へ" [28250..29500] and L13 "へ" [28800..29200]),
  // active1 stays anchored until mainEndMs - 500ms (29000ms) handoff
  const simultaneous = stepLyricsDisplay(state, 28750);
  assert.equal(simultaneous.lineIndex, 0);
  const endHandoff = stepLyricsDisplay(state, 28950);
  assert.equal(endHandoff.lineIndex, 1);
});

test('stepLyricsDisplay sweeps 6.5s line-only LRC across its full sweepDurationMs while honoring explicit ends and >= 7s interludes', async () => {
  const { createLyricsDisplayState, stepLyricsDisplay } = await import('../renderer/lyric-motion.mjs');

  // 1) Plain LRC line (6.5s span, parser synthetic endMs capped at +4000ms, hasExplicitEnd: false)
  const longLrcState = createLyricsDisplayState([
    { atMs: 1000, endMs: 5000, hasExplicitEnd: false, hasWordSync: false, text: 'Held plain LRC line across six seconds' },
    { atMs: 7500, endMs: 11500, hasExplicitEnd: false, hasWordSync: false, text: 'Second LRC line' }
  ], 16000);

  // At playhead 4900 (wordTime 5000): 4000 / 6500 = 0.615, NOT finished at 1.0!
  const atFourSec = stepLyricsDisplay(longLrcState, 4900);
  assert.equal(atFourSec.lineIndex, 0);
  assert.ok(Math.abs(atFourSec.lineProgress - (4000 / 6500)) < 1e-4, `expected ~0.615, got ${atFourSec.lineProgress}`);

  // At playhead 6000 (wordTime 6100): still sweeping line 0 at 5100 / 6500 = 0.785
  const atFiveSec = stepLyricsDisplay(longLrcState, 6000);
  assert.equal(atFiveSec.lineIndex, 0);
  assert.ok(Math.abs(atFiveSec.lineProgress - (5100 / 6500)) < 1e-4, `expected ~0.785, got ${atFiveSec.lineProgress}`);

  // At playhead 7400 (tLine 7500): hands off cleanly to line 1
  const nextLine = stepLyricsDisplay(longLrcState, 7400);
  assert.equal(nextLine.lineIndex, 1);

  // 2) Explicit LRC clear-bound (hasExplicitEnd: true) still finishes at explicit endMs (3500ms)
  const explicitEndState = createLyricsDisplayState([
    { atMs: 1000, endMs: 3500, hasExplicitEnd: true, hasWordSync: false, text: 'Line cleared explicitly' },
    { atMs: 7500, endMs: 11000, hasExplicitEnd: false, hasWordSync: false, text: 'After clear' }
  ], 16000);
  const atExplicitEnd = stepLyricsDisplay(explicitEndState, 3400);
  assert.equal(atExplicitEnd.lineIndex, 0);
  assert.equal(atExplicitEnd.lineProgress, 1);

  // 3) >= 7s instrumental break after plain LRC still preserves vocalEndMs and triggers interlude
  const interludeLrcState = createLyricsDisplayState([
    { atMs: 1000, endMs: 5000, hasExplicitEnd: false, hasWordSync: false, text: 'Before long break' },
    { atMs: 16000, endMs: 20000, hasExplicitEnd: false, hasWordSync: false, text: 'After long break' }
  ], 25000);
  const interludeFrame = stepLyricsDisplay(interludeLrcState, 5300);
  assert.equal(interludeFrame.mode, 'interlude');
  assert.equal(interludeFrame.interlude.visible, true);
});

test('line-only lyrics CSS matches sweep-off highlight, hides fill layers, and guards poster visibility', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'styles.css'), 'utf8');

  const lineOnlyBase = css.match(/#synced-lyrics\[data-line-only="true"\] :is\(#lyric-current-base, #lyric-translation-base\)\s*\{([\s\S]*?)\n\}/)?.[1] || '';
  assert.match(lineOnlyBase, /color:\s*color-mix\(in srgb, var\(--hot\) 86%, var\(--accent\)\);/);
  assert.match(lineOnlyBase, /text-shadow:[\s\S]*0 1px 2px rgba\(0,0,0,\.5\),[\s\S]*--lyric-glow-near[\s\S]*--lyric-glow-far/);
  assert.match(lineOnlyBase, /filter:\s*none;/);
  assert.match(lineOnlyBase, /opacity:\s*1;/);

  const lineOnlyFill = css.match(/#synced-lyrics\[data-line-only="true"\] :is\(#lyric-current-fill, #lyric-translation-fill\)\s*\{([\s\S]*?)\n\}/)?.[1] || '';
  assert.match(lineOnlyFill, /opacity:\s*0;/);
  assert.match(lineOnlyFill, /visibility:\s*hidden;/);

  assert.match(
    css,
    /body\[data-layout="poster"\]:not\(\[data-easter-egg="genre-police"\]\) #synced-lyrics\[data-line-only="true"\] #lyric-current-base[\s\S]*?\{[\s\S]*?opacity:\s*1;/
  );
  assert.match(
    css,
    /body\[data-layout="poster"\]:not\(\[data-easter-egg="genre-police"\]\) #synced-lyrics\[data-line-only="true"\]:not\(\[data-sweep="off"\]\)\.sweep-complete #lyric-current-base\s*\{[\s\S]*?opacity:\s*1;/
  );
});

test('line-only lyrics disable word-by-word sweep without mutating sweep preference while preserving word-sync and interludes', async () => {
  const motion = await import('../renderer/lyric-motion.mjs');
  const appSource = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');

  const extractFunction = (name, nextMarker) => {
    const start = appSource.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `missing function ${name}`);
    const end = appSource.indexOf(nextMarker, start);
    assert.ok(end > start, `unterminated function ${name}`);
    return appSource.slice(start, end);
  };

  // Verify empty/hidden reset and sweep toggle guard in app.js
  const setSyncedLyricsSource = extractFunction('setSyncedLyrics', 'function setLyricsEnabled(');
  assert.match(setSyncedLyricsSource, /lyricsPanel\.dataset\.wordSync = 'false';/);
  assert.match(setSyncedLyricsSource, /lyricsPanel\.dataset\.lineOnly = 'false';/);

  const setLyricSweepEnabledSource = extractFunction('setLyricSweepEnabled', 'function formatLyricDelay(');
  assert.match(setLyricSweepEnabledSource, /lyricsPanel\.dataset\.lineOnly === 'true'/);
  assert.match(setLyricSweepEnabledSource, /lyricsPanel\.classList\.remove\('sweep-complete'\)/);

  const createClassList = () => {
    const classes = new Set();
    return {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      toggle: (name, force) => {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
      },
      contains: (name) => classes.has(name)
    };
  };

  const createElement = () => {
    const styles = new Map();
    const el = {
      children: [],
      dataset: {},
      classList: createClassList(),
      hidden: false,
      textContent: '',
      scrollWidth: 160,
      clientWidth: 320,
      scrollHeight: 24,
      offsetLeft: 0,
      offsetWidth: 24,
      style: {
        whiteSpace: '',
        setProperty: (k, v) => styles.set(k, v),
        getPropertyValue: (k) => styles.get(k) || '',
        removeProperty: (k) => {
          styles.delete(k);
          if (k === 'white-space') el.style.whiteSpace = '';
        }
      },
      replaceChildren: (...items) => {
        el.children = [...items];
      },
      append: (...items) => {
        for (const item of items) {
          if (item?.isFragment) {
            for (const child of item.children) {
              child.offsetLeft = el.children.length * 24;
              el.children.push(child);
            }
          } else {
            el.children.push(item);
          }
        }
      },
      getBoundingClientRect: () => ({ top: 0 })
    };
    return el;
  };

  const lyricsPanel = createElement();
  lyricsPanel.dataset.sweep = 'on';
  const lyricCurrent = createElement();
  const lyricCurrentBase = createElement();
  lyricCurrentBase.parentElement = lyricCurrent;
  const lyricCurrentFillContent = createElement();
  const lyricTranslation = createElement();
  const lyricTranslationBase = createElement();
  const lyricTranslationFillContent = createElement();
  const hud = createElement();

  const motionCalls = [];
  let clearPerUnitCalls = 0;
  let applyPerUnitCalls = 0;

  const context = vm.createContext({
    document: {
      body: { dataset: { layout: 'poster' } },
      createDocumentFragment: () => {
        const frag = { isFragment: true, children: [], append: (...items) => frag.children.push(...items) };
        return frag;
      },
      createElement: () => createElement()
    },
    hud,
    lyricsPanel,
    lyricCurrentBase,
    lyricCurrentFillContent,
    lyricTranslation,
    lyricTranslationBase,
    lyricTranslationFillContent,
    currentDisplayContent: { title: 'Test', artist: 'Artist' },
    currentTheme: { mode: 'pop' },
    currentLyricRenderSpec: null,
    lyricAnimatedUnits: [],
    activeLyricMotionUnit: null,
    lyricTranslationEnabled: true,
    lyricSweepEnabled: true,
    lyricTextWidth: 160,
    lyricFadeWidth: 8,
    lyricTranslationWidth: 100,
    lyricTranslationFadeWidth: 7,
    clamp: (v, min = 0, max = 1) => Math.max(min, Math.min(max, Number(v) || 0)),
    readingLanguageFor: () => 'en',
    supportsLyricTranslationForUiLanguage: () => true,
    animateLyricLayoutChange: () => {},
    setDynamicStyleProperty: (el, name, value) => el.style.setProperty(name, value),
    buildInterludeUnits: motion.buildInterludeUnits,
    buildLyricUnitTimeline: motion.buildLyricUnitTimeline,
    lyricLineInkWidth: motion.lyricLineInkWidth,
    computeInterludeReveal: motion.computeInterludeReveal,
    computeSyllableRevealProgress: motion.computeSyllableRevealProgress,
    updateLyricUnitMotion: (...args) => motionCalls.push(args),
    clearPerUnitWordSyncVisuals: () => {
      clearPerUnitCalls += 1;
    },
    applyPerUnitWordSyncVisuals: () => {
      applyPerUnitCalls += 1;
    }
  });

  vm.runInContext(
    [
      extractFunction('setLyricText', 'function remeasureCurrentLyricLine('),
      extractFunction('setLyricSweepProgress', 'function updateTitleOverflow('),
      extractFunction('applyLyricFrameContent', 'function applyLyricFrameSweep('),
      extractFunction('applyLyricFrameSweep', 'function renderSyncedLyrics(')
    ].join('\n'),
    context
  );

  // 1) Line-only LRC line: crisp whole-line highlight, no sweep-complete, no unit motion, sweep pref untouched
  const lineOnlyState = motion.createLyricsDisplayState([
    { atMs: 1000, endMs: 5000, hasWordSync: false, text: 'Plain line only lyric', translation: '纯逐行歌词' }
  ], 10000);
  const lineOnlyFrame = motion.stepLyricsDisplay(lineOnlyState, 2500);
  assert.equal(lineOnlyFrame.mode, 'line');
  assert.equal(lineOnlyFrame.hasWordSync, false);

  context.applyLyricFrameContent(lineOnlyFrame, { animateLayout: false });
  context.applyLyricFrameSweep(lineOnlyFrame);

  assert.equal(lyricsPanel.dataset.wordSync, 'false');
  assert.equal(lyricsPanel.dataset.lineOnly, 'true');
  assert.equal(lyricsPanel.dataset.sweep, 'on');
  assert.equal(context.lyricSweepEnabled, true);
  assert.equal(lyricsPanel.classList.contains('sweep-complete'), false);
  assert.equal(lyricsPanel.style.getPropertyValue('--lyric-progress'), '100.00%');
  assert.deepEqual(motionCalls.at(-1), [-1]);
  assert.equal(clearPerUnitCalls, 1);
  assert.equal(applyPerUnitCalls, 0);

  // 2) Switching to a word-synced track automatically resumes per-unit syllable sweep
  const wordSyncState = motion.createLyricsDisplayState([
    {
      atMs: 1000,
      endMs: 3000,
      hasWordSync: true,
      text: 'Hello world',
      units: [
        { text: 'Hello', space: false, startMs: 1000, endMs: 2000 },
        { text: ' ', space: true, startMs: 2000, endMs: 2000 },
        { text: 'world', space: false, startMs: 2000, endMs: 3000 }
      ]
    }
  ], 10000);
  const wordSyncFrame = motion.stepLyricsDisplay(wordSyncState, 1400); // wordTimeMs = 1500 (mid "Hello")
  assert.equal(wordSyncFrame.mode, 'line');
  assert.equal(wordSyncFrame.hasWordSync, true);

  context.applyLyricFrameContent(wordSyncFrame, { animateLayout: false });
  context.applyLyricFrameSweep(wordSyncFrame);

  assert.equal(lyricsPanel.dataset.wordSync, 'true');
  assert.equal(lyricsPanel.dataset.lineOnly, 'false');
  assert.equal(lyricsPanel.dataset.sweep, 'on');
  assert.equal(applyPerUnitCalls, 1);
  assert.notEqual(lyricsPanel.style.getPropertyValue('--lyric-progress'), '100.00%');

  // 3) 3-dot instrumental interlude preserves sequential sweep and dot motion
  const interludeState = motion.createLyricsDisplayState([
    { atMs: 10000, endMs: 14000, hasWordSync: false, text: 'After intro' }
  ], 20000);
  const interludeFrame = motion.stepLyricsDisplay(interludeState, 4000);
  assert.equal(interludeFrame.mode, 'interlude');

  motionCalls.length = 0;
  context.applyLyricFrameContent(interludeFrame, { animateLayout: false });
  context.applyLyricFrameSweep(interludeFrame);

  assert.equal(lyricsPanel.dataset.wordSync, 'false');
  assert.equal(lyricsPanel.dataset.lineOnly, 'false');
  assert.equal(motionCalls.length, 1);
  assert.ok(motionCalls[0][1] >= 0, 'interlude must animate active dot unit');

  // 4) Empty text resets both flags
  context.setLyricText('', { translation: '', animateLayout: false });
  assert.equal(lyricsPanel.dataset.wordSync, 'false');
  assert.equal(lyricsPanel.dataset.lineOnly, 'false');
});
