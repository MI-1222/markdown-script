import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildScriptDocument, createMarkdownRenderer } from '../ts/index';

/** テストが読み込む `!!!include(...)!!!` の基準ディレクトリ。テスト全体で 1 つ作る。 */
let srcBasePath = '';

beforeAll(() => {
  srcBasePath = fs.mkdtempSync(path.join(os.tmpdir(), 'markdown-script-'));
});

afterAll(() => {
  fs.rmSync(srcBasePath, { recursive: true, force: true });
});

/** Markdown を変換し、4 列のテーブルに振り分けた結果を返す。 */
function renderScript(markdown: string) {
  const rawHtml = createMarkdownRenderer(srcBasePath).render(markdown);
  return buildScriptDocument(rawHtml, srcBasePath);
}

/** 行 (`tbody` の `tr`) ごとの、話し手列と進行列とト書き列のテキストを返す。 */
function readRows(markdown: string) {
  const $ = renderScript(markdown);
  return $('tbody tr')
    .toArray()
    .map((tr) => {
      const $tr = $(tr);
      return {
        speaker: $tr.find('td.col-speaker').text().trim(),
        progress: $tr.find('td.col-speaker + td').text().trim(),
        notes: $tr.find('td.col-notes').text().trim(),
      };
    });
}

describe('見出しによる行の振り分け', () => {
  it('`####` ごとに新しい行が始まることの確認に成功。', () => {
    const rows = readRows(
      ['#### 話し手A', 'こんにちは。', '', '#### 話し手B', 'どうも。'].join(
        '\n',
      ),
    );

    expect(rows).toEqual([
      { speaker: '話し手A', progress: 'こんにちは。', notes: '' },
      { speaker: '話し手B', progress: 'どうも。', notes: '' },
    ]);
  });

  it('`###` の行がト書き列に入り、話し手が引き継がれないことの確認に成功。', () => {
    const rows = readRows(
      ['#### 話し手A', '台詞。', '', '### 照明を落とす'].join('\n'),
    );

    expect(rows).toEqual([
      { speaker: '話し手A', progress: '台詞。', notes: '' },
      { speaker: '', progress: '', notes: '照明を落とす' },
    ]);
  });

  it('ト書き列に入れた見出しが `div` になり、`id` が除かれることの確認に成功。', () => {
    const rawHtml =
      createMarkdownRenderer(srcBasePath).render('### 照明を落とす');
    // 変換直後の見出しには `id` 属性が付いている。これを除くことが検査の対象である。
    expect(rawHtml).toContain('<h3 id=');

    const $ = renderScript('### 照明を落とす');

    const $notes = $('td.col-notes').children().first();
    expect($notes.prop('tagName')).toBe('DIV');
    expect($notes.attr('id')).toBeUndefined();
    expect($('td.col-notes h3')).toHaveLength(0);
  });

  it('`##` が行を区切り、PDF には出ないことの確認に成功。', () => {
    const rows = readRows(
      ['#### 話し手A', '台詞。', '', '## 第二幕', '', '#### 話し手B'].join(
        '\n',
      ),
    );

    expect(rows).toEqual([
      { speaker: '話し手A', progress: '台詞。', notes: '' },
      { speaker: '話し手B', progress: '', notes: '' },
    ]);
    expect(JSON.stringify(rows)).not.toContain('第二幕');
  });

  it('空の Markdown から行が生成されないことの確認に成功。', () => {
    expect(readRows('')).toEqual([]);
  });
});

