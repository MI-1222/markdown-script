import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import MarkdownIt from 'markdown-it';
import markdownItInclude from 'markdown-it-include';
import markdownItNamedHeaders from 'markdown-it-named-headers';
import markdownItGithubAlerts from 'markdown-it-github-alerts';
import * as cheerio from 'cheerio';
import { adapter as htmlparser2Adapter } from 'parse5-htmlparser2-tree-adapter';
import puppeteer from 'puppeteer';

/**
 * Markdown の台本を、スライド、話し手、進行、ト書きの 4 列のテーブルに振り分け、PDF に書き出す。
 *
 * `export` した関数は、ファイルの読み書きと Puppeteer の起動を伴わず、
 * Markdown から変換した HTML 文字列だけで呼び出せる。
 * 実行の入口は、このファイルを直接実行したときだけ動く。
 */

/** プロジェクトルート。`dist/` の一つ上を指す。 */
const ROOT_PATH = path.join(__dirname, '..');
const SRC_BASE_PATH = path.join(ROOT_PATH, 'src');
const CSS_PATH = path.join(ROOT_PATH, 'styles.css');
const FONTS_DIR = path.join(ROOT_PATH, 'fonts');
const TARGET_FILE = process.argv[2] || 'docs/index.md';
const OUTPUT_DIR = path.join(SRC_BASE_PATH, 'output');

/**
 * `MarkdownIt` インスタンスを生成して返す。
 * `srcBasePath` は、`!!!include(path)!!!` のパスを解決する基準のディレクトリである。
 */
export function createMarkdownRenderer(srcBasePath: string): MarkdownIt {
  const md = new MarkdownIt({ breaks: true, html: true })
    .use(markdownItInclude, { root: srcBasePath })
    .use(markdownItNamedHeaders)
    .use(markdownItGithubAlerts);

  // 下線で見出しを作る記法を無効にし、本文の直後の `---` を水平線として読む。
  // 有効なままだと本文が `h2` になり、PDF に出力されない。
  md.disable('lheading');

  // include の展開後のソースから BOM (U+FEFF) を除去する。
  md.core.ruler.after('include', 'strip_bom', (state) => {
    state.src = state.src.replace(/\uFEFF/g, '');
  });
  return md;
}

/**
 * Markdown ファイルを読み込み、HTML 文字列として返す。
 * ファイルが存在しない場合は、例外を投げる。
 */
function renderMarkdown(mdPath: string, srcBasePath: string): string {
  if (!fs.existsSync(mdPath)) {
    throw new Error(`起点のファイル ${mdPath} が見つかりません。`);
  }
  const md = createMarkdownRenderer(srcBasePath);
  return md.render(fs.readFileSync(mdPath, 'utf8'));
}

/** テーブル行の構築中に保持する状態。 */
export interface RowState {
  /** スライド列の `td`。`rowspan` を延ばすために保持する。 */
  currentSlideTd: cheerio.Cheerio<any> | null;
  currentSlideRowspan: number;
  /** 話し手列のテキスト。 */
  currentSpeaker: string;
  /** 進行列に積まれた要素。 */
  currentProgressEls: cheerio.Cheerio<any>[];
  /** ト書き列に積まれた要素。 */
  currentNotesEls: cheerio.Cheerio<any>[];
  /** 次の行に割り当てるスライド画像。 */
  pendingSlideImg: cheerio.Cheerio<any> | null;
  /** `pendingSlideImg` が、現在の話し手より前に書かれた画像かどうか。 */
  isPendingImgBeforeSpeaker: boolean;
  /** 次に生成する行に改ページのクラスを付与するかどうか。 */
  isNextPageBreak: boolean;
}

/** 空の `RowState` を生成して返す。 */
export function createRowState(): RowState {
  return {
    currentSlideTd: null,
    currentSlideRowspan: 0,
    currentSpeaker: '',
    currentProgressEls: [],
    currentNotesEls: [],
    pendingSlideImg: null,
    isPendingImgBeforeSpeaker: false,
    isNextPageBreak: false,
  };
}

/**
 * 蓄積した状態から `<tr>` を生成して `<tbody>` に追加し、行の状態をリセットする。
 * 話し手、進行、ト書きがいずれも空の場合はスキップする。
 * `keepImageOnlyRow` を指定すると、未配置のスライド画像があれば、画像だけの行を生成する。
 * 指定しない場合、その画像は次の行に持ち越される。
 */
