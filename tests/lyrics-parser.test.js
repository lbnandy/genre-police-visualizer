'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseTimestampMs,
  parseTtmlLyrics,
  parseYrcLyrics,
  parseLrcLyrics,
  buildWordCjkUnitsFromSyllables,
  alignTranslationsMonotonic,
  computeLyricsContentHash
} = require('../src/lyrics-parser');

test('parseTimestampMs supports ms, s, SS.fff, MM:SS.fff, HH:MM:SS.fff, and HH:MM:SS:FF', () => {
  assert.equal(parseTimestampMs('750ms'), 750);
  assert.equal(parseTimestampMs('12.345s'), 12345);
  assert.equal(parseTimestampMs('42.5'), 42500);
  assert.equal(parseTimestampMs('01:02.500'), 62500);
  assert.equal(parseTimestampMs('1:02:03.250'), 3723250);
  assert.equal(parseTimestampMs('00:00:01:15'), 1500);
  assert.equal(parseTimestampMs('-1.5'), null);
  assert.equal(parseTimestampMs('not-a-time'), null);
});

test('parseTtmlLyrics rejects static itunes:timing="None" and ignores transliterations', () => {
  const staticTtml = `<tt xmlns="http://www.w3.org/ns/ttml" itunes:timing="None"><body><div><p begin="00:01.000">Static</p></div></body></tt>`;
  assert.equal(parseTtmlLyrics(staticTtml), null);

  const ttml = `
    <tt xmlns="http://www.w3.org/ns/ttml" xml:lang="ja">
      <head>
        <metadata>
          <iTunesMetadata>
            <transliterations>
              <transliteration xml:lang="ja-Latn">
                <text for="L1">muteki no egao de</text>
              </transliteration>
            </transliterations>
            <translations>
              <translation xml:lang="en">
                <text for="L1">With an invincible smile</text>
              </translation>
              <translation xml:lang="zh-Hans">
                <text for="L1">以无敌的笑容</text>
              </translation>
            </translations>
          </iTunesMetadata>
        </metadata>
      </head>
      <body><div>
        <p begin="00:01.000" end="00:04.000" itunes:key="L1" ttm:agent="v1">
          <span begin="00:01.000" end="00:02.500">無敵</span><span begin="00:02.500" end="00:04.000">の笑顔</span>
          <span ttm:role="x-roman">muteki no egao</span>
        </p>
        <p begin="00:05.000" end="00:08.000" ttm:agent="v2">
          <span begin="00:05.000" end="00:08.000">Duet reply</span>
          <span ttm:role="x-translation">对唱回复</span>
        </p>
      </div></body>
    </tt>
  `;
  const parsed = parseTtmlLyrics(ttml, 'AMLL syllable lyrics');
  assert.ok(parsed);
  assert.equal(parsed.synced, true);
  assert.equal(parsed.isSyllableSynced, true);
  assert.equal(parsed.sourceLang, 'ja');
  assert.equal(parsed.lines.length, 2);
  assert.equal(parsed.lines[0].text, '無敵の笑顔');
  assert.equal(parsed.lines[0].translation, '以无敌的笑容');
  assert.equal(parsed.lines[0].isDuetSecondary, undefined);
  assert.equal(parsed.lines[1].isDuetSecondary, true);
  assert.equal(parsed.lines[1].translation, '对唱回复');
  assert.match(parsed.contentHash, /^[0-9a-f]{16}$/);
});

test('parseTtmlLyrics handles trailing x-bg vocals, p-relative normalization, and atomic bg shift', () => {
  const ttml = `
    <tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
      <body><div>
        <p begin="00:10.000" end="00:13.000">
          <span begin="00:10.000" end="00:13.000">Main line</span>
          <span ttm:role="x-bg"><span begin="00:12.500" end="00:16.000">(long tail)</span></span>
        </p>
        <p begin="00:04.000" end="00:07.000">
          <span begin="00:00.000" end="00:03.000">Relative main</span>
          <span ttm:role="x-bg">
            <span begin="00:02.500" end="00:04.000">(first </span><span begin="00:04.000" end="00:05.500">second)</span>
          </span>
        </p>
        <p begin="00:20.000" end="00:23.000">
          <span begin="00:00.000" end="00:03.000">Mixed abs bg</span>
          <span ttm:role="x-bg"><span begin="00:22.500" end="00:26.000">(already abs)</span></span>
        </p>
      </div></body>
    </tt>
  `;
  const parsed = parseTtmlLyrics(ttml, 'AMLL syllable lyrics');
  assert.ok(parsed);
  assert.equal(parsed.lines.length, 3);

  // Sorted by atMs: 4000, 10000, 20000
  const rel = parsed.lines[0];
  assert.equal(rel.atMs, 4000);
  assert.equal(rel.mainEndMs, 7000);
  assert.equal(rel.bgText, '(first second)');
  assert.equal(rel.bgStartMs, 6500);
  assert.equal(rel.bgEndMs, 9500);
  assert.equal(rel.endMs, 9500);

  const abs = parsed.lines[1];
  assert.equal(abs.atMs, 10000);
  assert.equal(abs.mainEndMs, 13000);
  assert.equal(abs.endMs, 16000);
  assert.equal(abs.bgText, '(long tail)');
  assert.equal(abs.bgStartMs, 12500);
  assert.equal(abs.bgEndMs, 16000);

  // Already-absolute x-bg inside p-relative line is NOT double-shifted
  const mixed = parsed.lines[2];
  assert.equal(mixed.atMs, 20000);
  assert.equal(mixed.bgStartMs, 22500);
  assert.equal(mixed.bgEndMs, 26000);
  assert.equal(mixed.endMs, 26000);
});