describe('スライド画像と rowspan', () => {
  /** 画像 a が 2 行にまたがり、画像 b が次の行から始まる台本。 */
  const slideScript = [
    '![](assets/a.png)',
    '',
    '#### 話し手A',
    '一行目。',
    '',
    '#### 話し手B',
    '二行目。',
    '',
    '![](assets/b.png)',
    '',
    '#### 話し手C',
    '三行目。',
  ].join('\n');

  it('画像が新しい行を始めることの確認に成功。', () => {
    const rows = readRows(slideScript);

    expect(rows.map((row) => row.speaker)).toEqual([
      '話し手A',
      '話し手B',
      '話し手C',
    ]);
  });

  it('同じ画像が続く行が `rowspan` で結合されることの確認に成功。', () => {
    const $ = renderScript(slideScript);

    const $rows = $('tbody tr');
    const $firstSlide = $rows.eq(0).children('td').first();
    expect($firstSlide.attr('rowspan')).toBe('2');
    expect($firstSlide.find('img').attr('src')).toBe('assets/a.png');
    // 結合された 2 行目には、スライド列の `td` が無い。
    expect($rows.eq(1).children('td')).toHaveLength(3);
    expect($rows.eq(1).children('td').first().hasClass('col-speaker')).toBe(
      true,
    );
  });

  it('次の画像から新しいスライドの `td` が始まることの確認に成功。', () => {
    const $ = renderScript(slideScript);

    const $thirdSlide = $('tbody tr').eq(2).children('td').first();
    expect($thirdSlide.attr('rowspan')).toBe('1');
    expect($thirdSlide.find('img').attr('src')).toBe('assets/b.png');
  });

  it('話し手の直後の画像が、その話し手の行のスライドになり、前の行と結合されないことの確認に成功。', () => {
    const $ = renderScript(
      [
        '#### 話し手A',
        '一行目。',
        '',
        '#### 話し手B',
        '![](assets/c.png)',
        '',
        '二行目。',
      ].join('\n'),
    );

    const $rows = $('tbody tr');
    expect($rows).toHaveLength(2);
    expect($rows.eq(0).children('td').first().attr('rowspan')).toBe('1');
    const $secondSlide = $rows.eq(1).children('td').first();
    expect($secondSlide.attr('rowspan')).toBe('1');
    expect($secondSlide.find('img').attr('src')).toBe('assets/c.png');
    expect($rows.eq(1).find('td.col-speaker').text().trim()).toBe('話し手B');
    expect($rows.eq(1).find('td.col-speaker + td').text().trim()).toBe(
      '二行目。',
    );
  });

  it('画像が無い行でも、空のスライド列が `rowspan` で結合されることの確認に成功。', () => {
    const $ = renderScript(
      ['#### 話し手A', '一行目。', '', '#### 話し手B', '二行目。'].join('\n'),
    );

    const $firstSlide = $('tbody tr').eq(0).children('td').first();
    expect($firstSlide.attr('rowspan')).toBe('2');
    expect($firstSlide.find('img')).toHaveLength(0);
  });
});

/**
 * 行ごとのスライド画像の `src` と、各列のテキストを返す。
 * `slide` は、結合されてスライド列が無い行では `null`、空のスライド列では空文字列になる。
 */
function readSlideRows(markdown: string) {
  const $ = renderScript(markdown);
  return $('tbody tr')
    .toArray()
    .map((tr) => {
      const $tr = $(tr);
      const $slide = $tr.children('td[rowspan]');
      return {
        slide: $slide.length ? ($slide.find('img').attr('src') ?? '') : null,
        speaker: $tr.find('td.col-speaker').text().trim(),
        progress: $tr.find('td.col-speaker + td').text().trim(),
      };
    });
}

describe('画像と同じ段落に書いた本文', () => {
  it('画像の前の本文が前の行に、後の本文が新しい行に残ることの確認に成功。', () => {
    const rows = readSlideRows(
      ['#### 話し手A', '前の台詞。', '![](assets/a.png)', '後の台詞。'].join(
        '\n',
      ),
    );

    expect(rows).toEqual([
      { slide: '', speaker: '話し手A', progress: '前の台詞。' },
      { slide: 'assets/a.png', speaker: '', progress: '後の台詞。' },
    ]);
  });

  it('画像の直後の本文が、空行を挟んだ場合と同じ表になることの確認に成功。', () => {
    const expected = [
      { slide: 'assets/a.png', speaker: '話し手A', progress: '台詞。' },
    ];

    expect(
      readSlideRows(['#### 話し手A', '![](assets/a.png)', '台詞。'].join('\n')),
    ).toEqual(expected);
    expect(
      readSlideRows(
        ['#### 話し手A', '![](assets/a.png)', '', '台詞。'].join('\n'),
      ),
    ).toEqual(expected);
    expect(
      renderScript('#### 話し手A\n![](assets/a.png)\n台詞。')('tbody br'),
    ).toHaveLength(0);
  });

  it('文の途中の画像の前後で、文が 2 行に分かれて残ることの確認に成功。', () => {
    const rows = readSlideRows('これは ![](assets/a.png) の説明。');

    expect(rows).toEqual([
      { slide: '', speaker: '', progress: 'これは' },
      { slide: 'assets/a.png', speaker: '', progress: 'の説明。' },
    ]);
  });

  it('1 つの段落の 2 枚の画像と本文が、すべて残ることの確認に成功。', () => {
    const rows = readSlideRows(
      [
        '![](assets/a.png)',
        '![](assets/b.png)',
        '一。',
        '![](assets/c.png)',
        '二。',
      ].join('\n'),
    );

    expect(rows).toEqual([
      { slide: 'assets/a.png', speaker: '', progress: '' },
      { slide: 'assets/b.png', speaker: '', progress: '一。' },
      { slide: 'assets/c.png', speaker: '', progress: '二。' },
    ]);
  });

  it('装飾の内側の画像の前後で、本文と装飾が残ることの確認に成功。', () => {
    const markdown = '**前の台詞。![](assets/a.png)後の台詞。**';
    const $ = renderScript(markdown);

    expect(readSlideRows(markdown)).toEqual([
      { slide: '', speaker: '', progress: '前の台詞。' },
      { slide: 'assets/a.png', speaker: '', progress: '後の台詞。' },
    ]);

    expect(
      $('tbody td.col-speaker + td strong')
        .toArray()
        .map((el) => $(el).text()),
    ).toEqual(['前の台詞。', '後の台詞。']);
  });

  it('装飾の内側で、画像に隣接しない改行が残ることの確認に成功。', () => {
    const $ = renderScript(
      '前の台詞。<span><br>後の台詞。<img src="assets/a.png"></span>',
    );

    expect($('tbody td.col-speaker + td span br')).toHaveLength(1);
  });

  it('生の HTML の画像が、スライド列に入ることの確認に成功。', () => {
    const rows = readSlideRows(
      ['#### 話し手A', '', '<img src="assets/a.png">', '', '台詞。'].join('\n'),
    );

    expect(rows).toEqual([
      { slide: 'assets/a.png', speaker: '話し手A', progress: '台詞。' },
    ]);
  });

  it('画像と接するコメントから、空の段落が生まれないことの確認に成功。', () => {
    const $ = renderScript('![](assets/a.png)<!-- メモ -->');

    expect($('tbody tr')).toHaveLength(1);
    expect($('tbody td.col-speaker + td p')).toHaveLength(0);
  });

  it('リンクを付けた画像から、空のリンクや段落が残らないことの確認に成功。', () => {
    const $ = renderScript(
      [
        '#### 話し手A',
        '[![](assets/a.png)](https://example.com)',
        '台詞。',
      ].join('\n'),
    );

    expect($('tbody tr')).toHaveLength(1);
    expect($('tbody td[rowspan] img').attr('src')).toBe('assets/a.png');
    expect($('tbody a')).toHaveLength(0);
    expect($('tbody td.col-speaker + td p')).toHaveLength(1);
    expect($('tbody td.col-speaker + td').text().trim()).toBe('台詞。');
  });
});

