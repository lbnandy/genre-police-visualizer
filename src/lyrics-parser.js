'use strict';

const {
  isCjkChar,
  isAlphanumericChar,
  isCreditOrMetaLine
} = require('./lyrics-matcher');

const TTML_MELISMA_MIN_DUR_SEC = 0.75;
const AUTO_EMPH_CJK_MIN_DUR_SEC = 1.35;
const AUTO_EMPH_CJK_MAX_DUR_SEC = 12.0;
const AUTO_EMPH_LATIN_MIN_DUR_SEC = 1.45;
const AUTO_EMPH_LATIN_MIN_ALPHA_LEN = 2;
const AUTO_EMPH_LATIN_MAX_ALPHA_LEN = 8;
const AUTO_EMPH_LATIN_MIN_AVG_CHAR_SEC = 0.30;
const AUTO_EMPH_LINE_END_SILENCE_GUARD_SEC = 4.5;

const ALPHA_RE = /\p{L}/u;
const WS_RE = /\s/;

const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const U64_MASK = 0xffffffffffffffffn;

function parseTimestampSec(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;

  let val = null;
  if (s.endsWith('ms')) {
    const n = Number(s.slice(0, -2).trim());
    if (Number.isFinite(n)) val = n / 1000;
  } else if (s.endsWith('s')) {
    const n = Number(s.slice(0, -1).trim());
    if (Number.isFinite(n)) val = n;
  } else {
    const parts = s.split(':');
    if (parts.length === 1) {
      const n = Number(parts[0]);
      if (Number.isFinite(n)) val = n;
    } else if (parts.length === 2) {
      const m = Number(parts[0]);
      const sec = Number(parts[1]);
      if (Number.isFinite(m) && Number.isFinite(sec) && m >= 0 && sec >= 0) {
        val = m * 60 + sec;
      }
    } else if (parts.length === 3) {
      const h = Number(parts[0]);
      const m = Number(parts[1]);
      const sec = Number(parts[2]);
      if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(sec)
        && h >= 0 && m >= 0 && sec >= 0) {
        val = h * 3600 + m * 60 + sec;
      }
    } else if (parts.length === 4) {
      // W3C TTML HH:MM:SS:FF frame-qualified clock time (30fps nominal)
      const h = Number(parts[0]);
      const m = Number(parts[1]);
      const sec = Number(parts[2]);
      const frames = Number(parts[3]);
      if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(sec) && Number.isFinite(frames)
        && h >= 0 && m >= 0 && sec >= 0 && frames >= 0) {
        val = h * 3600 + m * 60 + sec + frames / 30;
      }
    }
  }

  return Number.isFinite(val) && val >= 0 ? val : null;
}

function parseTimestampMs(raw) {
  const sec = parseTimestampSec(raw);
  return sec === null ? null : Math.max(0, Math.round(sec * 1000));
}

function toMs(sec) {
  return Math.max(0, Math.round((Number(sec) || 0) * 1000));
}

function unescapeXmlEntities(input) {
  return String(input ?? '')
    .replaceAll('&apos;', "'")
    .replaceAll('&#39;', "'")
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

function extractXmlAttr(tagHead, attrName) {
  if (!tagHead || !attrName || tagHead.length <= attrName.length) return null;
  let searchFrom = 0;
  while (searchFrom < tagHead.length) {
    const idx = tagHead.indexOf(attrName, searchFrom);
    if (idx < 0) return null;
    const afterName = idx + attrName.length;
    searchFrom = afterName;

    const prevCh = idx === 0 ? ' ' : tagHead[idx - 1];
    if (!' \t\r\n<"\'/'.includes(prevCh)) continue;

    let cur = afterName;
    while (cur < tagHead.length && ' \t\r\n'.includes(tagHead[cur])) cur += 1;
    if (cur >= tagHead.length || tagHead[cur] !== '=') continue;
    cur += 1;
    while (cur < tagHead.length && ' \t\r\n'.includes(tagHead[cur])) cur += 1;
    if (cur >= tagHead.length) return null;
    const quote = tagHead[cur];
    if (quote !== '"' && quote !== "'") continue;
    const valStart = cur + 1;
    const valEnd = tagHead.indexOf(quote, valStart);
    if (valEnd >= 0) {
      return tagHead.slice(valStart, valEnd);
    }
  }
  return null;
}

function stripAllXmlTags(raw) {
  let out = '';
  let inTag = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '<') inTag = true;
    else if (ch === '>') inTag = false;
    else if (!inTag) out += ch;
  }
  return unescapeXmlEntities(out);
}

function isCombiningOrModifier(ch) {
  if (!ch) return false;
  const cp = ch.codePointAt(0);
  return (cp >= 0x0300 && cp <= 0x036f)
    || (cp >= 0x1ab0 && cp <= 0x1aff)
    || (cp >= 0x1dc0 && cp <= 0x1dff)
    || (cp >= 0x20d0 && cp <= 0x20ff)
    || (cp >= 0xfe00 && cp <= 0xfe0f)
    || (cp >= 0xfe20 && cp <= 0xfe2f)
    || cp === 0x200d;
}

function isTtmlSpanOpenTag(tag) {
  if (tag.length < 6 || tag[0] !== '<') return false;
  if (tag.slice(1, 5).toLowerCase() !== 'span') return false;
  return ' \t\r\n>/'.includes(tag[5]);
}

function isTtmlSpanCloseTag(tag) {
  if (tag.length < 7 || tag[0] !== '<' || tag[1] !== '/') return false;
  if (tag.slice(2, 6).toLowerCase() !== 'span') return false;
  return ' \t\r\n>'.includes(tag[6]);
}

function isSelfClosingXmlTag(tag) {
  return tag.trimEnd().endsWith('/>');
}

function attrsHaveExplicitEmphasis(attrs, emphStyleIds) {
  if (!attrs) return false;
  const lowerAttrs = attrs.toLowerCase();
  if (lowerAttrs.includes('emphasis')) {
    const explicitNone = (extractXmlAttr(attrs, 'tts:textEmphasis')
      ?? extractXmlAttr(attrs, 'textEmphasis')
      ?? '').trim().toLowerCase() === 'none';
    if (!explicitNone) return true;
  }
  const fontStyle = (extractXmlAttr(attrs, 'tts:fontStyle')
    ?? extractXmlAttr(attrs, 'fontStyle')
    ?? '').trim().toLowerCase();
  if (fontStyle === 'italic' || fontStyle === 'oblique') return true;

  const fontWeight = (extractXmlAttr(attrs, 'tts:fontWeight')
    ?? extractXmlAttr(attrs, 'fontWeight')
    ?? '').trim().toLowerCase();
  if (fontWeight === 'bold' || fontWeight === 'bolder') return true;
  const numericWeight = Number(fontWeight);
  if (Number.isFinite(numericWeight) && numericWeight >= 600) return true;

  const role = (extractXmlAttr(attrs, 'ttm:role') ?? '').trim().toLowerCase();
  if (role === 'x-emphasis') return true;

  if (emphStyleIds && emphStyleIds.length > 0) {
    const styleVal = extractXmlAttr(attrs, 'style');
    if (styleVal) {
      const tokens = styleVal.trim().split(/\s+/);
      if (tokens.some((tok) => emphStyleIds.includes(tok))) return true;
    }
  }
  return false;
}

function normalizeInterSpanXmlText(raw) {
  const unescaped = unescapeXmlEntities(raw);
  let norm = '';
  let prevWs = false;
  for (const ch of unescaped) {
    if (WS_RE.test(ch)) {
      if (!prevWs) {
        norm += ' ';
        prevWs = true;
      }
    } else {
      prevWs = false;
      norm += ch;
    }
  }
  return norm;
}

