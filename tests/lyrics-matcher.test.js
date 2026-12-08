'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TRAD_TO_SIMP_PAIRS_STR,
  TRAD_TO_SIMP_MAP,
  tradToSimp,
  sanitizeUnknownArtist,
  sanitizeGenericAlbum,
  cleanQueryText,
  splitArtistTitleFromStem,
  containsEditionKeyword,
  hasMismatchedEditionTag,
  stripNonEditionBrackets,
  compactTitleKey,
  splitArtistTokens,
  strictCatalogMatchScore,
  rankCatalogCandidatesTwoPass,
  isInstrumentalMarkerLine,
  isCreditOrMetaLine,
  isEffectivelyInstrumentalOrEmpty,
  isRedundantTradZhLineTranslation,
  analyzeTradZhTranslationFilter,
  applyTranslationFilter
} = require('../src/lyrics-matcher');

test('tradToSimp covers AM-Light 865-pair Traditional Chinese variants cleanly', () => {
  assert.equal(Array.from(TRAD_TO_SIMP_PAIRS_STR).length % 2, 0);
  assert.ok(TRAD_TO_SIMP_MAP.size >= 890);
  assert.equal(tradToSimp('這世界那麼多人'), '这世界那么多人');
  assert.equal(tradToSimp('看著妳的夢裡與臺風'), '看着你的梦里与台风');
  assert.equal(tradToSimp('周杰倫'), '周杰伦');
  assert.equal(tradToSimp('Hello World 123'), 'Hello World 123');
});

test('sanitizes placeholder artists, generic albums, and quality-noise brackets while keeping edition tags', () => {
  assert.equal(sanitizeUnknownArtist('Unknown Artist'), '');
  assert.equal(sanitizeUnknownArtist('未知艺人'), '');
  assert.equal(sanitizeUnknownArtist('Various Artists'), '');
  assert.equal(sanitizeUnknownArtist('周杰伦'), '周杰伦');

  assert.equal(sanitizeGenericAlbum('Downloads'), '');
  assert.equal(sanitizeGenericAlbum('未知专辑'), '');
  assert.equal(sanitizeGenericAlbum('本地音乐'), '');
  assert.equal(sanitizeGenericAlbum('叶惠美'), '叶惠美');

  assert.equal(cleanQueryText('01. 夜曲 [FLAC] (Hi-Res) (320kbps).flac'), '夜曲');
  assert.equal(cleanQueryText('02 - Signal (Live) [24bit 96kHz]'), 'Signal (Live)');
  assert.equal(cleanQueryText('晴天【无损】'), '晴天');
  assert.deepEqual(splitArtistTitleFromStem('周杰伦 - 晴天'), { artist: '周杰伦', title: '晴天' });
});

test('edition keyword matching is word-boundary aware and avoids normal-word false positives', () => {
  assert.equal(containsEditionKeyword('demon slayer', 'demo'), false);
  assert.equal(containsEditionKeyword('discovery', 'cover'), false);
  assert.equal(containsEditionKeyword('deliver', 'live'), false);
  assert.equal(containsEditionKeyword('alive', 'live'), false);

  assert.equal(containsEditionKeyword('signal (live)', 'live'), true);
  assert.equal(containsEditionKeyword('晴天 live版', 'live'), true);
  assert.equal(containsEditionKeyword('signal (2021 remastered)', 'remaster'), true);
  assert.equal(containsEditionKeyword('idol (tv version)', 'tv ver'), true);
  assert.equal(containsEditionKeyword('晴天 (现场)', '现场'), true);

  assert.equal(hasMismatchedEditionTag('Signal', 'Target Album', 'Signal (Live) Target Album'), true);
  assert.equal(hasMismatchedEditionTag('Signal (Live)', 'Target Album', 'Signal (Live) Concert'), true);
  assert.equal(hasMismatchedEditionTag('Signal (Live)', 'Live Concert', 'Signal (Live) Concert'), false);
});

