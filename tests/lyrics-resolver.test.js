'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  LyricsResolver,
  parseSyncedLyrics,
  mergeLyricTranslations,
  extractLyricArtistInfo,
  lyricLookupContext,
  fetchLyrics,
  fetchAmllCandidate,
  fetchLrclibCandidate,
  fetchNeteaseCandidate,
  fetchTencentCandidate,
  resetAmllDevTokenCache
} = require('../src/lyrics-resolver');

test('parses timestamped LRC and ignores metadata or untimed text', () => {
  const lines = parseSyncedLyrics([
    '[ar:Artist]',
    '[offset:100]',
    '[00:00.10]词：Someone',
    '[00:00.20]Lyrics by: Someone',
    '[00:01.20]First line',
    '[00:03.500]Second <00:03.50>line',
    'untimed text'
  ].join('\n'));
  assert.deepEqual(lines, [
    { atMs: 1300, text: 'First line' },
    { atMs: 3600, text: 'Second line' }
  ]);
});

test('expands repeated timestamps and merges translations at the same time', () => {
  const lines = parseSyncedLyrics('[00:01.00][00:05.00]Hello\n[00:01.00]你好');
  assert.deepEqual(lines, [
    { atMs: 1000, text: 'Hello', translation: '你好' },
    { atMs: 5000, text: 'Hello' }
  ]);
});

test('aligns a provider Chinese translation track without replacing the original lyric', () => {
  const original = parseSyncedLyrics('[00:01.00]Hello again\n[00:04.00]夜を越えて');
  const translated = parseSyncedLyrics('[00:01.08]再次相见\n[00:04.12]越过黑夜');
  assert.deepEqual(mergeLyricTranslations(original, translated), [
    { atMs: 1000, text: 'Hello again', translation: '再次相见' },
    { atMs: 4000, text: '夜を越えて', translation: '越过黑夜' }
  ]);
});

test('does not add a redundant Chinese translation below a Chinese original', () => {
  const original = parseSyncedLyrics('[00:01.00]穿过黑夜');
  const translated = parseSyncedLyrics('[00:01.00]越过黑夜');
  assert.deepEqual(mergeLyricTranslations(original, translated), [
    { atMs: 1000, text: '穿过黑夜' }
  ]);
});

test('builds word and CJK-character lyric motion timelines', async () => {
  const { buildLyricUnitTimeline } = await import('../renderer/lyric-motion.mjs');
  const english = buildLyricUnitTimeline('We feel alive');
  assert.deepEqual(english.filter((unit) => !unit.space).map((unit) => unit.text), ['We', 'feel', 'alive']);
  assert.equal(english[0].start, 0);
  assert.equal(english.at(-1).end, 1);

  const japanese = buildLyricUnitTimeline('音楽だ');
  assert.deepEqual(japanese.map((unit) => unit.text), ['音', '楽', 'だ']);
  assert.equal(japanese.at(-1).end, 1);
});

test('lyric sweep measures the rendered ink instead of the full text column', async () => {
  const { lyricLineInkWidth } = await import('../renderer/lyric-motion.mjs');
  assert.equal(lyricLineInkWidth({ lastLeft: 106, lastWidth: 18, containerWidth: 448 }), 124);
  assert.equal(lyricLineInkWidth({ firstLeft: 72, lastLeft: 178, lastWidth: 18, containerWidth: 448 }), 124);
  assert.equal(lyricLineInkWidth({ lastLeft: 520, lastWidth: 22, containerWidth: 448 }), 448);
  assert.equal(lyricLineInkWidth({ lastLeft: 106, lastWidth: 18, containerWidth: 448, multiline: true }), 448);
});

test('lyric unit motion rises only while the sweep crosses that unit', async () => {
  const { lyricUnitMotion } = await import('../renderer/lyric-motion.mjs');
  const unit = { start: 0.25, end: 0.5 };
  assert.equal(lyricUnitMotion(0.1, unit, 'future-bass').y, 0);
  assert.ok(lyricUnitMotion(0.375, unit, 'future-bass').y < -3);
  assert.equal(lyricUnitMotion(0.7, unit, 'future-bass').y, 0);
});

test('lyric sweep finishes before an instrumental gap without advancing the next line', async () => {
  const { buildLyricSweepTimeline } = await import('../renderer/lyric-motion.mjs');
  const timeline = buildLyricSweepTimeline([
    { atMs: 1000, text: 'We are running through the night' },
    { atMs: 4000, text: 'Hold on to the final light' },
    { atMs: 16000, text: 'Here we go again' },
    { atMs: 20000, text: 'Back into the sound' }
  ], 24000);
  assert.equal(timeline[0].sweepDurationMs, 3000);
  assert.equal(timeline[1].interludeAfterLine, true);
  assert.ok(timeline[1].sweepDurationMs < 6500);
  assert.equal(timeline[2].sweepDurationMs, 4000);
});

test('lyric sweep keeps genuinely long lyric lines instead of treating them as breaks', async () => {
  const { buildLyricSweepTimeline } = await import('../renderer/lyric-motion.mjs');
  const longText = 'Every single word keeps moving with the melody across the whole horizon';
  const timeline = buildLyricSweepTimeline([
    { atMs: 1000, text: longText },
    { atMs: 9000, text: 'Next line' },
    { atMs: 12500, text: 'Last line' }
  ], 15000);
  assert.equal(timeline[0].interludeAfterLine, false);
  assert.equal(timeline[0].sweepDurationMs, 8000);
});

test('lyric sweep does not mistake a sustained short rock line for an interlude', async () => {
  const { buildLyricSweepTimeline } = await import('../renderer/lyric-motion.mjs');
  const timeline = buildLyricSweepTimeline([
    { atMs: 1000, text: 'God is dead' },
    { atMs: 9250, text: 'And no one cares' },
    { atMs: 13200, text: 'If there is a hell' }
  ], 17000);
  assert.equal(timeline[0].interludeAfterLine, false);
  assert.equal(timeline[0].sweepDurationMs, 8250);
  assert.ok(timeline[0].visualLeadMs <= 220);
  assert.equal(timeline[1].visualLeadMs, 360);
});

