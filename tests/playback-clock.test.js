'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('fresh installs default to zero lyric delay', () => {
  const mainSource = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(mainSource, /const DEFAULT_LYRIC_DELAY_MS = 0;/);
});

test('lyric delay holds lyrics back and negative delay advances them', async () => {
  const { applyLyricDelay, normalizeLyricDelayMs } = await import('../renderer/playback-clock.mjs');
  assert.equal(applyLyricDelay(5000, 600), 4400);
  assert.equal(applyLyricDelay(5000, -600), 5600);
  assert.equal(applyLyricDelay(300, 600), 0);
  assert.equal(normalizeLyricDelayMs(127), 150);
  assert.equal(normalizeLyricDelayMs(9000), 2000);
});

test('playback clock eases ordinary drift instead of ignoring it', async () => {
  const { reconcilePlaybackPosition } = await import('../renderer/playback-clock.mjs');
  const result = reconcilePlaybackPosition({
    predictedPosition: 10000,
    incomingPosition: 10400,
    playing: true
  });
  assert.equal(result.snapped, false);
  assert.ok(result.positionMs > 10000);
  assert.ok(result.positionMs < 10400);
});

test('playback clock ignores tiny SMTC jitter', async () => {
  const { reconcilePlaybackPosition } = await import('../renderer/playback-clock.mjs');
  const result = reconcilePlaybackPosition({
    predictedPosition: 10000,
    incomingPosition: 10032,
    playing: true
  });
  assert.equal(result.positionMs, 10000);
  assert.equal(result.correctionMs, 0);
  assert.equal(result.rateScale, 1);
});

test('playback clock corrects negative drift by slowing down, never by reversing', async () => {
  const { reconcilePlaybackPosition } = await import('../renderer/playback-clock.mjs');
  const result = reconcilePlaybackPosition({
    predictedPosition: 10400,
    incomingPosition: 10000,
    playing: true
  });
  assert.equal(result.positionMs, 10400);
  assert.equal(result.correctionMs, 0);
  assert.ok(result.rateScale < 1);
  assert.ok(result.rateScale >= 0.82);
  assert.equal(result.snapped, false);
});

test('playback clock snaps on seeks and pause', async () => {
  const { reconcilePlaybackPosition } = await import('../renderer/playback-clock.mjs');
  const seek = reconcilePlaybackPosition({
    predictedPosition: 10000,
    incomingPosition: 13500,
    playing: true
  });
  const paused = reconcilePlaybackPosition({
    predictedPosition: 10000,
    incomingPosition: 10125,
    playing: false
  });
  assert.equal(seek.positionMs, 13500);
  assert.equal(seek.snapped, true);
  assert.equal(paused.positionMs, 10125);
  assert.equal(paused.snapped, true);
});

test('async metadata resolution cannot pull the live clock backwards', async () => {
  const { reconcilePlaybackPosition } = await import('../renderer/playback-clock.mjs');
  const result = reconcilePlaybackPosition({
    predictedPosition: 24000,
    incomingPosition: 18000,
    playing: true,
    reconcile: false
  });
  assert.equal(result.positionMs, 24000);
  assert.equal(result.correctionMs, 0);
});

test('PlaybackClockController applies calibrated deadband, bounded nudge, and large-drift snap', async () => {
  const { createPlaybackClockController } = await import('../renderer/playback-clock.mjs');
  const clock = createPlaybackClockController();
  clock.resetForTrack({
    positionMs: 10000,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: 'u1'
  }, 1000);

  // At t=2000 predicted is 11000. Error +30ms (<= 35ms) stays untouched.
  const jitter = clock.sync({
    positionMs: 11030,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: 'u2'
  }, 2000);
  assert.equal(jitter.positionMs, 11000);
  assert.equal(jitter.snapped, false);

  // At t=3000 predicted is 12000. Error +400ms (<= 650ms) nudges by min(400*0.45=180, 120) = +120ms.
  const nudgedPos = clock.sync({
    positionMs: 12400,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: 'u3'
  }, 3000);
  assert.equal(nudgedPos.positionMs, 12120);
  assert.equal(nudgedPos.snapped, false);

  // At t=4000 predicted is 13120. Error -200ms nudges by -200*0.45 = -90ms.
  const nudgedNeg = clock.sync({
    positionMs: 12920,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: 'u4'
  }, 4000);
  assert.equal(nudgedNeg.positionMs, 13030);
  assert.equal(nudgedNeg.snapped, false);

  // At t=5000 predicted is 14030. Error +900ms (> 650ms) snaps immediately and resets word clamps.
  const snapped = clock.sync({
    positionMs: 14930,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: 'u5'
  }, 5000);
  assert.equal(snapped.positionMs, 14930);
  assert.equal(snapped.snapped, true);
  assert.equal(snapped.resetWordClamps, true);
});

