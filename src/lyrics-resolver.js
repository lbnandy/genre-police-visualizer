'use strict';

const {
  cleanTitle,
  lookupTitle,
  embeddedCollection
} = require('./genre-resolver');
const { canonicalArtist, normalize } = require('./genre-classifier');
const {
  TRAD_ONLY_SET,
  isKanaChar,
  tradToSimp,
  cleanQueryText,
  sanitizeUnknownArtist,
  sanitizeGenericAlbum,
  splitArtistTitleFromStem,
  stripNonEditionBrackets,
  compactTitleKey,
  splitArtistTokens,
  rankCatalogCandidatesTwoPass,
  isCreditOrMetaLine,
  isEffectivelyInstrumentalOrEmpty,
  applyTranslationFilter
} = require('./lyrics-matcher');
const {
  parseTtmlLyrics,
  parseYrcLyrics,
  parseLrcLyrics,
  parseLrcTimestampMapWithClears,
  alignTranslationsMonotonic,
  computeLyricsContentHash
} = require('./lyrics-parser');

const PROVIDER_TIMEOUT_MS = 5500;
const AGGREGATION_WINDOW_MS = 5500;
const COLD_START_AGGREGATION_WINDOW_MS = 7500;
const APPLE_BROWSE_TIMEOUT_MS = 6000;
const APPLE_BUNDLE_TIMEOUT_MS = 5000;
const APPLE_BROWSE_MAX_BYTES = 256 * 1024;
const AMLL_TTML_TIMEOUT_MS = 4500;
const AMLL_TTML_DB_BASE = 'https://fastly.jsdelivr.net/gh/Steve-xmh/amll-ttml-db@main';
const LYRICS_CACHE_CAPACITY = 48;
const NEGATIVE_COOLDOWN_MS = 8000;

const TENCENT_MUSICU_COMM = Object.freeze({
  ct: 11,
  cv: 1003006,
  v: 1003006,
  os_ver: '12',
  phonetype: '0',
  devicelevel: '31',
  tmeAppID: 'qqmusiclight',
  g_tk: 0,
  g_tk_new_20200303: 0
});

const PROVIDER_TIER_PRIORITY = Object.freeze({
  amll: 4,
  netease: 3,
  tencent: 2,
  lrclib: 1
});

const CREDIT_LINE = /^(?:[词詞曲]|词曲|詞曲|填词|填詞|谱曲|譜曲|作[词詞]|作曲|编曲|編曲|制作人|製作人|监制|監製|演唱|原唱|(?:混音|母带|母帶|录音|錄音)(?:助理|工程|师|師)?|(?:和声|和聲|合声|合聲)(?:编写|編寫)?|和音|人声|人聲|吉他|贝斯|貝斯|键盘|鍵盤|弦乐|弦樂|鼓|发行|發行|出品|版权|版權|lyrics?\s+by|composed?\s+by|produced?\s+by|written\s+by|arranged\s+by|music\s+by)\s*[:：]/iu;

const JWT_RE = /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;
const SCRIPT_SRC_RE = /\/assets\/index[^"'\s<>]+\.js/g;
const CJK_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LATIN_SCRIPT_RE = /\p{Script=Latin}/u;
const NON_ASCII_RE = /[^\x00-\x7f]/;
const QQ_TRANSLATION_COPYRIGHT_RE = /QQ音乐享有本翻译作品的著作权|腾讯音乐享有/i;

let cachedAppleDevToken = null;
let appleDevTokenInflight = null;

function hasKana(text) {
  return Array.from(String(text || '')).some(isKanaChar);
}

function hasTraditionalOnlyHanzi(text) {
  return Array.from(String(text || '')).some((ch) => TRAD_ONLY_SET.has(ch));
}

function isLikelyChineseText(value) {
  const text = String(value || '').trim();
  if (!text || !/\p{Script=Han}/u.test(text)) return false;
  if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)) return false;
  const letters = text.match(/\p{L}/gu) || [];
  const han = text.match(/\p{Script=Han}/gu) || [];
  return han.length >= Math.max(1, Math.ceil(letters.length * 0.35));
}

function isLikelyChineseTranslation(candidate, original) {
  if (!isLikelyChineseText(candidate)) return false;
  return !isLikelyChineseText(original)
    && String(candidate || '').trim() !== String(original || '').trim();
}

function parseSyncedLyrics(value) {
  const source = String(value || '');
  if (!source.trim()) return [];
  const offsetMatch = source.match(/^\[offset:([+-]?\d+)\]/im);
  const offsetMs = Number(offsetMatch?.[1]) || 0;
  const entries = [];

  source.split(/\r?\n/).forEach((line) => {
    const stamps = [...line.matchAll(/\[(\d{1,3}):(\d{2}(?:\.\d{1,3})?)\]/g)];
    if (!stamps.length) return;
    const text = line
      .replace(/\[(\d{1,3}):(\d{2}(?:\.\d{1,3})?)\]/g, '')
      .replace(/<\d{1,3}:\d{2}(?:\.\d{1,3})?>/g, '')
      .trim();
    if (!text || CREDIT_LINE.test(text)) return;
    stamps.forEach((stamp) => {
      const minutes = Number(stamp[1]) || 0;
      const seconds = Number(stamp[2]) || 0;
      entries.push({ atMs: Math.max(0, Math.round((minutes * 60 + seconds) * 1000 + offsetMs)), text });
    });
  });

  entries.sort((left, right) => left.atMs - right.atMs);
  const merged = [];
  entries.forEach((entry) => {
    const previous = merged[merged.length - 1];
    if (previous?.atMs === entry.atMs) {
      if (!previous.translation && isLikelyChineseTranslation(entry.text, previous.text)) {
        previous.translation = entry.text;
      } else if (!previous.translation && isLikelyChineseTranslation(previous.text, entry.text)) {
        previous.translation = previous.text;
        previous.text = entry.text;
      } else if (!previous.text.includes(entry.text)) {
        previous.text += ` / ${entry.text}`;
      }
    } else if (previous?.text !== entry.text || entry.atMs - previous.atMs > 900) {
      merged.push(entry);
    }
  });
  return merged;
}