export function flushRow(
  $: cheerio.CheerioAPI,
  $tbody: cheerio.Cheerio<any>,
  state: RowState,
  { keepImageOnlyRow = false }: { keepImageOnlyRow?: boolean } = {},
): void {
  const {
    currentSpeaker,
    currentProgressEls,
    currentNotesEls,
    pendingSlideImg,
  } = state;
  if (
    !currentSpeaker &&
    currentProgressEls.length === 0 &&
    currentNotesEls.length === 0 &&
    !(keepImageOnlyRow && pendingSlideImg)
  )
    return;

  const $tr = $('<tr>');
  if (state.isNextPageBreak) {
    $tr.addClass('page-break');
    state.isNextPageBreak = false;
  }

  if (pendingSlideImg) {
    state.currentSlideTd = $('<td rowspan="1"></td>').append(pendingSlideImg);
    $tr.append(state.currentSlideTd);
    state.currentSlideRowspan = 1;
    state.pendingSlideImg = null;
  } else if (state.currentSlideTd) {
    state.currentSlideRowspan++;
    state.currentSlideTd.attr('rowspan', state.currentSlideRowspan.toString());
  } else {
    state.currentSlideTd = $('<td rowspan="1"></td>');
    $tr.append(state.currentSlideTd);
    state.currentSlideRowspan = 1;
  }

  $tr.append(
    $('<td class="col-speaker"></td>').append($('<div/>').html(currentSpeaker)),
  );

  const $progressWrapper = $('<div></div>');
  currentProgressEls.forEach(($el) => $progressWrapper.append($el));
  $tr.append($('<td></td>').append($progressWrapper));

  const $notesTd = $('<td class="col-notes"></td>');
  currentNotesEls.forEach(($el) => $notesTd.append($el));
  $tr.append($notesTd);

  $tbody.append($tr);

  state.currentProgressEls = [];
  state.currentNotesEls = [];
}

/** 改行 (`br`)、空白だけの文字列、コメントのいずれかであれば `true` を返す。 */
function isBlankNode(node: any): boolean {
  return (
    node.type === 'comment' ||
    (node.type === 'text' && node.data.trim() === '') ||
    (node.type === 'tag' && node.name === 'br')
  );
}

/**
 * 要素を、スライド列へ移す 1 枚の画像として扱う場合は `true` を返す。
 *
 * 対象は `img` と、中身が `source` と 1 枚の `img` だけの `picture` である。
 * 本文などを含む `picture` (閉じ忘れを含む) は、本文がスライド列へ移らないように除く。
 * 除いた `picture` が段落の中にある場合は、中の `img` だけがスライド列へ移る。
 */
function isSlideImage(
  $: cheerio.CheerioAPI,
  $el: cheerio.Cheerio<any>,
): boolean {
  if ($el.is('img')) return true;
  return (
    $el.is('picture') &&
    $el.children('img').length === 1 &&
    $el
      .contents()
      .toArray()
      .every((node) => isBlankNode(node) || $(node).is('source, img'))
  );
}

/**
 * 要素の端にある、改行 (`br`)、空白だけの文字列、コメントを取り除く。
 * 対象の端は、`leading` (先頭) と `trailing` (末尾) で指定する。
 */
function trimBlankEdges(
  $: cheerio.CheerioAPI,
  $el: cheerio.Cheerio<any>,
  { leading, trailing }: { leading: boolean; trailing: boolean },
): void {
  const nodes = $el.contents().toArray();
  const start = nodes.findIndex((node) => !isBlankNode(node));
  const end = nodes.findLastIndex((node) => !isBlankNode(node));
  if (start === -1) {
    if (leading || trailing) $(nodes).remove();
    return;
  }
  if (leading) $(nodes.slice(0, start)).remove();
  if (trailing) $(nodes.slice(end + 1)).remove();
}

/**
 * 要素の内容を、画像の位置で分割する。画像の範囲は `isSlideImage` で決める。
 *
 * `fragments` は画像の前後の内容で、要素数は `images` より 1 つ多い。
 * 各断片は元の要素と同じタグと属性を持ち、内容が無い断片は子ノードを持たない。
 * 装飾などの内側に画像がある場合は、その装飾を画像の前後に分ける。
 * 画像と接する側の端にある改行と空白は、取り除く。
 */