function stripTtmlAuxRoleSpans(fragment) {
  let cleaned = '';
  let cursor = 0;
  while (cursor < fragment.length) {
    const openIdx = fragment.indexOf('<span', cursor);
    if (openIdx < 0) {
      cleaned += fragment.slice(cursor);
      break;
    }
    cleaned += fragment.slice(cursor, openIdx);
    const gtIdx = fragment.indexOf('>', openIdx);
    if (gtIdx < 0) {
      cleaned += fragment.slice(openIdx);
      break;
    }
    const head = fragment.slice(openIdx, gtIdx + 1);
    const role = extractXmlAttr(head, 'ttm:role') ?? extractXmlAttr(head, 'role') ?? '';
    if (role === 'x-translation' || role === 'x-roman') {
      if (isSelfClosingXmlTag(head)) {
        cursor = gtIdx + 1;
        continue;
      }
      let depth = 1;
      let scan = gtIdx + 1;
      while (scan < fragment.length) {
        const subLt = fragment.indexOf('<', scan);
        if (subLt < 0) {
          scan = fragment.length;
          break;
        }
        const subGt = fragment.indexOf('>', subLt);
        if (subGt < 0) {
          scan = fragment.length;
          break;
        }
        const subTag = fragment.slice(subLt, subGt + 1);
        if (isTtmlSpanOpenTag(subTag)) {
          if (!isSelfClosingXmlTag(subTag)) depth += 1;
        } else if (isTtmlSpanCloseTag(subTag)) {
          depth -= 1;
          if (depth === 0) {
            scan = subGt + 1;
            break;
          }
        }
        scan = subGt + 1;
      }
      cursor = scan;
    } else {
      cleaned += head;
      cursor = gtIdx + 1;
    }
  }
  return cleaned;
}

function isMelismaWordPieceSyllable(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return false;
  let hasAlnum = false;
  for (const ch of trimmed) {
    if (WS_RE.test(ch) || isCjkChar(ch)) return false;
    if (isAlphanumericChar(ch)) hasAlnum = true;
  }
  return hasAlnum;
}

function isWordJoinPunct(ch) {
  return ch === "'" || ch === '’' || ch === '-';
}

function isPureWordJoinPunctSyllable(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return false;
  for (const ch of trimmed) {
    if (!isWordJoinPunct(ch)) return false;
  }
  return true;
}

function canJoinRawSyllablesWithoutWs(prevText, nextText) {
  const prevChars = Array.from(String(prevText ?? ''));
  const nextChars = Array.from(String(nextText ?? ''));
  if (!prevChars.length || !nextChars.length) return false;
  const prevLast = prevChars[prevChars.length - 1];
  const nextFirst = nextChars[0];
  if (WS_RE.test(prevLast) || WS_RE.test(nextFirst)) return false;
  if (isCjkChar(prevLast) || isCjkChar(nextFirst)) return false;
  const prevOk = isAlphanumericChar(prevLast) || isWordJoinPunct(prevLast);
  const nextOk = isAlphanumericChar(nextFirst) || isWordJoinPunct(nextFirst);
  return prevOk && nextOk;
}

function markTtmlMelismaExplicitEmphasis(syllables) {
  const n = syllables.length;
  let i = 0;
  while (i < n) {
    if (!isMelismaWordPieceSyllable(syllables[i].text)) {
      i += 1;
      continue;
    }
    const start = i;
    let end = i;
    let nonPunctCount = 1;
    while (end + 1 < n) {
      const prevTxt = syllables[end].text;
      const nextTxt = syllables[end + 1].text;
      if (!canJoinRawSyllablesWithoutWs(prevTxt, nextTxt)) break;
      if (isMelismaWordPieceSyllable(nextTxt)) {
        end += 1;
        nonPunctCount += 1;
      } else if (isPureWordJoinPunctSyllable(nextTxt)) {
        end += 1;
      } else {
        break;
      }
    }
    let effEnd = end;
    while (effEnd > start && !isMelismaWordPieceSyllable(syllables[effEnd].text)) {
      effEnd -= 1;
    }
    if (nonPunctCount >= 2) {
      let firstStart = Infinity;
      let lastEnd = -Infinity;
      for (let k = start; k <= effEnd; k += 1) {
        if (syllables[k].startSec < firstStart) firstStart = syllables[k].startSec;
        if (syllables[k].endSec > lastEnd) lastEnd = syllables[k].endSec;
      }
      const mergedDur = lastEnd - firstStart;
      if (Number.isFinite(mergedDur) && mergedDur >= TTML_MELISMA_MIN_DUR_SEC && mergedDur <= 30.0) {
        for (let k = start; k <= effEnd; k += 1) {
          syllables[k].isExplicitEmphasis = true;
          syllables[k].isSustained = true;
        }
      }
    }
    i = end + 1;
  }
}

function recomputeUtf16OffsetsAndEmphasis(syllables, allowAutoSustained = true) {
  let rebuilt = '';
  let u16Cursor = 0;
  let lastNonEmptyIdx = -1;
  for (let i = syllables.length - 1; i >= 0; i -= 1) {
    if (syllables[i].text.trim()) {
      lastNonEmptyIdx = i;
      break;
    }
  }

  for (let idx = 0; idx < syllables.length; idx += 1) {
    const syl = syllables[idx];
    const u16Len = syl.text.length;
    syl.utf16Start = u16Cursor;
    syl.utf16Len = u16Len;

    if (allowAutoSustained) {
      const dur = syl.endSec - syl.startSec;
      const isLineEndTrailing = lastNonEmptyIdx === idx;
      const maxDur = isLineEndTrailing
        ? AUTO_EMPH_LINE_END_SILENCE_GUARD_SEC
        : AUTO_EMPH_CJK_MAX_DUR_SEC;
      const trimmed = syl.text.trim();
      let cjkChars = 0;
      let nonCjkAlphaChars = 0;
      let hasWs = false;
      for (const ch of trimmed) {
        if (WS_RE.test(ch)) hasWs = true;
        if (isCjkChar(ch)) cjkChars += 1;
        else if (ALPHA_RE.test(ch)) nonCjkAlphaChars += 1;
      }
      let sustainedByDur = false;
      if (Number.isFinite(dur) && dur > 0 && dur <= maxDur) {
        if (cjkChars === 1 && nonCjkAlphaChars === 0) {
          sustainedByDur = dur >= AUTO_EMPH_CJK_MIN_DUR_SEC;
        } else if (cjkChars === 0
          && nonCjkAlphaChars >= AUTO_EMPH_LATIN_MIN_ALPHA_LEN
          && nonCjkAlphaChars <= AUTO_EMPH_LATIN_MAX_ALPHA_LEN) {
          const avgCharDur = dur / nonCjkAlphaChars;
          sustainedByDur = !hasWs
            && dur >= AUTO_EMPH_LATIN_MIN_DUR_SEC
            && avgCharDur >= AUTO_EMPH_LATIN_MIN_AVG_CHAR_SEC;
        }
      }
      syl.isSustained = Boolean(syl.isExplicitEmphasis || syl.isSustained || sustainedByDur);
    } else {
      syl.isSustained = Boolean(syl.isExplicitEmphasis);
    }

    rebuilt += syl.text;
    u16Cursor += u16Len;
  }

  return rebuilt;
}