test('PlaybackClockController stabilizes uncalibrated SMTC jitter and protects calibrated anchors', async () => {
  const { createPlaybackClockController } = await import('../renderer/playback-clock.mjs');
  const clock = createPlaybackClockController();
  clock.resetForTrack({
    positionMs: 20000,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: 'u1'
  }, 1000);

  // Calibrated anchor ignores uncalibrated drift up to 1500ms.
  const shielded = clock.sync({
    positionMs: 22200,
    durationMs: 200000,
    playing: true,
    positionCalibrated: false,
    timelineUpdatedUniv: 'u2'
  }, 2000);
  assert.equal(shielded.positionMs, 21000);
  assert.equal(shielded.snapped, false);

  // Uncalibrated anchor thresholds: <=500ms ignored, <=1350ms nudged *0.25, >1350ms snapped.
  const uncal = createPlaybackClockController();
  uncal.resetForTrack({
    positionMs: 20000,
    durationMs: 200000,
    playing: true,
    positionCalibrated: false,
    timelineUpdatedUniv: 'a1'
  }, 1000);

  const deadband = uncal.sync({
    positionMs: 21450,
    durationMs: 200000,
    playing: true,
    positionCalibrated: false,
    timelineUpdatedUniv: 'a2'
  }, 2000);
  assert.equal(deadband.positionMs, 21000);

  const nudged = uncal.sync({
    positionMs: 23000,
    durationMs: 200000,
    playing: true,
    positionCalibrated: false,
    timelineUpdatedUniv: 'a3'
  }, 3000);
  // pred=22000, err=+1000 -> 22000 + 250 = 22250
  assert.equal(nudged.positionMs, 22250);
  assert.equal(nudged.snapped, false);

  const jumped = uncal.sync({
    positionMs: 25000,
    durationMs: 200000,
    playing: true,
    positionCalibrated: false,
    timelineUpdatedUniv: 'a4'
  }, 4000);
  // pred=23250, err=+1750 (> 1350) -> snap
  assert.equal(jumped.positionMs, 25000);
  assert.equal(jumped.snapped, true);
  assert.equal(jumped.resetWordClamps, true);
});

test('PlaybackClockController eliminates sawtooth on identical timelineUpdatedUniv and stale previous track timelines', async () => {
  const { createPlaybackClockController } = await import('../renderer/playback-clock.mjs');
  const clock = createPlaybackClockController();
  clock.resetForTrack({
    positionMs: 15000,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: '133800000000000001'
  }, 1000);

  // Same timelineUpdatedUniv 900ms later with stale SMTC position: anchor must stay smooth at 15900ms.
  const sameUniv = clock.sync({
    positionMs: 15000,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: '133800000000000001'
  }, 1900);
  assert.equal(sameUniv.positionMs, 15900);
  assert.equal(sameUniv.snapped, false);

  // Track changes while SMTC still reports the old track's timelineUpdatedUniv: hold at 0 until updated.
  const changed = clock.resetForTrack({
    positionMs: 16200,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: '133800000000000001'
  }, 2500);
  assert.equal(changed.positionMs, 0);
  assert.equal(clock.positionAt(3200), 0);

  const freshTrackTick = clock.sync({
    positionMs: 420,
    durationMs: 180000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: '133800000000000002'
  }, 3300);
  assert.equal(freshTrackTick.positionMs, 420);
  assert.equal(freshTrackTick.durationMs, 180000);
});