test('stripNonEditionBrackets strips feat/explicit noise while preserving edition markers', () => {
  assert.equal(stripNonEditionBrackets('Signal (feat. Guest) [Explicit]'), 'signal');
  assert.equal(stripNonEditionBrackets('Signal (Live) [Explicit]'), 'signal (live)');
  assert.equal(compactTitleKey('這世界，那麼多人！'), '这世界那么多人');
  assert.deepEqual(splitArtistTokens('Artist A feat. Artist B & 歌手C'), ['artist a', 'artist b', '歌手c']);
});

test('strictCatalogMatchScore enforces bidirectional editions, two-pass duration tolerance, and non-rejecting album bonus', () => {
  const query = {
    title: '晴天',
    artist: '周杰伦',
    album: '叶惠美',
    durationSec: 269
  };

  // Rejects mismatched edition both ways
  assert.equal(strictCatalogMatchScore(query, {
    title: '晴天 (Live)',
    artist: '周杰伦',
    album: '叶惠美',
    durationSec: 269
  }, 2.5), null);
  assert.equal(strictCatalogMatchScore({ ...query, title: '晴天 (Remix)' }, {
    title: '晴天',
    artist: '周杰伦',
    album: '叶惠美',
    durationSec: 269
  }, 2.5), null);

  // Different album is NOT hard-rejected, while matching album gets bonus
  const diffAlbum = strictCatalogMatchScore(query, {
    title: '晴天',
    artist: '周杰倫',
    album: '精选合集',
    durationSec: 269
  }, 2.5, 15);
  const sameAlbum = strictCatalogMatchScore(query, {
    title: '晴天',
    artist: '周杰倫',
    album: '葉惠美',
    durationSec: 269
  }, 2.5, 15);
  assert.ok(diffAlbum !== null && sameAlbum !== null);
  assert.equal(sameAlbum - diffAlbum, 15);

  // Two-pass duration tolerance: prefers <= 2.5s; falls back to <= 6.0s only when pass 1 is empty
  const rankedStrict = rankCatalogCandidatesTwoPass(query, [
    { id: 'far', title: '晴天', artist: '周杰伦', album: '叶惠美', durationSec: 273.5 },
    { id: 'near', title: '晴天', artist: '周杰伦', album: 'Other', durationSec: 270.0 }
  ], { albumBonus: 15 });
  assert.equal(rankedStrict.length, 1);
  assert.equal(rankedStrict[0].candidate.id, 'near');

  const rankedRelaxed = rankCatalogCandidatesTwoPass(query, [
    { id: 'far', title: '晴天', artist: '周杰伦', album: '叶惠美', durationSec: 273.5 },
    { id: 'too-far', title: '晴天', artist: '周杰伦', album: '叶惠美', durationSec: 290.0 }
  ], { albumBonus: 15 });
  assert.equal(rankedRelaxed.length, 1);
  assert.equal(rankedRelaxed[0].candidate.id, 'far');

  // Relaxed tier without artist rejects substring match but allows exact title match
  assert.equal(strictCatalogMatchScore(
    { title: 'Signal', artist: '', durationSec: 200 },
    { title: 'Signal Extended Cut?', artist: 'Someone', durationSec: 204 },
    6.0
  ), null);
  assert.ok(strictCatalogMatchScore(
    { title: 'Signal', artist: '', durationSec: 200 },
    { title: 'Signal', artist: 'Someone', durationSec: 204 },
    6.0
  ) !== null);
});