describe('生の HTML の直後に空行なしで書いた本文', () => {
  it.each([
    ['`div` の行', ['<div>小</div>', '台詞。'], '', '小\n台詞。'],
    ['閉じタグ', ['<div>', '小', '</div>', '台詞。'], '', '小\n\n台詞。'],
    ['`br`', ['<br>', '台詞。'], '', '台詞。'],
    [
      '画像のタグ',
      ['<img src="assets/a.png">', '台詞。'],
      'assets/a.png',
      '台詞。',
    ],
    ['コメント', ['<!-- メモ --> 台詞。'], '', '台詞。'],
    // HTML のブロック内の画像記法は解釈されず、記号のまま残る。
    [
      '`div` の行 (画像記法)',
      ['<div>小</div>', '![](assets/a.png)'],
      '',
      '小\n![](assets/a.png)',
    ],
    [
      'コメント (画像記法)',
      ['<!-- メモ --> ![](assets/a.png) 台詞。'],
      '',
      '![](assets/a.png) 台詞。',
    ],
    ['インライン要素を挟む行', ['<br>', '前<b>中</b>後。'], '', '前中後。'],
  ])(
    '%sに続く本文が、進行列に残ることの確認に成功。',
    (_, lines, slide, progress) => {
      expect(readSlideRows(lines.join('\n'))).toEqual([
        { slide, speaker: '', progress },
      ]);
    },
  );

  it('画像のタグに続く本文が、前の行ではなく画像の行に入ることの確認に成功。', () => {
    const rows = readSlideRows(
      [
        '#### 話し手A',
        '前の台詞。',
        '',
        '<img src="assets/a.png">',
        '後の台詞。',
      ].join('\n'),
    );

    expect(rows).toEqual([
      { slide: '', speaker: '話し手A', progress: '前の台詞。' },
      { slide: 'assets/a.png', speaker: '', progress: '後の台詞。' },
    ]);
  });

  it('コメントだけの行が、話し手と画像の行を分けないことの確認に成功。', () => {
    const rows = readSlideRows(
      ['#### 話し手A', '', '<!-- メモ -->', '', '![](assets/a.png)'].join('\n'),
    );

    expect(rows).toEqual([
      { slide: 'assets/a.png', speaker: '話し手A', progress: '' },
    ]);
  });
});