function parseTtmlInlineSpansEx(fragment, inheritedEmph, emphStyleIds) {
  const out = [];
  const stack = [];
  let pendingPrefix = '';
  let pendingInterText = '';

  const flushInterText = () => {
    if (!pendingInterText) return;
    if (out.length > 0) {
      out[out.length - 1].text += pendingInterText;
    }
    pendingInterText = '';
  };

  let pos = 0;
  while (pos < fragment.length) {
    if (fragment.startsWith('<!--', pos)) {
      const endIdx = fragment.indexOf('-->', pos + 4);
      if (endIdx < 0) break;
      pos = endIdx + 3;
      continue;
    }
    const nextLt = fragment.indexOf('<', pos);
    const textEnd = nextLt >= 0 ? nextLt : fragment.length;
    if (textEnd > pos) {
      const rawChunk = fragment.slice(pos, textEnd);
      const inSkip = stack.length > 0 && stack[stack.length - 1].skipSubtree;
      if (!inSkip) {
        const topEmph = stack.length > 0 ? stack[stack.length - 1].emph : inheritedEmph;
        let activeTimedIdx = -1;
        for (let k = stack.length - 1; k >= 0; k -= 1) {
          if (stack[k].timing !== null) {
            activeTimedIdx = k;
            break;
          }
        }
        if (activeTimedIdx >= 0 && !stack[activeTimedIdx].emittedChildSyllable) {
          const unescaped = unescapeXmlEntities(rawChunk);
          if (unescaped) {
            if (topEmph && unescaped.trim()) {
              stack[activeTimedIdx].childUntimedEmph = true;
            }
            stack[activeTimedIdx].ownText += unescaped;
          }
        } else {
          const norm = normalizeInterSpanXmlText(rawChunk);
          if (norm) {
            if (out.length > 0) {
              pendingInterText += norm;
            } else {
              const lead = norm.trimStart();
              if (lead) pendingPrefix += lead;
            }
          }
        }
      }
      pos = textEnd;
      continue;
    }

    const gtIdx = fragment.indexOf('>', pos);
    if (gtIdx < 0) break;
    const tagEnd = gtIdx + 1;
    const tag = fragment.slice(pos, tagEnd);
    pos = tagEnd;

    if (isTtmlSpanOpenTag(tag)) {
      if (isSelfClosingXmlTag(tag)) continue;
      const attrs = tag.slice(5, tag.length - 1);
      const parentSkip = stack.length > 0 && stack[stack.length - 1].skipSubtree;
      const role = extractXmlAttr(attrs, 'ttm:role') ?? extractXmlAttr(attrs, 'role') ?? '';
      const skipSubtree = parentSkip || role === 'x-translation' || role === 'x-bg' || role === 'x-roman';
      const parentEmph = stack.length > 0 ? stack[stack.length - 1].emph : inheritedEmph;
      const selfEmph = !skipSubtree && attrsHaveExplicitEmphasis(attrs, emphStyleIds);
      const emph = parentEmph || selfEmph;
      let timing = null;
      if (!skipSubtree) {
        const b = parseTimestampSec(extractXmlAttr(attrs, 'begin'));
        if (b !== null) {
          let e = parseTimestampSec(extractXmlAttr(attrs, 'end'));
          if (e === null) {
            const d = parseTimestampSec(extractXmlAttr(attrs, 'dur'));
            if (d !== null && Number.isFinite(b + d)) e = b + d;
          }
          if (e === null) e = b + 0.22;
          timing = [b, Math.max(e, b + 0.03)];
        }
      }
      if (timing !== null) flushInterText();
      stack.push({
        emph,
        skipSubtree,
        timing,
        emittedChildSyllable: false,
        ownText: '',
        childUntimedEmph: false
      });
    } else if (isTtmlSpanCloseTag(tag)) {
      const frame = stack.pop();
      if (frame && !frame.skipSubtree && !frame.emittedChildSyllable && frame.timing !== null) {
        const [b, e] = frame.timing;
        let txt = frame.ownText;
        if (pendingPrefix) {
          txt = pendingPrefix + txt;
          pendingPrefix = '';
        }
        if (txt) {
          flushInterText();
          const explicitEmph = Boolean(frame.emph || frame.childUntimedEmph);
          out.push({
            text: txt,
            startSec: b,
            endSec: e,
            utf16Start: 0,
            utf16Len: 0,
            isSustained: explicitEmph,
            isExplicitEmphasis: explicitEmph
          });
          for (const anc of stack) {
            if (anc.timing !== null) anc.emittedChildSyllable = true;
          }
        }
      }
    }
  }

  const tail = pendingInterText.trimEnd();
  if (tail && out.length > 0) {
    out[out.length - 1].text += tail;
  }
  return out;
}

function toPublicSyllable(syl) {
  const item = {
    text: syl.text,
    startMs: toMs(syl.startSec),
    endMs: Math.max(toMs(syl.startSec) + 1, toMs(syl.endSec))
  };
  if (syl.isSustained) item.isSustained = true;
  if (syl.isExplicitEmphasis) item.isExplicitEmphasis = true;
  return item;
}

