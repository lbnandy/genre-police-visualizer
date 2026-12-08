const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export const LYRIC_DELAY_MIN_MS = -2000;
export const LYRIC_DELAY_MAX_MS = 2000;
export const ACOUSTIC_LATENCY_BASELINE_MS = 10;

const STARTUP_FLOOR_WINDOW_MS = 3500;
const STARTUP_FLOOR_ARM_MAX_POS_MS = 1500;
const STARTUP_FLOOR_BACKWARD_SUPPRESS_MS = 1800;
const STARTUP_BUFFERING_MAX_POS_MS = 20;
const SAMPLE_AGE_MAX_MS = 2000;
const PAUSE_BACKWARD_TOLERANCE_MS = 2500;
const PAUSED_JITTER_TOLERANCE_MS = 1500;
const RESUME_UNCALIBRATED_KEEP_TOLERANCE_MS = 1150;
const POST_RESUME_SYNC_WINDOW_MS = 2500;
const END_LATCH_RESET_MAX_POS_MS = 1200;
const END_LATCH_ABRUPT_STOP_MIN_POS_MS = 12000;
const END_LATCH_NEAR_LYRICS_MARGIN_MS = 4000;
const CALIBRATED_JITTER_DEADBAND_MS = 35;
const CALIBRATED_NUDGE_MAX_ERR_MS = 650;
const CALIBRATED_NUDGE_GAIN = 0.45;
const CALIBRATED_NUDGE_STEP_CAP_MS = 120;
const UNCALIBRATED_ANCHOR_KEEP_ERR_MS = 1500;
const UNCALIBRATED_JITTER_DEADBAND_MS = 500;
const UNCALIBRATED_NUDGE_MAX_ERR_MS = 1350;
const UNCALIBRATED_NUDGE_GAIN = 0.25;
const SEEK_CLAMP_RESET_MS = 800;

function normalizeTimelineUniv(value) {
  if (value == null) return '';
  const text = String(value).trim();
  if (!text || text === '0') return '';
  return text;
}

function resolveWallNowMs(sampledAtMs, nowMs, explicitWallNowMs, nowWallFn) {
  if (Number.isFinite(explicitWallNowMs)) return explicitWallNowMs;
  if (sampledAtMs > 1e11) return nowWallFn();
  return nowMs;
}

export function normalizeLyricDelayMs(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return clamp(Math.round(numeric / 50) * 50, LYRIC_DELAY_MIN_MS, LYRIC_DELAY_MAX_MS);
}

/**
 * A positive delay holds lyrics back; a negative delay advances them. This is
 * applied only to lyric rendering and never mutates the media playback clock.
 */
export function applyLyricDelay(positionMs, delayMs = 0) {
  return Math.max(0, (Number(positionMs) || 0) - normalizeLyricDelayMs(delayMs));
}

/**
 * Phase-lock the renderer's smooth local clock to a sampled player clock.
 * Small timestamp jitter is ignored, ordinary drift is eased out, and real
 * seeks/state changes still snap immediately.
 */