test('lyric visual lead is calibrated without restoring the old 600 ms clock workaround', async () => {
  const { lyricVisualLeadMs } = await import('../renderer/lyric-motion.mjs');
  assert.equal(lyricVisualLeadMs(3200, false), 360);
  assert.equal(lyricVisualLeadMs(12000, true), 220);
});

test('lyrics lookup ranks LRCLIB search candidates instead of trusting a wrong first result', async () => {
  const previousFetch = global.fetch;
  global.fetch = async (url) => {
    assert.match(String(url), /\/api\/search\?/);
    return {
      ok: true,
      status: 200,
      async json() {
        return [
          {
            id: 1,
            trackName: 'Signal',
            artistName: 'Artist',
            albumName: 'Unrelated Collection',
            duration: 201,
            syncedLyrics: '[00:01.00]Wrong version\n[00:04.00]Wrong again'
          },
          {
            id: 2,
            trackName: 'Signal',
            artistName: 'Artist',
            albumName: 'Target Album',
            duration: 200,
            syncedLyrics: '[00:01.00]Correct version\n[00:04.00]Correct again'
          }
        ];
      }
    };
  };
  try {
    const lyrics = await fetchLyrics({
      title: 'Signal',
      artist: 'Artist',
      album: 'Target Album',
      durationMs: 200000
    });
    assert.equal(lyrics.trackId, 2);
    assert.equal(lyrics.lines[0].text, 'Correct version');
  } finally {
    global.fetch = previousFetch;
  }
});

test('aggregated lyrics use a strictly matched QQ Music fallback without player cookies', async () => {
  const previousFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    const address = String(url);
    assert.equal(options.headers?.Cookie, undefined);
    if (address.includes('lrclib.net')) return jsonResponse([]);
    if (address.includes('music.163.com/api/cloudsearch')) {
      return jsonResponse({ result: { songs: [] } });
    }
    if (address.includes('search_for_qq_cp')) {
      return jsonResponse({
        data: {
          song: {
            list: [{
              songmid: 'qq-exact',
              songname: 'Signal',
              singer: [{ name: 'Artist' }],
              albumname: 'Target Album',
              interval: 200
            }]
          }
        }
      });
    }
    if (address.includes('fcg_query_lyric_new')) {
      const lyric = [
        '[00:00.10]Lyrics by: Someone',
        '[00:01.00]Fallback line one',
        '[00:04.00]Fallback line two'
      ].join('\n');
      const translation = '[00:01.08]后备歌词第一行\n[00:04.04]后备歌词第二行';
      return jsonResponse({
        lyric: Buffer.from(lyric).toString('base64'),
        trans: Buffer.from(translation).toString('base64')
      });
    }
    throw new Error(`Unexpected URL: ${address}`);
  };
  try {
    const lyrics = await fetchLyrics({
      title: 'Signal',
      artist: 'Artist',
      album: 'Target Album',
      durationMs: 200000
    });
    assert.equal(lyrics.provider, 'tencent');
    assert.equal(lyrics.trackId, 'qq-exact');
    assert.equal(lyrics.lines[0].text, 'Fallback line one');
    assert.equal(lyrics.lines[0].translation, '后备歌词第一行');
  } finally {
    global.fetch = previousFetch;
  }
});

test('aggregated lyrics reject a wrong-duration NetEase recording', async () => {
  const previousFetch = global.fetch;
  let lyricRequested = false;
  global.fetch = async (url) => {
    const address = String(url);
    if (address.includes('lrclib.net')) return jsonResponse([]);
    if (address.includes('music.163.com/api/cloudsearch')) {
      return jsonResponse({
        result: {
          songs: [{
            id: 99,
            name: 'Signal',
            ar: [{ name: 'Artist' }],
            al: { name: 'Target Album' },
            dt: 225000
          }]
        }
      });
    }
    if (address.includes('music.163.com/api/song/lyric')) {
      lyricRequested = true;
      return jsonResponse({ lrc: { lyric: '[00:01.00]Wrong\n[00:04.00]Version' } });
    }
    if (address.includes('search_for_qq_cp')) {
      return jsonResponse({ data: { song: { list: [] } } });
    }
    throw new Error(`Unexpected URL: ${address}`);
  };
  try {
    const lyrics = await fetchLyrics({
      title: 'Signal',
      artist: 'Artist',
      album: 'Target Album',
      durationMs: 200000
    });
    assert.equal(lyrics, null);
    assert.equal(lyricRequested, false);
  } finally {
    global.fetch = previousFetch;
  }
});

test('aggregated lyrics accept a matched NetEase recording and strip credits', async () => {
  const previousFetch = global.fetch;
  global.fetch = async (url) => {
    const address = String(url);
    if (address.includes('lrclib.net')) return jsonResponse([]);
    if (address.includes('music.163.com/api/cloudsearch')) {
      return jsonResponse({
        result: {
          songs: [{
            id: 101,
            name: '晴天',
            ar: [{ name: '周杰伦' }],
            al: { name: '叶惠美' },
            dt: 269000
          }]
        }
      });
    }
    if (address.includes('music.163.com/api/song/lyric')) {
      return jsonResponse({
        lrc: {
          lyric: '[00:01.00]合声：Someone\n[00:03.00]故事的小黄花\n[00:07.00]从出生那年就飘着'
        }
      });
    }
    if (address.includes('search_for_qq_cp')) {
      return jsonResponse({ data: { song: { list: [] } } });
    }
    throw new Error(`Unexpected URL: ${address}`);
  };
  try {
    const lyrics = await fetchLyrics({
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      durationMs: 269000
    });
    assert.equal(lyrics.provider, 'netease');
    assert.equal(lyrics.trackId, 101);
    assert.equal(lyrics.lines[0].text, '故事的小黄花');
  } finally {
    global.fetch = previousFetch;
  }
});

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload;
    }
  };
}

function textResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return body;
    }
  };
}

function makeFakeAppleJwt(expSecs) {
  const b64u = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  const h = b64u({ alg: 'ES256', kid: 'WebPlayKid', typ: 'JWT' });
  const p = b64u({ iss: 'AMPWebPlay', exp: expSecs });
  return `${h}.${p}.signature_placeholder_123456`;
}