function buildWordCjkUnitsFromSyllables(syllables) {
  if (!Array.isArray(syllables) || syllables.length === 0) return [];

  let fullText = '';
  const normSyls = [];
  let cursor = 0;
  for (let sylIdx = 0; sylIdx < syllables.length; sylIdx += 1) {
    const raw = syllables[sylIdx];
    const text = String(raw?.text ?? '');
    if (!text) continue;
    const startMs = Number.isFinite(Number(raw.startMs))
      ? Number(raw.startMs)
      : toMs(raw.startSec);
    const endMs = Number.isFinite(Number(raw.endMs))
      ? Number(raw.endMs)
      : toMs(raw.endSec);
    normSyls.push({
      sylIdx,
      text,
      startMs,
      endMs: Math.max(startMs + 30, endMs),
      u16Start: cursor,
      u16Len: text.length,
      isSustained: Boolean(raw.isSustained),
      isExplicitEmphasis: Boolean(raw.isExplicitEmphasis)
    });
    fullText += text;
    cursor += text.length;
  }
  if (!normSyls.length) return [];

  const atoms = [];
  let sawWs = true;

  for (const syl of normSyls) {
    const clusters = [];
    let relU16 = 0;
    for (const ch of syl.text) {
      const cu16 = ch.length;
      if (WS_RE.test(ch)) {
        sawWs = true;
        relU16 += cu16;
        continue;
      }
      if (isCombiningOrModifier(ch) && clusters.length > 0) {
        const last = clusters[clusters.length - 1];
        last.u16Len += cu16;
        last.txt += ch;
        relU16 += cu16;
        continue;
      }
      const cjk = isCjkChar(ch);
      const alnum = isAlphanumericChar(ch);
      const punct = !cjk && !alnum;
      const weight = (cjk || alnum) ? 1.0 : 0.25;
      clusters.push({
        relStart: relU16,
        u16Len: cu16,
        txt: ch,
        weight,
        precWs: sawWs,
        cjk,
        punct
      });
      sawWs = false;
      relU16 += cu16;
    }
    if (!clusters.length) continue;

    const spanDur = Math.max(30, syl.endMs - syl.startMs);
    let totalW = 0;
    for (const c of clusters) totalW += c.weight;
    totalW = Math.max(0.01, totalW);

    let accT = syl.startMs;
    for (const c of clusters) {
      const dt = spanDur * (c.weight / totalW);
      const cStart = accT;
      const cEnd = Math.max(cStart + 12, accT + dt);
      accT += dt;
      atoms.push({
        sylIdx: syl.sylIdx,
        u16Start: syl.u16Start + c.relStart,
        u16Len: c.u16Len,
        txt: c.txt,
        weight: c.weight,
        startMs: cStart,
        endMs: cEnd,
        isSustained: syl.isSustained,
        isExplicitEmphasis: syl.isExplicitEmphasis,
        precededByWs: c.precWs,
        isCjk: c.cjk,
        isPunctOnly: c.punct
      });
    }
  }

  const rawUnits = [];
  const unitAtomSpans = [];
  let lastWasCjk = false;

  const allPunctOnly = (str) => {
    for (const ch of str) {
      if (isAlphanumericChar(ch) || isCjkChar(ch)) return false;
    }
    return true;
  };

  for (const a of atoms) {
    if (a.isCjk) {
      const prev = rawUnits[rawUnits.length - 1];
      const attachOpenPunct = Boolean(
        prev
        && !lastWasCjk
        && !a.precededByWs
        && prev.u16Start + prev.u16Len === a.u16Start
        && allPunctOnly(prev.text)
      );
      if (attachOpenPunct) {
        prev.text += a.txt;
        prev.u16Len += a.u16Len;
        prev.endMs = Math.max(prev.endMs, a.endMs);
        prev.isSustained = prev.isSustained || a.isSustained;
        prev.isExplicitEmphasis = prev.isExplicitEmphasis || a.isExplicitEmphasis;
        unitAtomSpans[unitAtomSpans.length - 1].push(a);
      } else {
        rawUnits.push({
          text: a.txt,
          u16Start: a.u16Start,
          u16Len: a.u16Len,
          startMs: a.startMs,
          endMs: a.endMs,
          isSustained: a.isSustained,
          isExplicitEmphasis: a.isExplicitEmphasis
        });
        unitAtomSpans.push([a]);
      }
      lastWasCjk = true;
    } else if (a.isPunctOnly) {
      const prev = rawUnits[rawUnits.length - 1];
      const canAttach = Boolean(
        prev && !a.precededByWs && prev.u16Start + prev.u16Len === a.u16Start
      );
      if (canAttach) {
        prev.text += a.txt;
        prev.u16Len += a.u16Len;
        prev.endMs = Math.max(prev.endMs, a.endMs);
        prev.isSustained = prev.isSustained || a.isSustained;
        prev.isExplicitEmphasis = prev.isExplicitEmphasis || a.isExplicitEmphasis;
        unitAtomSpans[unitAtomSpans.length - 1].push(a);
      } else {
        rawUnits.push({
          text: a.txt,
          u16Start: a.u16Start,
          u16Len: a.u16Len,
          startMs: a.startMs,
          endMs: a.endMs,
          isSustained: a.isSustained,
          isExplicitEmphasis: a.isExplicitEmphasis
        });
        unitAtomSpans.push([a]);
        lastWasCjk = false;
      }
    } else {
      const prev = rawUnits[rawUnits.length - 1];
      const canMergeWord = Boolean(
        prev && !lastWasCjk && !a.precededByWs && prev.u16Start + prev.u16Len === a.u16Start
      );
      if (canMergeWord) {
        prev.text += a.txt;
        prev.u16Len += a.u16Len;
        prev.endMs = Math.max(prev.endMs, a.endMs);
        prev.isSustained = prev.isSustained || a.isSustained;
        prev.isExplicitEmphasis = prev.isExplicitEmphasis || a.isExplicitEmphasis;
        unitAtomSpans[unitAtomSpans.length - 1].push(a);
      } else {
        rawUnits.push({
          text: a.txt,
          u16Start: a.u16Start,
          u16Len: a.u16Len,
          startMs: a.startMs,
          endMs: a.endMs,
          isSustained: a.isSustained,
          isExplicitEmphasis: a.isExplicitEmphasis
        });
        unitAtomSpans.push([a]);
      }
      lastWasCjk = false;
    }
  }

  const result = [];
  let prevEndU16 = 0;
  let prevEndMs = rawUnits[0] ? Math.round(rawUnits[0].startMs) : 0;

  for (let i = 0; i < rawUnits.length; i += 1) {
    const unit = rawUnits[i];
    const spans = unitAtomSpans[i];

    if (unit.u16Start > prevEndU16) {
      const gapText = fullText.slice(prevEndU16, unit.u16Start);
      if (gapText) {
        const gapStart = prevEndMs;
        const gapEnd = Math.max(gapStart, Math.round(unit.startMs));
        result.push({
          text: gapText,
          space: /^\s+$/u.test(gapText),
          startMs: gapStart,
          endMs: gapEnd
        });
      }
    }

    const startMs = Math.max(0, Math.round(unit.startMs));
    const endMs = Math.max(startMs + 1, Math.round(unit.endMs));
    const outUnit = {
      text: unit.text,
      space: false,
      startMs,
      endMs
    };
    if (unit.isSustained) outUnit.isSustained = true;
    if (unit.isExplicitEmphasis) outUnit.isExplicitEmphasis = true;

    const coalesced = [];
    for (const atom of spans) {
      const last = coalesced[coalesced.length - 1];
      if (last && last.sylIdx === atom.sylIdx) {
        last.weight += atom.weight;
        last.endMs = Math.max(last.endMs, atom.endMs);
      } else {
        coalesced.push({
          sylIdx: atom.sylIdx,
          weight: atom.weight,
          startMs: atom.startMs,
          endMs: atom.endMs
        });
      }
    }
    if (coalesced.length > 1) {
      const totW = Math.max(0.01, coalesced.reduce((acc, s) => acc + s.weight, 0));
      let accW = 0;
      outUnit.subSpans = coalesced.map((seg) => {
        const fracStart = accW / totW;
        accW += seg.weight;
        const fracEnd = accW / totW;
        const s0 = Math.max(0, Math.round(seg.startMs));
        const s1 = Math.max(s0 + 1, Math.round(seg.endMs));
        return { fracStart, fracEnd, startMs: s0, endMs: s1 };
      });
    }

    result.push(outUnit);
    prevEndU16 = unit.u16Start + unit.u16Len;
    prevEndMs = endMs;
  }

  if (prevEndU16 < fullText.length) {
    const tailText = fullText.slice(prevEndU16);
    if (tailText && /^\s+$/u.test(tailText)) {
      result.push({
        text: tailText,
        space: true,
        startMs: prevEndMs,
        endMs: prevEndMs
      });
    }
  }

  return result;
}

function mixFnvBytes(hash, bytes) {
  let h = hash;
  for (let i = 0; i < bytes.length; i += 1) {
    h ^= BigInt(bytes[i]);
    h = (h * FNV_PRIME) & U64_MASK;
  }
  h ^= 0xffn;
  h = (h * FNV_PRIME) & U64_MASK;
  return h;
}

function mixFnvStr(hash, str) {
  return mixFnvBytes(hash, Buffer.from(String(str ?? ''), 'utf8'));
}

function mixFnvU64(hash, num) {
  const v = BigInt.asUintN(64, BigInt(Math.round(Number(num) || 0)));
  const buf = Buffer.allocUnsafe(8);
  buf.writeBigUInt64LE(v, 0);
  return mixFnvBytes(hash, buf);
}

function computeLyricsContentHash(lyrics) {
  let h = FNV_OFFSET_BASIS;
  const source = lyrics?.source ?? lyrics?.sourceName ?? '';
  h = mixFnvStr(h, source);
  if (lyrics?.sourceLang) {
    h = mixFnvStr(h, lyrics.sourceLang);
  }
  h = mixFnvU64(h, lyrics?.isSyllableSynced ? 1 : 0);
  const lines = Array.isArray(lyrics?.lines) ? lyrics.lines : [];
  h = mixFnvU64(h, lines.length);

  for (const line of lines) {
    h = mixFnvU64(h, line.atMs || 0);
    h = mixFnvU64(h, line.endMs || 0);
    const flags = (line.hasWordSync ? 1 : 0) | (line.isDuetSecondary ? 2 : 0);
    h = mixFnvU64(h, flags);
    h = mixFnvStr(h, line.text || '');
    if (line.bgText) h = mixFnvStr(h, line.bgText);
    if (line.translation) h = mixFnvStr(h, line.translation);
    const syls = Array.isArray(line.syllables) ? line.syllables : [];
    h = mixFnvU64(h, syls.length);
    if (syls.length > 0) {
      h = mixFnvU64(h, syls[0].startMs || 0);
      h = mixFnvU64(h, syls[syls.length - 1].endMs || 0);
    }
    if (Number.isFinite(line.bgStartMs)) h = mixFnvU64(h, line.bgStartMs);
    if (Number.isFinite(line.bgEndMs)) h = mixFnvU64(h, line.bgEndMs);
  }

  return h.toString(16).padStart(16, '0');
}