export function reconcilePlaybackPosition({
  predictedPosition = 0,
  incomingPosition = 0,
  playing = false,
  force = false,
  stateChanged = false,
  reconcile = true
} = {}) {
  const predicted = Math.max(0, Number(predictedPosition) || 0);
  const incoming = Math.max(0, Number(incomingPosition) || 0);
  const driftMs = incoming - predicted;

  if (force || stateChanged || !playing) {
    return { positionMs: incoming, driftMs, correctionMs: driftMs, rateScale: 1, snapped: true };
  }
  if (!reconcile) {
    return { positionMs: predicted, driftMs, correctionMs: 0, rateScale: 1, snapped: false };
  }
  if (Math.abs(driftMs) >= 1800) {
    return { positionMs: incoming, driftMs, correctionMs: driftMs, rateScale: 1, snapped: true };
  }
  if (Math.abs(driftMs) <= 45) {
    return { positionMs: predicted, driftMs, correctionMs: 0, rateScale: 1, snapped: false };
  }

  // Never pull a continuously playing clock backwards for ordinary SMTC
  // drift. A brief slowdown lets the player timeline catch up without making
  // the karaoke fill visibly stutter or reverse. Genuine backward seeks still
  // use the snap path above.
  if (driftMs < 0) {
    const rateScale = clamp(1 + driftMs / 4000, 0.82, 0.985);
    return {
      positionMs: predicted,
      driftMs,
      correctionMs: 0,
      rateScale,
      snapped: false
    };
  }

  const magnitude = Math.abs(driftMs);
  const gain = magnitude < 300 ? 0.28 : magnitude < 900 ? 0.36 : 0.48;
  const correctionLimit = magnitude < 300 ? 90 : magnitude < 900 ? 180 : 320;
  const correctionMs = clamp(driftMs * gain, -correctionLimit, correctionLimit);
  return {
    positionMs: predicted + correctionMs,
    driftMs,
    correctionMs,
    rateScale: 1,
    snapped: false
  };
}

export class PlaybackClockController {
  constructor({ nowWall = () => Date.now(), acousticLatencyMs = ACOUSTIC_LATENCY_BASELINE_MS } = {}) {
    this._nowWall = typeof nowWall === 'function' ? nowWall : () => Date.now();
    this._acousticLatencyBaselineMs = Math.max(0, Number(acousticLatencyMs) || 0);

    this.anchorPosMs = 0;
    this.anchorNowMs = 0;
    this.durationMs = 0;
    this.playing = false;
    this.playbackRate = 1;
    this.rateScale = 1;
    this.initialized = false;
    this.anchorCalibrated = false;
    this.startupBufferingHold = false;

    this.lastTimelineUpdatedUniv = '';
    this.prevTrackTimelineUniv = '';
    this.stalePrevTrackTimelineUniv = '';
    this.postResumeSyncUntilMs = 0;

    this.startupFloorArmedAtMs = null;
    this.startupFloorPosMs = 0;

    this.endLatchedPosMs = null;
    this.lastNonzeroPosMs = 0;
    this.lastRawPosMs = -1;
    this.wasPlaying = false;
    this.lastLyricStartMs = null;

    this.pausedAcousticLatencyMs = null;
    this.lastPlayingAcousticLatencyMs = null;
  }

  setLastLyricStartMs(value) {
    const numeric = Number(value);
    this.lastLyricStartMs = Number.isFinite(numeric) && numeric > 0 ? numeric : null;
  }

  _rawPositionAt(nowMs, durationMs = this.durationMs) {
    let pos = this.anchorPosMs;
    if (this.playing && !this.startupBufferingHold) {
      const elapsedMs = Math.max(0, (Number(nowMs) || 0) - this.anchorNowMs);
      pos += elapsedMs * this.playbackRate * this.rateScale;
    }
    pos = Math.max(0, pos);
    return durationMs > 0 ? Math.min(durationMs, pos) : pos;
  }

  _applyStartupFloor(posMs, isPlaying, nowMs) {
    const pos = Number.isFinite(posMs) ? Math.max(0, posMs) : 0;
    if (!isPlaying || this.startupFloorArmedAtMs === null) {
      return pos;
    }
    if (nowMs - this.startupFloorArmedAtMs >= STARTUP_FLOOR_WINDOW_MS) {
      this.startupFloorArmedAtMs = null;
      this.startupFloorPosMs = 0;
      return pos;
    }
    if (pos < this.startupFloorPosMs && (this.startupFloorPosMs - pos) < STARTUP_FLOOR_BACKWARD_SUPPRESS_MS) {
      return this.startupFloorPosMs;
    }
    if (pos > this.startupFloorPosMs) {
      this.startupFloorPosMs = pos;
    }
    return pos;
  }

