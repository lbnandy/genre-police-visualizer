'use strict';

const TRAD_TO_SIMP_PAIRS_STR =
  '丟丢並并乾干亂乱佈布佔占併并來来係系倆俩個个們们値值偽伪傘伞備备傢家傳传債债傷伤傾倾僅仅僱雇價价億亿儘尽償偿優优兒儿兩两凍冻凜凛別别剋克剛刚創创劃划劇剧劉刘劍剑'
  + '動动務务勝胜勞劳勢势勵励勸劝匯汇區区協协卻却卽即厭厌厲厉參参叢丛吶呐唄呗問问啓启啞哑啟启喚唤喪丧喬乔單单喲哟嗆呛嗎吗嗩唢嘆叹嘍喽嘗尝嘩哗噓嘘嚇吓嚐尝嚮向囉罗國国'
  + '圍围園园圓圆圖图團团執执堅坚報报場场塊块塵尘墜坠墮堕壓压壞坏壽寿夠够夢梦夥伙奪夺奮奋妝妆妳你媽妈嬌娇學学宮宫實实寧宁審审寫写寬宽寵宠寶宝將将專专尋寻對对屢屡層层'
  + '屬属峯峰島岛嶺岭巔巅帥帅師师帳帐帶带幣币幫帮幹干幾几廠厂廢废廣广廳厅張张強强彈弹彎弯彙汇彿佛後后徑径從从復复徹彻恆恒悅悦悶闷惡恶愛爱態态慘惨慮虑慶庆憂忧憊惫憐怜'
  + '憑凭憫悯憶忆應应懲惩懶懒懷怀懺忏戀恋戰战戲戏戸户拋抛捨舍捲卷掙挣掛挂採采揚扬換换揮挥損损搖摇搶抢摺折撐撑撫抚擁拥擇择擊击擋挡擔担據据擰拧擺摆擾扰攔拦攜携攝摄敎教'
  + '敗败敵敌數数斕斓斷断於于時时晝昼暫暂曆历曇昙曉晓曖暧曠旷曬晒書书會会朧胧東东桿杆條条棄弃棟栋楓枫業业極极構构槍枪樂乐樑梁樓楼標标樣样樹树橋桥機机檯台檻槛櫻樱欄栏'
  + '權权欽钦歎叹歡欢歩步歲岁歳岁歴历歷历歸归殘残毀毁氣气氳氲氷冰汙污決决沒没沖冲況况洶汹涼凉淒凄淚泪淨净淵渊淸清淺浅減减渦涡測测湧涌準准溝沟溫温溼湿滄沧滅灭滯滞滲渗'
  + '滾滚滿满漁渔漣涟漲涨漸渐潑泼潔洁潛潜潤润澀涩澆浇澗涧濃浓濕湿濘泞濛蒙濟济濤涛濫滥濱滨濺溅濾滤瀉泻瀟潇瀾澜灑洒灘滩灣湾災灾為为烏乌無无煉炼煖暖煙烟煩烦熱热熾炽燈灯'
  + '燒烧燙烫燦灿燭烛燼烬爍烁爐炉爛烂爭争爲为爺爷爾尔牀床牆墙牠它牽牵犧牺猶犹獄狱獅狮獎奖獨独獵猎獸兽獻献現现瑪玛環环產产畢毕畫画異异當当疊叠瘋疯療疗癒愈癡痴癢痒發发'
  + '盡尽監监盤盘盧卢盪荡眞真眾众睏困睜睁瞞瞒瞭了矇蒙矯矫確确碼码磚砖礙碍礫砾祂他祇只祕秘祿禄禍祸禮礼禱祷種种稱称穀谷積积穩稳窮穷窯窑窺窥竅窍競竞筆笔箋笺箏筝節节範范'
  + '築筑簡简簫箫簽签簾帘籌筹籠笼粧妆紀纪約约紅红紋纹納纳紐纽純纯紗纱紙纸級级紛纷細细終终組组絆绊結结絕绝絞绞絡络絢绚給给統统絲丝絶绝綁绑經经綜综綠绿綢绸綫线維维網网'
  + '綺绮綻绽綿绵緊紧緋绯緑绿緒绪線线緞缎締缔緣缘編编緩缓緬缅緯纬練练緻致縛缚縫缝縮缩縱纵縷缕總总織织繞绕繡绣繩绳繪绘繫系繭茧繳缴繼继續续纏缠纔才纖纤罰罚罵骂罷罢羅罗'
  + '羈羁羣群義义習习聖圣聞闻聯联聰聪聲声職职聽听聾聋肅肃脈脉脫脱脹胀腦脑腫肿腳脚膩腻臉脸臘腊臨临臺台與与興兴舉举舊旧艙舱艦舰艱艰艷艳華华菸烟萬万葉叶著着蒼苍蓋盖蓮莲'
  + '蕩荡蕭萧薑姜薔蔷薩萨藉借藍蓝藝艺藥药蘇苏蘋苹蘭兰處处虛虚號号虧亏螞蚂螢萤蟬蝉蟲虫蟻蚁蠟蜡衆众衛卫衝冲衞卫裏里補补裝装裡里製制複复褲裤襪袜襯衬襲袭覆复見见規规視视'
  + '親亲覺觉覽览觀观觸触計计訊讯討讨託托記记設设許许訴诉註注詞词試试詩诗話话該该詳详誇夸認认語语誠诚誤误說说説说誰谁課课調调談谈請请諒谅論论諦谛諷讽諾诺謊谎謎谜謐谧'
  + '講讲謝谢謠谣謹谨譁哗證证識识譜谱譯译議议護护譽誉讀读變变讓让讚赞豐丰豔艳貓猫貝贝貞贞負负財财貧贫貨货貫贯責责貴贵買买費费貼贴賀贺資资賓宾賜赐賞赏賠赔賢贤賣卖賤贱'
  + '質质賬账賭赌賴赖賺赚賽赛贈赠贏赢贖赎趕赶趙赵趨趋跡迹蹟迹躊踌躍跃軀躯車车軌轨軟软較较載载輕轻輝辉輩辈輪轮輯辑輸输轉转辦办辭辞迴回這这連连週周進进遊游運运過过達达'
  + '違违遙遥遞递遠远適适遲迟選选遺遗邁迈還还邊边邏逻郵邮鄉乡鄧邓鄭郑鄰邻醜丑醫医釋释釘钉針针鈕钮鈴铃銀银銅铜銘铭銳锐鋪铺鋼钢錄录錘锤錢钱錦锦錯错録录錶表鍊链鍾钟鎖锁'
  + '鎮镇鏈链鏡镜鏽锈鐘钟鐵铁鑄铸鑰钥鑽钻锺钟長长門门閃闪閉闭開开閒闲間间閣阁閱阅閲阅闊阔闖闯關关陣阵陰阴陳陈陸陆陽阳階阶際际隨随險险隱隐隻只雖虽雙双雜杂雞鸡離离難难'
  + '雲云電电霧雾靈灵靑青靚靓靜静鞦秋韆千韌韧韻韵響响頁页頂顶項项順顺須须預预頑顽頓顿頗颇領领頭头頹颓頻频顆颗題题額额顏颜願愿顛颠類类顧顾顫颤顯显風风颱台颳刮飄飘飛飞'
  + '飯饭飲饮飽饱飾饰餅饼養养餓饿餘余館馆馬马駐驻駕驾騎骑騙骗騰腾騷骚驅驱驕骄驗验驚惊髒脏體体髮发鬆松鬍胡鬥斗鬧闹鬱郁魘魇魚鱼魯鲁鮮鲜鯨鲸鳥鸟鳳凤鳴鸣鴉鸦鴛鸳鴦鸯鴨鸭'
  + '鴻鸿鴿鸽鵝鹅鵡鹉鶴鹤鷗鸥鷹鹰鸚鹦鹹咸麗丽麥麦麪面麵面麼么麽么黃黄黒黑點点黨党齊齐齒齿齡龄齣出龍龙龜龟'
  + '倫伦傑杰孫孙榮荣謙谦楊杨吳吴瑋玮軒轩鋒锋嫻娴譚谭詠咏韋韦瑩莹淩凌懸悬'
  + '憲宪儀仪勳勋堯尧凱凯澤泽瑤瑶璇璇嵐岚岡冈崗岗莊庄蔣蒋韓韩馮冯閻阎鄒邹';