function partitionPoint(arr, predicate) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (predicate(arr[mid])) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function createMonotonicTransCursor() {
  return { cursor: 0, prevTarget: -Infinity };
}

function findClosestTranslationMonotonicWithCursor(trans, used, state, targetMs, maxDiffMs = 1350) {
  if (!trans.length) return null;
  const minT = targetMs - maxDiffMs;
  const maxT = targetMs + maxDiffMs;

  if (targetMs < state.prevTarget) {
    state.cursor = partitionPoint(trans, (entry) => entry.atMs < minT);
  } else {
    while (state.cursor < trans.length && (used[state.cursor] || trans[state.cursor].atMs < minT)) {
      state.cursor += 1;
    }
  }
  state.prevTarget = targetMs;

  let bestDiff = Infinity;
  let bestIdx = -1;
  let idx = state.cursor;
  while (idx < trans.length) {
    const t = trans[idx].atMs;
    if (t > maxT) break;
    if (!used[idx]) {
      const diff = Math.abs(t - targetMs);
      if (diff <= maxDiffMs && diff < bestDiff) {
        bestDiff = diff;
        bestIdx = idx;
      }
    }
    idx += 1;
  }

  if (bestIdx >= 0) {
    used[bestIdx] = true;
    while (state.cursor < trans.length && used[state.cursor]) {
      state.cursor += 1;
    }
    return trans[bestIdx].text;
  }
  return null;
}

function alignTranslationsMonotonic(lines, transPairs, maxDiffMs = 1350) {
  if (!Array.isArray(lines) || !lines.length || !Array.isArray(transPairs) || !transPairs.length) {
    return lines;
  }
  const sortedTrans = transPairs
    .filter((entry) => entry && Number.isFinite(Number(entry.atMs)) && String(entry.text ?? '').trim())
    .map((entry) => ({ atMs: Number(entry.atMs), text: String(entry.text).trim() }))
    .sort((a, b) => a.atMs - b.atMs);
  if (!sortedTrans.length) return lines;

  const used = new Array(sortedTrans.length).fill(false);
  const state = createMonotonicTransCursor();
  return lines.map((line) => {
    if (line.translation) return line;
    const matched = findClosestTranslationMonotonicWithCursor(
      sortedTrans,
      used,
      state,
      Number(line.atMs) || 0,
      maxDiffMs
    );
    return matched ? { ...line, translation: matched } : line;
  });
}