  _isNearLyricsEnd() {
    return this.lastLyricStartMs !== null
      && this.lastNonzeroPosMs > 1500
      && this.lastNonzeroPosMs >= Math.max(1500, this.lastLyricStartMs - END_LATCH_NEAR_LYRICS_MARGIN_MS);
  }

  _compensateIncomingPosition(metadata, playing, rate, durationMs, positionCalibrated, nowMs, explicitWallNowMs) {
    const rawPosMs = Math.max(0, Number(metadata?.positionMs) || 0);
    const sampledAtMs = Number(metadata?.sampledAtMs) || 0;
    const allowSampleAge = playing && (positionCalibrated === true || rawPosMs > STARTUP_BUFFERING_MAX_POS_MS);
    let ageMs = 0;
    if (allowSampleAge && sampledAtMs > 0) {
      const wallNowMs = resolveWallNowMs(sampledAtMs, nowMs, explicitWallNowMs, this._nowWall);
      ageMs = clamp(wallNowMs - sampledAtMs, 0, SAMPLE_AGE_MAX_MS);
    }
    let posMs = rawPosMs + ageMs * rate;
    if (durationMs > 0) posMs = Math.min(durationMs, posMs);
    return posMs;
  }

  resetForTrack(metadata = {}, nowMs = 0, { wallNowMs, lastLyricStartMs } = {}) {
    const now = Number.isFinite(nowMs) ? nowMs : 0;
    const incomingPlaying = Boolean(metadata?.playing);
    const incomingRate = Math.max(0.01, Number(metadata?.playbackRate) || 1);
    const incomingDuration = Math.max(0, Number(metadata?.durationMs) || 0);
    const positionCalibrated = typeof metadata?.positionCalibrated === 'boolean'
      ? metadata.positionCalibrated
      : undefined;
    const incomingUniv = normalizeTimelineUniv(metadata?.timelineUpdatedUniv);

    const prevUniv = this.lastTimelineUpdatedUniv;
    this.prevTrackTimelineUniv = prevUniv;
    let stalePrevTimeline = false;
    if (prevUniv && incomingUniv && incomingUniv === prevUniv) {
      this.stalePrevTrackTimelineUniv = incomingUniv;
      stalePrevTimeline = true;
    } else {
      this.stalePrevTrackTimelineUniv = '';
    }

    let durationMs = stalePrevTimeline ? 0 : incomingDuration;
    let posMs = stalePrevTimeline
      ? 0
      : this._compensateIncomingPosition(
        metadata,
        incomingPlaying,
        incomingRate,
        durationMs,
        positionCalibrated,
        now,
        wallNowMs
      );
    const calibrated = stalePrevTimeline ? false : positionCalibrated === true;

    this.anchorPosMs = posMs;
    this.anchorNowMs = now;
    this.durationMs = durationMs;
    this.playing = incomingPlaying;
    this.playbackRate = incomingRate;
    this.rateScale = 1;
    this.initialized = true;
    this.anchorCalibrated = calibrated;
    this.startupBufferingHold = incomingPlaying
      && (stalePrevTimeline || (positionCalibrated === false && posMs <= STARTUP_BUFFERING_MAX_POS_MS));
    this.postResumeSyncUntilMs = 0;

    if (!stalePrevTimeline && incomingUniv) {
      this.lastTimelineUpdatedUniv = incomingUniv;
      this.prevTrackTimelineUniv = '';
    }

    if (posMs <= STARTUP_FLOOR_ARM_MAX_POS_MS) {
      this.startupFloorArmedAtMs = now;
      this.startupFloorPosMs = posMs > 0 ? posMs : 0;
    } else {
      this.startupFloorArmedAtMs = null;
      this.startupFloorPosMs = 0;
    }

    this.endLatchedPosMs = null;
    this.lastNonzeroPosMs = posMs;
    this.lastRawPosMs = posMs;
    this.wasPlaying = incomingPlaying;
    if (lastLyricStartMs !== undefined) {
      this.setLastLyricStartMs(lastLyricStartMs);
    } else {
      this.lastLyricStartMs = null;
    }

    this.pausedAcousticLatencyMs = !incomingPlaying && posMs > 0 ? this._acousticLatencyBaselineMs : null;
    this.lastPlayingAcousticLatencyMs = incomingPlaying && posMs > 0 ? this._acousticLatencyBaselineMs : null;

    return {
      positionMs: this.positionAt(now),
      durationMs: this.durationMs,
      playing: this.playing,
      playbackRate: this.playbackRate * this.rateScale,
      snapped: true,
      seekDetected: false,
      resetWordClamps: true,
      pauseResumeToggled: false,
      endLatched: false
    };
  }