test('PlaybackClockController holds at zero during startup buffering and compensates sample age only when valid', async () => {
  const { createPlaybackClockController } = await import('../renderer/playback-clock.mjs');
  const clock = createPlaybackClockController();
  clock.resetForTrack({
    positionMs: 0,
    durationMs: 200000,
    playing: true,
    positionCalibrated: false,
    sampledAtMs: 500,
    timelineUpdatedUniv: 'u1'
  }, 1000, { wallNowMs: 1000 });

  // Buffering at 0ms: sample age is not applied and wall clock must not drift ahead.
  assert.equal(clock.positionAt(1000), 0);
  assert.equal(clock.positionAt(1800), 0);
  const stillBuffering = clock.sync({
    positionMs: 10,
    durationMs: 200000,
    playing: true,
    positionCalibrated: false,
    sampledAtMs: 1500,
    timelineUpdatedUniv: 'u2'
  }, 1800, { wallNowMs: 1800 });
  assert.equal(stillBuffering.positionMs, 0);
  assert.equal(clock.positionAt(2200), 0);

  // Calibrated onset arrives with 120ms IPC sample age -> compensated accurately.
  const onset = clock.sync({
    positionMs: 150,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    sampledAtMs: 2180,
    timelineUpdatedUniv: 'u3'
  }, 2300, { wallNowMs: 2300 });
  assert.equal(onset.positionMs, 270);
  assert.equal(clock.positionAt(2800), 770);
});

test('PlaybackClockController freezes pause anti-backward jitter, acoustic latency, and post-resume sync window', async () => {
  const { createPlaybackClockController } = await import('../renderer/playback-clock.mjs');
  const clock = createPlaybackClockController();
  clock.resetForTrack({
    positionMs: 30000,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: 'u1'
  }, 1000);

  // Playing -> Paused at t=2000 (pred=31000) with SMTC lagging 1800ms behind (<= 2500ms tolerance).
  const paused = clock.sync({
    positionMs: 29200,
    durationMs: 200000,
    playing: false,
    positionCalibrated: false,
    timelineUpdatedUniv: 'u2'
  }, 2000);
  assert.equal(paused.positionMs, 31000);
  assert.equal(paused.pauseResumeToggled, true);
  // Acoustic latency stays frozen at 10ms across pause instead of snapping forward.
  assert.equal(clock.lyricPositionAt(2500, 0), 30990);

  // Paused -> Paused jitter within 1500ms is ignored; > 1500ms external seek is accepted.
  const pausedJitter = clock.sync({
    positionMs: 30100,
    durationMs: 200000,
    playing: false,
    positionCalibrated: false,
    timelineUpdatedUniv: 'u3'
  }, 3000);
  assert.equal(pausedJitter.positionMs, 31000);

  const pausedSeek = clock.sync({
    positionMs: 45000,
    durationMs: 200000,
    playing: false,
    positionCalibrated: true,
    timelineUpdatedUniv: 'u4'
  }, 3500);
  assert.equal(pausedSeek.positionMs, 45000);
  assert.equal(pausedSeek.snapped, true);

  // Paused -> Playing uncalibrated within 1150ms keeps anchor 45000 and arms 2500ms post-resume window.
  const resumed = clock.sync({
    positionMs: 44300,
    durationMs: 200000,
    playing: true,
    positionCalibrated: false,
    timelineUpdatedUniv: 'u5'
  }, 4000);
  assert.equal(resumed.positionMs, 45000);
  assert.equal(resumed.pauseResumeToggled, true);

  // Calibrated tick 500ms later (inside 2500ms post-resume window) with +300ms drift snaps immediately.
  const calibratedPostResume = clock.sync({
    positionMs: 45800,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: 'u6'
  }, 4500);
  assert.equal(calibratedPostResume.positionMs, 45800);
  assert.equal(calibratedPostResume.snapped, true);
});