describe('本文を挟まない画像', () => {
  it('2 枚続けた画像が、どちらも行に残ることの確認に成功。', () => {
    const rows = readSlideRows(
      [
        '![](assets/a.png)',
        '',
        '![](assets/b.png)',
        '',
        '#### 話し手A',
        '台詞。',
      ].join('\n'),
    );

    expect(rows).toEqual([
      { slide: 'assets/a.png', speaker: '', progress: '' },
      { slide: 'assets/b.png', speaker: '話し手A', progress: '台詞。' },
    ]);
  });

  it('台本の末尾の画像だけが、行に残ることの確認に成功。', () => {
    const rows = readSlideRows(
      ['#### 話し手A', '台詞。', '', '![](assets/a.png)'].join('\n'),
    );

    expect(rows).toEqual([
      { slide: '', speaker: '話し手A', progress: '台詞。' },
      { slide: 'assets/a.png', speaker: '', progress: '' },
    ]);
  });

  it('話し手の直後の 2 枚の画像のうち、1 枚目が話し手の行に入ることの確認に成功。', () => {
    const rows = readSlideRows(
      ['#### 話し手A', '![](assets/a.png)', '![](assets/b.png)'].join('\n'),
    );

    expect(rows).toEqual([
      { slide: 'assets/a.png', speaker: '話し手A', progress: '' },
      { slide: 'assets/b.png', speaker: '', progress: '' },
    ]);
  });

  it('話し手の前後の画像のうち、後の画像が話し手の行に入ることの確認に成功。', () => {
    const rows = readSlideRows(
      [
        '![](assets/a.png)',
        '',
        '#### 話し手A',
        '![](assets/b.png)',
        '台詞。',
      ].join('\n'),
    );

    expect(rows).toEqual([
      { slide: 'assets/a.png', speaker: '', progress: '' },
      { slide: 'assets/b.png', speaker: '話し手A', progress: '台詞。' },
    ]);
  });

  it('画像だけの行の後の画像の行に、次の行が結合されることの確認に成功。', () => {
    const $ = renderScript(
      [
        '![](assets/a.png)',
        '',
        '![](assets/b.png)',
        '',
        '#### 話し手A',
        '一。',
        '',
        '#### 話し手B',
        '二。',
      ].join('\n'),
    );

    expect(
      $('tbody td[rowspan]')
        .toArray()
        .map((td) => $(td).attr('rowspan')),
    ).toEqual(['1', '2']);
  });

  it('改ページの後の末尾の画像が、改ページ付きの行になることの確認に成功。', () => {
    const $ = renderScript(
      [
        '#### 話し手A',
        '台詞。',
        '',
        '---',
        '---',
        '',
        '![](assets/a.png)',
      ].join('\n'),
    );

    const $rows = $('tbody tr');
    expect($rows).toHaveLength(2);
    expect($rows.eq(1).hasClass('page-break')).toBe(true);
    expect($rows.eq(1).find('img').attr('src')).toBe('assets/a.png');
  });
});