  sync(metadata = {}, nowMs = 0, {
    force = false,
    reconcile = true,
    changedTrack = false,
    wallNowMs,
    lastLyricStartMs
  } = {}) {
    const now = Number.isFinite(nowMs) ? nowMs : 0;
    if (lastLyricStartMs !== undefined) {
      this.setLastLyricStartMs(lastLyricStartMs);
    }

    if (changedTrack || !this.initialized) {
      return this.resetForTrack(metadata, now, {
        wallNowMs,
        lastLyricStartMs: lastLyricStartMs !== undefined ? lastLyricStartMs : (changedTrack ? undefined : this.lastLyricStartMs)
      });
    }

    const incomingPlaying = Boolean(metadata?.playing);
    const incomingRate = Math.max(0.01, Number(metadata?.playbackRate) || 1);
    const incomingDuration = Math.max(0, Number(metadata?.durationMs) || 0);
    const hasCalibratedField = typeof metadata?.positionCalibrated === 'boolean';
    const positionCalibrated = hasCalibratedField ? metadata.positionCalibrated : undefined;
    const incomingUniv = normalizeTimelineUniv(metadata?.timelineUpdatedUniv);
    const explicitSeek = Boolean(metadata?.seekDetected);
    const prevPlaying = this.playing;
    const pauseResumeToggled = prevPlaying !== incomingPlaying;

    if (this.stalePrevTrackTimelineUniv) {
      if (incomingUniv && incomingUniv !== this.stalePrevTrackTimelineUniv) {
        this.stalePrevTrackTimelineUniv = '';
        this.prevTrackTimelineUniv = '';
      } else if (incomingUniv === this.stalePrevTrackTimelineUniv) {
        this.anchorPosMs = 0;
        this.anchorNowMs = now;
        this.playing = incomingPlaying;
        this.anchorCalibrated = false;
        this.startupBufferingHold = incomingPlaying;
        return {
          positionMs: 0,
          durationMs: this.durationMs,
          playing: this.playing,
          playbackRate: this.playbackRate * this.rateScale,
          snapped: false,
          seekDetected: false,
          resetWordClamps: false,
          pauseResumeToggled,
          endLatched: false
        };
      }
    } else if (this.prevTrackTimelineUniv && incomingUniv) {
      if (incomingUniv === this.prevTrackTimelineUniv) {
        this.stalePrevTrackTimelineUniv = incomingUniv;
        this.anchorPosMs = 0;
        this.anchorNowMs = now;
        this.playing = incomingPlaying;
        this.anchorCalibrated = false;
        this.startupBufferingHold = incomingPlaying;
        return {
          positionMs: 0,
          durationMs: this.durationMs,
          playing: this.playing,
          playbackRate: this.playbackRate * this.rateScale,
          snapped: false,
          seekDetected: false,
          resetWordClamps: false,
          pauseResumeToggled,
          endLatched: false
        };
      }
      this.prevTrackTimelineUniv = '';
    }

    const durationMs = incomingDuration > 0 ? incomingDuration : this.durationMs;
    const incomingPos = this._compensateIncomingPosition(
      metadata,
      incomingPlaying,
      incomingRate,
      durationMs,
      positionCalibrated,
      now,
      wallNowMs
    );
    const predRaw = this._rawPositionAt(now, durationMs);

    if (prevPlaying && (this.endLatchedPosMs !== null || predRaw > 50 || this.lastNonzeroPosMs <= 1500)) {
      this.lastNonzeroPosMs = predRaw;
    }

    if (force || explicitSeek) {
      this.anchorPosMs = incomingPos;
      this.anchorNowMs = now;
      this.durationMs = durationMs;
      this.playing = incomingPlaying;
      this.playbackRate = incomingRate;
      this.rateScale = 1;
      this.anchorCalibrated = positionCalibrated === true;
      this.startupBufferingHold = incomingPlaying
        && positionCalibrated === false
        && incomingPos <= STARTUP_BUFFERING_MAX_POS_MS;
      this.postResumeSyncUntilMs = 0;
      this.endLatchedPosMs = null;
      this.lastNonzeroPosMs = incomingPos;
      this.lastRawPosMs = incomingPos;
      this.wasPlaying = incomingPlaying;
      if (incomingUniv) this.lastTimelineUpdatedUniv = incomingUniv;
      if (explicitSeek) {
        this.startupFloorArmedAtMs = null;
        this.startupFloorPosMs = 0;
      }
      if (incomingPlaying) {
        this.pausedAcousticLatencyMs = null;
        if (incomingPos > 0) this.lastPlayingAcousticLatencyMs = this._acousticLatencyBaselineMs;
      } else {
        this.pausedAcousticLatencyMs = incomingPos > 0
          ? (this.lastPlayingAcousticLatencyMs || this._acousticLatencyBaselineMs)
          : null;
      }
      return {
        positionMs: this.positionAt(now),
        durationMs: this.durationMs,
        playing: this.playing,
        playbackRate: this.playbackRate * this.rateScale,
        snapped: true,
        seekDetected: explicitSeek,
        resetWordClamps: true,
        pauseResumeToggled,
        endLatched: false
      };
    }

    if (!reconcile && !pauseResumeToggled) {
      this.durationMs = durationMs;
      if (durationMs > 0 && this.anchorPosMs > durationMs) {
        this.anchorPosMs = durationMs;
      }
      return {
        positionMs: this.positionAt(now),
        durationMs: this.durationMs,
        playing: this.playing,
        playbackRate: this.playbackRate * this.rateScale,
        snapped: false,
        seekDetected: false,
        resetWordClamps: false,
        pauseResumeToggled: false,
        endLatched: this.endLatchedPosMs !== null
      };
    }

    let snapped = false;
    let resetWordClamps = false;

    if (prevPlaying && incomingPlaying) {
      this.endLatchedPosMs = null;
      this.pausedAcousticLatencyMs = null;

      if (
        incomingPos <= STARTUP_BUFFERING_MAX_POS_MS
        && positionCalibrated === false
        && !this.anchorCalibrated
        && this.anchorPosMs <= STARTUP_BUFFERING_MAX_POS_MS
      ) {
        this.anchorPosMs = 0;
        this.anchorNowMs = now;
        this.durationMs = durationMs;
        this.playbackRate = incomingRate;
        this.rateScale = 1;
        this.anchorCalibrated = false;
        this.startupBufferingHold = true;
        this.lastRawPosMs = 0;
        this.wasPlaying = true;
        return {
          positionMs: 0,
          durationMs: this.durationMs,
          playing: true,
          playbackRate: this.playbackRate,
          snapped: false,
          seekDetected: false,
          resetWordClamps: false,
          pauseResumeToggled: false,
          endLatched: false
        };
      }

      const leavingBufferingHold = this.startupBufferingHold;
      this.startupBufferingHold = false;
      this.durationMs = durationMs;
      this.playbackRate = incomingRate;

      if (leavingBufferingHold) {
        this.anchorPosMs = incomingPos;
        this.anchorNowMs = now;
        this.rateScale = 1;
        this.anchorCalibrated = positionCalibrated === true;
        if (incomingUniv) this.lastTimelineUpdatedUniv = incomingUniv;
        snapped = true;
      } else if (!(incomingUniv && incomingUniv === this.lastTimelineUpdatedUniv)) {
        if (!hasCalibratedField) {
          const reconciled = reconcilePlaybackPosition({
            predictedPosition: predRaw,
            incomingPosition: incomingPos,
            playing: true,
            force: false,
            stateChanged: false,
            reconcile: true
          });
          this.anchorPosMs = durationMs > 0 ? Math.min(durationMs, reconciled.positionMs) : reconciled.positionMs;
          this.anchorNowMs = now;
          this.rateScale = reconciled.rateScale || 1;
          snapped = reconciled.snapped;
          resetWordClamps = snapped && Math.abs(reconciled.driftMs) >= SEEK_CLAMP_RESET_MS;
        } else {
          const err = incomingPos - predRaw;
          const absErr = Math.abs(err);
          this.rateScale = 1;

          if (positionCalibrated === true) {
            const postResumeActive = this.postResumeSyncUntilMs > 0 && now < this.postResumeSyncUntilMs;
            if (!this.anchorCalibrated || postResumeActive) {
              this.anchorPosMs = incomingPos;
              this.anchorNowMs = now;
              this.anchorCalibrated = true;
              this.postResumeSyncUntilMs = 0;
              snapped = true;
              resetWordClamps = absErr >= SEEK_CLAMP_RESET_MS;
            } else if (absErr > CALIBRATED_JITTER_DEADBAND_MS && absErr <= CALIBRATED_NUDGE_MAX_ERR_MS) {
              let nudged = Math.max(
                0,
                clamp(
                  predRaw + err * CALIBRATED_NUDGE_GAIN,
                  predRaw - CALIBRATED_NUDGE_STEP_CAP_MS,
                  predRaw + CALIBRATED_NUDGE_STEP_CAP_MS
                )
              );
              if (durationMs > 0) nudged = Math.min(durationMs, nudged);
              this.anchorPosMs = nudged;
              this.anchorNowMs = now;
            } else if (absErr > CALIBRATED_NUDGE_MAX_ERR_MS) {
              this.anchorPosMs = incomingPos;
              this.anchorNowMs = now;
              snapped = true;
              resetWordClamps = true;
            }
          } else {
            const keepUncalibrated = (this.anchorCalibrated && absErr <= UNCALIBRATED_ANCHOR_KEEP_ERR_MS)
              || absErr <= UNCALIBRATED_JITTER_DEADBAND_MS;
            if (!keepUncalibrated && absErr <= UNCALIBRATED_NUDGE_MAX_ERR_MS) {
              let nudged = Math.max(0, predRaw + err * UNCALIBRATED_NUDGE_GAIN);
              if (durationMs > 0) nudged = Math.min(durationMs, nudged);
              this.anchorPosMs = nudged;
              this.anchorNowMs = now;
            } else if (!keepUncalibrated) {
              this.anchorPosMs = incomingPos;
              this.anchorNowMs = now;
              this.anchorCalibrated = false;
              snapped = true;
              resetWordClamps = true;
            }
          }
        }

        if (incomingUniv) this.lastTimelineUpdatedUniv = incomingUniv;
      }

      const curPos = this._rawPositionAt(now, durationMs);
      const floored = this._applyStartupFloor(curPos, true, now);
      if (floored > curPos) {
        this.anchorPosMs = floored;
        this.anchorNowMs = now;
        snapped = false;
        resetWordClamps = false;
      }
      if (floored > 50 || this.lastNonzeroPosMs <= 1500) {
        this.lastNonzeroPosMs = floored;
      }
      if (floored > 0) {
        this.lastPlayingAcousticLatencyMs = this._acousticLatencyBaselineMs;
      }
      this.lastRawPosMs = incomingPos;
      this.wasPlaying = true;
    } else if (prevPlaying && !incomingPlaying) {
      let frozenPos = incomingPos;
      if (incomingPos < predRaw && (predRaw - incomingPos) <= PAUSE_BACKWARD_TOLERANCE_MS) {
        frozenPos = predRaw;
      }
      if (frozenPos <= END_LATCH_RESET_MAX_POS_MS) {
        const abruptStopSnap = this.lastNonzeroPosMs >= END_LATCH_ABRUPT_STOP_MIN_POS_MS;
        if (this._isNearLyricsEnd() || abruptStopSnap) {
          this.endLatchedPosMs = this.lastNonzeroPosMs;
        }
      } else if (frozenPos > 1500) {
        this.lastNonzeroPosMs = frozenPos;
        this.endLatchedPosMs = null;
      }

      this.anchorPosMs = frozenPos;
      this.anchorNowMs = now;
      this.durationMs = durationMs;
      this.playing = false;
      this.playbackRate = incomingRate;
      this.rateScale = 1;
      this.anchorCalibrated = false;
      this.startupBufferingHold = false;
      if (incomingUniv) this.lastTimelineUpdatedUniv = incomingUniv;

      const effectivePos = this.endLatchedPosMs !== null ? this.endLatchedPosMs : frozenPos;
      this.pausedAcousticLatencyMs = effectivePos > 0
        ? (this.lastPlayingAcousticLatencyMs || this._acousticLatencyBaselineMs)
        : null;
      this.lastRawPosMs = incomingPos;
      this.wasPlaying = false;
      snapped = true;
      resetWordClamps = true;
    } else if (!prevPlaying && incomingPlaying) {
      this.endLatchedPosMs = null;
      this.pausedAcousticLatencyMs = null;
      this.postResumeSyncUntilMs = now + POST_RESUME_SYNC_WINDOW_MS;

      if (positionCalibrated !== true && Math.abs(incomingPos - this.anchorPosMs) <= RESUME_UNCALIBRATED_KEEP_TOLERANCE_MS) {
        this.anchorCalibrated = false;
        snapped = false;
      } else {
        this.anchorPosMs = incomingPos;
        this.anchorCalibrated = positionCalibrated === true;
        snapped = true;
      }

      this.anchorNowMs = now;
      this.durationMs = durationMs;
      this.playing = true;
      this.playbackRate = incomingRate;
      this.rateScale = 1;
      this.startupBufferingHold = positionCalibrated === false
        && this.anchorPosMs <= STARTUP_BUFFERING_MAX_POS_MS;
      if (incomingUniv) this.lastTimelineUpdatedUniv = incomingUniv;

      if (!this.startupBufferingHold) {
        const floored = this._applyStartupFloor(this.anchorPosMs, true, now);
        if (floored > this.anchorPosMs) {
          this.anchorPosMs = floored;
        }
      }
      if (this.anchorPosMs > 50 || this.lastNonzeroPosMs <= 1500) {
        this.lastNonzeroPosMs = this.anchorPosMs;
      }
      if (this.anchorPosMs > 0) {
        this.lastPlayingAcousticLatencyMs = this._acousticLatencyBaselineMs;
      }
      this.lastRawPosMs = incomingPos;
      this.wasPlaying = true;
      resetWordClamps = true;
    } else {
      const sameUniv = Boolean(incomingUniv && incomingUniv === this.lastTimelineUpdatedUniv);
      const delta = incomingPos - this.anchorPosMs;
      this.durationMs = durationMs;
      this.playbackRate = incomingRate;
      this.rateScale = 1;

      if (this.endLatchedPosMs !== null) {
        if (incomingPos > 1500) {
          this.endLatchedPosMs = null;
          this.anchorPosMs = incomingPos;
          this.anchorNowMs = now;
          this.anchorCalibrated = positionCalibrated === true;
          this.lastNonzeroPosMs = incomingPos;
          snapped = true;
          resetWordClamps = true;
        } else if (
          !sameUniv
          && incomingPos > 50
          && this.lastRawPosMs >= 0
          && Math.abs(incomingPos - this.lastRawPosMs) > 50
        ) {
          this.endLatchedPosMs = null;
          this.anchorPosMs = incomingPos;
          this.anchorNowMs = now;
          this.anchorCalibrated = positionCalibrated === true;
          this.lastNonzeroPosMs = incomingPos;
          snapped = true;
          resetWordClamps = true;
        }
      } else if (incomingPos <= END_LATCH_RESET_MAX_POS_MS && this._isNearLyricsEnd()) {
        this.endLatchedPosMs = this.lastNonzeroPosMs;
        this.anchorPosMs = incomingPos;
        this.anchorNowMs = now;
      } else if (sameUniv || Math.abs(delta) <= PAUSED_JITTER_TOLERANCE_MS) {
      } else {
        this.anchorPosMs = incomingPos;
        this.anchorNowMs = now;
        this.anchorCalibrated = positionCalibrated === true;
        this.lastNonzeroPosMs = incomingPos;
        snapped = true;
        resetWordClamps = true;
      }

      if (incomingUniv) this.lastTimelineUpdatedUniv = incomingUniv;
      const effectivePos = this.endLatchedPosMs !== null ? this.endLatchedPosMs : this.anchorPosMs;
      if (this.pausedAcousticLatencyMs === null && effectivePos > 0) {
        this.pausedAcousticLatencyMs = this.lastPlayingAcousticLatencyMs || this._acousticLatencyBaselineMs;
      }
      this.lastRawPosMs = incomingPos;
      this.wasPlaying = false;
    }

    return {
      positionMs: this.positionAt(now),
      durationMs: this.durationMs,
      playing: this.playing,
      playbackRate: this.playbackRate * this.rateScale,
      snapped,
      seekDetected: false,
      resetWordClamps,
      pauseResumeToggled,
      endLatched: this.endLatchedPosMs !== null
    };
  }