test('format-tier-first prefers AMLL syllable TTML over LRCLIB/NetEase LRC and backfills translations from NetEase', async () => {
  const previousFetch = global.fetch;
  resetAmllDevTokenCache();
  const fakeJwt = makeFakeAppleJwt(Math.floor(Date.now() / 1000) + 3600);
  let browseCalls = 0;

  global.fetch = async (url, options = {}) => {
    const address = String(url);
    assert.equal(options.headers?.Cookie, undefined);
    if (address.includes('music.apple.com/cn/browse')) {
      browseCalls += 1;
      return textResponse('<html><script src="/assets/index-abc123.js"></script></html>');
    }
    if (address.includes('music.apple.com/assets/index-abc123.js')) {
      return textResponse(`window.devToken="${fakeJwt}";`);
    }
    if (address.includes('amp-api.music.apple.com/v1/catalog/cn/search')) {
      assert.equal(options.headers?.Authorization, `Bearer ${fakeJwt}`);
      return jsonResponse({
        results: {
          songs: {
            data: [{
              id: '1440935467',
              attributes: {
                name: 'Idol',
                artistName: 'YOASOBI',
                albumName: 'THE BOOK 3',
                durationInMillis: 213000
              }
            }]
          }
        }
      });
    }
    if (address.includes('amll-ttml-db@main/am-lyrics/1440935467.ttml')) {
      return textResponse(`
        <tt xmlns="http://www.w3.org/ns/ttml" xml:lang="ja">
          <body><div>
            <p begin="00:01.000" end="00:04.000">
              <span begin="00:01.000" end="00:02.500">無敵の</span><span begin="00:02.500" end="00:04.000">笑顔</span>
            </p>
            <p begin="00:05.000" end="00:08.000">
              <span begin="00:05.000" end="00:08.000">荒らすメディア</span>
            </p>
          </div></body>
        </tt>
      `);
    }
    if (address.includes('music.163.com/api/search/get')) {
      return jsonResponse({
        result: {
          songs: [{
            id: 555,
            name: 'Idol',
            artists: [{ name: 'YOASOBI' }],
            album: { name: 'THE BOOK 3' },
            duration: 213000
          }]
        }
      });
    }
    if (address.includes('music.163.com/api/song/lyric')) {
      return jsonResponse({
        lrc: { lyric: '[00:01.00]無敵の笑顔\n[00:05.00]荒らすメディア' },
        tlyric: { lyric: '[00:01.10]无敌的笑容\n[00:05.20]席卷媒体' }
      });
    }
    if (address.includes('u.y.qq.com') || address.includes('search_for_qq_cp')) {
      return jsonResponse({});
    }
    if (address.includes('lrclib.net')) {
      return jsonResponse([{
        id: 77,
        trackName: 'Idol',
        artistName: 'YOASOBI',
        albumName: 'THE BOOK 3',
        duration: 213,
        syncedLyrics: '[00:01.00]無敵の笑顔\n[00:05.00]荒らすメディア'
      }]);
    }
    throw new Error(`Unexpected URL: ${address}`);
  };

  try {
    const first = await fetchLyrics({
      title: 'Idol',
      artist: 'YOASOBI',
      album: 'THE BOOK 3',
      durationMs: 213000
    });
    assert.equal(first.provider, 'amll');
    assert.equal(first.isSyllableSynced, true);
    assert.equal(first.trackId, '1440935467');
    assert.equal(first.sourceLang, 'ja');
    assert.equal(first.lines[0].translation, '无敌的笑容');
    assert.equal(first.lines[1].translation, '席卷媒体');
    assert.match(first.contentHash, /^[0-9a-f]{16}$/);

    // Second lookup reuses cached Apple dev JWT without refetching browse HTML
    await fetchLyrics({
      title: 'Idol',
      artist: 'YOASOBI',
      album: 'THE BOOK 3',
      durationMs: 213000
    });
    assert.equal(browseCalls, 1);
  } finally {
    resetAmllDevTokenCache();
    global.fetch = previousFetch;
  }
});

test('NetEase rolls over Top-3 matched songs past instrumental #1 to pick YRC syllable lyrics with ytlrc', async () => {
  const previousFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    const address = String(url);
    assert.equal(options.headers?.Cookie, undefined);
    if (address.includes('music.163.com/api/search/get')) {
      return jsonResponse({
        result: {
          songs: [
            { id: 10, name: 'Night', artists: [{ name: 'Singer' }], album: { name: 'Album' }, duration: 200000 },
            { id: 20, name: 'Night', artists: [{ name: 'Singer' }], album: { name: 'Other' }, duration: 200500 }
          ]
        }
      });
    }
    if (address.includes('music.163.com/api/song/lyric') && address.includes('id=10')) {
      return jsonResponse({
        lrc: { lyric: '[00:00.00]纯音乐，请欣赏' }
      });
    }
    if (address.includes('music.163.com/api/song/lyric') && address.includes('id=20')) {
      return jsonResponse({
        yrc: {
          lyric: [
            '{"t":0,"c":[{"tx":"作词: "},{"tx":"Author"}]}',
            '[1000,1500](1000,700,0)Hold (1700,800,0)on',
            '[4000,1800](4000,900,0)Stay (4900,900,0)near'
          ].join('\n')
        },
        ytlrc: {
          lyric: '[1000,1500](1000,700,0)坚持(1700,800,0)住\n[4000,1800](4000,900,0)留在我身边'
        }
      });
    }
    return jsonResponse({});
  };

  try {
    const lyrics = await fetchLyrics({
      title: 'Night',
      artist: 'Singer',
      album: 'Album',
      durationMs: 200000
    });
    assert.equal(lyrics.provider, 'netease');
    assert.equal(lyrics.trackId, 20);
    assert.equal(lyrics.isSyllableSynced, true);
    assert.equal(lyrics.lines[0].text, 'Hold on');
    assert.equal(lyrics.lines[0].translation, '坚持住');
    assert.equal(lyrics.lines[1].translation, '留在我身边');
  } finally {
    global.fetch = previousFetch;
  }
});