const TRAD_TO_SIMP_MAP = (() => {
  const map = new Map();
  const chars = Array.from(TRAD_TO_SIMP_PAIRS_STR);
  for (let i = 0; i + 1 < chars.length; i += 2) {
    if (chars[i] !== chars[i + 1] && !map.has(chars[i])) {
      map.set(chars[i], chars[i + 1]);
    }
  }
  return map;
})();

const AMBIGUOUS_SIMP_VALID_HANZI = new Set(Array.from('乾夥瞭祇著藉覆锺'));
const TRAD_ONLY_SET = new Set(
  [...TRAD_TO_SIMP_MAP.keys()].filter((ch) => !AMBIGUOUS_SIMP_VALID_HANZI.has(ch))
);

const UNKNOWN_ARTIST_NAMES = new Set([
  '未知艺人', '未知藝人', '未知歌手', 'unknown artist', 'unknown',
  'various artists', 'various', 'va', 'v.a.', '群星', '合辑', '合輯'
]);

const GENERIC_ALBUM_NAMES = new Set([
  '未知专辑', '未知專輯', 'unknown album', 'unknown', 'music', 'my music',
  'songs', 'song', 'downloads', 'download', 'desktop', 'audio', 'tracks',
  'singles', 'single', 'misc', 'other', 'default', 'playlists', 'playlist',
  'favorites', 'favorite', 'favourites', 'liked', 'flac', 'mp3', 'wav',
  'lossless', 'hires', 'hi-res', 'cloudmusic', 'qqmusic', 'qqmusicdownload',
  'kwdownload', 'kgmusic', 'new folder', '新建文件夹', '本地音乐', '本地音樂',
  '我的音乐', '我的音樂', '我喜欢的音乐', '我喜歡的音樂', '本地下载', '桌面',
  '音乐', '音樂', '歌曲', '下载', '下載', '无损', '無損', '无损音乐',
  '精选', '合集', '歌单', '默认', '根目录'
]);

const LOCAL_AUDIO_EXTENSIONS = [
  'flac', 'alac', 'wav', 'wave', 'aiff', 'aif', 'mp3', 'm4a', 'aac', 'ogg',
  'oga', 'opus', 'wma', 'ape', 'wv', 'dsf', 'dff', 'mp4', 'webm'
];

const QUALITY_NOISE_TOKENS = new Set([
  'flac', 'alac', 'wav', 'mp3', 'aac', 'mqa', 'dsd', 'hi-res', 'hires',
  'lossless', '320k', '320kbps', '128k', '24bit', '16bit', '96khz',
  '48khz', '44.1khz', 'sq', 'hq', 'hr', '无损', '高解析度', '母带'
]);

const BRACKET_EDITION_KEYWORDS = Object.freeze([
  'remix', 'remaster', 'version', 'mix', 'karaoke', 'extended', 'radio edit',
  'acoustic', 'live', 'demo', 'original', '片段', '伴奏', '翻唱', '现场',
  '演唱会', '音乐节', 'concert', 'instrumental', 'off vocal', 'less vocal',
  'backing track', 'cover', 'unplugged', 'tv size', 'tv-size', 'tv ver',
  'short ver', 'movie ver', 'sped up', 'slowed', '加快', '慢速', 'dj版',
  'dj ', 'nightcore', '串烧', '铃声', '纯享'
]);