test('instrumental and credit classifier flags instrumental/credit-only lyrics and accepts vocal tracks', () => {
  assert.equal(isInstrumentalMarkerLine('纯音乐，请欣赏'), true);
  assert.equal(isInstrumentalMarkerLine('[Instrumental]'), true);
  assert.equal(isCreditOrMetaLine('作词：方文山'), true);
  assert.equal(isCreditOrMetaLine('Lyrics by: Someone'), true);
  assert.equal(isCreditOrMetaLine('♪♪♪'), true);
  assert.equal(isCreditOrMetaLine('故事的小黄花'), false);

  assert.equal(isEffectivelyInstrumentalOrEmpty({
    lines: [{ text: '纯音乐，请欣赏' }]
  }), true);
  assert.equal(isEffectivelyInstrumentalOrEmpty({
    lines: [
      { text: '作词：方文山' },
      { text: '作曲：周杰伦' }
    ]
  }), true);
  assert.equal(isEffectivelyInstrumentalOrEmpty({
    lines: [
      { text: '作词：方文山' },
      { text: '故事的小黄花' },
      { text: '从出生那年就飘着' }
    ]
  }), false);
});

test('Trad->Simp redundant translation filter strips redundant mirrors while keeping genuine translations', () => {
  assert.equal(isRedundantTradZhLineTranslation('這世界那麼多人', '这世界那么多人'), true);
  assert.equal(isRedundantTradZhLineTranslation('為甚麼彷彿看著妳', '为什么仿佛看着你'), true);
  assert.equal(isRedundantTradZhLineTranslation('I love you forever 我愛妳', 'I love you forever 我爱你'), true);

  // Genuine translations must be preserved
  assert.equal(isRedundantTradZhLineTranslation("Baby don't cry 今夜我想妳", '宝贝别哭 今夜我想你'), false);
  assert.equal(isRedundantTradZhLineTranslation('夜を越えて', '越过黑夜'), false);
  assert.equal(isRedundantTradZhLineTranslation('點解你會唔開心', '为什么你会不开心'), false);

  // Pure Traditional Mandopop -> hideAll true
  const tradTrack = {
    sourceLang: 'zh-Hant',
    lines: [
      { text: '作詞：某人', translation: '作词：某人' },
      { text: '這世界那麼多人', translation: '这世界那么多人' },
      { text: '多幸運我有個我們', translation: '多幸运我有个我们' }
    ]
  };
  const tradFilter = analyzeTradZhTranslationFilter(tradTrack);
  assert.equal(tradFilter.hideAll, true);
  const cleanedTrad = applyTranslationFilter(tradTrack);
  assert.equal(cleanedTrad.lines[1].translation, undefined);
  assert.equal(cleanedTrad.lines[2].translation, undefined);

  // Mixed bilingual track -> hideAll false, selectively removes only redundant Trad-ZH lines
  const bilingualTrack = {
    lines: [
      { text: 'Hold my hand tonight', translation: '今晚牵起我的手' },
      { text: '這世界那麼多人', translation: '这世界那么多人' },
      { text: "Baby don't cry 今夜我想妳", translation: '宝贝别哭 今夜我想你' }
    ]
  };
  const biFilter = analyzeTradZhTranslationFilter(bilingualTrack);
  assert.equal(biFilter.hideAll, false);
  assert.equal(biFilter.hideRedundantLines, true);
  const cleanedBi = applyTranslationFilter(bilingualTrack);
  assert.equal(cleanedBi.lines[0].translation, '今晚牵起我的手');
  assert.equal(cleanedBi.lines[1].translation, undefined);
  assert.equal(cleanedBi.lines[2].translation, '宝贝别哭 今夜我想你');

  // Japanese track keeps translations intact
  const jpTrack = {
    sourceLang: 'ja',
    lines: [
      { text: '無敵の笑顔で荒らすメディア', translation: '以无敌的笑容席卷媒体' },
      { text: '夜を越えて', translation: '越过黑夜' }
    ]
  };
  const cleanedJp = applyTranslationFilter(jpTrack);
  assert.equal(cleanedJp.lines[0].translation, '以无敌的笑容席卷媒体');
  assert.equal(cleanedJp.lines[1].translation, '越过黑夜');
});