test('QQ Music uses musicu primary endpoints, strips // placeholders, and supports missing artist/duration', async () => {
  const previousFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    const address = String(url);
    assert.equal(options.headers?.Cookie, undefined);
    if (address.includes('u.y.qq.com/cgi-bin/musicu.fcg')) {
      const body = JSON.parse(options.body || '{}');
      if (body.search) {
        return jsonResponse({
          search: {
            data: {
              body: {
                song: {
                  list: [{
                    mid: 'qq-mid-1',
                    name: 'Starlight',
                    singer: [{ name: 'Nova' }],
                    album: { name: 'Sky' },
                    interval: 195
                  }]
                }
              }
            }
          }
        });
      }
      if (body.lyr) {
        return jsonResponse({
          lyr: {
            data: {
              lyric: Buffer.from('[00:01.00]Starlight shining\n[00:05.00]Through the dark').toString('base64'),
              trans: Buffer.from('[00:01.00]//\n[00:05.00]穿越黑暗').toString('base64')
            }
          }
        });
      }
    }
    return jsonResponse({});
  };

  try {
    // Missing artist ("Artist - Title" stem split) and durationMs=0
    const lyrics = await fetchLyrics({
      title: 'Nova - Starlight [FLAC]',
      artist: '',
      durationMs: 0
    });
    assert.equal(lyrics.provider, 'tencent');
    assert.equal(lyrics.trackId, 'qq-mid-1');
    assert.equal(lyrics.fetchedWithoutDuration, true);
    assert.equal(lyrics.lines[0].text, 'Starlight shining');
    assert.equal(lyrics.lines[0].translation, undefined);
    assert.equal(lyrics.lines[1].translation, '穿越黑暗');
  } finally {
    global.fetch = previousFetch;
  }
});

test('LyricsResolver enforces bounded LRU cache and never permanently caches null misses', async () => {
  const previousFetch = global.fetch;
  let attempts = 0;

  global.fetch = async (url) => {
    const address = String(url);
    if (!address.includes('lrclib.net')) return jsonResponse({});
    attempts += 1;
    if (attempts === 1) return jsonResponse([]);
    const u = new URL(address);
    const title = u.searchParams.get('track_name') || 'Track';
    return jsonResponse([{
      id: attempts,
      trackName: title,
      artistName: 'Artist',
      albumName: 'Album',
      duration: 200,
      syncedLyrics: `[00:01.00]${title} line 1\n[00:04.00]${title} line 2`
    }]);
  };

  try {
    const resolver = new LyricsResolver({ capacity: 2, negativeCooldownMs: 5000 });
    const miss = await resolver.resolve({ title: 'TrackA', artist: 'Artist', durationMs: 200000 });
    assert.equal(miss, null);

    // bypassCache recovers immediately from transient null without waiting for cooldown
    const hitA = await resolver.resolve(
      { title: 'TrackA', artist: 'Artist', durationMs: 200000 },
      { bypassCache: true }
    );
    assert.ok(hitA);
    assert.equal(hitA.lines[0].text, 'TrackA line 1');

    // Fill LRU beyond capacity=2 -> TrackA should be evicted after TrackB and TrackC
    await resolver.resolve({ title: 'TrackB', artist: 'Artist', durationMs: 200000 });
    await resolver.resolve({ title: 'TrackC', artist: 'Artist', durationMs: 200000 });
    assert.equal(resolver.cache.size, 2);
  } finally {
    global.fetch = previousFetch;
  }
});

test('strips leading Title - Artist (Alias) header lines from QQ Music LRC results', async () => {
  const previousFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    const address = String(url);
    if (address.includes('u.y.qq.com/cgi-bin/musicu.fcg')) {
      const body = JSON.parse(options.body || '{}');
      if (body.search) {
        return jsonResponse({
          search: {
            data: {
              body: {
                song: {
                  list: [{
                    mid: 'qq-qingtian',
                    name: '晴天',
                    singer: [{ name: '周杰伦' }],
                    album: { name: '叶惠美' },
                    interval: 269
                  }]
                }
              }
            }
          }
        });
      }
      if (body.lyr) {
        return jsonResponse({
          lyr: {
            data: {
              lyric: Buffer.from([
                '[00:00.00]晴天 - 周杰伦 (Jay Chou)',
                '[00:29.26]故事的小黄花',
                '[00:32.71]从出生那年就飘着'
              ].join('\n')).toString('base64')
            }
          }
        });
      }
    }
    return jsonResponse({});
  };

  try {
    const lyrics = await fetchLyrics({
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      durationMs: 269000
    });
    assert.equal(lyrics.provider, 'tencent');
    assert.equal(lyrics.lines[0].text, '故事的小黄花');
    assert.equal(lyrics.lines[0].atMs, 29260);
  } finally {
    global.fetch = previousFetch;
  }
});

test('fetchAmllCandidate aborts streamed browse response immediately after seeing /assets/index*.js', async () => {
  const previousFetch = global.fetch;
  resetAmllDevTokenCache();
  const fakeJwt = makeFakeAppleJwt(Math.floor(Date.now() / 1000) + 3600);
  const encoder = new TextEncoder();
  let browsePulls = 0;
  let browseCancelled = false;
  let browseSignal = null;

  global.fetch = async (url, options = {}) => {
    const address = String(url);
    assert.equal(options.headers?.Cookie, undefined);
    if (address.includes('music.apple.com/cn/browse')) {
      browseSignal = options.signal;
      const stream = new ReadableStream({
        pull(controller) {
          browsePulls += 1;
          if (browsePulls === 1) {
            controller.enqueue(encoder.encode('<html><head><script type="module" src="/assets/index-stream99.js"></script></head><body>'));
            return;
          }
          // Remaining ~2MB body that should never be read once index bundle path is found
          controller.enqueue(new Uint8Array(64 * 1024));
        },
        cancel() {
          browseCancelled = true;
        }
      }, { highWaterMark: 0 });
      return {
        ok: true,
        status: 200,
        body: stream,
        async text() {
          throw new Error('Should stream browse body instead of reading full text()');
        }
      };
    }
    if (address.includes('music.apple.com/assets/index-stream99.js')) {
      return textResponse(`window.devToken="${fakeJwt}";`);
    }
    if (address.includes('amp-api.music.apple.com/v1/catalog/cn/search')) {
      assert.equal(options.headers?.Authorization, `Bearer ${fakeJwt}`);
      return jsonResponse({
        results: {
          songs: {
            data: [{
              id: '1440935467',
              attributes: {
                name: 'Idol',
                artistName: 'YOASOBI',
                albumName: 'THE BOOK 3',
                durationInMillis: 213000
              }
            }]
          }
        }
      });
    }
    if (address.includes('amll-ttml-db@main/am-lyrics/1440935467.ttml')) {
      return textResponse(`
        <tt xmlns="http://www.w3.org/ns/ttml" xml:lang="ja">
          <body><div>
            <p begin="00:01.000" end="00:04.000">
              <span begin="00:01.000" end="00:02.500">無敵の</span><span begin="00:02.500" end="00:04.000">笑顔</span>
            </p>
          </div></body>
        </tt>
      `);
    }
    throw new Error(`Unexpected URL: ${address}`);
  };

  try {
    const candidates = await fetchAmllCandidate({
      title: 'Idol',
      catalogTitle: 'Idol',
      artist: 'YOASOBI',
      album: 'THE BOOK 3',
      durationSeconds: 213,
      storefront: 'cn',
      searchTerm: 'Idol YOASOBI'
    });
    assert.equal(browsePulls, 1);
    assert.equal(browseCancelled, true);
    assert.equal(browseSignal?.aborted, true);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].provider, 'amll');
    assert.equal(candidates[0].isSyllableSynced, true);
    assert.equal(candidates[0].trackId, '1440935467');
  } finally {
    resetAmllDevTokenCache();
    global.fetch = previousFetch;
  }
});