const TIMING_SHIFT_EDITION_TAGS = Object.freeze([
  'live', '现场', '演唱会', '音乐节', 'concert', 'remix', '伴奏',
  'instrumental', 'karaoke', 'off vocal', 'less vocal', 'backing track',
  'cover', '翻唱', 'acoustic', 'unplugged', 'demo', 'radio edit', 'extended',
  'tv size', 'tv-size', 'tv ver', 'short ver', 'movie ver', 'sped up',
  'slowed', '加快', '慢速', 'dj版', 'dj ', 'nightcore', '1.2x', '0.8x',
  '片段', '串烧', '铃声', '纯享'
]);

const CREDIT_PREFIXES = Object.freeze([
  '作词', '作詞', '作曲', '词曲', '詞曲', '填词', '填詞', '谱曲', '譜曲',
  '编曲', '編曲', '制作人', '製作人', '制作', '製作', '混音', '母带', '母帶',
  '录音', '錄音', '监制', '監製', '出品', '发行', '發行', '版权', '版權',
  '统筹', '企划', '演唱', '原唱', '和声', '和聲', '合声', '合聲', '和音',
  '人声', '人聲', '吉他', '贝斯', '貝斯', '键盘', '鍵盤', '弦乐', '弦樂',
  '鼓', '词', '詞', '曲', '编', '編',
  '音乐制作助理', '制作助理', '出品人', '总监制', '配唱制作人', '配唱',
  '声乐指导', '和音编写', '录音室', '混音室', '母带室', '母带后期',
  '录音棚', '企划宣传', '版权声明', '鸣谢',
  'lyricist', 'lyrics by', 'lyric by', 'composer', 'composed by', 'compose by',
  'arranged by', 'arrange by', 'arranger', 'produced by', 'produce by',
  'producer', 'written by', 'write by', 'music by', 'mixed by', 'mastered by'
]);

const ALPHANUM_RE = /[\p{L}\p{N}]/u;
const ALPHA_RE = /\p{L}/u;
const NUMERIC_RE = /\p{N}/u;
const NON_ASCII_RE = /[^\x00-\x7f]/;

function isHanziChar(ch) {
  if (!ch) return false;
  const cp = ch.codePointAt(0);
  return (cp >= 0x3400 && cp <= 0x4dbf)
    || (cp >= 0x4e00 && cp <= 0x9fff)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0x20000 && cp <= 0x2fa1f);
}

function isKanaChar(ch) {
  if (!ch) return false;
  const cp = ch.codePointAt(0);
  return (cp >= 0x3040 && cp <= 0x30ff)
    || (cp >= 0x31f0 && cp <= 0x31ff)
    || (cp >= 0xff65 && cp <= 0xff9f);
}

function isHangulChar(ch) {
  if (!ch) return false;
  const cp = ch.codePointAt(0);
  return (cp >= 0x1100 && cp <= 0x11ff)
    || (cp >= 0x3130 && cp <= 0x318f)
    || (cp >= 0xa960 && cp <= 0xa97f)
    || (cp >= 0xac00 && cp <= 0xd7ff);
}

function isCjkChar(ch) {
  if (!ch) return false;
  const cp = ch.codePointAt(0);
  return (cp >= 0x1100 && cp <= 0x11ff)
    || (cp >= 0x2e80 && cp <= 0x2fdf)
    || (cp >= 0x3005 && cp <= 0x3007)
    || (cp >= 0x3040 && cp <= 0x30ff)
    || (cp >= 0x3100 && cp <= 0x312f)
    || (cp >= 0x3130 && cp <= 0x318f)
    || (cp >= 0x31f0 && cp <= 0x31ff)
    || (cp >= 0x3400 && cp <= 0x4dbf)
    || (cp >= 0x4e00 && cp <= 0x9fff)
    || (cp >= 0xa960 && cp <= 0xa97f)
    || (cp >= 0xac00 && cp <= 0xd7ff)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xff65 && cp <= 0xff9f)
    || (cp >= 0x20000 && cp <= 0x323af);
}

function isAlphanumericChar(ch) {
  return Boolean(ch && ALPHANUM_RE.test(ch));
}

function isAsciiAlnumCode(code) {
  return (code >= 0x30 && code <= 0x39)
    || (code >= 0x41 && code <= 0x5a)
    || (code >= 0x61 && code <= 0x7a);
}

function tradToSimpChar(ch) {
  if (!isHanziChar(ch)) return ch;
  return TRAD_TO_SIMP_MAP.get(ch) || ch;
}

function tradToSimp(text) {
  const value = String(text ?? '');
  if (!value || !NON_ASCII_RE.test(value)) return value;
  let changed = false;
  let out = '';
  for (const ch of value) {
    const mapped = tradToSimpChar(ch);
    if (mapped !== ch) changed = true;
    out += mapped;
  }
  return changed ? out : value;
}

function toSimpLower(value) {
  const s = String(value ?? '').normalize('NFC').trim();
  if (!s) return '';
  return (NON_ASCII_RE.test(s) ? tradToSimp(s) : s).toLowerCase();
}

function isUnknownArtistName(artist) {
  const norm = String(artist ?? '').trim().toLowerCase();
  return !norm || UNKNOWN_ARTIST_NAMES.has(norm);
}

function sanitizeUnknownArtist(artist) {
  const trimmed = String(artist ?? '').trim();
  return isUnknownArtistName(trimmed) ? '' : trimmed;
}

function isGenericAlbumName(album) {
  const norm = String(album ?? '').trim().toLowerCase();
  return !norm || GENERIC_ALBUM_NAMES.has(norm);
}

function sanitizeGenericAlbum(album) {
  const trimmed = String(album ?? '').trim();
  return isGenericAlbumName(trimmed) ? '' : trimmed;
}