test('PlaybackClockController latches end-of-playlist resets and releases on resume, seek, or track change', async () => {
  const { createPlaybackClockController } = await import('../renderer/playback-clock.mjs');
  const clock = createPlaybackClockController();
  clock.resetForTrack({
    positionMs: 180000,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: 'u1'
  }, 1000, { lastLyricStartMs: 188000 });

  assert.equal(clock.positionAt(11000), 190000);

  // Player finishes playlist and drops timeline to 0ms while paused/stopped -> stay latched at 190000ms.
  const ended = clock.sync({
    positionMs: 0,
    durationMs: 200000,
    playing: false,
    positionCalibrated: false,
    timelineUpdatedUniv: 'u2'
  }, 11000);
  assert.equal(ended.endLatched, true);
  assert.equal(ended.positionMs, 190000);
  assert.equal(clock.positionAt(14000), 190000);

  // Subsequent paused 0ms poll stays latched.
  const stillEnded = clock.sync({
    positionMs: 0,
    durationMs: 200000,
    playing: false,
    positionCalibrated: false,
    timelineUpdatedUniv: 'u2'
  }, 14500);
  assert.equal(stillEnded.endLatched, true);
  assert.equal(stillEnded.positionMs, 190000);

  // Explicit seek releases the latch immediately.
  const sought = clock.sync({
    positionMs: 5000,
    durationMs: 200000,
    playing: false,
    positionCalibrated: true,
    seekDetected: true,
    timelineUpdatedUniv: 'u3'
  }, 15000);
  assert.equal(sought.endLatched, false);
  assert.equal(sought.positionMs, 5000);
  assert.equal(sought.resetWordClamps, true);

  // Re-trigger latch via >= 12000ms abrupt stop, then verify playing === true releases it.
  clock.sync({
    positionMs: 25000,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    seekDetected: true,
    timelineUpdatedUniv: 'u4'
  }, 16000);
  const abruptStop = clock.sync({
    positionMs: 200,
    durationMs: 200000,
    playing: false,
    positionCalibrated: false,
    timelineUpdatedUniv: 'u5'
  }, 17000);
  assert.equal(abruptStop.endLatched, true);
  assert.equal(abruptStop.positionMs, 26000);

  const replayed = clock.sync({
    positionMs: 0,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: 'u6'
  }, 18000);
  assert.equal(replayed.endLatched, false);
  assert.equal(replayed.positionMs, 0);
});

test('PlaybackClockController enforces 3500ms startup monotonic floor and expires cleanly', async () => {
  const { createPlaybackClockController } = await import('../renderer/playback-clock.mjs');
  const clock = createPlaybackClockController();
  clock.resetForTrack({
    positionMs: 200,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: 'u1'
  }, 1000);

  assert.equal(clock.positionAt(2200), 1400);

  // Within 3500ms window, a 900ms (< 1800ms) backward flicker is suppressed by the startup floor.
  const flicker = clock.sync({
    positionMs: 500,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: 'u2'
  }, 2200);
  assert.equal(flicker.positionMs, 1400);
  assert.equal(flicker.snapped, false);

  // After 3500ms window expires (t=5000, pred=4200), a genuine backward snap (> 650ms) is accepted.
  const afterWindow = clock.sync({
    positionMs: 3200,
    durationMs: 200000,
    playing: true,
    positionCalibrated: true,
    timelineUpdatedUniv: 'u3'
  }, 5000);
  assert.equal(afterWindow.positionMs, 3200);
  assert.equal(afterWindow.snapped, true);
});

test('PlaybackClockController falls back cleanly when positionCalibrated is omitted', async () => {
  const { createPlaybackClockController } = await import('../renderer/playback-clock.mjs');
  const clock = createPlaybackClockController();
  clock.sync({ positionMs: 10000, durationMs: 180000, playing: true }, 1000);

  // Moderate positive drift eases instead of snapping.
  const eased = clock.sync({ positionMs: 11400, durationMs: 180000, playing: true }, 2000);
  assert.equal(eased.snapped, false);
  assert.ok(eased.positionMs > 11000 && eased.positionMs < 11400);

  // Async metadata refresh with reconcile: false does not pull clock backwards.
  const staleMeta = clock.sync({ positionMs: 5000, durationMs: 180000, playing: true }, 2500, { reconcile: false });
  assert.ok(staleMeta.positionMs >= 11500);
});