test('fetchNeteaseCandidate upgrades line-only NetEase song via ncm-lyrics TTML and preserves Chinese translations', async () => {
  const previousFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    const address = String(url);
    assert.equal(options.headers?.Cookie, undefined);
    if (address.includes('music.163.com/api/search/get')) {
      return jsonResponse({
        result: {
          songs: [{
            id: 2034742057,
            name: 'アイドル',
            artists: [{ name: 'YOASOBI' }],
            album: { name: 'THE BOOK 3' },
            duration: 213000
          }]
        }
      });
    }
    if (address.includes('music.163.com/api/song/lyric')) {
      return jsonResponse({
        lrc: { lyric: '[00:01.00]無敵の笑顔で荒らすメディア\n[00:05.00]知りたいその秘密ミステリアス' },
        tlyric: { lyric: '[00:01.05]用无敌的笑容席卷媒体\n[00:05.10]想知道那神秘的秘密' }
      });
    }
    if (address.includes('amll-ttml-db@main/ncm-lyrics/2034742057.ttml')) {
      return textResponse(`
        <tt xmlns="http://www.w3.org/ns/ttml" xml:lang="ja">
          <body><div>
            <p begin="00:01.000" end="00:04.200">
              <span begin="00:01.000" end="00:02.400">無敵の笑顔で</span><span begin="00:02.400" end="00:04.200">荒らすメディア</span>
            </p>
            <p begin="00:05.000" end="00:08.000">
              <span begin="00:05.000" end="00:06.500">知りたいその秘密</span><span begin="00:06.500" end="00:08.000">ミステリアス</span>
            </p>
          </div></body>
        </tt>
      `);
    }
    throw new Error(`Unexpected URL: ${address}`);
  };

  try {
    const candidates = await fetchNeteaseCandidate({
      title: 'アイドル',
      catalogTitle: 'アイドル',
      artist: 'YOASOBI',
      album: 'THE BOOK 3',
      durationSeconds: 213,
      searchTerm: 'アイドル YOASOBI'
    });
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].provider, 'amll');
    assert.equal(candidates[0].source, 'AMLL syllable lyrics');
    assert.equal(candidates[0].isSyllableSynced, true);
    assert.equal(candidates[0].trackId, '2034742057');
    assert.equal(candidates[0].lines[0].hasWordSync, true);
    assert.equal(candidates[0].lines[0].translation, '用无敌的笑容席卷媒体');
    assert.equal(candidates[0].lines[1].translation, '想知道那神秘的秘密');
    assert.match(candidates[0].contentHash, /^[0-9a-f]{16}$/);
  } finally {
    global.fetch = previousFetch;
  }
});

test('fetchTencentCandidate sends comm in musicu.fcg and upgrades matched QQ song via qq-lyrics TTML', async () => {
  const previousFetch = global.fetch;
  let searchComm = null;
  let lyrComm = null;

  global.fetch = async (url, options = {}) => {
    const address = String(url);
    assert.equal(options.headers?.Cookie, undefined);
    if (address.includes('u.y.qq.com/cgi-bin/musicu.fcg')) {
      const body = JSON.parse(options.body || '{}');
      if (body.search) {
        searchComm = body.comm;
        return jsonResponse({
          search: {
            data: {
              body: {
                song: {
                  list: [{
                    id: 97773,
                    mid: '0039MnYb0qxYhV',
                    name: 'Starlight',
                    singer: [{ name: 'Nova' }],
                    album: { name: 'Sky' },
                    interval: 195
                  }]
                }
              }
            }
          }
        });
      }
      if (body.lyr) {
        lyrComm = body.comm;
        return jsonResponse({
          lyr: {
            data: {
              lyric: Buffer.from('[00:01.00]Starlight shining\n[00:05.00]Through the dark').toString('base64'),
              trans: Buffer.from('[00:01.05]星光闪耀\n[00:05.05]穿越黑暗').toString('base64')
            }
          }
        });
      }
    }
    if (address.includes('amll-ttml-db@main/qq-lyrics/97773.ttml')) {
      return textResponse(`
        <tt xmlns="http://www.w3.org/ns/ttml" xml:lang="en">
          <body><div>
            <p begin="00:01.000" end="00:04.000">
              <span begin="00:01.000" end="00:02.400">Starlight </span><span begin="00:02.400" end="00:04.000">shining</span>
            </p>
            <p begin="00:05.000" end="00:08.000">
              <span begin="00:05.000" end="00:06.200">Through </span><span begin="00:06.200" end="00:08.000">the dark</span>
            </p>
          </div></body>
        </tt>
      `);
    }
    throw new Error(`Unexpected URL: ${address}`);
  };

  try {
    const candidates = await fetchTencentCandidate({
      title: 'Starlight',
      catalogTitle: 'Starlight',
      artist: 'Nova',
      album: 'Sky',
      durationSeconds: 195,
      searchTerm: 'Starlight Nova'
    });
    assert.deepEqual(searchComm, {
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
    assert.deepEqual(lyrComm, searchComm);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].provider, 'amll');
    assert.equal(candidates[0].source, 'AMLL syllable lyrics');
    assert.equal(candidates[0].isSyllableSynced, true);
    assert.equal(candidates[0].trackId, '97773');
    assert.equal(candidates[0].lines[0].hasWordSync, true);
    assert.equal(candidates[0].lines[0].translation, '星光闪耀');
    assert.equal(candidates[0].lines[1].translation, '穿越黑暗');
    assert.match(candidates[0].contentHash, /^[0-9a-f]{16}$/);
  } finally {
    global.fetch = previousFetch;
  }
});