function splitAtImages(
  $: cheerio.CheerioAPI,
  $el: cheerio.Cheerio<any>,
): { fragments: cheerio.Cheerio<any>[]; images: cheerio.Cheerio<any>[] } {
  const fragments: cheerio.Cheerio<any>[] = [];
  const images: cheerio.Cheerio<any>[] = [];
  let $current = $el.clone().empty();

  const cutAt = ($img: cheerio.Cheerio<any>): void => {
    fragments.push($current);
    images.push($img);
    $current = $el.clone().empty();
  };

  $el.contents().each((_, node) => {
    const $node = $(node);
    if (isSlideImage($, $node)) {
      cutAt($node.clone());
    } else if ($node.find('img').length === 0) {
      $current.append($node.clone());
    } else {
      const inner = splitAtImages($, $node);
      inner.fragments.forEach(($fragment, index) => {
        const $img = inner.images[index - 1];
        if ($img) cutAt($img);
        if ($fragment.contents().length > 0) $current.append($fragment);
      });
    }
  });

  fragments.push($current);
  fragments.forEach(($fragment, index) => {
    trimBlankEdges($, $fragment, {
      leading: index > 0,
      trailing: index < images.length,
    });
  });
  return { fragments, images };
}

/**
 * 画像を、次の行のスライドとして保持する。
 *
 * 話し手だけの行は画像と同じ行にし、それ以外は直前の行を確定する。
 * 行は画像を 1 枚だけ持つ。話し手より前に書かれた未配置の画像がある場合は、
 * その画像を話し手の無い行にして、後の画像を話し手の行に入れる。
 * `picture` の中の改行 (`br`) は、スライド列の余白になるため取り除く。
 */
function placeSlideImage(
  $: cheerio.CheerioAPI,
  $img: cheerio.Cheerio<any>,
  $tbody: cheerio.Cheerio<any>,
  state: RowState,
): void {
  $img.children('br').remove();
  const speaker = state.currentSpeaker;
  const isSpeakerOnly =
    !!speaker &&
    state.currentProgressEls.length === 0 &&
    state.currentNotesEls.length === 0 &&
    (!state.pendingSlideImg || state.isPendingImgBeforeSpeaker);

  // 画像と同じ行にする話し手は、直前の行の確定に含めない。
  if (isSpeakerOnly) state.currentSpeaker = '';
  flushRow($, $tbody, state, { keepImageOnlyRow: true });
  state.currentSpeaker = isSpeakerOnly ? speaker : '';
  state.currentSlideTd = null;
  state.pendingSlideImg = $img;
  state.isPendingImgBeforeSpeaker = false;
}

/**
 * `md-content` 直下のノードをスライド、話し手、進行、ト書きに振り分けて状態に蓄積する。
 *
 * - コメント: 出力しない。
 * - 裸のテキスト: 空白だけのものを除き、進行列。生の HTML のブロックの直後に、空行なしで書いた本文が当たる。
 * - `page-break-marker`: 改ページ。行を確定し、次の行に `page-break` のクラスを付与する。
 * - `img` と `picture`: スライド列。行の区切りを兼ねる。対象の `picture` は `isSlideImage` を参照。
 * - `img` を含む `p`: 画像はスライド列。画像の前の内容は直前の行、後の内容は画像の行の進行列。
 * - `h4`: 話し手列。行の区切りを兼ねる。
 * - `h4` 以外の見出し: ト書き列。`div` に変換して追加する。
 * - その他: 進行列。
 */