describe('改ページ', () => {
  it('`---` を 2 回続けると、次の行が改ページになることの確認に成功。', () => {
    const $ = renderScript(
      [
        '#### 話し手A',
        '一ページ目。',
        '',
        '---',
        '---',
        '',
        '#### 話し手B',
        '二ページ目。',
      ].join('\n'),
    );

    const $rows = $('tbody tr');
    expect($rows).toHaveLength(2);
    expect($rows.eq(0).hasClass('page-break')).toBe(false);
    expect($rows.eq(1).hasClass('page-break')).toBe(true);
    expect($('tbody hr')).toHaveLength(0);
    expect($('.page-break-marker')).toHaveLength(0);
  });

  it('空行を挟んだ `---` の 2 回連続も、改ページになることの確認に成功。', () => {
    const $ = renderScript(
      ['#### 話し手A', '一。', '', '---', '', '---', '', '#### 話し手B'].join(
        '\n',
      ),
    );

    expect($('tbody tr').eq(1).hasClass('page-break')).toBe(true);
    expect($('tbody hr')).toHaveLength(0);
  });

  it('`---` を 3 回続けても、改ページが 1 回だけになることの確認に成功。', () => {
    const $ = renderScript(
      [
        '#### 話し手A',
        '一。',
        '',
        '---',
        '---',
        '---',
        '',
        '#### 話し手B',
      ].join('\n'),
    );

    const $rows = $('tbody tr');
    expect($rows).toHaveLength(2);
    expect($('tbody tr.page-break')).toHaveLength(1);
    expect($('tbody hr')).toHaveLength(0);
  });

  it('`---` が 1 回だけなら、改ページにならず水平線のままであることの確認に成功。', () => {
    const $ = renderScript(
      ['#### 話し手A', '一。', '', '---', '', '二。'].join('\n'),
    );

    expect($('tbody tr.page-break')).toHaveLength(0);
    expect($('tbody tr')).toHaveLength(1);
    expect($('tbody hr')).toHaveLength(1);
  });

  it('本文の直後に空行なしで `---` を書いても、本文が残り、水平線と改ページになることの確認に成功。', () => {
    const markdown = [
      '前の台詞。',
      '---',
      '続きの台詞。',
      '---',
      '---',
      '次の台詞。',
    ].join('\n');

    expect(readRows(markdown).map((row) => row.progress)).toEqual([
      expect.stringMatching(/^前の台詞。\s*続きの台詞。$/),
      '次の台詞。',
    ]);

    const $ = renderScript(markdown);
    const $rows = $('tbody tr');
    expect($rows.eq(0).find('hr')).toHaveLength(1);
    expect($rows.eq(0).hasClass('page-break')).toBe(false);
    expect($rows.eq(1).hasClass('page-break')).toBe(true);
    expect($('tbody hr')).toHaveLength(1);
  });

  it('画像の直後に空行なしで `---` を書いても、画像が残り、水平線になることの確認に成功。', () => {
    const $ = renderScript(['![](assets/a.png)', '---'].join('\n'));

    const $rows = $('tbody tr');
    expect($rows).toHaveLength(1);
    expect($rows.eq(0).find('img').attr('src')).toBe('assets/a.png');
    expect($rows.eq(0).find('hr')).toHaveLength(1);
  });

  it('本文、画像、`---` を空行なしで続けても、本文と画像が残ることの確認に成功。', () => {
    const markdown = ['前の台詞。', '![](assets/a.png)', '---'].join('\n');

    expect(readRows(markdown).map((row) => row.progress)).toEqual([
      '前の台詞。',
      '',
    ]);

    const $rows = renderScript(markdown)('tbody tr');
    expect($rows.eq(1).find('img').attr('src')).toBe('assets/a.png');
    expect($rows.eq(1).find('hr')).toHaveLength(1);
  });

  it('本文の次の行の `===` が見出しにならず、文字のまま進行列に残ることの確認に成功。', () => {
    expect(readRows(['前の台詞。', '==='].join('\n'))).toEqual([
      { speaker: '', progress: '前の台詞。\n===', notes: '' },
    ]);
  });

  it.each([
    ['引用', ['> 前の台詞。', '> ---', '> ---']],
    ['箇条書き', ['- 前の台詞。', '', '  ---', '', '  ---']],
  ])(
    '%sの中の 2 回の `---` が、改ページにならず水平線として残ることの確認に成功。',
    (_, lines) => {
      const $ = renderScript([...lines, '', '#### 話し手B', '二。'].join('\n'));

      expect($('tbody hr')).toHaveLength(2);
      expect($('tbody tr.page-break')).toHaveLength(0);
      expect($('.page-break-marker')).toHaveLength(0);
    },
  );

  it('改ページの後で、スライド列の `rowspan` が前のページと結合されないことの確認に成功。', () => {
    const $ = renderScript(
      [
        '![](assets/a.png)',
        '',
        '#### 話し手A',
        '一。',
        '',
        '---',
        '---',
        '',
        '#### 話し手B',
        '二。',
      ].join('\n'),
    );

    const $rows = $('tbody tr');
    const $firstSlide = $rows.eq(0).children('td').first();
    expect($firstSlide.attr('rowspan')).toBe('1');
    expect($firstSlide.find('img').attr('src')).toBe('assets/a.png');
    const $secondSlide = $rows.eq(1).children('td').first();
    expect($secondSlide.attr('rowspan')).toBe('1');
    expect($secondSlide.find('img')).toHaveLength(0);
  });

  it('台本の末尾の改ページで、空の行が増えないことの確認に成功。', () => {
    const $ = renderScript(
      ['#### 話し手A', '一。', '', '---', '---'].join('\n'),
    );

    expect($('tbody tr')).toHaveLength(1);
    expect($('tbody tr.page-break')).toHaveLength(0);
  });

  it('改ページの後は、前の話し手が引き継がれないことの確認に成功。', () => {
    const rows = readRows(
      ['#### 話し手A', '一。', '', '---', '---', '', '続き。'].join('\n'),
    );

    expect(rows).toEqual([
      { speaker: '話し手A', progress: '一。', notes: '' },
      { speaker: '', progress: '続き。', notes: '' },
    ]);
  });
});