test('extractLyricArtistInfo preserves bilingual CJK/Latin aliases, NFC Katakana, and token-wise canonicalization', () => {
  const jay = extractLyricArtistInfo('周杰伦 (Jay Chou) — 叶惠美 - Album');
  assert.equal(jay.artist, '周杰伦');
  assert.equal(jay.lookupArtist, '周杰伦');
  assert.deepEqual(jay.artistAliases, ['周杰伦', 'Jay Chou']);

  const kenshi = extractLyricArtistInfo('米津玄師（Kenshi Yonezu）');
  assert.equal(kenshi.artist, '米津玄師');
  assert.equal(kenshi.lookupArtist, '米津玄師');
  assert.deepEqual(kenshi.artistAliases, ['米津玄師', 'Kenshi Yonezu']);

  const taylorBilingual = extractLyricArtistInfo('by Taylor Swift [泰勒·斯威夫特] - Midnights - EP');
  assert.equal(taylorBilingual.artist, 'Taylor Swift');
  assert.equal(taylorBilingual.lookupArtist, 'Taylor Swift');
  assert.deepEqual(taylorBilingual.artistAliases, ['Taylor Swift', '泰勒·斯威夫特']);

  const katakanaTaylor = extractLyricArtistInfo('テイラー・スウィフト');
  assert.equal(katakanaTaylor.artist, 'テイラー・スウィフト');
  assert.equal(katakanaTaylor.lookupArtist, 'taylor swift');
  assert.deepEqual(katakanaTaylor.artistAliases, ['テイラー・スウィフト', 'taylor swift']);

  const nfdSurfaces = extractLyricArtistInfo('サーフェシス\u3099 & JVKE');
  assert.equal(nfdSurfaces.artist, 'サーフェシズ & JVKE');
  assert.equal(nfdSurfaces.lookupArtist, 'サーフェシズ & JVKE');
  assert.equal(nfdSurfaces.lookupArtist, nfdSurfaces.lookupArtist.normalize('NFC'));

  const multiKatakana = extractLyricArtistInfo('ザ・ウィークエンド & アリアナ・グランデ');
  assert.equal(multiKatakana.lookupArtist, 'the weeknd & ariana grande');
  assert.ok(multiKatakana.artistAliases.includes('ザ・ウィークエンド & アリアナ・グランデ'));
  assert.ok(multiKatakana.artistAliases.includes('the weeknd & ariana grande'));
});

test('localized Katakana artists match English catalogs and strip localized/alias QQ header lines', async () => {
  const previousFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    const address = String(url);
    assert.equal(options.headers?.Cookie, undefined);
    if (address.includes('shc6.y.qq.com/soso/fcgi-bin/search_for_qq_cp')) {
      return jsonResponse({
        data: {
          song: {
            list: [{
              songmid: 'qq-antihero',
              songname: 'Anti-Hero',
              singer: [{ name: 'Taylor Swift' }],
              albumname: 'Midnights',
              interval: 200
            }]
          }
        }
      });
    }
    if (address.includes('u.y.qq.com/cgi-bin/musicu.fcg')) {
      const body = JSON.parse(options.body || '{}');
      if (body.search) return jsonResponse({ code: 0, search: { code: 2001 } });
      if (body.lyr) {
        return jsonResponse({
          lyr: {
            data: {
              lyric: Buffer.from([
                '[00:00.00]Anti-Hero - Taylor Swift',
                '[00:05.00]I have this thing where I get older',
                '[00:09.00]But just never wiser'
              ].join('\n')).toString('base64'),
              trans: Buffer.from([
                '[00:00.00]QQ音乐享有本翻译作品的著作权',
                '[00:05.00]我有一种毛病随着年纪增长',
                '[00:09.00]却从未变得更明智'
              ].join('\n')).toString('base64')
            }
          }
        });
      }
    }
    return jsonResponse({});
  };

  try {
    const lyrics = await fetchLyrics({
      title: 'Anti-Hero',
      artist: 'テイラー・スウィフト',
      album: 'Midnights',
      durationMs: 200000
    });
    assert.ok(lyrics);
    assert.equal(lyrics.provider, 'tencent');
    assert.equal(lyrics.lines.length, 2);
    assert.equal(lyrics.lines[0].text, 'I have this thing where I get older');
    assert.equal(lyrics.lines[0].translation, '我有一种毛病随着年纪增长');
  } finally {
    global.fetch = previousFetch;
  }
});

test('strips QQ Title - Surfaces/JVKE header when SMTC artist is localized Katakana + Latin', async () => {
  const previousFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    const address = String(url);
    assert.equal(options.headers?.Cookie, undefined);
    if (address.includes('shc6.y.qq.com/soso/fcgi-bin/search_for_qq_cp')) {
      const w = new URL(address).searchParams.get('w');
      if (w === "Don't Let Me Down JVKE") {
        return jsonResponse({
          data: {
            song: {
              list: [{
                songmid: 'qq-dlmd',
                songname: "Don't Let Me Down",
                singer: [{ name: 'Surfaces' }, { name: 'JVKE' }],
                albumname: "Don't Let Me Down",
                interval: 189
              }]
            }
          }
        });
      }
      return jsonResponse({ data: { song: { list: [] } } });
    }
    if (address.includes('u.y.qq.com/cgi-bin/musicu.fcg')) {
      const body = JSON.parse(options.body || '{}');
      if (body.search) return jsonResponse({ code: 0, search: { code: 2001 } });
      if (body.lyr) {
        return jsonResponse({
          lyr: {
            data: {
              lyric: Buffer.from([
                "[00:00.00]Don't Let Me Down - Surfaces/JVKE",
                "[00:10.00]Don't let me down",
                "[00:15.00]I'm falling now"
              ].join('\n')).toString('base64'),
              trans: Buffer.from([
                '[00:00.00]腾讯音乐享有本翻译作品的著作权',
                '[00:10.00]别让我失望',
                '[00:15.00]我正在坠落'
              ].join('\n')).toString('base64')
            }
          }
        });
      }
    }
    return jsonResponse({});
  };

  try {
    const lyrics = await fetchLyrics({
      title: "Don't Let Me Down",
      artist: 'サーフェシズ & JVKE',
      durationMs: 189000
    });
    assert.ok(lyrics);
    assert.equal(lyrics.provider, 'tencent');
    assert.equal(lyrics.lines.length, 2);
    assert.equal(lyrics.lines[0].text, "Don't let me down");
    assert.equal(lyrics.lines[0].translation, '别让我失望');
  } finally {
    global.fetch = previousFetch;
  }
});