test('parseTtmlLyrics marks melisma, explicit style emphasis, and builds piecewise word+CJK units', () => {
  const ttml = `
    <tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling">
      <head><styling><style xml:id="emph" tts:fontWeight="bold"/></styling></head>
      <body><div>
        <p begin="00:01.000" end="00:05.000">
          <span begin="00:01.000" end="00:01.200">beau</span><span begin="00:01.200" end="00:01.500">ti</span><span begin="00:01.500" end="00:02.200">ful</span>
          <span style="emph" begin="00:02.300" end="00:02.700">世界</span>
          <span begin="00:02.800" end="00:04.400">啊</span>
        </p>
      </div></body>
    </tt>
  `;
  const parsed = parseTtmlLyrics(ttml);
  assert.ok(parsed);
  const line = parsed.lines[0];
  assert.equal(line.text, 'beautiful 世界 啊');

  // Melisma "beau"+"ti"+"ful" spans 1.2s (>= 0.75s) -> explicit emphasis + sustained
  assert.equal(line.syllables[0].isExplicitEmphasis, true);
  assert.equal(line.syllables[1].isExplicitEmphasis, true);
  assert.equal(line.syllables[2].isExplicitEmphasis, true);
  // Style-based explicit emphasis on "世界"
  assert.equal(line.syllables[3].isExplicitEmphasis, true);
  // Single CJK char "啊" held 1.6s (>= 1.35s, <= 4.5s) -> auto sustained
  assert.equal(line.syllables[4].isSustained, true);
  assert.equal(line.syllables[4].isExplicitEmphasis, undefined);

  // Units reconstruct full line text verbatim and preserve piecewise subSpans for "beautiful"
  assert.equal(line.units.map((u) => u.text).join(''), line.text);
  const wordUnit = line.units[0];
  assert.equal(wordUnit.text, 'beautiful');
  assert.equal(wordUnit.space, false);
  assert.equal(wordUnit.startMs, 1000);
  assert.equal(wordUnit.endMs, 2200);
  assert.equal(wordUnit.subSpans.length, 3);
  assert.equal(wordUnit.subSpans[0].startMs, 1000);
  assert.equal(wordUnit.subSpans[2].endMs, 2200);
  assert.equal(line.units[1].space, true);
  assert.deepEqual(
    line.units.filter((u) => !u.space).map((u) => u.text),
    ['beautiful', '世', '界', '啊']
  );
});

test('parseYrcLyrics skips JSON credits, parses word spans, and aligns tlyric monotonically', () => {
  const yrc = [
    '{"t":0,"c":[{"tx":"作词: "},{"tx":"方文山"}]}',
    '[1000,2000](1000,500,0)故(1500,500,0)事(2000,1000,0)里',
    '[5000,2200](5000,700,0)Hello (5700,1500,0)world'
  ].join('\n');
  const tlyric = '[00:01.20]In the story\n[00:05.30]你好世界';
  const parsed = parseYrcLyrics(yrc, tlyric, 'NETEASE syllable lyrics');
  assert.ok(parsed);
  assert.equal(parsed.isSyllableSynced, true);
  assert.equal(parsed.lines.length, 2);
  assert.equal(parsed.lines[0].text, '故事里');
  assert.equal(parsed.lines[0].atMs, 1000);
  assert.equal(parsed.lines[0].endMs, 3000);
  assert.equal(parsed.lines[0].translation, 'In the story');
  assert.equal(parsed.lines[1].text, 'Hello world');
  assert.equal(parsed.lines[1].translation, '你好世界');
  assert.equal(parsed.lines[1].units.map((u) => u.text).join(''), 'Hello world');
});