describe('引用と GitHub Alerts', () => {
  it.each([
    ['NOTE', 'markdown-alert-note'],
    ['TIP', 'markdown-alert-tip'],
    ['IMPORTANT', 'markdown-alert-important'],
    ['WARNING', 'markdown-alert-warning'],
    ['CAUTION', 'markdown-alert-caution'],
  ])(
    '`> [!%s]` が中央揃えのクラスと種別のクラスを持つことの確認に成功。',
    (type, alertClass) => {
      const $ = renderScript(
        ['#### 話し手A', '', `> [!${type}]`, '> 注意書き。'].join('\n'),
      );

      const $alert = $(`td.col-speaker + td .markdown-alert.${alertClass}`);
      expect($alert).toHaveLength(1);
      expect($alert.hasClass('center-text')).toBe(true);
      expect($alert.text()).toContain('注意書き。');
    },
  );

  it('通常の引用が `center-text` を持つことの確認に成功。', () => {
    const $ = renderScript(['#### 話し手A', '', '> 引用文。'].join('\n'));

    const $quote = $('tbody blockquote');
    expect($quote).toHaveLength(1);
    expect($quote.hasClass('center-text')).toBe(true);
    expect($quote.hasClass('markdown-alert')).toBe(false);
  });

  it('引用でない段落が `center-text` を持たないことの確認に成功。', () => {
    const $ = renderScript(['#### 話し手A', '通常の台詞。'].join('\n'));

    expect($('tbody .center-text')).toHaveLength(0);
  });
});

describe('include と BOM の除去', () => {
  it('include したファイルの内容が展開されることの確認に成功。', () => {
    fs.writeFileSync(
      path.join(srcBasePath, 'plain-part.md'),
      '#### 話し手A\n展開された台詞。\n',
    );

    const rows = readRows('!!!include(plain-part.md)!!!');

    expect(rows).toEqual([
      { speaker: '話し手A', progress: '展開された台詞。', notes: '' },
    ]);
  });

  it('include したファイルの先頭の BOM が除去され、見出しとして解釈されることの確認に成功。', () => {
    fs.writeFileSync(
      path.join(srcBasePath, 'bom-part.md'),
      '\uFEFF#### 話し手A\nBOM 付きの台詞。\n',
    );

    const $ = renderScript('!!!include(bom-part.md)!!!');

    expect(readRows('!!!include(bom-part.md)!!!')).toEqual([
      { speaker: '話し手A', progress: 'BOM 付きの台詞。', notes: '' },
    ]);
    expect($.html()).not.toContain('\uFEFF');
  });

  it('本文の途中にある BOM も除去されることの確認に成功。', () => {
    const $ = renderScript('#### 話し手A\n台\uFEFF詞。');

    expect($('td.col-speaker + td').text().trim()).toBe('台詞。');
    expect($.html()).not.toContain('\uFEFF');
  });
});

describe('画像の基準になる URL', () => {
  it('台本の置き場所の `#`、`?`、`%` がエンコードされ、末尾に `/` が付くことの確認に成功。', () => {
    const $ = buildScriptDocument('', '/work/a#b?c%41');

    expect($('head > base').attr('href')).toBe('file:///work/a%23b%3Fc%2541/');
  });
});

describe('`picture` の画像', () => {
  const source = '<source media="print" srcset="assets/b.png">';
  const image = '<img src="assets/a.png">';

  it.each([
    ['1 行', [`<picture>${source}${image}</picture>`]],
    ['複数行', ['<picture>', `  ${source}`, `  ${image}`, '</picture>']],
    [
      '本文の直後の複数行',
      ['前の台詞。', '<picture>', source, image, '</picture>'],
    ],
    [
      '装飾の内側',
      [
        `<a href="https://example.com/"><picture>${source}${image}</picture></a>`,
      ],
    ],
  ])(
    '%s で書いた `picture` が、分かれずにスライド列へ入ることの確認に成功。',
    (_, lines) => {
      const $ = renderScript(lines.join('\n'));
      const $picture = $('tbody td[rowspan] > picture');

      expect(
        $picture
          .children()
          .toArray()
          .map((el) => $(el).prop('tagName')),
      ).toEqual(['SOURCE', 'IMG']);
      expect($('tbody picture, tbody source, tbody img')).toHaveLength(3);
      expect($('tbody a')).toHaveLength(0);
    },
  );

  const picture = `<picture>${source}${image}</picture>`;

  it.each([
    [
      '本文の直後',
      ['前の台詞。', picture],
      [
        { slide: '', speaker: '', progress: '前の台詞。' },
        { slide: 'assets/a.png', speaker: '', progress: '' },
      ],
    ],
    [
      '話し手の直後',
      ['#### 話し手A', picture, '台詞。'],
      [{ slide: 'assets/a.png', speaker: '話し手A', progress: '台詞。' }],
    ],
    [
      '同じ段落に 2 つ',
      [picture, picture],
      [
        { slide: 'assets/a.png', speaker: '', progress: '' },
        { slide: 'assets/a.png', speaker: '', progress: '' },
      ],
    ],
  ])(
    '%s の `picture` が、画像と同じ規則で行に分かれることの確認に成功。',
    (_, lines, expected) => {
      expect(readSlideRows(lines.join('\n'))).toEqual(expected);
    },
  );

  it.each([
    ['閉じ忘れた `picture`', ['<picture>', image, '', '台詞。']],
    ['本文を含む `picture`', ['<picture>', image, '台詞。', '</picture>']],
    [
      '画像が 2 枚の `picture`',
      ['<picture>', image, image, '</picture>', '台詞。'],
    ],
  ])('%s が、スライド列へ丸ごと移らないことの確認に成功。', (_, lines) => {
    const $ = renderScript(lines.join('\n'));

    expect($('tbody td[rowspan]').find('picture, img')).toHaveLength(0);
    expect($('tbody td.col-speaker + td').text()).toContain('台詞。');
  });
});