test('fetchAmllCandidate searches fallback storefronts by script, retries fallback term, and checks Top-4 adam_ids in parallel', async () => {
  const previousFetch = global.fetch;
  resetAmllDevTokenCache();
  const fakeJwt = makeFakeAppleJwt(Math.floor(Date.now() / 1000) + 3600);
  const searchedStorefronts = [];
  const ttmlRequests = [];

  global.fetch = async (url, options = {}) => {
    const address = String(url);
    assert.equal(options.headers?.Cookie, undefined);
    if (address.includes('music.apple.com/cn/browse')) {
      return textResponse('<html><script src="/assets/index-multi.js"></script></html>');
    }
    if (address.includes('music.apple.com/assets/index-multi.js')) {
      return textResponse(`window.devToken="${fakeJwt}";`);
    }
    if (address.includes('amp-api.music.apple.com/v1/catalog/')) {
      const m = address.match(/\/catalog\/([a-z]+)\/search/);
      const sf = m[1];
      const u = new URL(address);
      const term = u.searchParams.get('term');
      searchedStorefronts.push(`${sf}:${term}`);
      if (sf === 'cn') {
        return jsonResponse({ results: { songs: { data: [] } } });
      }
      if (sf === 'tw') {
        return jsonResponse({
          results: {
            songs: {
              data: [
                { id: '1001', attributes: { name: '戒菸', artistName: '李榮浩', albumName: '嗯', durationInMillis: 294000 } },
                { id: '1002', attributes: { name: '戒菸', artistName: '李榮浩', albumName: '嗯', durationInMillis: 294100 } },
                { id: '1003', attributes: { name: '戒菸', artistName: '李榮浩', albumName: '嗯', durationInMillis: 294200 } },
                { id: '1004', attributes: { name: '戒菸', artistName: '李榮浩', albumName: '嗯', durationInMillis: 294300 } }
              ]
            }
          }
        });
      }
      throw new Error(`Should have stopped at tw before ${sf}`);
    }
    if (address.includes('amll-ttml-db@main/am-lyrics/')) {
      const id = address.match(/am-lyrics\/(\d+)\.ttml/)[1];
      ttmlRequests.push(id);
      if (id === '1001' || id === '1002') return textResponse('not found', 404);
      if (id === '1003') {
        return textResponse(`
          <tt xmlns="http://www.w3.org/ns/ttml" xml:lang="zh-Hant">
            <body><div><p begin="00:01.000" end="00:04.000">已經為了你戒菸</p></div></body>
          </tt>
        `);
      }
      if (id === '1004') {
        return textResponse(`
          <tt xmlns="http://www.w3.org/ns/ttml" xml:lang="zh-Hant">
            <body><div>
              <p begin="00:01.000" end="00:04.000">
                <span begin="00:01.000" end="00:02.500">已經為了你</span><span begin="00:02.500" end="00:04.000">戒菸</span>
              </p>
            </div></body>
          </tt>
        `);
      }
    }
    throw new Error(`Unexpected URL: ${address}`);
  };

  try {
    const context = lyricLookupContext({
      title: '戒菸',
      artist: '李榮浩',
      album: '嗯',
      durationMs: 294000,
      storefront: 'cn'
    });
    const candidates = await fetchAmllCandidate(context);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].provider, 'amll');
    assert.equal(candidates[0].isSyllableSynced, true);
    assert.equal(candidates[0].trackId, '1004');
    // cn primary + cn Simplified retry, then tw (stops before us)
    assert.deepEqual(searchedStorefronts, ['cn:戒菸 李榮浩', 'cn:戒烟 李荣浩', 'tw:戒菸 李榮浩']);
    assert.deepEqual(ttmlRequests.sort(), ['1001', '1002', '1003', '1004']);
  } finally {
    resetAmllDevTokenCache();
    global.fetch = previousFetch;
  }
});