function cleanQueryText(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return '';

  const lower = s.toLowerCase();
  for (const ext of LOCAL_AUDIO_EXTENSIONS) {
    const dotExt = `.${ext}`;
    if (lower.endsWith(dotExt) && s.length > dotExt.length + 1) {
      s = s.slice(0, s.length - dotExt.length).trim();
      break;
    }
  }

  const trackPrefixMatch = s.match(/^\d{1,3}\s*(?:[.\-_]|\s+-\s+)\s*(.+)$/);
  if (trackPrefixMatch) {
    const candidate = trackPrefixMatch[1].trim();
    if (candidate && candidate !== '未知曲目') {
      s = candidate;
    }
  }

  const chars = Array.from(s);
  let out = '';
  let i = 0;
  while (i < chars.length) {
    const open = chars[i];
    const close = open === '[' ? ']'
      : open === '(' ? ')'
        : open === '【' ? '】'
          : open === '（' ? '）'
            : null;
    if (close) {
      let end = -1;
      for (let j = i + 1; j < chars.length; j += 1) {
        if (chars[j] === close) {
          end = j;
          break;
        }
      }
      if (end > i) {
        const inner = chars.slice(i + 1, end).join('').trim().toLowerCase();
        const tokens = inner
          .split(/[^a-z0-9\p{L}\-.]+/u)
          .filter(Boolean);
        const isNoise = tokens.length > 0 && tokens.every((tok) =>
          QUALITY_NOISE_TOKENS.has(tok)
          || tok.endsWith('kbps')
          || tok.endsWith('khz')
        );
        if (isNoise) {
          i = end + 1;
          continue;
        }
      }
    }
    out += open;
    i += 1;
  }

  return out.replace(/\s+/g, ' ').trim();
}

function splitArtistTitleFromStem(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return { artist: '', title: '' };
  for (const sep of [' - ', ' — ', ' – ']) {
    const idx = s.indexOf(sep);
    if (idx > 0 && idx + sep.length < s.length) {
      const left = s.slice(0, idx).trim();
      const right = s.slice(idx + sep.length).trim();
      if (left && right && !isUnknownArtistName(left)) {
        return { artist: left, title: right };
      }
    }
  }
  return { artist: '', title: s };
}

function containsEditionKeyword(haystackLower, kw) {
  if (!haystackLower || !kw) return false;
  const checkLeft = isAsciiAlnumCode(kw.charCodeAt(0));
  const checkRight = isAsciiAlnumCode(kw.charCodeAt(kw.length - 1));
  let searchFrom = 0;
  while (searchFrom <= haystackLower.length - kw.length) {
    const start = haystackLower.indexOf(kw, searchFrom);
    if (start < 0) return false;
    searchFrom = start + 1;
    const end = start + kw.length;
    const leftOk = !checkLeft || start === 0 || !isAsciiAlnumCode(haystackLower.charCodeAt(start - 1));
    if (!leftOk) continue;

    let rightOk = false;
    if (!checkRight || end === haystackLower.length || !isAsciiAlnumCode(haystackLower.charCodeAt(end))) {
      rightOk = true;
    } else if (kw === 'remaster' && haystackLower.startsWith('ed', end)) {
      rightOk = end + 2 === haystackLower.length || !isAsciiAlnumCode(haystackLower.charCodeAt(end + 2));
    } else if (kw.endsWith(' ver') && haystackLower.startsWith('sion', end)) {
      rightOk = end + 4 === haystackLower.length || !isAsciiAlnumCode(haystackLower.charCodeAt(end + 4));
    }
    if (rightOk) return true;
  }
  return false;
}

function hasMismatchedEditionTag(trackTitle, trackAlbum, candidateMeta) {
  const refLow = toSimpLower(`${trackTitle || ''} ${trackAlbum || ''}`);
  const candLow = toSimpLower(candidateMeta);
  return TIMING_SHIFT_EDITION_TAGS.some(
    (tag) => containsEditionKeyword(candLow, tag) && !containsEditionKeyword(refLow, tag)
  );
}