describe('画像のパス', () => {
  it('手元の画像の `#` と `?` はエンコードされ、外部の URL とエンコード済みの表記は変わらないことの確認に成功。', () => {
    const $ = renderScript(
      [
        '![](assets/a#1#2.png)',
        '![](assets/b?1?2.png)',
        '<img src="assets/c#?.png">',
        '![](assets/d%20e.png)',
        '![](https://example.com/f.png?v=1#top)',
        '![](//example.com/g.png?v=1)',
        '![](HTTP://example.com/h.png?v=1)',
        '<img src="data:image/svg+xml,<svg id=\'i\'/>#i">',
        '<img src=" https://example.com/j.png?v=1">',
      ].join('\n\n'),
    );

    expect(
      $('tbody img')
        .toArray()
        .map((img) => $(img).attr('src')),
    ).toEqual([
      'assets/a%231%232.png',
      'assets/b%3F1%3F2.png',
      'assets/c%23%3F.png',
      'assets/d%20e.png',
      'https://example.com/f.png?v=1#top',
      '//example.com/g.png?v=1',
      'HTTP://example.com/h.png?v=1',
      "data:image/svg+xml,<svg id='i'/>#i",
      ' https://example.com/j.png?v=1',
    ]);
  });

  it('`img` と `source` の `srcset` は、手元の画像の候補だけがエンコードされることの確認に成功。', () => {
    const $ = renderScript(
      [
        '<img srcset="assets/a#1.png">',
        '<img srcset="assets/b?1.png 1x,assets/c#?.png 2x, https://example.com/d.png?w=1,2#e 3x">',
        '<img srcset="assets/f#1.png, data:image/svg+xml,<svg/>#g 2x,">',
        '<img srcset="assets/全角\u3000#.png 100w">',
        '<img srcset="https://example.com/i.png\n1x,assets/j#.png">',
        '<img srcset="https://example.com/k.png\t1x,assets/l#.png">',
        '<picture>\n<source srcset="assets/h#1.png">\n</picture>',
      ].join('\n\n'),
    );

    expect(
      $('tbody [srcset]')
        .toArray()
        .map((el) => $(el).attr('srcset')),
    ).toEqual([
      'assets/a%231.png',
      'assets/b%3F1.png 1x,assets/c%23%3F.png 2x, https://example.com/d.png?w=1,2#e 3x',
      'assets/f%231.png, data:image/svg+xml,<svg/>#g 2x,',
      'assets/全角\u3000%23.png 100w',
      'https://example.com/i.png\n1x,assets/j%23.png',
      'https://example.com/k.png\t1x,assets/l%23.png',
      'assets/h%231.png',
    ]);
  });

  it('`poster`、SVG の `image`、CSS の `url()` は、手元の画像の指定だけがエンコードされることの確認に成功。', () => {
    const $ = renderScript(
      [
        '<video poster="assets/a#1.png"></video>',
        '<svg><image href="assets/b?1.png"/><image xlink:href="assets/c#1.png"/></svg>',
        '<svg><rect style="fill:url(#g)"/><rect style="fill:url( \'#g\' )"/></svg>',
        '<div style="background: URL(assets/d#1.png), url( \'assets/e?1.png\' )">一</div>',
        '<div style=\'background: url("assets/f (1)#?.png")\'>二</div>',
        '<div style="background: url(https://example.com/g.png?v=1#h), url(&quot;data:image/svg+xml,#i&quot;)">三</div>',
        '<div style="content: \'url(j#.png)\' /* url(k#.png) */; background: url(assets/l#.png)">四</div>',
        '<style>#m { background: url("assets/n#1.png"); }</style>',
        '<video poster="https://example.com/o.png?v=1#p"></video>',
        '<svg><image href="https://example.com/q.png?v=1#r"/></svg>',
      ].join('\n\n'),
    );

    expect(
      $('tbody video')
        .toArray()
        .map((el) => $(el).attr('poster')),
    ).toEqual(['assets/a%231.png', 'https://example.com/o.png?v=1#p']);
    expect(
      $('tbody image')
        .toArray()
        .map((el) => $(el).attr('href')),
    ).toEqual([
      'assets/b%3F1.png',
      'assets/c%231.png',
      'https://example.com/q.png?v=1#r',
    ]);
    // `xlink:` の接頭辞は、出力する HTML に残る。
    expect($.html()).toContain('xlink:href="assets/c%231.png"');
    expect(
      $('tbody [style]')
        .toArray()
        .map((el) => $(el).attr('style')),
    ).toEqual([
      'fill:url(#g)',
      "fill:url( '#g' )",
      "background: URL(assets/d%231.png), url( 'assets/e%3F1.png' )",
      'background: url("assets/f (1)%23%3F.png")',
      'background: url(https://example.com/g.png?v=1#h), url("data:image/svg+xml,#i")',
      "content: 'url(j#.png)' /* url(k#.png) */; background: url(assets/l%23.png)",
    ]);
    expect($('tbody style').text()).toBe(
      '#m { background: url("assets/n%231.png"); }',
    );
  });

  it('SVG の `image` の `href` と `xlink:href` は、書く順序によらず両方が残り、エンコードされることの確認に成功。', () => {
    const html = renderScript(
      [
        '<svg><image href="assets/a#1.png" xlink:href="assets/b#1.png"/>',
        '<image xlink:href="assets/c#1.png" href="assets/d#1.png"/></svg>',
      ].join(''),
    ).html();

    expect(html).toContain(
      '<image href="assets/a%231.png" xlink:href="assets/b%231.png">',
    );
    expect(html).toContain(
      '<image xlink:href="assets/c%231.png" href="assets/d%231.png">',
    );
  });

  it('話し手の列に読み直す場合も、`href` と `xlink:href` の両方が残ることの確認に成功。', () => {
    const $ = renderScript(
      '#### 話し手 <svg><image href="assets/a#1.png" xlink:href="assets/b#1.png"/></svg>\n\n本文',
    );

    expect($('tbody td.col-speaker').html()).toContain(
      '<image href="assets/a%231.png" xlink:href="assets/b%231.png">',
    );
  });

  it('SVG の `feImage` は、手元の画像の指定だけがエンコードされ、文書内の要素の指定は変わらないことの確認に成功。', () => {
    const $ = renderScript(
      [
        '<svg><filter>',
        '<feImage href="assets/a#1.png"/>',
        '<feImage xlink:href="assets/b?1.png"/>',
        '<feImage href="assets/c#1.png" xlink:href="assets/d#1.png"/>',
        '<feImage href="#shape"/>',
        '<feImage xlink:href=" #shape"/>',
        '<feImage href="https://example.com/e.png?v=1#f"/>',
        '</filter></svg>',
      ].join(''),
    );

    expect($.html().match(/<feImage[^>]*>/g)).toEqual([
      '<feImage href="assets/a%231.png">',
      '<feImage xlink:href="assets/b%3F1.png">',
      '<feImage href="assets/c%231.png" xlink:href="assets/d%231.png">',
      '<feImage href="#shape">',
      '<feImage xlink:href=" #shape">',
      '<feImage href="https://example.com/e.png?v=1#f">',
    ]);
  });

  it('CSS の空白、エスケープ、閉じ忘れを、CSS の読み方に合わせて扱うことの確認に成功。', () => {
    const styles = [
      // 全角空白と NBSP は CSS の空白ではなく、URL の一部である。
      '.a{background:url(全角　#.png), url(b ?.png)}',
      '.b{background:url("　#c.png")}',
      // 文字列の外のエスケープされた引用符は、文字列の開始ではない。
      ".it\\'s{} .c{background:url(d#.png)}",
      '.d{content:"\\"url(e#.png)"; background:url(f#.png)}',
      '.e{background:my-url(g#.png)}',
      '.f{} /* url(h#.png)',
      '.g{content:"url(i#.png)',
    ];
    const $ = renderScript(
      styles.map((css) => `<style>${css}</style>`).join('\n\n'),
    );

    expect(
      $('tbody style')
        .toArray()
        .map((el) => $(el).text()),
    ).toEqual([
      '.a{background:url(全角　%23.png), url(b %3F.png)}',
      '.b{background:url("　%23c.png")}',
      ".it\\'s{} .c{background:url(d%23.png)}",
      '.d{content:"\\"url(e#.png)"; background:url(f%23.png)}',
      '.e{background:my-url(g#.png)}',
      '.f{} /* url(h#.png)',
      '.g{content:"url(i#.png)',
    ]);
  });
});