export function classifyElement(
  $: cheerio.CheerioAPI,
  el: any,
  $tbody: cheerio.Cheerio<any>,
  state: RowState,
): void {
  const $el = $(el);
  if (el.type === 'comment') return;
  if (el.type === 'text') {
    if (el.data.trim() !== '') state.currentProgressEls.push($el.clone());
    return;
  }

  const tagName = el.tagName.toLowerCase();

  if (tagName === 'div' && $el.hasClass('page-break-marker')) {
    flushRow($, $tbody, state);
    state.currentSpeaker = '';
    state.isNextPageBreak = true;
    state.currentSlideTd = null;
    return;
  }

  if (isSlideImage($, $el)) {
    placeSlideImage($, $el.clone(), $tbody, state);
    return;
  }

  if (tagName === 'p' && $el.find('img').length > 0) {
    const { fragments, images } = splitAtImages($, $el);
    fragments.forEach(($fragment, index) => {
      const $img = images[index - 1];
      if ($img) placeSlideImage($, $img, $tbody, state);
      if ($fragment.contents().length > 0) {
        state.currentProgressEls.push($fragment);
      }
    });
    return;
  }

  if (tagName === 'h4') {
    flushRow($, $tbody, state);
    state.currentSpeaker = $el.html() || '';
    state.isPendingImgBeforeSpeaker = state.pendingSlideImg !== null;
    return;
  }

  if (/^h[1-6]$/.test(tagName)) {
    const $div = $el.clone();
    if ($div[0]) $div[0].tagName = 'div';
    $div.removeAttr('id');

    if (tagName === 'h2' || tagName === 'h3') {
      flushRow($, $tbody, state);
      state.currentSpeaker = '';
    }

    if (tagName === 'h2') return;

    state.currentNotesEls.push($div);
    return;
  }

  state.currentProgressEls.push($el.clone());
}

/** プロジェクト同梱の Noto Sans JP フォント用の `@font-face` CSS を生成する。 */
function buildFontFaceCss(fontsDir: string): string {
  /** Regular のフォントファイルのパス。 */
  const regularPath = path.join(fontsDir, 'NotoSansJP-Regular.ttf');
  /** Medium のフォントファイルのパス。 */
  const mediumPath = path.join(fontsDir, 'NotoSansJP-Medium.ttf');
  /** Bold のフォントファイルのパス。 */
  const boldPath = path.join(fontsDir, 'NotoSansJP-Bold.ttf');

  /** 組み立てた `@font-face` の CSS。 */
  let css = '';
  if (fs.existsSync(regularPath)) {
    css += `
      @font-face {
        font-family: 'Noto Sans JP';
        src: url("${pathToFileURL(regularPath).href}") format('truetype');
        font-weight: 400;
        font-style: normal;
      }
    `;
  }
  if (fs.existsSync(mediumPath)) {
    css += `
      @font-face {
        font-family: 'Noto Sans JP';
        src: url("${pathToFileURL(mediumPath).href}") format('truetype');
        font-weight: 500;
        font-style: normal;
      }
    `;
  }
  if (fs.existsSync(boldPath)) {
    css += `
      @font-face {
        font-family: 'Noto Sans JP';
        src: url("${pathToFileURL(boldPath).href}") format('truetype');
        font-weight: 700;
        font-style: normal;
      }
    `;
  }
  return css;
}

/** `styles.css` とフォントの設定を読み込んで `<head>` に埋め込む。 */
function injectStyles(
  $: cheerio.CheerioAPI,
  cssPath: string,
  fontsDir: string,
): void {
  const fontFaceCss = buildFontFaceCss(fontsDir);
  if (fontFaceCss) {
    $('head').append(`<style>${fontFaceCss}</style>`);
  }
  if (fs.existsSync(cssPath)) {
    const css = fs.readFileSync(cssPath, 'utf8');
    $('head').append(`<style>${css}</style>`);
  }
}

/**
 * 手元の画像を指す URL の `#` と `?` を、ファイル名の一部として読まれるようにエンコードする。
 * スキームを持つ URL と `//` で始まる URL は、そのまま返す。
 * `%XX` は、エンコード済みの表記として残す。
 */