function parseLrcTimestampMapWithClears(lrc, { applyOffsetTag = false, stripCredits = false } = {}) {
  const source = String(lrc ?? '').replace(/^\uFEFF/, '');
  if (!source.trim()) return { pairs: [], clearTimes: [] };

  let offsetMs = 0;
  if (applyOffsetTag) {
    const offsetMatch = source.match(/^\[offset:([+-]?\d+)\]/im);
    offsetMs = Number(offsetMatch?.[1]) || 0;
  }

  const tagRe = /\[(\d{1,4}:\d{1,2}(?:[.:]\d{1,3})?)\]/g;
  const pairs = [];
  const clearTimes = [];

  for (const rawLine of source.split(/\r?\n/)) {
    const times = [];
    let lastEnd = 0;
    tagRe.lastIndex = 0;
    let match;
    while ((match = tagRe.exec(rawLine)) !== null) {
      lastEnd = match.index + match[0].length;
      let stamp = match[1];
      const colonCount = (stamp.match(/:/g) || []).length;
      if (colonCount === 2) {
        const parts = stamp.split(':');
        stamp = `${parts[0]}:${parts[1]}.${parts[2]}`;
      }
      const ms = parseTimestampMs(stamp);
      if (ms !== null) {
        times.push(Math.max(0, ms + offsetMs));
      }
    }
    if (!times.length) continue;

    const body = rawLine.slice(lastEnd).trim();
    if (!body) {
      for (const t of times) clearTimes.push(t);
      continue;
    }
    if (body === '//' || body === '/') continue;
    if (stripCredits) {
      const plainForCredit = body.replace(/<\d{1,4}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').trim();
      if (!plainForCredit || isCreditOrMetaLine(plainForCredit)) continue;
    }
    for (const t of times) {
      pairs.push({ atMs: t, text: body });
    }
  }

  pairs.sort((a, b) => a.atMs - b.atMs);
  clearTimes.sort((a, b) => a - b);
  return { pairs, clearTimes };
}

function parseTtmlLyrics(ttml, sourceName = 'AMLL syllable lyrics') {
  const source = String(ttml ?? '').replace(/^\uFEFF/, '');
  if (!source.trim()) return null;

  let sourceLang;
  const ttOpen = source.indexOf('<tt');
  if (ttOpen >= 0) {
    const ttGt = source.indexOf('>', ttOpen);
    if (ttGt > ttOpen) {
      const ttHead = source.slice(ttOpen, ttGt + 1);
      const timing = extractXmlAttr(ttHead, 'itunes:timing');
      if (timing && timing.trim().toLowerCase() === 'none') {
        return null;
      }
      const lang = (extractXmlAttr(ttHead, 'xml:lang') ?? extractXmlAttr(ttHead, 'lang') ?? '').trim();
      if (lang) sourceLang = lang;
    }
  }

  const emphStyleIds = [];
  const styleRe = /<style\b([^>]*)\/?>/gis;
  let styleMatch;
  while ((styleMatch = styleRe.exec(source)) !== null) {
    const sAttrs = styleMatch[1];
    if (attrsHaveExplicitEmphasis(sAttrs, [])) {
      const id = (extractXmlAttr(sAttrs, 'xml:id') ?? extractXmlAttr(sAttrs, 'id') ?? '').trim();
      if (id && !emphStyleIds.includes(id)) emphStyleIds.push(id);
    }
  }

  const zhHeaderTranslations = new Map();
  const anyHeaderTranslations = new Map();
  const translationsContainerRe = /<translations(?:\s[^>]*?[^/])?>([\s\S]*?)<\/translations>/gi;
  const translationLangRe = /<translation(?:\s([^>]*?[^/]))?>([\s\S]*?)<\/translation>/gi;
  const transBlockRe = /<text\b[^>]*\bfor=["']([^"']+)["'][^>]*>([\s\S]*?)<\/text>/gi;

  let containerMatch;
  while ((containerMatch = translationsContainerRe.exec(source)) !== null) {
    const trContainer = containerMatch[1];
    let hadLangBlocks = false;
    translationLangRe.lastIndex = 0;
    let langMatch;
    while ((langMatch = translationLangRe.exec(trContainer)) !== null) {
      hadLangBlocks = true;
      const tAttrs = langMatch[1] || '';
      const tBody = langMatch[2];
      const lang = (extractXmlAttr(tAttrs, 'xml:lang') ?? extractXmlAttr(tAttrs, 'lang') ?? '').trim().toLowerCase();
      const isZh = lang.startsWith('zh');
      transBlockRe.lastIndex = 0;
      let blockMatch;
      while ((blockMatch = transBlockRe.exec(tBody)) !== null) {
        const key = blockMatch[1].trim();
        const val = stripAllXmlTags(blockMatch[2]).trim();
        if (key && val) {
          if (isZh && !zhHeaderTranslations.has(key)) zhHeaderTranslations.set(key, val);
          if (!anyHeaderTranslations.has(key)) anyHeaderTranslations.set(key, val);
        }
      }
    }
    if (!hadLangBlocks) {
      transBlockRe.lastIndex = 0;
      let blockMatch;
      while ((blockMatch = transBlockRe.exec(trContainer)) !== null) {
        const key = blockMatch[1].trim();
        const val = stripAllXmlTags(blockMatch[2]).trim();
        if (key && val && !anyHeaderTranslations.has(key)) {
          anyHeaderTranslations.set(key, val);
        }
      }
    }
  }
  const headerTranslations = zhHeaderTranslations.size > 0 ? zhHeaderTranslations : anyHeaderTranslations;

  let primaryAgent = null;
  let anyWordSync = false;
  const lines = [];
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;

  let pMatch;
  while ((pMatch = pRe.exec(source)) !== null) {
    const pAttrs = pMatch[1];
    let pBody = pMatch[2];

    const pBegin = parseTimestampSec(extractXmlAttr(pAttrs, 'begin'));
    const pDur = parseTimestampSec(extractXmlAttr(pAttrs, 'dur'));
    let pEnd = parseTimestampSec(extractXmlAttr(pAttrs, 'end'));
    if (pEnd === null && pBegin !== null && pDur !== null && Number.isFinite(pBegin + pDur)) {
      pEnd = pBegin + pDur;
    }
    const itunesKey = extractXmlAttr(pAttrs, 'itunes:key');
    const agent = extractXmlAttr(pAttrs, 'ttm:agent');

    let isDuetSecondary = false;
    if (agent) {
      if (agent === 'v2' || agent === 'v2000') {
        isDuetSecondary = true;
      } else if (primaryAgent !== null) {
        isDuetSecondary = primaryAgent !== agent;
      } else {
        primaryAgent = agent;
      }
    }

    const pOuterEmph = attrsHaveExplicitEmphasis(pAttrs, emphStyleIds);

    let inlineTranslation = null;
    const bgSyllables = [];
    const bgOpenEndIndices = [];
    const bgUntimedParts = [];
    let bgExplicitEnd = null;

    let cleanedBody = '';
    const outerEmphStack = [];
    let cursor = 0;
    while (cursor < pBody.length) {
      const ltIdx = pBody.indexOf('<', cursor);
      if (ltIdx < 0) {
        cleanedBody += pBody.slice(cursor);
        break;
      }
      cleanedBody += pBody.slice(cursor, ltIdx);
      const gtIdx = pBody.indexOf('>', ltIdx);
      if (gtIdx < 0) {
        cleanedBody += pBody.slice(ltIdx);
        break;
      }
      const tagEnd = gtIdx + 1;
      const head = pBody.slice(ltIdx, tagEnd);

      if (isTtmlSpanCloseTag(head)) {
        outerEmphStack.pop();
        cleanedBody += head;
        cursor = tagEnd;
        continue;
      }
      if (isTtmlSpanOpenTag(head)) {
        const role = extractXmlAttr(head, 'ttm:role') ?? extractXmlAttr(head, 'role') ?? '';
        const selfClose = isSelfClosingXmlTag(head);
        if (role === 'x-translation' || role === 'x-bg' || role === 'x-roman') {
          if (selfClose) {
            cursor = tagEnd;
            continue;
          }
          let depth = 1;
          let scan = tagEnd;
          const innerStart = scan;
          let innerEnd = pBody.length;
          while (scan < pBody.length) {
            const subLt = pBody.indexOf('<', scan);
            if (subLt < 0) {
              scan = pBody.length;
              break;
            }
            const subGt = pBody.indexOf('>', subLt);
            if (subGt < 0) {
              scan = pBody.length;
              break;
            }
            const subEnd = subGt + 1;
            const subTag = pBody.slice(subLt, subEnd);
            if (isTtmlSpanOpenTag(subTag)) {
              if (!isSelfClosingXmlTag(subTag)) depth += 1;
            } else if (isTtmlSpanCloseTag(subTag)) {
              depth -= 1;
              if (depth === 0) {
                innerEnd = subLt;
                scan = subEnd;
                break;
              }
            }
            scan = subEnd;
          }

          const inner = pBody.slice(innerStart, innerEnd);
          if (role === 'x-translation') {
            const tr = stripAllXmlTags(inner).trim();
            if (tr) inlineTranslation = tr;
          } else if (role === 'x-bg') {
            const inheritedBgEmph = Boolean(
              pOuterEmph
              || (outerEmphStack.length > 0 && outerEmphStack[outerEmphStack.length - 1])
              || attrsHaveExplicitEmphasis(head, emphStyleIds)
            );
            const bgTagBegin = parseTimestampSec(extractXmlAttr(head, 'begin'));
            const bgTagDur = parseTimestampSec(extractXmlAttr(head, 'dur'));
            let bgTagEnd = parseTimestampSec(extractXmlAttr(head, 'end'));
            if (bgTagEnd === null && bgTagBegin !== null && bgTagDur !== null && Number.isFinite(bgTagBegin + bgTagDur)) {
              bgTagEnd = bgTagBegin + bgTagDur;
            }
            if (bgTagEnd !== null) {
              bgExplicitEnd = bgExplicitEnd === null ? bgTagEnd : Math.max(bgExplicitEnd, bgTagEnd);
            }
            const bgVocalOnly = stripTtmlAuxRoleSpans(inner);
            const bgSyls = parseTtmlInlineSpansEx(bgVocalOnly, inheritedBgEmph, emphStyleIds);
            if (!bgSyls.length) {
              const rawBg = stripAllXmlTags(bgVocalOnly).trim();
              if (rawBg) {
                if (bgTagBegin !== null) {
                  let e;
                  if (bgTagEnd !== null) {
                    e = Math.max(bgTagEnd, bgTagBegin + 0.05);
                  } else {
                    bgOpenEndIndices.push(bgSyllables.length);
                    e = bgTagBegin + 0.05;
                  }
                  bgSyls.push({
                    text: rawBg,
                    startSec: bgTagBegin,
                    endSec: e,
                    utf16Start: 0,
                    utf16Len: 0,
                    isSustained: inheritedBgEmph,
                    isExplicitEmphasis: inheritedBgEmph
                  });
                } else {
                  bgUntimedParts.push(rawBg);
                }
              }
            }
            if (bgSyls.length > 0) {
              if (bgSyllables.length > 0) {
                const prevLast = bgSyllables[bgSyllables.length - 1];
                const needsSp = !/\s$/u.test(prevLast.text) && !/^\s/u.test(bgSyls[0].text);
                if (needsSp) prevLast.text += ' ';
              }
              bgSyllables.push(...bgSyls);
            }
          }
          cursor = scan;
          continue;
        }
        if (!selfClose) {
          const parentEmph = outerEmphStack.length > 0 ? outerEmphStack[outerEmphStack.length - 1] : false;
          outerEmphStack.push(parentEmph || attrsHaveExplicitEmphasis(head, emphStyleIds));
        }
      }
      cleanedBody += head;
      cursor = tagEnd;
    }
    pBody = cleanedBody;

    const syllables = parseTtmlInlineSpansEx(pBody, pOuterEmph, emphStyleIds);
    const hasWord = syllables.length > 0;
    if (hasWord) {
      // Normalize `<p>`-relative span timestamps if authored relative to `pBegin`
      if (pBegin !== null && pBegin > 1.0) {
        const firstS = syllables[0].startSec;
        const lastE = syllables[syllables.length - 1].endSec;
        const pSpan = pEnd !== null ? Math.max(0.5, pEnd - pBegin) : 15.0;
        if (firstS + 0.5 < pBegin && lastE <= pSpan + 0.5) {
          const mainSpan = pEnd !== null ? Math.max(0.5, pEnd - pBegin) : Math.max(0.5, lastE);
          const bgRelCap = Math.max(15.5, mainSpan + 10.0);
          for (const s of syllables) {
            s.startSec += pBegin;
            s.endSec += pBegin;
          }
          let bgShouldShift = false;
          if (bgSyllables.length > 0) {
            let bgMinS = Infinity;
            let bgMaxE = 0;
            for (let idx = 0; idx < bgSyllables.length; idx += 1) {
              const bs = bgSyllables[idx];
              if (bs.startSec < bgMinS) bgMinS = bs.startSec;
              const effEnd = bgOpenEndIndices.includes(idx) ? bs.startSec : bs.endSec;
              if (effEnd > bgMaxE) bgMaxE = effEnd;
            }
            bgShouldShift = bgMaxE <= bgRelCap && (bgMinS + 0.5 < pBegin || bgMinS <= mainSpan + 0.5);
            if (bgShouldShift) {
              for (const bs of bgSyllables) {
                bs.startSec += pBegin;
                bs.endSec += pBegin;
              }
            }
          }
          if (bgExplicitEnd !== null) {
            const shiftBe = bgSyllables.length === 0
              ? bgExplicitEnd <= bgRelCap && (bgExplicitEnd < pBegin || pBegin <= mainSpan + 2.0)
              : bgShouldShift && bgExplicitEnd <= bgRelCap;
            if (shiftBe) bgExplicitEnd += pBegin;
          }
        }
      }
      anyWordSync = true;
    }

    for (const idx of bgOpenEndIndices) {
      if (bgSyllables[idx]) {
        const bs = bgSyllables[idx];
        bs.endSec = Math.max(bs.startSec + 0.05, pEnd !== null ? pEnd : bs.startSec + 2.0);
      }
    }

    let bgText;
    if (bgSyllables.length > 0) {
      while (bgSyllables.length > 0 && !bgSyllables[0].text.trim()) bgSyllables.shift();
      while (bgSyllables.length > 0 && !bgSyllables[bgSyllables.length - 1].text.trim()) bgSyllables.pop();
      if (bgSyllables.length > 0) {
        bgSyllables[0].text = bgSyllables[0].text.trimStart();
        bgSyllables[bgSyllables.length - 1].text = bgSyllables[bgSyllables.length - 1].text.trimEnd();
        markTtmlMelismaExplicitEmphasis(bgSyllables);
        const bgStr = recomputeUtf16OffsetsAndEmphasis(bgSyllables, true);
        if (bgStr.trim()) bgText = bgStr;
        else bgSyllables.length = 0;
      }
    } else if (bgUntimedParts.length > 0) {
      const joined = bgUntimedParts.join(' ').trim();
      if (joined) bgText = joined;
    }

    let bgMinStart = null;
    let bgMaxEnd = null;
    for (const s of bgSyllables) {
      if (Number.isFinite(s.startSec)) {
        bgMinStart = bgMinStart === null ? s.startSec : Math.min(bgMinStart, s.startSec);
      }
      if (Number.isFinite(s.endSec)) {
        bgMaxEnd = bgMaxEnd === null ? s.endSec : Math.max(bgMaxEnd, s.endSec);
      }
    }
    if (bgExplicitEnd !== null && Number.isFinite(bgExplicitEnd)) {
      bgMaxEnd = bgMaxEnd === null ? bgExplicitEnd : Math.max(bgMaxEnd, bgExplicitEnd);
    }

    let mainText = '';
    let startSec;
    let endSec;
    let mainLastEndSec = null;

    if (hasWord) {
      markTtmlMelismaExplicitEmphasis(syllables);
      mainText = recomputeUtf16OffsetsAndEmphasis(syllables, true);
      startSec = pBegin !== null ? pBegin : syllables[0].startSec;
      mainLastEndSec = syllables.reduce((acc, s) => Math.max(acc, s.endSec), startSec);
      const s1Base = pEnd !== null ? Math.max(pEnd, mainLastEndSec) : mainLastEndSec;
      const s1 = bgMaxEnd !== null ? Math.max(s1Base, bgMaxEnd) : s1Base;
      endSec = Math.max(s1, startSec + 0.1);
    } else {
      mainText = stripAllXmlTags(pBody).trim();
      if (pBegin === null) continue;
      startSec = pBegin;
      const s1Base = Math.max(pEnd !== null ? pEnd : startSec + 4.0, startSec + 0.25);
      endSec = bgMaxEnd !== null ? Math.max(s1Base, bgMaxEnd) : s1Base;
    }

    if (!mainText.trim()) continue;

    const translation = inlineTranslation || (itunesKey ? headerTranslations.get(itunesKey) : undefined);
    const atMs = toMs(startSec);
    const endMs = Math.max(atMs + 1, toMs(endSec));

    const line = {
      atMs,
      endMs,
      text: mainText,
      hasWordSync: hasWord
    };

    if ((bgText || bgSyllables.length > 0) && mainLastEndSec !== null && endSec > mainLastEndSec + 0.05) {
      line.mainEndMs = Math.max(atMs, toMs(mainLastEndSec));
    }
    if (translation) line.translation = translation;
    if (bgText) line.bgText = bgText;
    if (bgMinStart !== null) line.bgStartMs = toMs(bgMinStart);
    if (bgMaxEnd !== null) line.bgEndMs = toMs(bgMaxEnd);
    if (isDuetSecondary) line.isDuetSecondary = true;

    if (hasWord) {
      const publicSyllables = syllables.map(toPublicSyllable);
      line.syllables = publicSyllables;
      line.units = buildWordCjkUnitsFromSyllables(publicSyllables);
    }

    lines.push(line);
  }

  if (!lines.length) return null;

  lines.sort((a, b) => a.atMs - b.atMs);

  for (let i = 0; i < lines.length - 1; i += 1) {
    if (!lines[i].hasWordSync) {
      const ns = lines[i + 1].atMs;
      const bgFloor = Number.isFinite(lines[i].bgEndMs) ? lines[i].bgEndMs : lines[i].atMs + 250;
      if (lines[i].endMs > ns) {
        lines[i].endMs = Math.max(ns, lines[i].atMs + 250, bgFloor);
      }
    }
  }

  const parsed = {
    synced: true,
    isSyllableSynced: anyWordSync,
    lines,
    source: sourceName
  };
  if (sourceLang) parsed.sourceLang = sourceLang;
  parsed.contentHash = computeLyricsContentHash(parsed);
  return parsed;
}

function parseYrcLyrics(yrc, tlyric, sourceName = 'NETEASE syllable lyrics', options = {}) {
  const source = String(yrc ?? '').replace(/^\uFEFF/, '');
  if (!source.trim()) return null;

  const stripCredits = options.stripCredits !== false;
  const transPairs = tlyric ? parseLrcTimestampMapWithClears(tlyric).pairs : [];
  const transUsed = new Array(transPairs.length).fill(false);
  const transState = createMonotonicTransCursor();

  const lineHdrRe = /^\[(\d+),(\d+)\](.*)$/;
  const wordTagRe = /\((\d+),(\d+),[^)]*\)/g;
  const lines = [];

  for (const rawLine of source.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('{')) continue;
    const cap = lineHdrRe.exec(trimmed);
    if (!cap) continue;

    const lineStartMs = Number(cap[1]);
    if (!Number.isFinite(lineStartMs) || lineStartMs < 0) continue;
    const rawLineDur = Number(cap[2]);
    const lineDurMs = Number.isFinite(rawLineDur) && rawLineDur >= 0 ? rawLineDur : 2500;
    const rest = cap[3];

    wordTagRe.lastIndex = 0;
    const tagMatches = [];
    let m;
    while ((m = wordTagRe.exec(rest)) !== null) {
      tagMatches.push(m);
    }

    const syllables = [];
    for (let idx = 0; idx < tagMatches.length; idx += 1) {
      const cur = tagMatches[idx];
      const wsMs = Number(cur[1]);
      if (!Number.isFinite(wsMs) || wsMs < 0) continue;
      const rawWd = Number(cur[2]);
      const wdMs = Number.isFinite(rawWd) && rawWd >= 0 ? rawWd : 200;
      const txtStart = cur.index + cur[0].length;
      const txtEnd = idx + 1 < tagMatches.length ? tagMatches[idx + 1].index : rest.length;
      const wTxt = rest.slice(txtStart, txtEnd);
      if (!wTxt) continue;
      const s0 = Math.max(0, wsMs / 1000);
      const s1 = Math.max(s0 + 0.03, (wsMs + Math.max(30, wdMs)) / 1000);
      syllables.push({
        text: wTxt,
        startSec: s0,
        endSec: s1,
        utf16Start: 0,
        utf16Len: 0,
        isSustained: false,
        isExplicitEmphasis: false
      });
    }

    if (!syllables.length) continue;
    const mainText = recomputeUtf16OffsetsAndEmphasis(syllables, true);
    if (!mainText.trim()) continue;
    if (stripCredits && isCreditOrMetaLine(mainText)) continue;

    const atMs = Math.max(0, Math.round(lineStartMs));
    const rawEndMs = Math.max(atMs + 150, Math.round(lineStartMs + Math.max(150, lineDurMs)));
    const maxSylEndMs = syllables.reduce((acc, s) => Math.max(acc, toMs(s.endSec)), atMs);
    const endMs = Math.max(rawEndMs, maxSylEndMs);

    const translation = findClosestTranslationMonotonicWithCursor(
      transPairs,
      transUsed,
      transState,
      atMs,
      1350
    );

    const publicSyllables = syllables.map(toPublicSyllable);
    const line = {
      atMs,
      endMs,
      text: mainText,
      hasWordSync: true,
      syllables: publicSyllables,
      units: buildWordCjkUnitsFromSyllables(publicSyllables)
    };
    if (translation) line.translation = translation;
    lines.push(line);
  }

  if (!lines.length) return null;
  lines.sort((a, b) => a.atMs - b.atMs);

  const parsed = {
    synced: true,
    isSyllableSynced: true,
    lines,
    source: sourceName
  };
  parsed.contentHash = computeLyricsContentHash(parsed);
  return parsed;
}