test('parseLrcLyrics ignores offset by default, supports clear times, mm:ss:xx, and Enhanced LRC', () => {
  const lrc = [
    '[offset:500]',
    '[00:00.50]作词：Someone',
    '[00:01:20][00:20.00]First line',
    '[00:01.20]第一行',
    '[00:03.00]',
    '[00:10.00]<00:10.00>We <00:10.50>shine <00:12.50>bright<00:14.00>'
  ].join('\n');

  const parsed = parseLrcLyrics(lrc, null, 'LRCLIB synced lyrics');
  assert.ok(parsed);
  assert.equal(parsed.isSyllableSynced, true);
  assert.equal(parsed.lines.length, 3);

  // [offset:500] ignored by default; [00:01:20] parsed as 1200ms; [00:03.00] clear bounds endMs to 3000ms
  assert.equal(parsed.lines[0].atMs, 1200);
  assert.equal(parsed.lines[0].endMs, 3000);
  assert.equal(parsed.lines[0].text, 'First line');
  assert.equal(parsed.lines[0].translation, '第一行');
  assert.equal(parsed.lines[0].hasWordSync, false);

  // Enhanced LRC line: trailing <00:14.00> bounds final word, allowAutoSustained=false
  const enh = parsed.lines[1];
  assert.equal(enh.atMs, 10000);
  assert.equal(enh.endMs, 14000);
  assert.equal(enh.hasWordSync, true);
  assert.equal(enh.text, 'We shine bright');
  assert.equal(enh.syllables.every((s) => !s.isSustained), true);

  // Final line capped to atMs + 4000
  assert.equal(parsed.lines[2].atMs, 20000);
  assert.equal(parsed.lines[2].endMs, 24000);

  // applyOffsetTag option shifts timestamps when explicitly enabled
  const withOffset = parseLrcLyrics('[offset:500]\n[00:01.00]Shifted', null, 'Test', { applyOffsetTag: true });
  assert.equal(withOffset.lines[0].atMs, 1500);
});

test('alignTranslationsMonotonic and computeLyricsContentHash behave deterministically', () => {
  const lines = [
    { atMs: 1000, endMs: 3000, text: 'Line A' },
    { atMs: 5000, endMs: 7000, text: 'Line B' }
  ];
  const aligned = alignTranslationsMonotonic(lines, [
    { atMs: 1800, text: '译文A' },
    { atMs: 6200, text: '译文B' }
  ], 1350);
  assert.equal(aligned[0].translation, '译文A');
  assert.equal(aligned[1].translation, '译文B');

  const h1 = computeLyricsContentHash({ source: 'A', isSyllableSynced: false, lines });
  const h2 = computeLyricsContentHash({ source: 'A', isSyllableSynced: false, lines: aligned });
  assert.notEqual(h1, h2);
  assert.match(h1, /^[0-9a-f]{16}$/);

  const units = buildWordCjkUnitsFromSyllables([
    { text: 'In the night', startMs: 1000, endMs: 2200 }
  ]);
  assert.deepEqual(
    units.filter((u) => !u.space).map((u) => u.text),
    ['In', 'the', 'night']
  );
  assert.equal(units.map((u) => u.text).join(''), 'In the night');
});

test('parseLrcLyrics sets hasExplicitEnd only on line-only entries bounded by an empty clear timestamp', () => {
  const lrc = [
    '[00:01.00]Bounded line',
    '[00:03.20]',
    '[00:12.00]Uncapped long vocal line',
    '[00:20.00]<00:20.00>Word <00:21.00>synced<00:22.00>',
    '[00:23.00]',
    '[00:30.00]Final uncapped line'
  ].join('\n');

  const parsed = parseLrcLyrics(lrc, null, 'LRCLIB synced lyrics');
  assert.ok(parsed);
  assert.equal(parsed.lines.length, 4);

  // Bounded by empty [00:03.20] clear timestamp -> hasExplicitEnd: true
  assert.equal(parsed.lines[0].hasWordSync, false);
  assert.equal(parsed.lines[0].endMs, 3200);
  assert.equal(parsed.lines[0].hasExplicitEnd, true);

  // No clear timestamp before [00:20.00] -> endMs capped at +4000ms, hasExplicitEnd omitted
  assert.equal(parsed.lines[1].hasWordSync, false);
  assert.equal(parsed.lines[1].endMs, 16000);
  assert.equal(parsed.lines[1].hasExplicitEnd, undefined);

  // Word-synced Enhanced LRC line -> hasExplicitEnd omitted even with following clear timestamp
  assert.equal(parsed.lines[2].hasWordSync, true);
  assert.equal(parsed.lines[2].hasExplicitEnd, undefined);

  // Final line with no clear timestamp -> endMs capped at +4000ms, hasExplicitEnd omitted
  assert.equal(parsed.lines[3].hasWordSync, false);
  assert.equal(parsed.lines[3].endMs, 34000);
  assert.equal(parsed.lines[3].hasExplicitEnd, undefined);
});