function encodeLocalImagePath(src: string): string {
  if (/^\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) return src;
  return src.replace(/#/g, '%23').replace(/\?/g, '%3F');
}

/**
 * 文書内の要素も指せる URL に、`encodeLocalImagePath` を適用する。
 * `#` で始まる URL は、SVG のグラデーションなど文書内の要素を指すため、変えない。
 */
function encodeLocalImageReference(url: string): string {
  return /^[\t\n\f\r ]*#/.test(url) ? url : encodeLocalImagePath(url);
}

/**
 * `srcset` の各候補の URL に、`encodeLocalImagePath` を適用する。
 * 区切りと記述子 (`2x`、`100w` など) は、そのまま残す。
 *
 * URL の範囲は HTML の仕様に合わせる。URL は ASCII の空白まで続き、
 * URL の途中の `,` は区切りではない (`data:` URL など)。
 */
function encodeLocalImageSrcset(srcset: string): string {
  return srcset.replace(
    /([^\t\n\f\r ,](?:[^\t\n\f\r ]*[^\t\n\f\r ,])?)([^,]*)/g,
    (_, url: string, descriptor: string) =>
      `${encodeLocalImagePath(url)}${descriptor}`,
  );
}

/**
 * CSS の `url()` の URL に、`encodeLocalImageReference` を適用する。
 * 文字列とコメントの中に書かれた `url()` は、そのまま残す。
 * 空白は CSS の定義に合わせ、全角空白などは URL の一部とする。
 */
function encodeLocalCssUrls(css: string): string {
  // コメント、文字列 (直前の `url(` を含む)、引用符の無い `url()`、エスケープの順の選択肢。
  // 文字列の外のエスケープは、`\'` を文字列の開始と読まないように読み飛ばす。
  // 閉じ忘れた文字列も読み切り、同じ範囲を繰り返し走査しないようにする。
  return css.replace(
    /\/\*[\s\S]*?(?:\*\/|$)|((?<![\w-])url\([\t\n\f\r ]*)?("(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?)|((?<![\w-])url\([\t\n\f\r ]*)((?:\\[\s\S]|[^\t\n\f\r "'()\\])+)|\\[\s\S]/gi,
    (
      match: string,
      quotedPrefix: string | undefined,
      quoted: string | undefined,
      barePrefix: string | undefined,
      bare: string | undefined,
    ) => {
      if (quotedPrefix && quoted) {
        return `${quotedPrefix}${quoted.charAt(0)}${encodeLocalImageReference(quoted.slice(1))}`;
      }
      if (barePrefix && bare) {
        return `${barePrefix}${encodeLocalImageReference(bare)}`;
      }
      return match;
    },
  );
}

/**
 * cheerio の読み込みで使う木構造のアダプタ。
 *
 * 標準のアダプタは、属性を接頭辞の無い名前で保持する。
 * そのため、SVG の `href` と `xlink:href` を両方書くと、後に書いた値だけが残る。
 * 重なる場合に限り、接頭辞を持つ側を `xlink:href` の形の別の名前で保持する。
 */
const treeAdapter: typeof htmlparser2Adapter = {
  ...htmlparser2Adapter,
  createElement(tagName, namespaceURI, attrs) {
    return htmlparser2Adapter.createElement(
      tagName,
      namespaceURI,
      attrs.map((attr) =>
        attr.prefix &&
        attrs.some((other) => other !== attr && other.name === attr.name)
          ? { name: `${attr.prefix}:${attr.name}`, value: attr.value }
          : attr,
      ),
    );
  },
};

/**
 * Markdown から変換した `rawHtml` を 4 列のテーブルに振り分け、cheerio のドキュメントとして返す。
 * スタイルとフォントは埋め込まない。ファイルは読み込まない。
 */
export function buildScriptDocument(
  rawHtml: string,
  srcBasePath: string,
): cheerio.CheerioAPI {
  const $ = cheerio.load(
    `
<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <title>Script</title>
  <base>
</head>
<body>
  <table>
    <thead>
      <tr>
        <th>スライド</th>
        <th>話し手</th>
        <th class="col-progress">進行</th>
        <th>ト書き</th>
      </tr>
    </thead>
    <tbody></tbody>
  </table>
  <div id="md-content" style="display:none;">${rawHtml}</div>
</body>
</html>
`,
    { treeAdapter },
  );
  // 画像の相対パスの基準。末尾の `/` が無いと、1 つ上のディレクトリが基準になる。
  $('head > base').attr('href', pathToFileURL(`${srcBasePath}/`).href);

  // 手元の画像を指す属性。SVG の `image` の `xlink:href` は、単独なら `href` の名前で読み書きし、
  // `href` と併記した場合だけ `xlink:href` の名前になる。
  for (const [selector, name] of [
    ['img', 'src'],
    ['video', 'poster'],
    ['image', 'href'],
    ['image', 'xlink:href'],
  ] as const) {
    $(`#md-content ${selector}`).each((_, el) => {
      const $el = $(el);
      const url = $el.attr(name);
      if (url !== undefined) $el.attr(name, encodeLocalImagePath(url));
    });
  }
  // `feImage` は大文字を含むタグ名で、タグ名のセレクタに一致しないため、`tagName` で絞り込む。
  $('#md-content *')
    .filter((_, el) => el.tagName === 'feImage')
    .each((_, el) => {
      const $el = $(el);
      for (const name of ['href', 'xlink:href']) {
        const url = $el.attr(name);
        if (url !== undefined) $el.attr(name, encodeLocalImageReference(url));
      }
    });
  $('#md-content [style]').each((_, el) => {
    const $el = $(el);
    $el.attr('style', encodeLocalCssUrls($el.attr('style') ?? ''));
  });
  $('#md-content style').each((_, el) => {
    const $el = $(el);
    $el.text(encodeLocalCssUrls($el.text()));
  });
  $('#md-content img[srcset], #md-content source[srcset]').each((_, el) => {
    const $el = $(el);
    $el.attr('srcset', encodeLocalImageSrcset($el.attr('srcset') ?? ''));
  });

  $('#md-content blockquote, #md-content .markdown-alert').addClass(
    'center-text',
  );

  // 2 回以上連続する `hr` を検知し、改ページのマーカーに変換する。
  // 改ページを扱うのは直下の要素だけのため、引用や箇条書きの中の `hr` は水平線のまま残す。
  $('#md-content > hr').each((_, hrEl) => {
    const $hr = $(hrEl);
    if (!$hr.parent().length) return;

    let next = $hr.next();
    let count = 1;
    while (next.length && next[0]?.tagName?.toLowerCase() === 'hr') {
      const toRemove = next;
      next = next.next();
      toRemove.remove();
      count++;
    }
    if (count >= 2) {
      $hr.replaceWith('<div class="page-break-marker"></div>');
    }
  });

  const $tbody = $('tbody');
  const state = createRowState();
  // `children()` は要素だけを返し、裸のテキストが欠けるため、`contents()` で走査する。
  $('#md-content')
    .contents()
    .each((_, el) => classifyElement($, el, $tbody, state));
  flushRow($, $tbody, state, { keepImageOnlyRow: true });

  $('#md-content').remove();
  return $;
}

/** `rawHtml` から、スタイルとフォントを埋め込んだ台本形式の HTML 文字列を返す。 */
function buildScriptHtml(rawHtml: string, srcBasePath: string): string {
  const $ = buildScriptDocument(rawHtml, srcBasePath);
  injectStyles($, CSS_PATH, FONTS_DIR);
  return $.html();
}

/** 出力ディレクトリを作成し、HTML ファイルを書き出す。 */
function writeHtmlOutput(html: string, outputDir: string): void {
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }
  fs.writeFileSync(path.join(outputDir, 'output.html'), html);
}

/**
 * Puppeteer で HTML を A4 の PDF として書き出す。
 * 失敗した場合も、ブラウザは閉じる。
 */
async function generatePDF(outputDir: string): Promise<void> {
  const outputHtmlPath = path.join(outputDir, 'output.html');
  const outputPdfPath = path.join(outputDir, 'output.pdf');
  console.log('Puppeteer を起動。');
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(outputHtmlPath).href, {
      waitUntil: 'networkidle0',
    });
    await page.evaluateHandle('document.fonts.ready');
    await page.emulateMediaType('print');

    console.log('PDF を書き出し中。');
    await page.pdf({
      path: outputPdfPath,
      format: 'A4',
      margin: { top: '20px', bottom: '35px', left: '20px', right: '20px' },
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `
        <div style="width:100%;text-align:center;font-size:10px;color:#555;font-family:sans-serif;">
          <span class="pageNumber"></span> / <span class="totalPages"></span>
        </div>`,
    });
  } finally {
    await browser.close();
  }
  console.log(`PDF の生成に成功: ${outputPdfPath}`);
}

/** 起点の Markdown から HTML と PDF を生成する。 */
async function main(): Promise<void> {
  const mdPath = path.join(SRC_BASE_PATH, TARGET_FILE);
  const rawHtml = renderMarkdown(mdPath, SRC_BASE_PATH);
  const finalHtml = buildScriptHtml(rawHtml, SRC_BASE_PATH);
  writeHtmlOutput(finalHtml, OUTPUT_DIR);
  await generatePDF(OUTPUT_DIR);
}

/** 失敗の原因を標準エラー出力へ書き、終了コードを 1 にする。 */
function reportFailure(error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`PDF の生成に失敗しました。${reason}`);
  process.exitCode = 1;
}

if (require.main === module) {
  main().catch(reportFailure);
}