function parseLrcLyrics(lrc, tlyric = null, sourceName = 'Synced lyrics', options = {}) {
  const applyOffsetTag = options.applyOffsetTag === true;
  const stripCredits = options.stripCredits !== false;

  const { pairs: rawPairs, clearTimes } = parseLrcTimestampMapWithClears(lrc, {
    applyOffsetTag,
    stripCredits
  });
  if (!rawPairs.length) return null;

  const extTrans = tlyric ? parseLrcTimestampMapWithClears(tlyric, { applyOffsetTag, stripCredits }).pairs : [];
  const extUsed = new Array(extTrans.length).fill(false);
  const extState = createMonotonicTransCursor();

  const merged = [];
  for (const pair of rawPairs) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.atMs - pair.atMs) < 20 && !last.translation) {
      last.translation = pair.text;
      continue;
    }
    const tr = findClosestTranslationMonotonicWithCursor(
      extTrans,
      extUsed,
      extState,
      pair.atMs,
      1350
    );
    merged.push({
      atMs: pair.atMs,
      text: pair.text,
      translation: tr || undefined
    });
  }

  const inlineTagRe = /<(\d{1,4}:\d{1,2}(?:[.:]\d{1,3})?)>/g;
  const parseInlineMs = (rawTag) => {
    let stamp = rawTag;
    if ((stamp.match(/:/g) || []).length === 2) {
      const p = stamp.split(':');
      stamp = `${p[0]}:${p[1]}.${p[2]}`;
    }
    return parseTimestampMs(stamp);
  };

  let anyWord = false;
  const lines = [];

  for (let i = 0; i < merged.length; i += 1) {
    const entry = merged[i];
    const startMs = entry.atMs;
    const rawTxt = entry.text;
    const nextLineStart = i + 1 < merged.length ? merged[i + 1].atMs : startMs + 4000;

    const clearIdx = partitionPoint(clearTimes, (ct) => ct <= startMs + 20);
    const clearBound = clearIdx < clearTimes.length && clearTimes[clearIdx] < nextLineStart
      ? clearTimes[clearIdx]
      : null;
    const nextStart = clearBound !== null ? clearBound : nextLineStart;
    const minDur = clearBound !== null ? 100 : 250;
    let endMs = Math.max(startMs + minDur, Math.min(nextStart, startMs + 4000));

    inlineTagRe.lastIndex = 0;
    const tagCaps = [];
    let m;
    while ((m = inlineTagRe.exec(rawTxt)) !== null) {
      tagCaps.push(m);
    }

    let syllables = [];
    let mainText = '';
    let hasWord = false;

    if (tagCaps.length > 0) {
      const firstM = tagCaps[0];
      if (firstM.index > 0) {
        const leadTxt = rawTxt.slice(0, firstM.index);
        if (leadTxt) {
          const firstT = parseInlineMs(firstM[1]) ?? (startMs + 250);
          syllables.push({
            text: leadTxt,
            startSec: startMs / 1000,
            endSec: Math.max(startMs + 40, firstT) / 1000,
            utf16Start: 0,
            utf16Len: 0,
            isSustained: false,
            isExplicitEmphasis: false
          });
        }
      }

      for (let wIdx = 0; wIdx < tagCaps.length; wIdx += 1) {
        const cur = tagCaps[wIdx];
        const ws = parseInlineMs(cur[1]);
        if (ws === null) continue;
        const txtStart = cur.index + cur[0].length;
        const txtEnd = wIdx + 1 < tagCaps.length ? tagCaps[wIdx + 1].index : rawTxt.length;
        const segTxt = rawTxt.slice(txtStart, txtEnd);
        if (!segTxt) {
          // Trailing `<mm:ss.xx>` end-marker bounds line's final word
          endMs = Math.max(startMs + 200, ws);
          continue;
        }
        let we;
        if (wIdx + 1 < tagCaps.length) {
          we = parseInlineMs(tagCaps[wIdx + 1][1]) ?? (ws + 300);
        } else {
          we = Math.max(ws + 250, Math.min(nextStart, ws + 3500));
        }
        syllables.push({
          text: segTxt,
          startSec: ws / 1000,
          endSec: Math.max(ws + 40, we) / 1000,
          utf16Start: 0,
          utf16Len: 0,
          isSustained: false,
          isExplicitEmphasis: false
        });
      }

      if (syllables.length > 0) {
        // Enhanced LRC infers ends from next token start -> allowAutoSustained = false
        mainText = recomputeUtf16OffsetsAndEmphasis(syllables, false);
        if (mainText.trim()) {
          hasWord = true;
          anyWord = true;
          const lastEndMs = toMs(syllables[syllables.length - 1].endSec);
          endMs = Math.min(Math.max(nextStart, startMs + minDur), Math.max(endMs, lastEndMs));
        } else {
          syllables = [];
          mainText = '';
        }
      }
    }

    if (!hasWord) {
      mainText = tagCaps.length === 0
        ? rawTxt.trim()
        : rawTxt.replace(inlineTagRe, '').trim();
    }

    if (!mainText.trim()) continue;
    if (stripCredits && isCreditOrMetaLine(mainText)) continue;

    const line = {
      atMs: startMs,
      endMs: Math.max(startMs + 1, endMs),
      text: mainText,
      hasWordSync: hasWord
    };
    if (!hasWord && clearBound !== null) {
      line.hasExplicitEnd = true;
    }
    if (entry.translation) line.translation = entry.translation;
    if (hasWord) {
      const publicSyllables = syllables.map(toPublicSyllable);
      line.syllables = publicSyllables;
      line.units = buildWordCjkUnitsFromSyllables(publicSyllables);
    }
    lines.push(line);
  }

  if (!lines.length) return null;

  const parsed = {
    synced: true,
    isSyllableSynced: anyWord,
    lines,
    source: sourceName
  };
  parsed.contentHash = computeLyricsContentHash(parsed);
  return parsed;
}

module.exports = {
  parseTimestampMs,
  parseTimestampSec,
  parseTtmlLyrics,
  parseYrcLyrics,
  parseLrcLyrics,
  parseLrcTimestampMapWithClears,
  buildWordCjkUnitsFromSyllables,
  alignTranslationsMonotonic,
  computeLyricsContentHash
};