function stripNonEditionBrackets(raw) {
  const normSrc = toSimpLower(raw);
  if (!normSrc) return '';
  const chars = Array.from(normSrc);
  let out = '';
  let i = 0;
  while (i < chars.length) {
    const openCh = chars[i];
    const closeCh = openCh === '(' ? ')'
      : openCh === '[' ? ']'
        : openCh === '【' ? '】'
          : openCh === '（' ? '）'
            : openCh === '［' ? '］'
              : null;
    if (closeCh) {
      let depth = 1;
      let j = i + 1;
      let matched = -1;
      while (j < chars.length) {
        if (chars[j] === openCh) depth += 1;
        else if (chars[j] === closeCh) {
          depth -= 1;
          if (depth === 0) {
            matched = j;
            break;
          }
        }
        j += 1;
      }
      if (matched > i) {
        const interior = chars.slice(i + 1, matched).join('');
        const isEdition = BRACKET_EDITION_KEYWORDS.some((kw) => containsEditionKeyword(interior, kw));
        if (isEdition) {
          out += chars.slice(i, matched + 1).join('');
        }
        i = matched + 1;
        continue;
      }
    }
    out += openCh;
    i += 1;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function compactTitleKey(s) {
  let out = '';
  for (const ch of toSimpLower(s)) {
    if (isAlphanumericChar(ch) || isCjkChar(ch)) {
      out += ch;
    }
  }
  return out;
}

function splitArtistTokens(raw) {
  let norm = toSimpLower(raw);
  if (!norm) return [];
  for (const kw of [' feat. ', ' feat ', ' ft. ', ' ft ', ' with ', ' × ', ' x ']) {
    norm = norm.split(kw).join(',');
  }
  return norm
    .split(/[,&/、;|+·]/)
    .map((part) => stripNonEditionBrackets(part).trim())
    .filter(Boolean);
}

function resolveDurationSec(obj) {
  if (!obj) return 0;
  if (Number.isFinite(Number(obj.durationSec)) && Number(obj.durationSec) > 0) {
    return Number(obj.durationSec);
  }
  if (Number.isFinite(Number(obj.durationSeconds)) && Number(obj.durationSeconds) > 0) {
    return Number(obj.durationSeconds);
  }
  if (Number.isFinite(Number(obj.durationMs)) && Number(obj.durationMs) > 0) {
    return Number(obj.durationMs) / 1000;
  }
  return 0;
}

function extractCompactResidual(longerNorm, shorterComp) {
  const normChars = Array.from(longerNorm);
  const compChars = [];
  const compToNormIdx = [];
  for (let i = 0; i < normChars.length; i += 1) {
    const ch = normChars[i];
    if (isAlphanumericChar(ch) || isCjkChar(ch)) {
      compChars.push(ch);
      compToNormIdx.push(i);
    }
  }
  const longerComp = compChars.join('');
  const matchPos = longerComp.indexOf(shorterComp);
  if (matchPos < 0) return longerNorm;
  const prefixCpLen = Array.from(longerComp.slice(0, matchPos)).length;
  const shorterCpLen = Array.from(shorterComp).length;
  const startNormIdx = compToNormIdx[prefixCpLen];
  const endNormIdx = compToNormIdx[prefixCpLen + shorterCpLen - 1];
  if (startNormIdx === undefined || endNormIdx === undefined) return longerNorm;
  return `${normChars.slice(0, startNormIdx).join('')} ${normChars.slice(endNormIdx + 1).join('')}`;
}

function strictCatalogMatchScoreWithTol(query, candidate, maxDurDiffSec = 2.2, albumBonus = 0) {
  const queryTitle = String(query?.title ?? '');
  const queryArtist = String(query?.artist ?? '');
  const queryAlbum = String(query?.album ?? '');
  const queryDurSec = resolveDurationSec(query);

  const candTitle = String(candidate?.title ?? '');
  const candArtist = String(candidate?.artist ?? '');
  const candAlbum = String(candidate?.album ?? '');
  const candAlias = String(candidate?.alias ?? '');
  const candDurSec = resolveDurationSec(candidate);

  let durDiff = null;
  if (queryDurSec > 5.0 && candDurSec > 5.0) {
    const d = Math.abs(queryDurSec - candDurSec);
    if (d > maxDurDiffSec) return null;
    durDiff = d;
  }

  if (hasMismatchedEditionTag(queryTitle, queryAlbum, `${candTitle} ${candAlbum} ${candAlias}`)) {
    return null;
  }
  const qLow = toSimpLower(queryTitle);
  const cLow = toSimpLower(candTitle);
  for (const tag of TIMING_SHIFT_EDITION_TAGS) {
    if (containsEditionKeyword(cLow, tag) !== containsEditionKeyword(qLow, tag)) {
      return null;
    }
  }

  const qNorm = stripNonEditionBrackets(queryTitle);
  const cNorm = stripNonEditionBrackets(candTitle);
  const qComp = compactTitleKey(qNorm);
  const cComp = compactTitleKey(cNorm);
  if (!qComp || !cComp) return null;

  const titleExact = qNorm === cNorm || qComp === cComp;
  let score = 0;
  if (titleExact) {
    score = 60.0;
  } else {
    const normSub = cNorm.includes(qNorm) || qNorm.includes(cNorm);
    const compSub = !normSub && (cComp.includes(qComp) || qComp.includes(cComp));
    if (!normSub && !compSub) return null;

    const residual = normSub
      ? (cNorm.length >= qNorm.length
        ? cNorm.split(qNorm).join(' ')
        : qNorm.split(cNorm).join(' '))
      : (cComp.length >= qComp.length
        ? extractCompactResidual(cNorm, qComp)
        : extractCompactResidual(qNorm, cComp));
    const residualHasEdition = BRACKET_EDITION_KEYWORDS.some(
      (kw) => kw !== 'remaster' && kw !== 'original' && containsEditionKeyword(residual, kw)
    );
    if (residualHasEdition) return null;

    const qLen = Array.from(qComp).length;
    const cLen = Array.from(cComp).length;
    const minChars = Math.min(qLen, cLen);
    const maxChars = Math.max(qLen, cLen, 1);
    if (minChars < 2 && maxChars > 2) return null;
    score = 32.0;
  }

  const effArtist = sanitizeUnknownArtist(queryArtist);
  const rawAliases = Array.isArray(query?.artistAliases) ? query.artistAliases : [];
  const queryArtists = [];
  const seenArtistKeys = new Set();
  for (const candidateName of [effArtist, ...rawAliases]) {
    const sanitized = sanitizeUnknownArtist(candidateName);
    if (!sanitized) continue;
    const full = toSimpLower(sanitized);
    if (!full || seenArtistKeys.has(full)) continue;
    seenArtistKeys.add(full);
    queryArtists.push({ raw: sanitized, full });
  }

  if (durDiff !== null && durDiff > 2.5 && queryArtists.length === 0 && !titleExact) {
    return null;
  }

  if (queryArtists.length > 0) {
    if (!candArtist.trim()) return null;
    const caFull = toSimpLower(candArtist);
    if (queryArtists.some(({ full }) => full === caFull)) {
      score += 45.0;
    } else {
      const cToks = splitArtistTokens(candArtist);
      const caLen = Array.from(caFull).length;
      const matched = queryArtists.some(({ raw, full: qaFull }) => {
        const qaLen = Array.from(qaFull).length;
        if (qaLen >= 2 && caLen >= 2 && (qaFull.includes(caFull) || caFull.includes(qaFull))) {
          return true;
        }
        const qToks = splitArtistTokens(raw);
        return qToks.some((qt) => {
          const qtLen = Array.from(qt).length;
          return cToks.some((ct) => {
            if (qt === ct) return true;
            const ctLen = Array.from(ct).length;
            return qtLen >= 2 && ctLen >= 2 && (qt.includes(ct) || ct.includes(qt));
          });
        });
      });
      if (!matched) return null;
      score += 30.0;
    }
  }

  if (durDiff !== null) {
    if (durDiff <= 2.2) {
      score += Math.max(0.0, 2.2 - durDiff) * 20.0;
    } else {
      score -= (durDiff - 2.2) * 8.0;
    }
  }

  if (albumBonus > 0) {
    const qAlb = toSimpLower(sanitizeGenericAlbum(queryAlbum));
    const cAlb = toSimpLower(candAlbum);
    if (qAlb && cAlb && (cAlb === qAlb || cAlb.includes(qAlb))) {
      score += albumBonus;
    }
  }

  return score;
}

function strictCatalogMatchScore(query, candidate, maxDurDiffSec = 2.5, albumBonus = 0) {
  return strictCatalogMatchScoreWithTol(query, candidate, maxDurDiffSec, albumBonus);
}

function rankCatalogCandidatesTwoPass(query, candidates, {
  albumBonus = 0,
  tolerances = [2.5, 6.0]
} = {}) {
  const list = Array.isArray(candidates) ? candidates : [];
  const queryDurSec = resolveDurationSec(query);
  const ranked = [];

  for (const tol of tolerances) {
    ranked.length = 0;
    for (const candidate of list) {
      const score = strictCatalogMatchScoreWithTol(query, candidate, tol, albumBonus);
      if (score !== null) {
        ranked.push({ score, candidate });
      }
    }
    if (ranked.length > 0 || queryDurSec <= 5.0) break;
  }

  ranked.sort((a, b) => b.score - a.score);
  return ranked;
}

function isInstrumentalMarkerLine(raw) {
  const low = String(raw ?? '').trim().toLowerCase();
  if (!low) return false;
  const compact = low.replace(/[\s，,。\.！!（）()\[\]【】\-—~·]/g, '');
  if (!compact) return false;
  const compactLen = Array.from(compact).length;
  const lowLen = Array.from(low).length;
  return compact.includes('纯音乐')
    || compact.includes('純音樂')
    || compact.includes('纯伴奏')
    || compact.includes('纯器乐')
    || compact.includes('没有填词')
    || compact.includes('暂无歌词')
    || compact.includes('没有歌词')
    || compact === '伴奏'
    || compact === '请欣赏'
    || (compact.includes('请欣赏') && compactLen <= 16)
    || compact === 'instrumental'
    || compact === 'musiconly'
    || compact === 'nolyrics'
    || low.includes('[instrumental]')
    || low.includes('(instrumental)')
    || (low.includes('instrumental') && lowLen <= 28);
}

function isCreditOrMetaLine(raw) {
  const t = String(raw ?? '').trim();
  if (!t) return true;
  const low = t.toLowerCase();

  let allSymbol = true;
  for (const ch of low) {
    if (!/\s/.test(ch) && !'♪♫♬.…-~/*—'.includes(ch)) {
      allSymbol = false;
      break;
    }
  }
  if (allSymbol) return true;

  const asciiColon = low.indexOf(':');
  const fullColon = low.indexOf('：');
  let colonPos = -1;
  if (asciiColon >= 0 && fullColon >= 0) colonPos = Math.min(asciiColon, fullColon);
  else colonPos = Math.max(asciiColon, fullColon);

  if (colonPos > 0) {
    const head = toSimpLower(low.slice(0, colonPos));
    if (Array.from(head).length <= 14) {
      const matched = CREDIT_PREFIXES.some((kw) => {
        if (head === kw) return true;
        if (Array.from(kw).length === 1) {
          return head.endsWith(kw);
        }
        return head.endsWith(kw) || head.startsWith(kw);
      });
      if (matched) return true;
    }
  }
  return false;
}

function isEffectivelyInstrumentalOrEmpty(lyrics) {
  const lines = Array.isArray(lyrics) ? lyrics : lyrics?.lines;
  if (!Array.isArray(lines) || lines.length === 0) return true;

  let instMarkers = 0;
  let creditLines = 0;
  let vocalLines = 0;

  for (const line of lines) {
    const s = String(line?.text ?? '').trim();
    if (!s) continue;
    if (isInstrumentalMarkerLine(s)) instMarkers += 1;
    else if (isCreditOrMetaLine(s)) creditLines += 1;
    else vocalLines += 1;

    if (line?.translation && isInstrumentalMarkerLine(line.translation)) {
      instMarkers += 1;
    }
  }

  if (vocalLines === 0) return true;
  if (instMarkers > 0 && vocalLines <= 2) return true;
  if (lines.length <= 3 && creditLines >= 1 && vocalLines <= 1) return true;
  return false;
}

function isTradZhLangTag(lang) {
  const norm = String(lang ?? '').trim().toLowerCase().replace(/_/g, '-');
  return norm === 'zh-hant'
    || norm.startsWith('zh-hant-')
    || norm === 'zh-tw'
    || norm.startsWith('zh-tw-')
    || norm === 'zh-hk'
    || norm.startsWith('zh-hk-')
    || norm === 'zh-mo'
    || norm.startsWith('zh-mo-')
    || norm === 'yue-hant'
    || norm.startsWith('yue-hant-');
}

function isJaOrKoLangTag(lang) {
  const norm = String(lang ?? '').trim().toLowerCase().replace(/_/g, '-');
  return norm === 'ja'
    || norm.startsWith('ja-')
    || norm === 'jp'
    || norm.startsWith('jp-')
    || norm === 'ko'
    || norm.startsWith('ko-')
    || norm === 'kr'
    || norm.startsWith('kr-');
}

function foldFullwidthAlnum(ch) {
  const cp = ch.codePointAt(0);
  if (cp >= 0xff10 && cp <= 0xff19) return String.fromCodePoint(0x30 + (cp - 0xff10));
  if (cp >= 0xff21 && cp <= 0xff3a) return String.fromCodePoint(0x61 + (cp - 0xff21));
  if (cp >= 0xff41 && cp <= 0xff5a) return String.fromCodePoint(0x61 + (cp - 0xff41));
  return ch;
}

function normalizeForTradZhCompare(text) {
  let simp = tradToSimp(text);
  if (simp.includes('甚么')) simp = simp.replaceAll('甚么', '什么');
  if (simp.includes('彷佛')) simp = simp.replaceAll('彷佛', '仿佛');

  const chars = [];
  const hanzi = [];
  let kanaCount = 0;
  let hangulCount = 0;
  let latinCount = 0;

  for (const rawCh of simp) {
    const c = foldFullwidthAlnum(rawCh);
    if (isHanziChar(c)) {
      chars.push(c);
      hanzi.push(c);
    } else if (isKanaChar(c)) {
      chars.push(c);
      kanaCount += 1;
    } else if (isHangulChar(c)) {
      chars.push(c);
      hangulCount += 1;
    } else if (ALPHA_RE.test(c)) {
      for (const lc of c.toLowerCase()) {
        chars.push(lc);
        latinCount += 1;
      }
    } else if (NUMERIC_RE.test(c)) {
      chars.push(c);
    }
  }

  return { chars, hanzi, kanaCount, hangulCount, latinCount };
}

function lcsLen(a, b) {
  if (!a.length || !b.length) return 0;
  if (a.length === b.length) {
    let same = true;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) {
        same = false;
        break;
      }
    }
    if (same) return a.length;
  }

  const [shortArr, longArr] = a.length <= b.length ? [a, b] : [b, a];
  if (shortArr.length * longArr.length > 65536) {
    const counts = new Map();
    for (const ch of shortArr) {
      counts.set(ch, (counts.get(ch) || 0) + 1);
    }
    let overlap = 0;
    for (const ch of longArr) {
      const cnt = counts.get(ch) || 0;
      if (cnt > 0) {
        counts.set(ch, cnt - 1);
        overlap += 1;
      }
    }
    return overlap;
  }

  let prev = new Uint32Array(shortArr.length + 1);
  let curr = new Uint32Array(shortArr.length + 1);
  for (let i = 0; i < longArr.length; i += 1) {
    const lc = longArr[i];
    curr[0] = 0;
    for (let j = 0; j < shortArr.length; j += 1) {
      curr[j + 1] = lc === shortArr[j]
        ? prev[j] + 1
        : Math.max(prev[j + 1], curr[j]);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[shortArr.length];
}

function countTradToSimpDiffs(orig, tr) {
  const origCounts = new Map();
  const trCounts = new Map();
  for (const ch of orig) {
    if (isHanziChar(ch)) origCounts.set(ch, (origCounts.get(ch) || 0) + 1);
  }
  for (const ch of tr) {
    if (isHanziChar(ch)) trCounts.set(ch, (trCounts.get(ch) || 0) + 1);
  }
  const seen = new Set();
  let diffs = 0;
  for (const oCh of orig) {
    if (!isHanziChar(oCh)) continue;
    const sCh = tradToSimpChar(oCh);
    if (oCh !== sCh && !seen.has(oCh)) {
      seen.add(oCh);
      const oCnt = origCounts.get(oCh) || 0;
      const tCnt = trCounts.get(oCh) || 0;
      if (oCnt > tCnt && trCounts.has(sCh)) {
        diffs += oCnt - tCnt;
      }
    }
  }
  return diffs;
}

function isRedundantTradZhLineTranslation(original, translation) {
  const origTrim = String(original ?? '').trim();
  const trTrim = String(translation ?? '').trim();
  if (!origTrim || !trTrim) return false;

  const nOrig = normalizeForTradZhCompare(origTrim);
  const nTr = normalizeForTradZhCompare(trTrim);

  if (nOrig.hanzi.length === 0 || nTr.hanzi.length === 0) return false;
  if (nOrig.kanaCount > 0 || nOrig.hangulCount > 0 || nTr.kanaCount > 0 || nTr.hangulCount > 0) {
    return false;
  }

  if (nOrig.chars.length === nTr.chars.length
    && nOrig.chars.every((ch, idx) => ch === nTr.chars[idx])) {
    return true;
  }

  const maxAll = Math.max(nOrig.chars.length, nTr.chars.length);
  const lcsAll = lcsLen(nOrig.chars, nTr.chars);
  const maxHanzi = Math.max(nOrig.hanzi.length, nTr.hanzi.length);
  const lcsHanzi = lcsLen(nOrig.hanzi, nTr.hanzi);
  const trNewHanzi = Math.max(0, nTr.hanzi.length - lcsHanzi);

  if (nOrig.latinCount >= 2 && nTr.latinCount + 2 <= nOrig.latinCount && trNewHanzi >= 1) {
    return false;
  }

  if (maxAll > 0 && lcsAll * 100 >= maxAll * 85 && lcsHanzi * 100 >= maxHanzi * 85) {
    return true;
  }

  if (nTr.latinCount === 0 && trNewHanzi === 0 && nTr.hanzi.length >= 2) {
    if (lcsHanzi * 100 >= nOrig.hanzi.length * 85) return true;
    if (nTr.hanzi.length >= 4
      && lcsHanzi * 100 >= nOrig.hanzi.length * 55
      && (origTrim.includes('(') || origTrim.includes('（'))) {
      return true;
    }
  }

  return false;
}

function analyzeTradZhTranslationFilter(lyrics) {
  const lines = Array.isArray(lyrics?.lines) ? lyrics.lines : [];
  const sourceLang = lyrics?.sourceLang || '';

  let songOrigHanzi = 0;
  let songOrigKana = 0;
  let songOrigHangul = 0;
  let songTradOnlyChars = 0;
  let songTradToSimpDiffs = 0;

  let redundantZhLines = 0;
  let strongTradZhRedundantLines = 0;
  let genuineForeignToZhLines = 0;
  let otherNonRedundantLines = 0;

  for (const line of lines) {
    const orig = String(line?.text ?? '').trim();
    if (!orig || isCreditOrMetaLine(orig)) continue;

    let lineHasTradOnly = false;
    let lineOrigHanzi = 0;
    for (const ch of orig) {
      if (isHanziChar(ch)) {
        songOrigHanzi += 1;
        lineOrigHanzi += 1;
        if (TRAD_ONLY_SET.has(ch)) {
          songTradOnlyChars += 1;
          lineHasTradOnly = true;
        }
      } else if (isKanaChar(ch)) {
        songOrigKana += 1;
      } else if (isHangulChar(ch)) {
        songOrigHangul += 1;
      }
    }

    const tr = String(line?.translation ?? '').trim();
    if (!tr || isCreditOrMetaLine(tr)) continue;

    if (isRedundantTradZhLineTranslation(orig, tr)) {
      redundantZhLines += 1;
      const diffs = countTradToSimpDiffs(orig, tr);
      songTradToSimpDiffs += diffs;
      if ((lineHasTradOnly || diffs > 0) && lineOrigHanzi >= 6) {
        strongTradZhRedundantLines += 1;
      }
      continue;
    }

    const nOrig = normalizeForTradZhCompare(orig);
    const nTr = normalizeForTradZhCompare(tr);
    if (!nOrig.chars.length || !nTr.chars.length) continue;

    if (nOrig.hanzi.length === 0
      && nTr.hanzi.length === 0
      && nOrig.kanaCount === 0
      && nOrig.hangulCount === 0
      && nTr.kanaCount === 0
      && nTr.hangulCount === 0) {
      const maxLen = Math.max(nOrig.chars.length, nTr.chars.length);
      if (maxLen > 0 && lcsLen(nOrig.chars, nTr.chars) * 100 >= maxLen * 75) {
        continue;
      }
    }

    const foreignOrigLetters = nOrig.latinCount + nOrig.kanaCount + nOrig.hangulCount;
    const isGenuineForeignToZh = nTr.hanzi.length > 0
      && nTr.kanaCount === 0
      && nTr.hangulCount === 0
      && ((nOrig.hanzi.length === 0 && foreignOrigLetters >= 2)
        || nOrig.kanaCount > 0
        || nOrig.hangulCount > 0
        || (nOrig.latinCount >= 2 && nTr.latinCount + 2 <= nOrig.latinCount));

    if (isGenuineForeignToZh) genuineForeignToZhLines += 1;
    else otherNonRedundantLines += 1;
  }

  const makeFilter = (hideAll, hideRedundantLines, songIsJaOrKo) => ({
    hideAll,
    hideRedundantLines,
    songIsJaOrKo,
    shouldHideLine(line) {
      const tr = String(line?.translation ?? '').trim();
      if (!tr) return false;
      if (hideAll) return true;
      if (!hideRedundantLines) return false;
      const orig = String(line?.text ?? '').trim();
      if (!orig || !isRedundantTradZhLineTranslation(orig, tr)) return false;
      if (songIsJaOrKo) {
        let hasTrad = false;
        let hanziCnt = 0;
        for (const ch of orig) {
          if (isHanziChar(ch)) {
            hanziCnt += 1;
            if (TRAD_ONLY_SET.has(ch)) hasTrad = true;
          }
        }
        if (!hasTrad) hasTrad = countTradToSimpDiffs(orig, tr) > 0;
        return hasTrad && hanziCnt >= 6;
      }
      return true;
    }
  });

  if (songOrigHanzi === 0 || redundantZhLines === 0) {
    return makeFilter(false, false, false);
  }

  const langIsTrad = Boolean(sourceLang && isTradZhLangTag(sourceLang));
  const langIsJaOrKo = Boolean(sourceLang && isJaOrKoLangTag(sourceLang));
  const songIsJaOrKo = langIsJaOrKo
    || songOrigKana * 10 >= Math.max(1, songOrigHanzi)
    || songOrigHangul * 10 >= Math.max(1, songOrigHanzi);
  const hasTradSignal = langIsTrad || songTradOnlyChars > 0 || songTradToSimpDiffs > 0;

  if (!hasTradSignal) {
    return makeFilter(false, false, songIsJaOrKo);
  }

  if (songIsJaOrKo) {
    return makeFilter(false, strongTradZhRedundantLines > 0, true);
  }

  const substantiveLines = redundantZhLines + otherNonRedundantLines;
  const hideAll = genuineForeignToZhLines === 0
    && substantiveLines > 0
    && redundantZhLines * 100 >= substantiveLines * 75;

  return makeFilter(hideAll, true, false);
}

function hasRedundantTradZhTranslation(lyrics) {
  return analyzeTradZhTranslationFilter(lyrics).hideAll;
}

function applyTranslationFilter(lyrics) {
  if (!lyrics || !Array.isArray(lyrics.lines) || lyrics.lines.length === 0) {
    return lyrics;
  }
  const filter = analyzeTradZhTranslationFilter(lyrics);
  if (!filter.hideAll && !filter.hideRedundantLines) {
    return lyrics;
  }
  let changed = false;
  const nextLines = lyrics.lines.map((line) => {
    if (!line?.translation || !filter.shouldHideLine(line)) return line;
    changed = true;
    const copy = { ...line };
    delete copy.translation;
    return copy;
  });
  if (!changed) return lyrics;
  return { ...lyrics, lines: nextLines };
}

module.exports = {
  TRAD_TO_SIMP_PAIRS_STR,
  TRAD_TO_SIMP_MAP,
  TRAD_ONLY_SET,
  BRACKET_EDITION_KEYWORDS,
  TIMING_SHIFT_EDITION_TAGS,
  isHanziChar,
  isKanaChar,
  isHangulChar,
  isCjkChar,
  isAlphanumericChar,
  tradToSimpChar,
  tradToSimp,
  isUnknownArtistName,
  sanitizeUnknownArtist,
  isGenericAlbumName,
  sanitizeGenericAlbum,
  cleanQueryText,
  splitArtistTitleFromStem,
  containsEditionKeyword,
  hasMismatchedEditionTag,
  stripNonEditionBrackets,
  compactTitleKey,
  splitArtistTokens,
  strictCatalogMatchScoreWithTol,
  strictCatalogMatchScore,
  rankCatalogCandidatesTwoPass,
  isInstrumentalMarkerLine,
  isCreditOrMetaLine,
  isEffectivelyInstrumentalOrEmpty,
  isRedundantTradZhLineTranslation,
  analyzeTradZhTranslationFilter,
  hasRedundantTradZhTranslation,
  applyTranslationFilter
};
