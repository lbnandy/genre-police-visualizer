'use strict';

const TICKS_PER_SEC = 10_000_000n;
const ROLLOVER_IPC_COMP_MAX_MS = 295;
const ROLLOVER_MAX_POLL_GAP_MS = 1500;
const SEEK_TOLERANCE_MS = 2200;
const DRIFT_REANCHOR_MS = 50;
const MAX_EXTRAPOLATION_AGE_MS = 1_800_000;

function normalizeTimelineUniv(value) {
  if (value == null) return '0';
  const text = String(value).trim();
  if (!text || text === '0' || !/^-?\d+$/.test(text)) return '0';
  return text;
}

function parseRawTicks(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'bigint') return value >= 0n ? value : 0n;
  const text = String(value).trim();
  if (!/^-?\d+$/.test(text)) return null;
  try {
    const parsed = BigInt(text);
    return parsed >= 0n ? parsed : 0n;
  } catch {
    return null;
  }
}

function buildTrackKey(sample) {
  const title = String(sample?.title || '').trim();
  if (!title) return '';
  const artist = String(sample?.artist || sample?.albumArtist || '').trim();
  const album = String(sample?.album || '').trim();
  return `${artist}::${title}::${album}`.toLowerCase();
}

function clampPositionMs(posMs, durationMs) {
  const clean = Number.isFinite(posMs) ? Math.max(0, posMs) : 0;
  return durationMs > 0 ? Math.min(durationMs, clean) : clean;
}

class SmtcTimelineSynchronizer {
  constructor() {
    this.reset();
  }

  reset() {
    this.trackKey = '';
    this.wasPlaying = false;
    this.lastPlaybackRate = 1.0;
    this.prevRawTicks = null;
    this.prevSampledAtMs = null;
    this.prevEmittedPosMs = null;
    this.hasCal = false;
    this.calTrusted = false;
    this.calBaseMs = 0;
    this.calAnchorMs = null;
    this.pausedPosMs = null;
    this.resumeStaleTlUniv = null;
    this.lastSongTimelineUniv = '0';
    this.prevSongTimelineUniv = '0';
    this.syntheticTimelineId = 0n;
  }

  _nextSyntheticId() {
    this.syntheticTimelineId += 1n;
    return this.syntheticTimelineId.toString();
  }

  _clearCalibration() {
    this.hasCal = false;
    this.calTrusted = false;
    this.calAnchorMs = null;
  }

  _latchPausePosition(rawPosMs, sampledAtMs) {
    let frozen = rawPosMs;
    if (this.hasCal && this.calAnchorMs !== null) {
      const elapsed = Math.max(0, sampledAtMs - this.calAnchorMs);
      const pred = this.calBaseMs + elapsed * this.lastPlaybackRate;
      if (Math.abs(pred - rawPosMs) <= SEEK_TOLERANCE_MS) {
        frozen = pred;
      }
    }
    this.pausedPosMs = frozen;
    this.calTrusted = false;
    this._nextSyntheticId();
    return frozen;
  }

  _resumeFromPause(rawPosMs, tlUniv, sampledAtMs) {
    this.resumeStaleTlUniv = tlUniv !== '0' ? tlUniv : null;
    const frozen = this.pausedPosMs !== null ? this.pausedPosMs : rawPosMs;
    this.pausedPosMs = null;
    this.calBaseMs = frozen;
    this.calAnchorMs = sampledAtMs;
    this.hasCal = true;
    this.calTrusted = true;
    this._nextSyntheticId();
  }