  positionAt(nowMs = 0) {
    const now = Number.isFinite(nowMs) ? nowMs : 0;
    if (!this.playing && this.endLatchedPosMs !== null) {
      return this.durationMs > 0
        ? Math.min(this.durationMs, this.endLatchedPosMs)
        : this.endLatchedPosMs;
    }
    if (this.playing) {
      if (this.startupBufferingHold) {
        return this.anchorPosMs;
      }
      const live = this._rawPositionAt(now, this.durationMs);
      const floored = this._applyStartupFloor(live, true, now);
      if (floored > 50 || this.lastNonzeroPosMs <= 1500) {
        this.lastNonzeroPosMs = floored;
      }
      if (floored > 0) {
        this.lastPlayingAcousticLatencyMs = this._acousticLatencyBaselineMs;
      }
      return floored;
    }
    return this.durationMs > 0
      ? Math.min(this.durationMs, this.anchorPosMs)
      : this.anchorPosMs;
  }

  lyricPositionAt(nowMs = 0, delayMs = 0) {
    const pos = this.positionAt(nowMs);
    let acousticLatencyMs = 0;
    if (pos > 0) {
      acousticLatencyMs = this.playing
        ? this._acousticLatencyBaselineMs
        : (this.pausedAcousticLatencyMs ?? this._acousticLatencyBaselineMs);
    }
    const compensated = Math.max(0, pos - acousticLatencyMs);
    return applyLyricDelay(compensated, delayMs);
  }
}

export function createPlaybackClockController(options = {}) {
  return new PlaybackClockController(options);
}
