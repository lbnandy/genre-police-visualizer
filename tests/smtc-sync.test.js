'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SmtcTimelineSynchronizer } = require('../src/smtc-sync');

const TRACK_A = { title: 'Track A', artist: 'Artist A', album: 'Album A', durationMs: 240000 };
const TRACK_B = { title: 'Track B', artist: 'Artist B', album: 'Album B', durationMs: 195000 };

test('whole-second player calibrates phase on clean +1s rollover and keeps monotonic clock steady', () => {
  const sync = new SmtcTimelineSynchronizer();
  const baseUniv = '133900000000000000';

  const t1 = sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '100000000', // 10.000s
    timelineUpdatedAtMs: 1000,
    timelineUpdatedUniv: baseUniv,
    sampledAtMs: 1000
  });
  assert.equal(t1.positionCalibrated, false);
  assert.equal(t1.positionMs, 10000);

  const t2 = sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '100000000',
    timelineUpdatedAtMs: 1000,
    timelineUpdatedUniv: baseUniv,
    sampledAtMs: 1250
  });
  assert.equal(t2.positionCalibrated, false);

  // Clean +1.000s rollover at 250ms poll -> compMs = min(295, round(250*0.5)+140) = 265ms
  const t3 = sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '110000000', // 11.000s
    timelineUpdatedAtMs: 1500,
    timelineUpdatedUniv: '133900000005000000',
    sampledAtMs: 1500
  });
  assert.equal(t3.positionCalibrated, true);
  assert.equal(t3.positionMs, 11265);
  assert.equal(t3.seekDetected, false);
  const lockedUniv = t3.timelineUpdatedUniv;
  assert.notEqual(lockedUniv, '0');

  // Intermediate 250ms polls advance smoothly with identical synthetic timeline ID (no sawtooth)
  const t4 = sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '110000000',
    timelineUpdatedAtMs: 1500,
    timelineUpdatedUniv: '133900000005000000',
    sampledAtMs: 1750
  });
  assert.equal(t4.positionCalibrated, true);
  assert.equal(t4.positionMs, 11515);
  assert.equal(t4.timelineUpdatedUniv, lockedUniv);

  sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '110000000',
    timelineUpdatedAtMs: 1500,
    timelineUpdatedUniv: '133900000005000000',
    sampledAtMs: 2000
  });
  sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '110000000',
    timelineUpdatedAtMs: 1500,
    timelineUpdatedUniv: '133900000005000000',
    sampledAtMs: 2250
  });

  // Next +1.000s rollover exactly 1000ms later stays within 50ms drift -> keeps same timeline ID
  const t5 = sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '120000000',
    timelineUpdatedAtMs: 2500,
    timelineUpdatedUniv: '133900000015000000',
    sampledAtMs: 2500
  });
  assert.equal(t5.positionCalibrated, true);
  assert.equal(t5.positionMs, 12265);
  assert.equal(t5.timelineUpdatedUniv, lockedUniv);
});

test('sub-second accurate player extrapolates directly with positionCalibrated=true and respects 30min cap', () => {
  const sync = new SmtcTimelineSynchronizer();
  const univ = '133900000012345678';

  const s1 = sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '103456789', // 10345.6789ms (sub-second!)
    timelineUpdatedAtMs: 5000,
    timelineUpdatedUniv: univ,
    playbackRate: 1.0,
    sampledAtMs: 5200
  });
  assert.equal(s1.positionCalibrated, true);
  assert.equal(s1.positionMs, 10546);
  assert.equal(s1.timelineUpdatedUniv, univ);

  // Age > 1,800,000ms (30 min) must NOT extrapolate blindly
  const stale = sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '103456789',
    timelineUpdatedAtMs: 5000,
    timelineUpdatedUniv: univ,
    sampledAtMs: 5000 + 2_000_000
  });
  assert.equal(stale.positionMs, 10346);
});

test('cross-track stale timeline guard suppresses Song A timeline carried over to Song B', () => {
  const sync = new SmtcTimelineSynchronizer();
  const songAUniv = '133900000099999999';

  sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '1853450000', // 185.345s
    timelineUpdatedAtMs: 10000,
    timelineUpdatedUniv: songAUniv,
    sampledAtMs: 10000
  });

  // Track B appears, but WinRT still returns Track A's LastUpdatedTime & position
  const staleB = sync.processSample({
    ...TRACK_B,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '1853450000',
    timelineUpdatedAtMs: 10000,
    timelineUpdatedUniv: songAUniv,
    sampledAtMs: 10250
  });
  assert.equal(staleB.positionMs, 0);
  assert.equal(staleB.durationMs, 0);
  assert.equal(staleB.positionCalibrated, false);
  assert.equal(staleB.timelineUpdatedUniv, songAUniv);

  // Next tick delivers Track B's fresh timeline
  const freshB = sync.processSample({
    ...TRACK_B,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '2500000', // 250ms
    timelineUpdatedAtMs: 10500,
    timelineUpdatedUniv: '133900000105000000',
    sampledAtMs: 10500
  });
  assert.equal(freshB.positionMs, 250);
  assert.equal(freshB.durationMs, 195000);
  assert.equal(freshB.positionCalibrated, true);
});

