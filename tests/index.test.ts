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