test('strictCatalogMatchScore handles NFC normalization, artistAliases, and compact title substring matching', () => {
  // NFD Katakana (ス + U+3099) matches NFC Katakana (ズ)
  const nfdScore = strictCatalogMatchScore(
    { title: 'Track', artist: 'サーフェシス\u3099', durationSec: 189 },
    { title: 'Track', artist: 'サーフェシズ', durationSec: 189 },
    2.5
  );
  assert.ok(nfdScore !== null && nfdScore >= 105);

  // artistAliases enables localized Katakana and bilingual CJK/Latin artist matching
  const katakanaExact = strictCatalogMatchScore(
    { title: 'Anti-Hero', artist: 'テイラー・スウィフト', artistAliases: ['taylor swift'], durationSec: 200 },
    { title: 'Anti-Hero', artist: 'Taylor Swift', durationSec: 200 },
    2.5
  );
  const bilingualExact = strictCatalogMatchScore(
    { title: '晴天', artist: '周杰伦', artistAliases: ['Jay Chou'], durationSec: 269 },
    { title: '晴天', artist: 'Jay Chou', durationSec: 269 },
    2.5
  );
  const aliasMismatch = strictCatalogMatchScore(
    { title: 'Anti-Hero', artist: 'テイラー・スウィフト', artistAliases: ['taylor swift'], durationSec: 200 },
    { title: 'Anti-Hero', artist: 'Someone Else', durationSec: 200 },
    2.5
  );
  const emptyCandArtist = strictCatalogMatchScore(
    { title: 'Anti-Hero', artist: 'テイラー・スウィフト', artistAliases: ['taylor swift'], durationSec: 200 },
    { title: 'Anti-Hero', artist: '', durationSec: 200 },
    2.5
  );
  assert.ok(katakanaExact !== null && katakanaExact >= 105);
  assert.ok(bilingualExact !== null && bilingualExact >= 105);
  assert.equal(aliasMismatch, null);
  assert.equal(emptyCandArtist, null);

  // Compact title substring match handles quote and curly-apostrophe variants with residual guards
  const quoteVariant = strictCatalogMatchScore(
    { title: '「好き」だ', artist: 'Singer', durationSec: 200 },
    { title: '好きだよ', artist: 'Singer', durationSec: 200 },
    2.5
  );
  const apostropheVariant = strictCatalogMatchScore(
    { title: "Don't Let Me Down", artist: 'JVKE', durationSec: 189 },
    { title: 'Don’t Let Me Down - Single', artist: 'Surfaces, JVKE', durationSec: 189 },
    2.5
  );
  const editionResidualRejected = strictCatalogMatchScore(
    { title: "Don't Stop", artist: 'Singer', durationSec: 200 },
    { title: 'Don’t Stop (Album Version)', artist: 'Singer', durationSec: 200 },
    2.5
  );
  const shortCompactRejected = strictCatalogMatchScore(
    { title: 'A', artist: 'Singer', durationSec: 200 },
    { title: 'A’BC', artist: 'Singer', durationSec: 200 },
    2.5
  );
  assert.ok(quoteVariant !== null);
  assert.ok(apostropheVariant !== null);
  assert.equal(editionResidualRejected, null);
  assert.equal(shortCompactRejected, null);
});

test('isCreditOrMetaLine detects expanded Chinese studio, assistant, vocal, and copyright credit prefixes', () => {
  const creditSamples = [
    '音乐制作助理：张三',
    '音樂製作助理：張三',
    '制作助理：李四',
    '出品人：某公司',
    '总监制：王五',
    '配唱制作人: 赵六',
    '配唱：孙七',
    '声乐指导：周八',
    '和音编写：吴九',
    '录音室：Studio A',
    '混音室：Mix Room',
    '母带室：Master Room',
    '母带后期：Sterling Sound',
    '录音棚：55TEC',
    '企划宣传：某团队',
    '版权声明：未经许可不得翻唱',
    '鸣谢：全体工作人员'
  ];
  for (const sample of creditSamples) {
    assert.equal(isCreditOrMetaLine(sample), true, `Expected credit line: ${sample}`);
  }
  assert.equal(isCreditOrMetaLine('我说过：别再回头'), false);
});