function mergeLyricTranslations(lines, translationLines, toleranceMs = 480) {
  const merged = (Array.isArray(lines) ? lines : []).map((line) => ({ ...line }));
  const translations = (Array.isArray(translationLines) ? translationLines : [])
    .filter((line) => line?.text && isLikelyChineseText(line.text));
  const used = new Set();

  merged.forEach((line) => {
    if (line.translation || !line?.text || isLikelyChineseText(line.text)) return;
    let bestIndex = -1;
    let bestDistance = Infinity;
    translations.forEach((translation, index) => {
      if (used.has(index) || !isLikelyChineseTranslation(translation.text, line.text)) return;
      const distance = Math.abs((Number(translation.atMs) || 0) - (Number(line.atMs) || 0));
      if (distance <= toleranceMs && distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    });
    if (bestIndex < 0) return;
    line.translation = translations[bestIndex].text;
    used.add(bestIndex);
  });
  return merged;
}

function stripArtistHeaderContext(value) {
  const s = String(value || '').normalize('NFC').trim();
  if (!s) return '';
  const separators = /\s+[—–]\s+/;
  const head = separators.test(s) ? s.split(separators)[0].trim() : s;
  return head
    .replace(/\s+[—–-]\s+.+?\s+-\s+(single|album|ep)$/i, '')
    .replace(/^by\s+/i, '')
    .trim();
}

function resolveCanonicalNfc(name) {
  const nfc = String(name || '').normalize('NFC').trim();
  if (!nfc) return { resolved: false, value: '' };
  const normNfc = normalize(nfc).normalize('NFC');
  const canonNfc = canonicalArtist(nfc).normalize('NFC');
  if (canonNfc && canonNfc !== normNfc) {
    return { resolved: true, value: canonNfc };
  }
  return { resolved: false, value: nfc };
}

function extractRawArtistTokens(raw) {
  const s = String(raw || '').normalize('NFC').trim();
  if (!s) return [];
  const replaced = s
    .replace(/\s+(?:feat\.?|ft\.?|with)\s+/gi, ',')
    .replace(/\s+[×x]\s+/gi, ',');
  return replaced
    .split(/[,&/、;|+·]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function extractLyricArtistInfo(rawArtist, _title = '') {
  let baseArtist = stripArtistHeaderContext(rawArtist);
  const bilingualAliases = [];
  const seenBilingual = new Set();

  for (let pass = 0; pass < 2; pass += 1) {
    const match = baseArtist.match(/^(.*?)(?:\s*[（(【\[]([^）)】\]]{1,80})[）)】\]])\s*$/u);
    if (!match) break;
    const base = match[1].trim();
    const alias = match[2].trim();
    if (!base || !alias) break;
    const baseHasLatin = LATIN_SCRIPT_RE.test(base);
    const aliasHasLatin = LATIN_SCRIPT_RE.test(alias);
    const baseHasCjk = CJK_SCRIPT_RE.test(base);
    const aliasHasCjk = CJK_SCRIPT_RE.test(alias);
    if ((baseHasCjk && aliasHasLatin) || (baseHasLatin && aliasHasCjk)) {
      baseArtist = base;
      const sanitizedAlias = sanitizeUnknownArtist(alias).normalize('NFC');
      const key = sanitizedAlias.toLowerCase();
      if (sanitizedAlias && !seenBilingual.has(key)) {
        seenBilingual.add(key);
        bilingualAliases.push(sanitizedAlias);
      }
    } else {
      break;
    }
  }

  const artist = sanitizeUnknownArtist(baseArtist).normalize('NFC');
  const artistAliases = [];
  const seenAliases = new Set();
  const pushAlias = (val) => {
    const clean = sanitizeUnknownArtist(val).normalize('NFC');
    if (!clean) return;
    const key = tradToSimp(clean).toLowerCase();
    if (!key || seenAliases.has(key)) return;
    seenAliases.add(key);
    artistAliases.push(clean);
  };

  pushAlias(artist);

  let lookupArtist = artist;
  if (artist) {
    const wholeCanon = resolveCanonicalNfc(artist);
    if (wholeCanon.resolved) {
      lookupArtist = wholeCanon.value;
      pushAlias(wholeCanon.value);
    } else {
      const tokens = splitArtistTokens(artist);
      if (tokens.length > 0) {
        let anyTokenResolved = false;
        const resolvedTokens = tokens.map((tok) => {
          const res = resolveCanonicalNfc(tok);
          if (res.resolved) anyTokenResolved = true;
          return res.value;
        });
        if (anyTokenResolved) {
          const joined = resolvedTokens.join(' & ').normalize('NFC');
          lookupArtist = joined;
          pushAlias(joined);
        }
      }
    }
  }

  for (const alias of bilingualAliases) {
    pushAlias(alias);
    const aliasCanon = resolveCanonicalNfc(alias);
    if (aliasCanon.resolved) {
      pushAlias(aliasCanon.value);
    }
  }

  return {
    artist,
    lookupArtist,
    artistAliases,
    bilingualAliases
  };
}

function extractDistinctArtistFallbackToken(context) {
  const artist = String(context?.artist || '').normalize('NFC').trim();
  const lookupArtist = String(context?.lookupArtist ?? artist).normalize('NFC').trim();
  const bilingualAliases = Array.isArray(context?.bilingualAliases) ? context.bilingualAliases : [];

  const rawTokens = extractRawArtistTokens(lookupArtist || artist);
  if (rawTokens.length > 1) {
    const anyKana = rawTokens.some(hasKana);
    const nonKanaLatin = rawTokens.filter((tok) => !hasKana(tok) && LATIN_SCRIPT_RE.test(tok));
    if (anyKana && nonKanaLatin.length > 0) {
      return nonKanaLatin.join(' ');
    }
    const nonKana = rawTokens.filter((tok) => !hasKana(tok));
    if (anyKana && nonKana.length > 0) {
      return nonKana.join(' ');
    }
    return rawTokens[0];
  }

  const probe = lookupArtist || artist;
  if ((hasKana(probe) || CJK_SCRIPT_RE.test(probe)) && LATIN_SCRIPT_RE.test(probe)) {
    const latinWords = probe.match(/[A-Za-z0-9][A-Za-z0-9'.-]*/g) || [];
    if (latinWords.length > 0) {
      const latinPart = latinWords.join(' ').trim();
      if (latinPart && latinPart.toLowerCase() !== probe.toLowerCase()) {
        return latinPart;
      }
    }
  }

  if (bilingualAliases.length > 0) {
    const latinAlias = bilingualAliases.find((a) => LATIN_SCRIPT_RE.test(a) && !CJK_SCRIPT_RE.test(a));
    return latinAlias || bilingualAliases[0];
  }

  return '';
}

function buildFallbackSearchTerms(context) {
  const catalogTitle = String(context?.catalogTitle || '').normalize('NFC').trim();
  if (!catalogTitle) return [];
  const artist = String(context?.artist || '').normalize('NFC').trim();
  const lookupArtist = String(context?.lookupArtist ?? artist).normalize('NFC').trim();
  const primaryTerm = String(context?.searchTerm || `${catalogTitle} ${lookupArtist}`)
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();
  const durationSeconds = Number(context?.durationSeconds) || 0;

  const seen = new Set();
  if (primaryTerm) seen.add(primaryTerm.toLowerCase());
  const fallbacks = [];
  const pushTerm = (raw) => {
    if (fallbacks.length >= 2) return;
    const term = String(raw || '').normalize('NFC').replace(/\s+/g, ' ').trim();
    if (!term) return;
    const key = term.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    fallbacks.push(term);
  };

  const simpTitle = tradToSimp(catalogTitle);
  const simpArtist = tradToSimp(lookupArtist);

  if (simpTitle !== catalogTitle || simpArtist !== lookupArtist) {
    pushTerm(`${simpTitle} ${simpArtist}`.trim());
  }

  const distinctArtistTok = extractDistinctArtistFallbackToken(context);
  if (distinctArtistTok) {
    pushTerm(`${simpTitle} ${tradToSimp(distinctArtistTok)}`.trim());
  }

  const rawTokens = extractRawArtistTokens(lookupArtist || artist);
  const isNonAsciiOrMulti = NON_ASCII_RE.test(catalogTitle)
    || NON_ASCII_RE.test(artist)
    || rawTokens.length > 1;
  if (artist && (durationSeconds > 5.0 || isNonAsciiOrMulti)) {
    pushTerm(simpTitle);
  }

  return fallbacks;
}

function buildLrclibFallbackQuery(context) {
  const catalogTitle = String(context?.catalogTitle || '').normalize('NFC').trim();
  if (!catalogTitle) return '';
  const distinctArtistTok = extractDistinctArtistFallbackToken(context);
  if (!distinctArtistTok) return '';
  const simpTitle = tradToSimp(catalogTitle);
  const q = `${simpTitle} ${tradToSimp(distinctArtistTok)}`.normalize('NFC').replace(/\s+/g, ' ').trim();
  const primaryArtist = String(context?.lookupArtist ?? context?.artist ?? '').normalize('NFC').trim();
  const primaryTerm = `${catalogTitle} ${primaryArtist}`.replace(/\s+/g, ' ').trim().toLowerCase();
  return q && q.toLowerCase() !== primaryTerm ? q : '';
}

function lyricLookupContext(rawMetadata = {}) {
  const displayCleanedTitle = cleanTitle(rawMetadata.title);
  let title = (cleanQueryText(displayCleanedTitle) || displayCleanedTitle).normalize('NFC');
  const rawArtist = rawMetadata.artist || rawMetadata.albumArtist;
  let artistInfo = extractLyricArtistInfo(rawArtist, title);

  if (!artistInfo.artist && title) {
    const split = splitArtistTitleFromStem(title);
    if (split.artist && split.title) {
      artistInfo = extractLyricArtistInfo(split.artist, split.title);
      title = (cleanQueryText(split.title) || split.title).normalize('NFC');
    }
  }

  const catalogTitle = (lookupTitle(title) || title).normalize('NFC');
  const { artist, lookupArtist, artistAliases, bilingualAliases } = artistInfo;
  const album = sanitizeGenericAlbum(rawMetadata.album || embeddedCollection(rawArtist)).normalize('NFC');
  const durationMs = Math.max(0, Number(rawMetadata.durationMs) || 0);
  const durationSeconds = durationMs / 1000;
  const storefront = String(rawMetadata.storefront || rawMetadata.networkCountry || 'cn')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '') || 'cn';

  return {
    title,
    catalogTitle,
    artist,
    lookupArtist,
    artistAliases,
    bilingualAliases,
    rawTitle: String(rawMetadata.title || '').normalize('NFC').trim(),
    rawArtist: String(rawArtist || '').normalize('NFC').trim(),
    album,
    durationMs,
    durationSeconds,
    fetchedWithoutDuration: durationSeconds <= 5.0,
    storefront,
    searchTerm: `${catalogTitle} ${lookupArtist}`.trim()
  };
}

function decodeHtmlEntities(value) {
  return String(value || '')
    .replaceAll('&apos;', "'")
    .replaceAll('&#39;', "'")
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

function stripSearchMarkup(value) {
  return decodeHtmlEntities(String(value || '').replace(/<[^>]*>/g, '')).trim();
}

function sanitizeHeadersNoCookie(headers = {}) {
  const out = {
    Accept: 'application/json',
    'User-Agent': 'GenrePoliceVisualization/0.1'
  };
  for (const [key, value] of Object.entries(headers || {})) {
    if (key.toLowerCase() === 'cookie' || value == null) continue;
    out[key] = value;
  }
  return out;
}

async function fetchJson(url, headers = {}, { method = 'GET', body = undefined, timeoutMs = PROVIDER_TIMEOUT_MS } = {}) {
  const options = {
    method,
    signal: AbortSignal.timeout(timeoutMs),
    headers: sanitizeHeadersNoCookie(headers)
  };
  if (body !== undefined) options.body = body;
  const response = await fetch(url, options);
  if (!response.ok) {
    const err = new Error(`Lyrics HTTP ${response.status}`);
    err.status = response.status;
    throw err;
  }
  return response.json();
}

async function fetchText(url, headers = {}, { timeoutMs = PROVIDER_TIMEOUT_MS } = {}) {
  const response = await fetch(url, {
    method: 'GET',
    signal: AbortSignal.timeout(timeoutMs),
    headers: sanitizeHeadersNoCookie({ Accept: 'text/plain, text/xml, application/xml, text/html, */*', ...headers })
  });
  if (!response.ok) {
    const err = new Error(`Lyrics HTTP ${response.status}`);
    err.status = response.status;
    throw err;
  }
  return response.text();
}

function stripYrcWordTags(body) {
  let out = '';
  let i = 0;
  while (i < body.length) {
    if (body[i] === '(') {
      const closeIdx = body.indexOf(')', i + 1);
      if (closeIdx > i + 1) {
        const inside = body.slice(i + 1, closeIdx);
        const parts = inside.split(',');
        if (parts.length <= 3
          && parts.length >= 2
          && /^\d+$/.test(parts[0])
          && /^\d+$/.test(parts[1])
          && (parts.length === 2 || parts[2] === '' || /^-?\d+$/.test(parts[2]))) {
          i = closeIdx + 1;
          continue;
        }
      }
    }
    out += body[i];
    i += 1;
  }
  return out;
}

function normalizeAuxLyricToLrc(raw) {
  const source = String(raw || '').replace(/^\uFEFF/, '');
  if (!source.trim()) return '';
  const out = [];
  let hasNonCreditText = false;

  for (const line of source.split(/\r?\n/)) {
    const t = line.trim().replace(/^\uFEFF/, '');
    if (!t || t.startsWith('{')) continue;

    if (t.startsWith('[')) {
      const closeIdx = t.indexOf(']');
      if (closeIdx > 1) {
        const hdr = t.slice(1, closeIdx);
        const body = t.slice(closeIdx + 1);
        const commaIdx = hdr.indexOf(',');
        if (commaIdx > 0) {
          const startS = hdr.slice(0, commaIdx).trim();
          const durS = hdr.slice(commaIdx + 1).trim();
          if (/^\d+$/.test(startS) && /^\d+$/.test(durS)) {
            const startMs = Number(startS);
            const mins = Math.floor(startMs / 60000);
            const secs = Math.floor((startMs % 60000) / 1000);
            const millis = startMs % 1000;
            const stripped = stripYrcWordTags(body).trim();
            if (stripped && stripped !== '//' && stripped !== '/') {
              if (!isCreditOrMetaLine(stripped)) hasNonCreditText = true;
              out.push(`[${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}]${stripped}`);
            }
            continue;
          }
        }
        const trimmedBody = body.trim();
        if (trimmedBody && trimmedBody !== '//' && trimmedBody !== '/' && !isCreditOrMetaLine(trimmedBody)) {
          hasNonCreditText = true;
        }
      }
    }
    out.push(t);
  }

  return hasNonCreditText ? out.join('\n') : '';
}

function decodeJwtJson(segment) {
  try {
    const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const raw = Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function extractBestDevToken(bundleText, nowSecs = Math.floor(Date.now() / 1000)) {
  const seen = new Set();
  let best = null;
  JWT_RE.lastIndex = 0;
  let match;
  while ((match = JWT_RE.exec(bundleText)) !== null) {
    const token = match[0];
    if (seen.has(token)) continue;
    seen.add(token);
    const parts = token.split('.');
    if (parts.length !== 3) continue;
    const header = decodeJwtJson(parts[0]);
    const payload = decodeJwtJson(parts[1]);
    if (!header || !payload) continue;

    const exp = Number.isFinite(Number(payload.exp)) ? Number(payload.exp) : null;
    if (exp !== null && exp <= nowSecs + 60) continue;

    let score = 0;
    if (payload.iss === 'AMPWebPlay') score += 100;
    if (header.kid === 'WebPlayKid') score += 50;
    if (header.alg === 'ES256') score += 20;
    if (header.typ === 'JWT') score += 10;
    if (exp !== null) score += 5;

    if (!best || score > best.score) {
      best = { score, token, exp };
    }
  }
  return best ? { token: best.token, exp: best.exp } : null;
}

function isDevTokenValid(cached, nowSecs = Math.floor(Date.now() / 1000)) {
  if (!cached?.token) return false;
  if (cached.exp == null) return true;
  return cached.exp > nowSecs + 120;
}

function resetAmllDevTokenCache() {
  cachedAppleDevToken = null;
  appleDevTokenInflight = null;
}

async function fetchAppleIndexBundlePaths(url, timeoutMs = APPLE_BROWSE_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: sanitizeHeadersNoCookie({
        Accept: 'text/html, */*',
        Referer: 'https://music.apple.com/'
      })
    });
    if (!response.ok) {
      const err = new Error(`Lyrics HTTP ${response.status}`);
      err.status = response.status;
      throw err;
    }

    if (typeof response.body?.getReader !== 'function') {
      const html = await response.text();
      return [...new Set(html.match(SCRIPT_SRC_RE) || [])];
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let html = '';
    let bytesRead = 0;
    let streamDone = false;

    try {
      while (bytesRead < APPLE_BROWSE_MAX_BYTES) {
        const { done, value } = await reader.read();
        if (done) {
          streamDone = true;
          break;
        }
        if (value) {
          if (typeof value === 'string') {
            bytesRead += Buffer.byteLength(value, 'utf8');
            html += value;
          } else {
            bytesRead += value.byteLength || value.length || 0;
            html += decoder.decode(value, { stream: true });
          }
        }
        const matches = html.match(SCRIPT_SRC_RE);
        if (matches && matches.length > 0) {
          controller.abort();
          await reader.cancel().catch(() => {});
          return [...new Set(matches)];
        }
      }
      html += decoder.decode();
      if (!streamDone) {
        controller.abort();
        await reader.cancel().catch(() => {});
      }
      return [...new Set(html.match(SCRIPT_SRC_RE) || [])];
    } finally {
      try {
        reader.releaseLock?.();
      } catch {
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAmllTtmlByUrl(url, matchScore, trackId) {
  let ttml;
  try {
    ttml = await fetchText(url, {}, { timeoutMs: AMLL_TTML_TIMEOUT_MS });
  } catch {
    return null;
  }
  const parsed = parseTtmlLyrics(ttml, 'AMLL syllable lyrics');
  if (!parsed || isEffectivelyInstrumentalOrEmpty(parsed)) return null;
  const source = parsed.isSyllableSynced ? 'AMLL syllable lyrics' : 'AMLL synced lyrics';
  const candidate = {
    ...parsed,
    source,
    provider: 'amll',
    trackId: String(trackId),
    matchScore
  };
  candidate.contentHash = computeLyricsContentHash(candidate);
  return candidate;
}

function finalizeAmllFallbackCandidate(candidate, auxTransPairs) {
  if (!candidate?.isSyllableSynced) return null;
  if (!hasAnyTranslation(candidate) && Array.isArray(auxTransPairs) && auxTransPairs.length > 0) {
    candidate.lines = alignTranslationsMonotonic(candidate.lines, auxTransPairs, 1350);
  }
  candidate.provider = 'amll';
  candidate.source = 'AMLL syllable lyrics';
  if (Array.isArray(auxTransPairs) && auxTransPairs.length > 0) {
    candidate._auxTransPairs = auxTransPairs;
  }
  candidate.contentHash = computeLyricsContentHash(candidate);
  return candidate;
}

async function getAppleMusicDevToken(storefrontHint = 'cn') {
  const nowSecs = Math.floor(Date.now() / 1000);
  if (isDevTokenValid(cachedAppleDevToken, nowSecs)) {
    return cachedAppleDevToken.token;
  }
  if (appleDevTokenInflight) return appleDevTokenInflight;

  appleDevTokenInflight = (async () => {
    const storefronts = [];
    const cleanSf = String(storefrontHint || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (cleanSf) storefronts.push(cleanSf);
    for (const fallback of ['cn', 'us']) {
      if (!storefronts.includes(fallback)) storefronts.push(fallback);
    }

    for (const sf of storefronts) {
      let bundlePaths;
      try {
        bundlePaths = await fetchAppleIndexBundlePaths(
          `https://music.apple.com/${sf}/browse`,
          APPLE_BROWSE_TIMEOUT_MS
        );
      } catch {
        continue;
      }

      for (const bundlePath of bundlePaths) {
        let jsText;
        try {
          jsText = await fetchText(`https://music.apple.com${bundlePath}`, {
            Referer: 'https://music.apple.com/'
          }, { timeoutMs: APPLE_BUNDLE_TIMEOUT_MS });
        } catch {
          continue;
        }
        const extracted = extractBestDevToken(jsText, Math.floor(Date.now() / 1000));
        if (extracted) {
          cachedAppleDevToken = extracted;
          return extracted.token;
        }
      }
    }
    return null;
  })().finally(() => {
    appleDevTokenInflight = null;
  });

  return appleDevTokenInflight;
}

function selectAmllStorefronts(context) {
  const primarySf = String(context?.storefront || 'cn')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '') || 'cn';
  const scriptProbe = `${context?.rawTitle || context?.title || context?.catalogTitle || ''} ${context?.rawArtist || context?.artist || ''}`.normalize('NFC');
  const fallbackOrder = hasKana(scriptProbe)
    ? ['jp', 'us']
    : hasTraditionalOnlyHanzi(scriptProbe)
      ? ['tw', 'us']
      : (primarySf !== 'cn' ? ['us', 'cn'] : ['us']);
  const storefronts = [primarySf];
  for (const sf of fallbackOrder) {
    if (!storefronts.includes(sf) && storefronts.length < 3) {
      storefronts.push(sf);
    }
  }
  return storefronts;
}

function selectAmllFallbackTerm(context, sf, primaryTerm) {
  const primaryLow = String(primaryTerm || '').normalize('NFC').trim().toLowerCase();
  const candidates = [];
  const catalogTitle = String(context?.catalogTitle || '').normalize('NFC').trim();
  const artist = String(context?.artist || '').normalize('NFC').trim();
  const lookupArtist = String(context?.lookupArtist ?? artist).normalize('NFC').trim();
  const bilingualAliases = Array.isArray(context?.bilingualAliases) ? context.bilingualAliases : [];

  if (sf === 'jp' && artist && artist.toLowerCase() !== lookupArtist.toLowerCase()) {
    candidates.push(`${catalogTitle} ${artist}`.trim());
  }
  if (sf === 'us' && bilingualAliases.length > 0) {
    const latinAlias = bilingualAliases.find((a) => LATIN_SCRIPT_RE.test(a) && !CJK_SCRIPT_RE.test(a));
    if (latinAlias) candidates.push(`${catalogTitle} ${latinAlias}`.trim());
  }
  candidates.push(...buildFallbackSearchTerms(context));
  if (sf !== 'jp' && artist && artist.toLowerCase() !== lookupArtist.toLowerCase()) {
    candidates.push(`${catalogTitle} ${artist}`.trim());
  }

  for (const raw of candidates) {
    const term = String(raw || '').normalize('NFC').replace(/\s+/g, ' ').trim();
    if (term && term.toLowerCase() !== primaryLow) {
      return term;
    }
  }
  return '';
}

async function searchAppleStorefrontRanked(sf, term, devToken, query) {
  const searchUrl = new URL(`https://amp-api.music.apple.com/v1/catalog/${sf}/search`);
  searchUrl.searchParams.set('term', term);
  searchUrl.searchParams.set('types', 'songs');
  searchUrl.searchParams.set('limit', '8');

  let payload;
  try {
    payload = await fetchJson(searchUrl, {
      Authorization: `Bearer ${devToken}`,
      Origin: 'https://music.apple.com',
      Referer: 'https://music.apple.com/'
    }, { timeoutMs: 3000 });
  } catch (error) {
    if (error?.status === 401 || error?.status === 403) {
      cachedAppleDevToken = null;
      return { authFailed: true, ranked: [] };
    }
    return { authFailed: false, ranked: [] };
  }

  const items = payload?.results?.songs?.data;
  if (!Array.isArray(items) || !items.length) {
    return { authFailed: false, ranked: [] };
  }

  const normalized = items
    .map((item) => {
      const id = String(item?.id ?? '').trim();
      if (!id || !/^\d+$/.test(id)) return null;
      const attrs = item.attributes || item;
      return {
        id,
        title: String(attrs.name || ''),
        artist: String(attrs.artistName || ''),
        album: String(attrs.albumName || ''),
        durationSec: Number(attrs.durationInMillis || 0) / 1000
      };
    })
    .filter(Boolean);

  return {
    authFailed: false,
    ranked: rankCatalogCandidatesTwoPass(query, normalized, { albumBonus: 12 })
  };
}

async function fetchAmllCandidate(context) {
  if (!context?.catalogTitle) return [];
  const storefronts = selectAmllStorefronts(context);
  const devToken = await getAppleMusicDevToken(storefronts[0]);
  if (!devToken) return [];

  const primaryTerm = String(context.searchTerm || context.catalogTitle)
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();
  const query = {
    title: context.catalogTitle,
    artist: context.artist,
    artistAliases: context.artistAliases,
    album: context.album,
    durationSec: context.durationSeconds
  };

  const triedAdamIds = new Set();
  let bestSyncedFallback = null;

  for (const sf of storefronts) {
    let searchRes = await searchAppleStorefrontRanked(sf, primaryTerm, devToken, query);
    if (searchRes.authFailed) break;

    if (searchRes.ranked.length === 0) {
      const fallbackTerm = selectAmllFallbackTerm(context, sf, primaryTerm);
      if (fallbackTerm) {
        searchRes = await searchAppleStorefrontRanked(sf, fallbackTerm, devToken, query);
        if (searchRes.authFailed) break;
      }
    }

    if (searchRes.ranked.length === 0) continue;

    const toCheck = [];
    for (const entry of searchRes.ranked) {
      const aid = entry.candidate.id;
      if (triedAdamIds.has(aid)) continue;
      triedAdamIds.add(aid);
      toCheck.push(entry);
      if (toCheck.length >= 4) break;
    }
    if (!toCheck.length) continue;

    const fetched = await Promise.all(
      toCheck.map((entry) => fetchAmllTtmlByUrl(
        `${AMLL_TTML_DB_BASE}/am-lyrics/${entry.candidate.id}.ttml`,
        entry.score,
        entry.candidate.id
      ))
    );

    const syllableHit = fetched.find((cand) => cand?.isSyllableSynced);
    if (syllableHit) {
      return [syllableHit];
    }

    const syncedHit = fetched.find(Boolean);
    if (syncedHit && (!bestSyncedFallback || (syncedHit.matchScore || 0) > (bestSyncedFallback.matchScore || 0))) {
      bestSyncedFallback = syncedHit;
    }
  }

  return bestSyncedFallback ? [bestSyncedFallback] : [];
}

async function fetchNeteaseSearchSongs(searchTerm) {
  const headers = {
    Referer: 'https://music.163.com/',
    Origin: 'https://music.163.com'
  };

  const primaryUrl = new URL('https://music.163.com/api/search/get/');
  primaryUrl.searchParams.set('s', searchTerm);
  primaryUrl.searchParams.set('type', '1');
  primaryUrl.searchParams.set('limit', '20');
  primaryUrl.searchParams.set('offset', '0');

  try {
    const primary = await fetchJson(primaryUrl, headers, { method: 'POST' });
    const songs = primary?.result?.songs;
    if (Array.isArray(songs) && songs.length > 0) return songs;
  } catch {
  }

  const fallbackUrl = new URL('https://music.163.com/api/cloudsearch/pc');
  fallbackUrl.searchParams.set('s', searchTerm);
  fallbackUrl.searchParams.set('type', '1');
  fallbackUrl.searchParams.set('limit', '20');
  fallbackUrl.searchParams.set('offset', '0');
  const fallback = await fetchJson(fallbackUrl, { Referer: 'https://music.163.com/' });
  return Array.isArray(fallback?.result?.songs) ? fallback.result.songs : [];
}

async function fetchNeteaseCandidate(context) {
  if (!context?.catalogTitle) return [];
  const primaryTerm = String(context.searchTerm || context.catalogTitle)
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();

  const query = {
    title: context.catalogTitle,
    artist: context.artist,
    artistAliases: context.artistAliases,
    album: context.album,
    durationSec: context.durationSeconds
  };

  const searchTerms = [primaryTerm, ...buildFallbackSearchTerms(context)];
  let ranked = [];
  for (const term of searchTerms) {
    let rows;
    try {
      rows = await fetchNeteaseSearchSongs(term);
    } catch {
      continue;
    }
    if (!rows.length) continue;

    const candidates = rows
      .filter((row) => row?.id != null)
      .map((row) => ({
        id: row.id,
        title: String(row.name || ''),
        artist: (row.ar || row.artists || []).map((entry) => entry?.name || '').filter(Boolean).join(', '),
        album: String(row.al?.name || row.album?.name || ''),
        alias: Array.isArray(row.alias) ? String(row.alias[0] || '') : '',
        durationSec: Number(row.dt || row.duration || 0) / 1000
      }));

    ranked = rankCatalogCandidatesTwoPass(query, candidates, { albumBonus: 15 });
    if (ranked.length > 0) break;
  }
  if (!ranked.length) return [];
  const topEntries = [];
  const seenIds = new Set();
  for (const item of ranked) {
    if (seenIds.has(item.candidate.id)) continue;
    seenIds.add(item.candidate.id);
    topEntries.push(item);
    if (topEntries.length >= 3) break;
  }

  const headers = { Referer: 'https://music.163.com/' };
  const results = [];
  let bestLineFallback = null;

  for (const entry of topEntries) {
    const sid = entry.candidate.id;
    const sidStr = String(sid ?? '').trim();
    const lyricUrl = new URL('https://music.163.com/api/song/lyric');
    lyricUrl.searchParams.set('os', 'pc');
    lyricUrl.searchParams.set('id', sidStr);
    lyricUrl.searchParams.set('lv', '-1');
    lyricUrl.searchParams.set('kv', '-1');
    lyricUrl.searchParams.set('tv', '-1');
    lyricUrl.searchParams.set('rv', '-1');
    lyricUrl.searchParams.set('yv', '-1');
    lyricUrl.searchParams.set('ytv', '-1');
    lyricUrl.searchParams.set('yrv', '-1');

    const payload = await fetchJson(lyricUrl, headers).catch(() => null);

    const yrcRaw = String(payload?.yrc?.lyric || '').trim();
    const lrcRaw = String(payload?.lrc?.lyric || '').trim();
    if (payload && (payload.nolyric || payload.pureMusic) && !yrcRaw && !lrcRaw) continue;

    const auxSources = [
      { raw: payload?.ytlrc?.lyric, isTranslation: true },
      { raw: payload?.tlyric?.lyric, isTranslation: true },
      { raw: payload?.yromalrc?.lyric, isTranslation: false },
      { raw: payload?.romalrc?.lyric, isTranslation: false }
    ];
    let selectedAux = '';
    let selectedAuxIsTranslation = false;
    for (const src of auxSources) {
      if (!src.raw || !String(src.raw).trim()) continue;
      const normalizedAux = normalizeAuxLyricToLrc(src.raw);
      if (normalizedAux) {
        selectedAux = normalizedAux;
        selectedAuxIsTranslation = src.isTranslation;
        break;
      }
    }

    const auxTransPairs = selectedAux && selectedAuxIsTranslation
      ? parseLrcTimestampMapWithClears(selectedAux, { stripCredits: true }).pairs
      : [];

    if (yrcRaw) {
      const parsed = parseYrcLyrics(yrcRaw, selectedAux || null, 'NETEASE syllable lyrics');
      if (parsed && !isEffectivelyInstrumentalOrEmpty(parsed)) {
        const candidate = {
          ...parsed,
          provider: 'netease',
          trackId: sid,
          matchScore: entry.score,
          _auxTransPairs: auxTransPairs
        };
        candidate.contentHash = computeLyricsContentHash(candidate);
        results.push(candidate);
        break;
      }
    }

    if (/^\d+$/.test(sidStr)) {
      const amllCandidate = await fetchAmllTtmlByUrl(
        `${AMLL_TTML_DB_BASE}/ncm-lyrics/${sidStr}.ttml`,
        entry.score,
        sidStr
      );
      const upgradedAmll = finalizeAmllFallbackCandidate(amllCandidate, auxTransPairs);
      if (upgradedAmll) {
        results.push(upgradedAmll);
        break;
      }
    }

    if (!payload) continue;

    if (!bestLineFallback && lrcRaw) {
      const parsed = parseLrcLyrics(lrcRaw, selectedAux || null, 'NETEASE synced lyrics');
      if (parsed && !isEffectivelyInstrumentalOrEmpty(parsed)) {
        const source = parsed.isSyllableSynced ? 'NETEASE syllable lyrics' : 'NETEASE synced lyrics';
        const candidate = {
          ...parsed,
          source,
          provider: 'netease',
          trackId: sid,
          matchScore: entry.score,
          _auxTransPairs: auxTransPairs
        };
        candidate.contentHash = computeLyricsContentHash(candidate);
        bestLineFallback = candidate;
      }
    }
  }

  if (!results.length && bestLineFallback) {
    results.push(bestLineFallback);
  }
  return results;
}

function decodeTencentLyric(value) {
  if (!value) return '';
  const trimmed = String(value).trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('[') || trimmed.includes('\n[')) {
    return decodeHtmlEntities(trimmed);
  }
  try {
    const compact = decodeURIComponent(trimmed).replace(/\s+/g, '');
    const decoded = Buffer.from(compact, 'base64').toString('utf8');
    if (decoded.includes('[')) return decodeHtmlEntities(decoded);
  } catch {
    try {
      const compact = trimmed.replace(/\s+/g, '');
      const decoded = Buffer.from(compact, 'base64').toString('utf8');
      if (decoded.includes('[')) return decodeHtmlEntities(decoded);
    } catch {
      return '';
    }
  }
  return '';
}

function cleanQqSecondaryLrc(raw) {
  const source = String(raw || '');
  if (!source.trim()) return '';
  const kept = [];
  let hasRealText = false;
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const closeIdx = trimmed.lastIndexOf(']');
    if (closeIdx >= 0) {
      const body = trimmed.slice(closeIdx + 1).trim();
      if (body === '//' || body === '/') continue;
      if (QQ_TRANSLATION_COPYRIGHT_RE.test(tradToSimp(body))) continue;
      if (body && !isCreditOrMetaLine(body)) hasRealText = true;
    } else if (QQ_TRANSLATION_COPYRIGHT_RE.test(tradToSimp(trimmed))) {
      continue;
    }
    kept.push(trimmed);
  }
  return hasRealText ? kept.join('\n') : '';
}

async function fetchTencentSearchSongs(searchTerm) {
  try {
    const payload = {
      comm: TENCENT_MUSICU_COMM,
      search: {
        module: 'music.search.SearchCgiService',
        method: 'DoSearchForQQMusicDesktop',
        param: {
          query: searchTerm,
          page_num: 1,
          num_per_page: 20,
          search_type: 0
        }
      }
    };
    const json = await fetchJson('https://u.y.qq.com/cgi-bin/musicu.fcg', {
      Referer: 'https://y.qq.com/',
      Origin: 'https://y.qq.com',
      'Content-Type': 'application/json'
    }, {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 1800
    });
    const list = json?.search?.data?.body?.song?.list;
    if (Array.isArray(list) && list.length > 0) return list;
  } catch {
  }

  const searchUrl = new URL('https://shc6.y.qq.com/soso/fcgi-bin/search_for_qq_cp');
  searchUrl.searchParams.set('format', 'json');
  searchUrl.searchParams.set('n', '20');
  searchUrl.searchParams.set('p', '1');
  searchUrl.searchParams.set('w', searchTerm);
  searchUrl.searchParams.set('cr', '1');
  searchUrl.searchParams.set('g_tk', '5381');
  searchUrl.searchParams.set('t', '0');
  const legacy = await fetchJson(searchUrl, { Referer: 'https://y.qq.com/' });
  return Array.isArray(legacy?.data?.song?.list) ? legacy.data.song.list : [];
}

async function fetchTencentLyricPayload(songmid) {
  const mid = String(songmid || '').trim();
  if (!mid) return null;

  try {
    const param = /^\d+$/.test(mid)
      ? {
        crypt: 0, lrc_t: 0, qrc: 0, qrc_t: 0, roma: 1, roma_t: 0,
        trans: 1, trans_t: 0, type: 0, songId: Number(mid)
      }
      : {
        crypt: 0, lrc_t: 0, qrc: 0, qrc_t: 0, roma: 1, roma_t: 0,
        trans: 1, trans_t: 0, type: 0, songMid: mid
      };
    const json = await fetchJson('https://u.y.qq.com/cgi-bin/musicu.fcg', {
      Referer: 'https://y.qq.com/',
      Origin: 'https://y.qq.com',
      'Content-Type': 'application/json'
    }, {
      method: 'POST',
      body: JSON.stringify({
        comm: TENCENT_MUSICU_COMM,
        lyr: {
          module: 'music.musichallSong.PlayLyricInfo',
          method: 'GetPlayLyricInfo',
          param
        }
      })
    });
    const node = json?.lyr?.data || json;
    if (node?.lyric && String(node.lyric).trim()) return node;
  } catch {
  }

  const lyricUrl = new URL('https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg');
  lyricUrl.searchParams.set('songmid', mid);
  lyricUrl.searchParams.set('g_tk', '5381');
  lyricUrl.searchParams.set('loginUin', '0');
  lyricUrl.searchParams.set('hostUin', '0');
  lyricUrl.searchParams.set('inCharset', 'utf8');
  lyricUrl.searchParams.set('outCharset', 'utf-8');
  lyricUrl.searchParams.set('notice', '0');
  lyricUrl.searchParams.set('platform', 'yqq');
  lyricUrl.searchParams.set('needNewCode', '0');
  lyricUrl.searchParams.set('format', 'json');
  return fetchJson(lyricUrl, { Referer: 'https://y.qq.com/' }).catch(() => null);
}

async function fetchTencentCandidate(context) {
  if (!context?.catalogTitle) return [];
  const primaryTerm = String(context.searchTerm || context.catalogTitle)
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();

  const query = {
    title: context.catalogTitle,
    artist: context.artist,
    artistAliases: context.artistAliases,
    album: context.album,
    durationSec: context.durationSeconds
  };

  const searchTerms = [primaryTerm, ...buildFallbackSearchTerms(context)];
  let ranked = [];
  for (const term of searchTerms) {
    let rows;
    try {
      rows = await fetchTencentSearchSongs(term);
    } catch {
      continue;
    }
    if (!rows.length) continue;

    const candidates = rows
      .map((row) => {
        const songId = String(row?.id || row?.songid || '').trim();
        const songmid = String(row?.mid || row?.songmid || songId || '').trim();
        if (!songmid) return null;
        const title = stripSearchMarkup(row.name || row.title || row.songname || row.songorig || '');
        const artist = (row.singer || []).map((entry) => stripSearchMarkup(entry?.name || '')).filter(Boolean).join(', ');
        const album = stripSearchMarkup(row.album?.name || row.albumname || '');
        const durationSec = Number(row.interval || 0);
        return { songmid, songId, title, artist, album, durationSec };
      })
      .filter(Boolean);

    ranked = rankCatalogCandidatesTwoPass(query, candidates, { albumBonus: 15 });
    if (ranked.length > 0) break;
  }
  if (!ranked.length) return [];
  const topEntries = [];
  const seenMids = new Set();
  for (const item of ranked) {
    if (seenMids.has(item.candidate.songmid)) continue;
    seenMids.add(item.candidate.songmid);
    topEntries.push(item);
    if (topEntries.length >= 3) break;
  }

  const results = [];
  let bestLineFallback = null;

  for (const entry of topEntries) {
    const mid = entry.candidate.songmid;
    const songId = entry.candidate.songId;
    const amllPromise = /^\d+$/.test(songId)
      ? fetchAmllTtmlByUrl(`${AMLL_TTML_DB_BASE}/qq-lyrics/${songId}.ttml`, entry.score, songId)
      : Promise.resolve(null);
    const [node, amllCandidate] = await Promise.all([
      fetchTencentLyricPayload(mid),
      amllPromise
    ]);

    const decodedTrans = cleanQqSecondaryLrc(decodeTencentLyric(node?.trans));
    const auxTransPairs = decodedTrans
      ? parseLrcTimestampMapWithClears(decodedTrans, { stripCredits: true }).pairs
      : [];

    const upgradedAmll = finalizeAmllFallbackCandidate(amllCandidate, auxTransPairs);
    if (upgradedAmll) {
      results.push(upgradedAmll);
      break;
    }

    const decodedLrc = decodeTencentLyric(node?.lyric);
    if (!decodedLrc || !decodedLrc.includes('[')) continue;

    const decodedRoma = cleanQqSecondaryLrc(decodeTencentLyric(node?.roma));
    const secondary = decodedTrans || decodedRoma || null;

    const parsed = parseLrcLyrics(decodedLrc, secondary, 'QQ MUSIC synced lyrics');
    if (!parsed || isEffectivelyInstrumentalOrEmpty(parsed)) continue;

    const source = parsed.isSyllableSynced ? 'QQ MUSIC syllable lyrics' : 'QQ MUSIC synced lyrics';
    const candidate = {
      ...parsed,
      source,
      provider: 'tencent',
      trackId: mid,
      matchScore: entry.score,
      _auxTransPairs: auxTransPairs
    };
    candidate.contentHash = computeLyricsContentHash(candidate);

    if (candidate.isSyllableSynced) {
      results.push(candidate);
      break;
    }
    if (!bestLineFallback) bestLineFallback = candidate;
  }

  if (!results.length && bestLineFallback) {
    results.push(bestLineFallback);
  }
  return results;
}

function rankAndParseLrclibRows(payload, context) {
  const rows = (Array.isArray(payload) ? payload : [payload])
    .filter((row) => row?.syncedLyrics && !row.instrumental);
  if (!rows.length) return [];

  const query = {
    title: context.catalogTitle,
    artist: context.artist,
    artistAliases: context.artistAliases,
    album: context.album,
    durationSec: context.durationSeconds
  };

  const candidates = rows.map((row) => ({
    row,
    title: String(row.trackName || row.name || ''),
    artist: String(row.artistName || ''),
    album: String(row.albumName || ''),
    durationSec: Number(row.duration) || 0
  }));

  const ranked = rankCatalogCandidatesTwoPass(query, candidates, { albumBonus: 12 });
  const results = [];
  for (const item of ranked.slice(0, 3)) {
    const row = item.candidate.row;
    const parsed = parseLrcLyrics(row.syncedLyrics, null, 'LRCLIB synced lyrics');
    if (!parsed || isEffectivelyInstrumentalOrEmpty(parsed)) continue;
    const source = parsed.isSyllableSynced ? 'LRCLIB syllable lyrics' : 'LRCLIB synced lyrics';
    const candidate = {
      ...parsed,
      source,
      provider: 'lrclib',
      trackId: row.id || 0,
      matchScore: item.score
    };
    candidate.contentHash = computeLyricsContentHash(candidate);
    results.push(candidate);
    break;
  }
  return results;
}

async function fetchLrclibStructured(trackName, artistName, albumName, context) {
  const url = new URL('https://lrclib.net/api/search');
  url.searchParams.set('track_name', trackName);
  if (artistName) {
    url.searchParams.set('artist_name', artistName);
  }
  if (albumName) {
    url.searchParams.set('album_name', albumName);
  }

  const payload = await fetchJson(url, {
    'Lrclib-Client': 'GenrePoliceVisualization v0.1 (transparent desktop visualizer)'
  });
  return rankAndParseLrclibRows(payload, context);
}

async function fetchLrclibQuery(queryText, context) {
  const url = new URL('https://lrclib.net/api/search');
  url.searchParams.set('q', queryText);
  const payload = await fetchJson(url, {
    'Lrclib-Client': 'GenrePoliceVisualization v0.1 (transparent desktop visualizer)'
  });
  return rankAndParseLrclibRows(payload, context);
}

async function fetchLrclibCandidate(context) {
  if (!context?.catalogTitle) return [];
  const primaryTitle = String(context.catalogTitle).normalize('NFC').trim();
  const primaryArtist = String(context.lookupArtist ?? context.artist ?? '').normalize('NFC').trim();

  // Pass 1: structured search (with album, then without album)
  if (context.album) {
    try {
      const withAlbum = await fetchLrclibStructured(primaryTitle, primaryArtist, context.album, context);
      if (withAlbum.length > 0) return withAlbum;
    } catch {
    }
  }
  const pass1 = await fetchLrclibStructured(primaryTitle, primaryArtist, '', context);
  if (pass1.length > 0) return pass1;

  // Pass 2: Simplified Chinese structured search when tradToSimp changes title or artist
  const simpTitle = tradToSimp(primaryTitle);
  const simpArtist = tradToSimp(primaryArtist);
  if (simpTitle !== primaryTitle || simpArtist !== primaryArtist) {
    const pass2 = await fetchLrclibStructured(simpTitle, simpArtist, '', context).catch(() => []);
    if (pass2.length > 0) return pass2;
  }

  // Pass 3: /api/search?q=<fallback> only for genuinely distinct fallback queries
  const fallbackQ = buildLrclibFallbackQuery(context);
  if (fallbackQ) {
    const pass3 = await fetchLrclibQuery(fallbackQ, context).catch(() => []);
    if (pass3.length > 0) return pass3;
  }

  return [];
}

function collectProviderResults(tasks, timeoutMs = AGGREGATION_WINDOW_MS) {
  return new Promise((resolve) => {
    const results = [];
    let remaining = tasks.length;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(results);
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    tasks.forEach((task) => {
      Promise.resolve(task).then((result) => {
        if (!finished) results.push(Array.isArray(result) ? result : []);
      }, () => {
      }).finally(() => {
        remaining -= 1;
        if (remaining === 0) finish();
      });
    });
  });
}

function hasAnyTranslation(lyrics) {
  return Array.isArray(lyrics?.lines) && lyrics.lines.some((line) => Boolean(line?.translation));
}

function extractBackfillTranslationPairs(candidates) {
  const ordered = candidates
    .filter((c) => c && (
      c.provider === 'netease'
      || c.provider === 'tencent'
      || (Array.isArray(c._auxTransPairs) && c._auxTransPairs.length > 0)
      || hasAnyTranslation(c)
    ))
    .sort((a, b) => (PROVIDER_TIER_PRIORITY[b.provider] || 0) - (PROVIDER_TIER_PRIORITY[a.provider] || 0)
      || (b.matchScore || 0) - (a.matchScore || 0));

  for (const cand of ordered) {
    if (Array.isArray(cand._auxTransPairs) && cand._auxTransPairs.length > 0) {
      return cand._auxTransPairs;
    }
    const fromLines = (cand.lines || [])
      .filter((l) => l?.translation)
      .map((l) => ({ atMs: l.atMs, text: l.translation }));
    if (fromLines.length > 0) return fromLines;
  }
  return [];
}

function isLeadingTrackHeaderLine(text, context) {
  const rawText = String(text || '').normalize('NFC').trim();
  const lineKey = compactTitleKey(stripNonEditionBrackets(rawText));
  const titleKey = compactTitleKey(stripNonEditionBrackets(context?.catalogTitle || context?.title || ''));
  if (!lineKey || !titleKey) return false;
  if (lineKey === titleKey) return true;

  const artistCandidates = [
    context?.artist || '',
    context?.lookupArtist || '',
    ...(Array.isArray(context?.artistAliases) ? context.artistAliases : [])
  ];
  const artistKeySet = new Set();
  for (const name of artistCandidates) {
    if (!name) continue;
    const fullKey = compactTitleKey(stripNonEditionBrackets(name));
    if (fullKey) artistKeySet.add(fullKey);
    for (const token of splitArtistTokens(name)) {
      const tokKey = compactTitleKey(token);
      if (tokKey) artistKeySet.add(tokKey);
    }
  }

  for (const artistKey of artistKeySet) {
    if (lineKey === `${titleKey}${artistKey}` || lineKey === `${artistKey}${titleKey}`) {
      return true;
    }
  }

  for (const sep of [' - ', ' — ', ' – ']) {
    const idx = rawText.indexOf(sep);
    if (idx <= 0 || idx + sep.length >= rawText.length) continue;
    const left = rawText.slice(0, idx).trim();
    const right = rawText.slice(idx + sep.length).trim();
    const leftKey = compactTitleKey(stripNonEditionBrackets(left));
    const rightKey = compactTitleKey(stripNonEditionBrackets(right));
    let otherSide = '';
    if (leftKey === titleKey) otherSide = right;
    else if (rightKey === titleKey) otherSide = left;
    if (!otherSide) continue;
    const otherKey = compactTitleKey(stripNonEditionBrackets(otherSide));
    if (otherKey && artistKeySet.has(otherKey)) return true;
    const otherTokens = splitArtistTokens(otherSide).map((t) => compactTitleKey(t)).filter(Boolean);
    if (otherTokens.some((tok) => artistKeySet.has(tok))) return true;
  }

  return false;
}

function isPureLatinLineTrack(context, candidates) {
  const titleText = String(context?.catalogTitle || context?.title || '');
  if (CJK_SCRIPT_RE.test(titleText)) return false;
  let hasLatin = LATIN_SCRIPT_RE.test(titleText);
  for (const cand of candidates) {
    const lines = Array.isArray(cand?.lines) ? cand.lines : [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const text = String(line?.text || '').trim();
      if (!text || isCreditOrMetaLine(text)) continue;
      if (i <= 2 && (Number(line?.atMs) || 0) <= 2500 && isLeadingTrackHeaderLine(text, context)) {
        continue;
      }
      if (CJK_SCRIPT_RE.test(text)) return false;
      if (LATIN_SCRIPT_RE.test(text)) hasLatin = true;
    }
  }
  return hasLatin;
}

function stripLeadingTrackHeaderLines(lyrics, context) {
  if (!lyrics || !Array.isArray(lyrics.lines) || lyrics.lines.length <= 1) return lyrics;
  const filteredLines = lyrics.lines.filter((line, index) => {
    if (index > 2 || (Number(line?.atMs) || 0) > 2500) return true;
    return !isLeadingTrackHeaderLine(line?.text, context);
  });
  if (!filteredLines.length || filteredLines.length === lyrics.lines.length) return lyrics;
  return { ...lyrics, lines: filteredLines };
}

async function fetchLyrics(rawMetadata) {
  const context = lyricLookupContext(rawMetadata);
  if (!context.catalogTitle) return null;

  const aggregationTimeoutMs = isDevTokenValid(cachedAppleDevToken)
    ? AGGREGATION_WINDOW_MS
    : COLD_START_AGGREGATION_WINDOW_MS;

  const providerResults = await collectProviderResults([
    fetchAmllCandidate(context),
    fetchNeteaseCandidate(context),
    fetchTencentCandidate(context),
    fetchLrclibCandidate(context)
  ], aggregationTimeoutMs);

  const allCandidates = providerResults.flat().filter(Boolean);
  if (!allCandidates.length) return null;

  const syllableCandidates = allCandidates
    .filter((c) => c.isSyllableSynced === true)
    .sort((a, b) => (PROVIDER_TIER_PRIORITY[b.provider] || 0) - (PROVIDER_TIER_PRIORITY[a.provider] || 0)
      || (b.matchScore || 0) - (a.matchScore || 0));

  const backfillPairs = extractBackfillTranslationPairs(allCandidates);

  let winner = null;
  if (syllableCandidates.length > 0) {
    winner = { ...syllableCandidates[0] };
  } else {
    const hasBackfill = backfillPairs.length > 0;
    const pureLatin = isPureLatinLineTrack(context, allCandidates);
    const lineTierPriority = (provider) => {
      if (pureLatin && provider === 'lrclib') return 5;
      return PROVIDER_TIER_PRIORITY[provider] || 0;
    };
    const lineCandidates = allCandidates
      .map((cand) => ({
        cand,
        effectiveScore: (cand.matchScore || 0)
          + (!hasBackfill && hasAnyTranslation(cand) ? 8 : 0)
          + (pureLatin && cand.provider === 'lrclib' ? 6 : 0)
      }))
      .sort((a, b) => b.effectiveScore - a.effectiveScore
        || lineTierPriority(b.cand.provider) - lineTierPriority(a.cand.provider));
    winner = { ...lineCandidates[0].cand };
  }

  if (!hasAnyTranslation(winner) && backfillPairs.length > 0) {
    winner.lines = alignTranslationsMonotonic(winner.lines, backfillPairs, 1350);
  }

  const sanitized = stripLeadingTrackHeaderLines(winner, context);
  const filtered = applyTranslationFilter(sanitized);
  const { matchScore, _auxTransPairs, ...publicLyrics } = filtered;
  if (context.fetchedWithoutDuration) {
    publicLyrics.fetchedWithoutDuration = true;
  }
  publicLyrics.contentHash = computeLyricsContentHash(publicLyrics);
  return publicLyrics;
}

class LyricsResolver {
  constructor({ capacity = LYRICS_CACHE_CAPACITY, negativeCooldownMs = NEGATIVE_COOLDOWN_MS } = {}) {
    this.capacity = Math.max(1, Number(capacity) || LYRICS_CACHE_CAPACITY);
    this.negativeCooldownMs = Math.max(0, Number(negativeCooldownMs) || NEGATIVE_COOLDOWN_MS);
    this.cache = new Map();
    this.negativeCooldown = new Map();
  }

  _cacheKey(rawMetadata = {}) {
    const context = lyricLookupContext(rawMetadata);
    if (!context.catalogTitle) return '';
    const durBucket = context.fetchedWithoutDuration
      ? 'nodur'
      : String(Math.round(context.durationSeconds / 2));
    return [
      normalize(context.lookupArtist || context.artist),
      normalize(context.catalogTitle),
      durBucket
    ].join('::');
  }

  _getLru(key) {
    if (!this.cache.has(key)) return undefined;
    const value = this.cache.get(key);
    this.cache.delete(key);
    this.cache.set(key, value);
    return value;
  }

  _setLru(key, value) {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.capacity) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) this.cache.delete(oldestKey);
    }
    this.cache.set(key, value);
  }

  async resolve(rawMetadata = {}, { bypassCache = false } = {}) {
    const key = this._cacheKey(rawMetadata);
    if (!key) return null;

    const now = Date.now();
    if (!bypassCache) {
      const cached = this._getLru(key);
      if (cached !== undefined) return cached;

      const cooldownUntil = this.negativeCooldown.get(key);
      if (cooldownUntil && now < cooldownUntil) {
        return null;
      }
      if (cooldownUntil) this.negativeCooldown.delete(key);
    } else {
      this.negativeCooldown.delete(key);
    }

    const result = await fetchLyrics(rawMetadata).catch(() => null);
    if (result) {
      this.negativeCooldown.delete(key);
      this._setLru(key, result);
      return result;
    }

    if (this.negativeCooldownMs > 0) {
      this.negativeCooldown.set(key, Date.now() + this.negativeCooldownMs);
    }
    return null;
  }

  clear() {
    this.cache.clear();
    this.negativeCooldown.clear();
  }
}

module.exports = {
  LyricsResolver,
  parseSyncedLyrics,
  mergeLyricTranslations,
  extractLyricArtistInfo,
  lyricLookupContext,
  buildFallbackSearchTerms,
  fetchLyrics,
  fetchAmllCandidate,
  fetchLrclibCandidate,
  fetchNeteaseCandidate,
  fetchTencentCandidate,
  decodeTencentLyric,
  resetAmllDevTokenCache
};