  processSample(sample = {}, nowMs = Date.now()) {
    const sampledAtMs = Number.isFinite(Number(sample.sampledAtMs)) && Number(sample.sampledAtMs) > 0
      ? Number(sample.sampledAtMs)
      : (Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now());
    const status = String(sample.status || (sample.playing ? 'Playing' : 'NoSession'));
    const isPlaying = sample.playing === true || status === 'Playing';
    const rawRate = Number(sample.playbackRate);
    const playbackRate = Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1.0;
    const durationMs = Math.max(0, Math.floor(Number(sample.durationMs) || 0));
    const tlUniv = normalizeTimelineUniv(sample.timelineUpdatedUniv);
    const timelineUpdatedAtMs = Number.isFinite(Number(sample.timelineUpdatedAtMs)) && Number(sample.timelineUpdatedAtMs) > 0
      ? Number(sample.timelineUpdatedAtMs)
      : 0;

    let rawTicks = parseRawTicks(sample.rawPositionTicks);
    let rawPosMs = 0;
    if (rawTicks !== null) {
      rawPosMs = Number(rawTicks) / 10_000;
    } else if (Number.isFinite(Number(sample.rawPositionMs))) {
      rawPosMs = Math.max(0, Number(sample.rawPositionMs));
      rawTicks = BigInt(Math.round(rawPosMs * 10_000));
    } else {
      rawPosMs = Math.max(0, Number(sample.positionMs) || 0);
    }

    const incomingTrackKey = buildTrackKey(sample);
    if (!incomingTrackKey) {
      if (this.trackKey) {
        this.prevSongTimelineUniv = this.lastSongTimelineUniv;
      }
      this.trackKey = '';
      this.wasPlaying = false;
      this.prevRawTicks = null;
      this.prevSampledAtMs = sampledAtMs;
      this.prevEmittedPosMs = 0;
      this._clearCalibration();
      this.pausedPosMs = null;
      this.resumeStaleTlUniv = null;
      return {
        playing: false,
        status,
        positionMs: 0,
        durationMs: 0,
        playbackRate: 1,
        timelineAgeMs: 0,
        sampledAtMs,
        positionCalibrated: false,
        timelineUpdatedUniv: '0',
        seekDetected: false
      };
    }

    let trackJustChanged = false;
    if (incomingTrackKey !== this.trackKey) {
      if (this.trackKey) {
        this.prevSongTimelineUniv = this.lastSongTimelineUniv;
      }
      this.trackKey = incomingTrackKey;
      this.prevRawTicks = rawTicks;
      this.prevSampledAtMs = sampledAtMs;
      this.prevEmittedPosMs = null;
      this._clearCalibration();
      this.pausedPosMs = null;
      this.resumeStaleTlUniv = null;
      this.wasPlaying = isPlaying;
      this._nextSyntheticId();
      trackJustChanged = true;
    }

    // Cross-track stale timeline guard: MediaProperties updated to Song B before
    // TimelineProperties updated from Song A.
    if (tlUniv !== '0' && tlUniv === this.prevSongTimelineUniv) {
      this.prevSampledAtMs = sampledAtMs;
      return {
        playing: isPlaying,
        status,
        positionMs: 0,
        durationMs: 0,
        playbackRate,
        timelineAgeMs: 0,
        sampledAtMs,
        positionCalibrated: false,
        timelineUpdatedUniv: tlUniv,
        seekDetected: false
      };
    }

    if (tlUniv !== '0') {
      this.lastSongTimelineUniv = tlUniv;
      this.prevSongTimelineUniv = '0';
    }

    const isWholeSecond = rawTicks !== null && (rawTicks % TICKS_PER_SEC) === 0n;
    const rawTimelineAgeMs = timelineUpdatedAtMs > 0
      ? Math.max(0, Math.round(sampledAtMs - timelineUpdatedAtMs))
      : Math.max(0, Math.floor(Number(sample.timelineAgeMs) || 0));

    let outPosMs = rawPosMs;
    let outUniv = tlUniv;
    let outCal = false;
    let seekDetected = false;

    if (!isPlaying) {
      this.resumeStaleTlUniv = null;
      if (this.wasPlaying && !trackJustChanged) {
        this._latchPausePosition(rawPosMs, sampledAtMs);
      }

      if (this.pausedPosMs !== null) {
        if (Math.abs(this.pausedPosMs - rawPosMs) > SEEK_TOLERANCE_MS) {
          this.pausedPosMs = rawPosMs;
          this._clearCalibration();
          outUniv = this._nextSyntheticId();
          outPosMs = rawPosMs;
          outCal = rawTicks !== null && !isWholeSecond;
          seekDetected = true;
        } else {
          outPosMs = this.pausedPosMs;
          outUniv = this.syntheticTimelineId.toString();
          outCal = true;
        }
      } else {
        outPosMs = rawPosMs;
        outUniv = tlUniv;
        outCal = rawTicks !== null && !isWholeSecond;
      }
    } else {
      if (!this.wasPlaying && !trackJustChanged) {
        this._resumeFromPause(rawPosMs, tlUniv, sampledAtMs);
      } else {
        this.pausedPosMs = null;
      }

      let staleTlActive = false;
      if (this.resumeStaleTlUniv !== null) {
        const tlChanged = tlUniv !== '0' && tlUniv !== this.resumeStaleTlUniv;
        const posChanged = this.prevRawTicks !== null && rawTicks !== null && rawTicks !== this.prevRawTicks;
        if (tlChanged || posChanged) {
          const stillSameTl = tlUniv === this.resumeStaleTlUniv;
          this.resumeStaleTlUniv = null;
          if (tlChanged && !isWholeSecond) {
            this._clearCalibration();
          }
          staleTlActive = stillSameTl;
        } else {
          staleTlActive = true;
        }
      }

      if (!staleTlActive && rawTicks !== null && !trackJustChanged) {
        if (isWholeSecond) {
          const pollDeltaMs = this.prevSampledAtMs !== null
            ? Math.max(0, sampledAtMs - this.prevSampledAtMs)
            : Infinity;
          const tickDelta = this.prevRawTicks !== null ? (rawTicks - this.prevRawTicks) : null;

          if (this.wasPlaying && tickDelta === TICKS_PER_SEC && pollDeltaMs <= ROLLOVER_MAX_POLL_GAP_MS) {
            // Clean +1.000s rollover on a whole-second player: phase-lock with
            // half-poll + WinRT IPC latency compensation (capped at 295ms).
            const compMs = Math.min(ROLLOVER_IPC_COMP_MAX_MS, Math.round(pollDeltaMs * 0.5) + 140);
            const newCalMs = rawPosMs + compMs;
            let driftExceeds = true;
            if (this.hasCal && this.calTrusted && this.calAnchorMs !== null) {
              const pred = this.calBaseMs + Math.max(0, sampledAtMs - this.calAnchorMs) * playbackRate;
              driftExceeds = Math.abs(newCalMs - pred) > DRIFT_REANCHOR_MS;
            }
            this.calBaseMs = newCalMs;
            this.calAnchorMs = sampledAtMs;
            this.hasCal = true;
            this.calTrusted = true;
            if (driftExceeds) this._nextSyntheticId();
          } else if (this.wasPlaying && tickDelta !== null && tickDelta !== 0n && tickDelta !== TICKS_PER_SEC) {
            const jumpMs = Number(tickDelta) / 10_000;
            if (tickDelta < 0n || Math.abs(jumpMs) > SEEK_TOLERANCE_MS) {
              seekDetected = true;
            }
            if (tickDelta < 0n || Math.abs(jumpMs) >= 1000) {
              this._clearCalibration();
              this._nextSyntheticId();
            }
          }
        } else {
          this._clearCalibration();
        }
      }

      let calFresh = this.hasCal && this.calTrusted && this.calAnchorMs !== null;
      if (calFresh) {
        const candCal = this.calBaseMs + Math.max(0, sampledAtMs - this.calAnchorMs) * playbackRate;
        if (!staleTlActive
          && tlUniv !== '0'
          && this.prevRawTicks !== null
          && rawTicks !== null
          && this.prevRawTicks !== rawTicks
          && Math.abs(candCal - rawPosMs) > SEEK_TOLERANCE_MS) {
          this._clearCalibration();
          calFresh = false;
          seekDetected = true;
        } else {
          outPosMs = candCal;
          outUniv = this.syntheticTimelineId.toString();
          outCal = true;
        }
      }

      if (!calFresh) {
        outPosMs = rawPosMs;
        if (!staleTlActive && rawTicks !== null && (timelineUpdatedAtMs > 0 || tlUniv !== '0')) {
          if (rawTimelineAgeMs >= 0 && rawTimelineAgeMs < MAX_EXTRAPOLATION_AGE_MS) {
            outPosMs += rawTimelineAgeMs * playbackRate;
          }
        }
        if (this.wasPlaying && !trackJustChanged && this.prevEmittedPosMs !== null && !isWholeSecond) {
          const dt = Math.max(0, sampledAtMs - (this.prevSampledAtMs ?? sampledAtMs));
          const expected = this.prevEmittedPosMs + dt * playbackRate;
          if (Math.abs(outPosMs - expected) > SEEK_TOLERANCE_MS) {
            seekDetected = true;
          }
        }
        outUniv = tlUniv;
        outCal = rawTicks !== null && !isWholeSecond && !staleTlActive;
      }
    }

    const finalPosMs = Math.round(clampPositionMs(outPosMs, durationMs));
    this.prevRawTicks = rawTicks;
    this.prevSampledAtMs = sampledAtMs;
    this.prevEmittedPosMs = finalPosMs;
    this.wasPlaying = isPlaying;
    this.lastPlaybackRate = playbackRate;

    return {
      playing: isPlaying,
      status,
      positionMs: finalPosMs,
      durationMs,
      playbackRate,
      timelineAgeMs: isPlaying ? rawTimelineAgeMs : 0,
      sampledAtMs,
      positionCalibrated: outCal,
      timelineUpdatedUniv: outUniv,
      seekDetected
    };
  }
}

module.exports = {
  SmtcTimelineSynchronizer,
  TICKS_PER_SEC,
  ROLLOVER_IPC_COMP_MAX_MS,
  SEEK_TOLERANCE_MS,
  MAX_EXTRAPOLATION_AGE_MS
};