test('NetEase and LRCLIB use smart fallback queries only when primary search yields 0 matched candidates', async () => {
  const previousFetch = global.fetch;
  const neteaseQueries = [];
  const lrclibUrls = [];

  global.fetch = async (url, options = {}) => {
    const address = String(url);
    assert.equal(options.headers?.Cookie, undefined);
    if (address.includes('music.163.com/api/search/get')) {
      const s = new URL(address).searchParams.get('s');
      neteaseQueries.push(s);
      if (s === '戒烟 李荣浩') {
        return jsonResponse({
          result: {
            songs: [{
              id: 888,
              name: '戒烟',
              artists: [{ name: '李荣浩' }],
              album: { name: '嗯' },
              duration: 294000
            }]
          }
        });
      }
      return jsonResponse({ result: { songs: [] } });
    }
    if (address.includes('music.163.com/api/cloudsearch')) {
      return jsonResponse({ result: { songs: [] } });
    }
    if (address.includes('music.163.com/api/song/lyric')) {
      return jsonResponse({
        lrc: { lyric: '[00:01.00]已经为了你戒烟\n[00:05.00]却还是忘不了' }
      });
    }
    if (address.includes('amll-ttml-db@main/ncm-lyrics/')) {
      return textResponse('not found', 404);
    }
    if (address.includes('lrclib.net/api/search')) {
      lrclibUrls.push(address);
      const u = new URL(address);
      if (u.searchParams.get('q') === "Don't Let Me Down JVKE") {
        return jsonResponse([{
          id: 4201,
          trackName: "Don't Let Me Down",
          artistName: 'Surfaces, JVKE',
          albumName: "Don't Let Me Down",
          duration: 189,
          syncedLyrics: "[00:10.00]Don't let me down\n[00:14.00]I'm falling now"
        }]);
      }
      if (u.searchParams.get('track_name') === '戒烟') {
        return jsonResponse([{
          id: 4202,
          trackName: '戒烟',
          artistName: '李荣浩',
          albumName: '嗯',
          duration: 294,
          syncedLyrics: '[00:01.00]已经为了你戒烟\n[00:05.00]却还是忘不了'
        }]);
      }
      return jsonResponse([]);
    }
    return jsonResponse({});
  };

  try {
    const tradCtx = lyricLookupContext({
      title: '戒菸',
      artist: '李榮浩',
      durationMs: 294000
    });
    const neRes = await fetchNeteaseCandidate(tradCtx);
    assert.equal(neRes.length, 1);
    assert.equal(neRes[0].trackId, 888);
    assert.deepEqual(neteaseQueries, ['戒菸 李榮浩', '戒烟 李荣浩']);

    const lrcTradRes = await fetchLrclibCandidate(tradCtx);
    assert.equal(lrcTradRes.length, 1);
    assert.equal(lrcTradRes[0].trackId, 4202);

    const mixedCtx = lyricLookupContext({
      title: "Don't Let Me Down",
      artist: 'サーフェシズ & JVKE',
      durationMs: 189000
    });
    const lrcMixedRes = await fetchLrclibCandidate(mixedCtx);
    assert.equal(lrcMixedRes.length, 1);
    assert.equal(lrcMixedRes[0].trackId, 4201);
    assert.ok(lrclibUrls.some((u) => u.includes('q=Don%27t+Let+Me+Down+JVKE')));
  } finally {
    global.fetch = previousFetch;
  }
});

test('line-only pure-Latin tracks prefer LRCLIB timing without NetEase +8 bonus and backfill Chinese translations', async () => {
  const previousFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    const address = String(url);
    assert.equal(options.headers?.Cookie, undefined);
    if (address.includes('music.163.com/api/search/get')) {
      const s = new URL(address).searchParams.get('s');
      if (s === "Don't Let Me Down JVKE") {
        return jsonResponse({
          result: {
            songs: [{
              id: 777,
              name: "Don't Let Me Down",
              artists: [{ name: 'Surfaces' }, { name: 'JVKE' }],
              album: { name: 'Single' },
              duration: 189200
            }]
          }
        });
      }
      return jsonResponse({ result: { songs: [] } });
    }
    if (address.includes('music.163.com/api/cloudsearch')) {
      return jsonResponse({ result: { songs: [] } });
    }
    if (address.includes('music.163.com/api/song/lyric')) {
      return jsonResponse({
        lrc: { lyric: "[00:00.00]Don't Let Me Down - Surfaces/JVKE\n[00:11.11]Don't let me down\n[00:16.11]I'm falling now" },
        tlyric: { lyric: '[00:11.11]别让我失望\n[00:16.11]我正在坠落' }
      });
    }
    if (address.includes('amll-ttml-db@main/')) {
      return textResponse('not found', 404);
    }
    if (address.includes('lrclib.net/api/search')) {
      const u = new URL(address);
      if (u.searchParams.get('q') === "Don't Let Me Down JVKE") {
        return jsonResponse([{
          id: 9001,
          trackName: "Don't Let Me Down",
          artistName: 'Surfaces, JVKE',
          albumName: 'Single',
          duration: 189.2,
          syncedLyrics: "[00:10.00]Don't let me down\n[00:15.00]I'm falling now"
        }]);
      }
      return jsonResponse([]);
    }
    return jsonResponse({});
  };

  try {
    const lyrics = await fetchLyrics({
      title: "Don't Let Me Down",
      artist: 'サーフェシズ & JVKE',
      durationMs: 189000
    });
    assert.ok(lyrics);
    assert.equal(lyrics.provider, 'lrclib');
    assert.equal(lyrics.trackId, 9001);
    assert.equal(lyrics.lines[0].atMs, 10000);
    assert.equal(lyrics.lines[0].translation, '别让我失望');
    assert.equal(lyrics.lines[1].atMs, 15000);
    assert.equal(lyrics.lines[1].translation, '我正在坠落');
  } finally {
    global.fetch = previousFetch;
  }
});

test('line-only CJK tracks still prefer NetEase original script over LRCLIB Romaji on score ties', async () => {
  const previousFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    const address = String(url);
    assert.equal(options.headers?.Cookie, undefined);
    if (address.includes('music.163.com/api/search/get')) {
      return jsonResponse({
        result: {
          songs: [{
            id: 536622304,
            name: 'Lemon',
            artists: [{ name: '米津玄師' }],
            album: { name: 'Lemon' },
            duration: 256000
          }]
        }
      });
    }
    if (address.includes('music.163.com/api/song/lyric')) {
      return jsonResponse({
        lrc: { lyric: '[00:01.00]夢ならばどれほどよかったでしょう\n[00:06.00]未だにあなたのことを夢にみる' },
        tlyric: { lyric: '[00:01.00]如果这是一场梦该有多好\n[00:06.00]至今仍会梦见你的身影' }
      });
    }
    if (address.includes('amll-ttml-db@main/')) {
      return textResponse('not found', 404);
    }
    if (address.includes('lrclib.net/api/search')) {
      return jsonResponse([{
        id: 8001,
        trackName: 'Lemon',
        artistName: 'Kenshi Yonezu',
        albumName: 'Lemon',
        duration: 256,
        syncedLyrics: '[00:01.00]Yume naraba dorehodo yokatta deshou\n[00:06.00]Imada ni anata no koto wo yume ni miru'
      }]);
    }
    return jsonResponse({});
  };

  try {
    const lyrics = await fetchLyrics({
      title: 'Lemon',
      artist: '米津玄師 (Kenshi Yonezu)',
      durationMs: 256000
    });
    assert.ok(lyrics);
    assert.equal(lyrics.provider, 'netease');
    assert.equal(lyrics.lines[0].text, '夢ならばどれほどよかったでしょう');
    assert.equal(lyrics.lines[0].translation, '如果这是一场梦该有多好');
  } finally {
    global.fetch = previousFetch;
  }
});