test('pause latch preserves calibrated position and breaks cleanly on external seek while paused', () => {
  const sync = new SmtcTimelineSynchronizer();

  // Calibrate whole-second player via +1s rollover
  sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '100000000',
    timelineUpdatedAtMs: 1000,
    timelineUpdatedUniv: '133900000000000001',
    sampledAtMs: 1000
  });
  sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '110000000',
    timelineUpdatedAtMs: 1250,
    timelineUpdatedUniv: '133900000000000002',
    sampledAtMs: 1250
  });

  // Pause 400ms later -> calibrated playhead is 11265 + 400 = 11665ms, raw still 11000ms
  const paused = sync.processSample({
    ...TRACK_A,
    playing: false,
    status: 'Paused',
    rawPositionTicks: '110000000',
    timelineUpdatedAtMs: 1250,
    timelineUpdatedUniv: '133900000000000002',
    sampledAtMs: 1650
  });
  assert.equal(paused.playing, false);
  assert.equal(paused.positionMs, 11665);
  assert.equal(paused.seekDetected, false);

  // Subsequent paused poll stays latched at 11665ms
  const stillPaused = sync.processSample({
    ...TRACK_A,
    playing: false,
    status: 'Paused',
    rawPositionTicks: '110000000',
    timelineUpdatedAtMs: 1250,
    timelineUpdatedUniv: '133900000000000002',
    sampledAtMs: 2650
  });
  assert.equal(stillPaused.positionMs, 11665);
  assert.equal(stillPaused.seekDetected, false);

  // External seek while paused (> 2200ms jump) breaks latch
  const pausedSeek = sync.processSample({
    ...TRACK_A,
    playing: false,
    status: 'Paused',
    rawPositionTicks: '450000000', // 45.000s
    timelineUpdatedAtMs: 3000,
    timelineUpdatedUniv: '133900000000000009',
    sampledAtMs: 3000
  });
  assert.equal(pausedSeek.positionMs, 45000);
  assert.equal(pausedSeek.seekDetected, true);
});

test('resume stale-timeline guard prevents jumping forward by pause duration', () => {
  const sync = new SmtcTimelineSynchronizer();
  const prePauseUniv = '133900000020000000';

  sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '200000000',
    timelineUpdatedAtMs: 10000,
    timelineUpdatedUniv: prePauseUniv,
    sampledAtMs: 10000
  });
  sync.processSample({
    ...TRACK_A,
    playing: false,
    status: 'Paused',
    rawPositionTicks: '200000000',
    timelineUpdatedAtMs: 10000,
    timelineUpdatedUniv: prePauseUniv,
    sampledAtMs: 10500
  });

  // 30 seconds later, user resumes while WinRT STILL reports pre-pause LastUpdatedTime
  const resumed = sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '200000000',
    timelineUpdatedAtMs: 10000,
    timelineUpdatedUniv: prePauseUniv,
    sampledAtMs: 40500
  });
  assert.equal(resumed.positionMs, 20000);
  assert.equal(resumed.positionCalibrated, true);

  // 250ms later with still-stale tlUniv: advances smoothly by 250ms, NOT +30s
  const resumedTick2 = sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '200000000',
    timelineUpdatedAtMs: 10000,
    timelineUpdatedUniv: prePauseUniv,
    sampledAtMs: 40750
  });
  assert.equal(resumedTick2.positionMs, 20250);

  // Fresh sub-second timeline arrives -> seamlessly hands over
  const freshAfterResume = sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '205500000', // 20.550s
    timelineUpdatedAtMs: 41000,
    timelineUpdatedUniv: '133900000510000000',
    sampledAtMs: 41000
  });
  assert.equal(freshAfterResume.positionMs, 20550);
  assert.equal(freshAfterResume.positionCalibrated, true);
  assert.equal(freshAfterResume.timelineUpdatedUniv, '133900000510000000');
});

test('forward/backward seeks while playing set seekDetected and legacy/zero-duration inputs work cleanly', () => {
  const sync = new SmtcTimelineSynchronizer();

  sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '300000000',
    timelineUpdatedAtMs: 1000,
    timelineUpdatedUniv: '133900000000000010',
    sampledAtMs: 1000
  });

  const forwardSeek = sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '900000000', // +60s jump
    timelineUpdatedAtMs: 1250,
    timelineUpdatedUniv: '133900000000000011',
    sampledAtMs: 1250
  });
  assert.equal(forwardSeek.seekDetected, true);
  assert.equal(forwardSeek.positionMs, 90000);

  const backwardSeek = sync.processSample({
    ...TRACK_A,
    playing: true,
    status: 'Playing',
    rawPositionTicks: '150000000', // -75s jump
    timelineUpdatedAtMs: 1500,
    timelineUpdatedUniv: '133900000000000012',
    sampledAtMs: 1500
  });
  assert.equal(backwardSeek.seekDetected, true);
  assert.equal(backwardSeek.positionMs, 15000);

  // Legacy input without rawPositionTicks and with durationMs=0 does not crush positionMs to 0
  const legacySync = new SmtcTimelineSynchronizer();
  const legacyOut = legacySync.processSample({
    title: 'Radio Stream',
    artist: 'DJ',
    playing: true,
    status: 'Playing',
    positionMs: 14200,
    durationMs: 0,
    sampledAtMs: 5000
  });
  assert.equal(legacyOut.positionMs, 14200);
  assert.equal(legacyOut.durationMs, 0);
  assert.equal(legacyOut.timelineUpdatedUniv, '0');
});
