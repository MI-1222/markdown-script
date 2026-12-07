# 開発ログ

`markdown-script` の開発と実運用で見つかった課題と、その対応をまとめた記録です。各節では運用時に生じた問題と、現在のリポジトリにおける扱い方を分けて書いています。

## Markdown による共同執筆と 4 列テーブル設計

### 課題

元々は Word の表組みで台本を作成していましたが、複数人で共同執筆するときに列幅やセル結合などの体裁が崩れやすく、並行編集のマージや変更差分の確認も難しくなります。

### 原因・制約

Word のようなバイナリ形式では行単位の差分比較や競合解消が行いにくく、一方で Markdown の標準的なテーブル記法でも、長いセリフや改行・段落を含むセルや列の結合 (`rowspan`) を執筆者が意識して記述するのは負担になります。

### 対応

見出しレベルや引用、画像などの Markdown 記法から、4 列 (スライド / 話し手 / 進行 / ト書き) の HTML テーブルへ自動で振り分ける構成にしました。同じスライドが続く間はスライド列の `rowspan` を自動で延長し、執筆者がレイアウトを意識せずにテキストだけで共同編集できるようにしました。

### 現行版での扱い

[ts/index.ts](../ts/index.ts) の `classifyElement` と `flushRow` がこの振り分け規則を実装しています。執筆中に変更をすぐ確認できるよう、ファイルの変更を監視して PDF を再生成する [ts/watch.ts](../ts/watch.ts) も収録しています。

## 変更点の共有 (差分 PDF と Discord 通知)

### 課題

当初は git 上で変更履歴や差分を確認してもらう想定でしたが、スマートフォンでは画面が見づらく、git の操作に慣れていない人はそもそも差分ページへたどり着けず確認できない状態になりました。かといって、更新のたびに完成した PDF 全文を読み直すのでは、どこが変わったのか把握する負担が大きくなります。

### 原因・制約

`git diff` の生テキストや Web 上の履歴画面は非エンジニアにとって閲覧のハードルが高く、完成した PDF だけでは前後の版との差分が分かりません。

### 対応

`git diff` の出力を解析し、変更前後の行番号と追加・削除の色分けを付けた HTML から差分 PDF を生成する仕組みを追加しました。あわせて、変更が push されたときに本体 PDF、差分テキスト (`diff.diff`)、差分 PDF を普段使っている Discord のチャンネルへ自動送信するワークフローを設け、PC でもスマートフォンでもすぐ確認できるようにしました。

### 現行版での扱い

差分 PDF の生成は [ts/diff-pdf.ts](../ts/diff-pdf.ts)、通知は [ts/notify-discord.ts](../ts/notify-discord.ts) に収録しています。運用時のワークフローでは `GITHUB_ENV` への書き込みと同じステップ内で差分生成を実行していたため、比較元コミット (`BEFORE_SHA`) が渡らず常に `HEAD~1` との比較になる問題がありました。現在の通知用雛形 ([templates/workflows/build-and-notify.yml](../templates/workflows/build-and-notify.yml)) では、同じステップの環境変数として `BEFORE_SHA` を直接渡し、複数コミットのまとめ push でも差分範囲が正しく拾えるように直しています。

## 改ページと長いセルへの対応

### 課題

場面やセクションが切り替わる箇所でも前のページから表が続いてしまい、印刷した台本で区切りが見えにくくなりました。さらに、ページをまたいだ後に表の列見出しが消える問題や、1 つのセルが非常に長いときに改ページ位置が不自然になる問題も起きました。

### 原因・制約

HTML のテーブルをそのまま PDF へ出力すると、任意の箇所で明示的に改ページできません。また、Puppeteer でページごとに表の見出しを繰り返すには CSS の指定と印刷メディアとしての描画が必要でした。1 つのセルが長くなる問題は、話し手 (`####`) やト書き (`###`)、区切り (`##`) を挟まずに進行列へ文章を書き続けたことで、1 行の高さが 1 ページ近くに膨らんだために発生しました。

### 対応

水平線 (`---`) を 2 回以上連続で書いた箇所を `div.page-break-marker` に置き換え、直後の `<tr>` に `page-break` クラスを付けて改ページする仕組みを追加しました (1 回だけの `---` は進行列の水平線として残します)。あわせて、`styles.css` で `thead` の再表示と改ページのスタイルを設定し、Puppeteer 側で `emulateMediaType('print')` を指定しました。1 セルが長くなりすぎた箇所は、台本側に見出しや区切りを入れて行を分割することで解消しました。

```css
thead {
  display: table-header-group;
}

tr.page-break {
  break-before: page;
  page-break-before: always;
}
```

### 現行版での扱い

2 回連続の `---` による改ページ、`thead` の再表示、`emulateMediaType('print')` の呼び出しは、すべて [ts/index.ts](../ts/index.ts) と [styles.css](../styles.css) に反映済みです。

## ファイル分割 (`include`) 展開後の BOM 除去

### 課題

`!!!include(パス)!!!` で別の Markdown ファイルを読み込んだとき、読み込んだファイルの先頭行に書いた見出し (`####` や `###`) が見出しとして解釈されず、そのままの文字列として進行列に出てしまうことがありました。

### 原因・制約

一部のエディタで保存された UTF-8 ファイルの先頭に BOM (`U+FEFF`) が付いており、`markdown-it-include` がファイルを展開した後の Markdown 文字列の中に BOM が残っていました。その結果、行頭の `#` の直前に不可視文字が挟まり、見出し構文として認識されませんでした。

### 対応

`markdown-it` の `include` ルールの直後に `strip_bom` ルールを追加し、展開後のソースから BOM (`U+FEFF`) を取り除くようにしました。

```ts
md.core.ruler.after('include', 'strip_bom', (state) => {
  state.src = state.src.replace(/\uFEFF/g, '');
});
```

### 現行版での扱い

[ts/index.ts](../ts/index.ts) の `createMarkdownRenderer` に組み込まれており、単体テストでも動作を確認しています。

## ページ数削減のための余白圧縮 (現行版では未反映)

### 課題

台本の分量が増えて印刷ページ数が多くなった際に、1 ページあたりの情報量を増やして全体のページ数を抑える必要が生じました。

### 原因・制約

既定の `styles.css` は読みやすさを優先して余白を広めに設定しているため、行数が増えるとページ数が膨らみます。

### 対応

過去の運用時には `styles.css` の余白と進行列の本文サイズを詰めて 1 ページあたりの情報量を増やしました。

| 対象                                 | 既定の指定    | 運用時に詰めた指定 |
| :----------------------------------- | :------------ | :----------------- |
| `body` の `padding`                  | `20px`        | `10px 5px`         |
| `th, td` の `padding`                | `12px`        | `2px 8px`          |
| `.markdown-alert` の `padding`       | `8px 16px`    | `2px 8px`          |
| `.markdown-alert` の `margin-bottom` | `16px`        | `4px`              |
| `td > div > p` の `font-size`        | 未指定 (継承) | `14px`             |

### 現行版での扱い

現在の [styles.css](../styles.css) は標準の読みやすさを基準にした既定の余白 (`body` の `padding: 20px`、`th, td` の `padding: 12px` など) のままにしています。**余白を詰めたスタイルへの切り替え機能は実装していない**ため、ページ数を抑えたい場合は [styles.css](../styles.css) を直接編集して調整する形になります。

## 担当別ブランチへの通知対応

### 課題

用途別や担当別にブランチを分けて台本を編集する運用になり、`main` 以外のブランチを更新したときにも Discord へ PDF を通知する必要が出ました。

### 原因・制約

初期のワークフローは `main` ブランチへの push だけを対象にしていました。当時の運用では、ブランチを増やすたびにワークフローの `branches` へブランチ名を 1 つずつ追記し、さらにブランチごとに通知文面の見出しや PDF のファイル名を変えるため、`ts/notify-discord.ts` 自体もブランチごとに書き換えていました。

### 対応

運用時は各ブランチ側でワークフローと通知スクリプトの文面・ファイル名を個別に変更し、それぞれのブランチをベースに作業用ブランチを切ってマージしながら、`main` へは統合せず独立したブランチとして並行運用しました。

```mermaid
gitGraph
  commit id: "初期構築"
  commit id: "本編を作成"
  branch script-a
  checkout script-a
  commit id: "用途A向けに通知を変更"
  commit id: "用途Aの台本を作成"
  branch edit-a-1
  checkout edit-a-1
  commit id: "用途Aの前半を編集"
  commit id: "用途Aの表現を調整"
  checkout script-a
  merge edit-a-1
  checkout main
  branch script-b
  checkout script-b
  commit id: "用途B向けに通知を変更"
  commit id: "用途Bの台本を作成"
  branch edit-b
  checkout edit-b
  commit id: "用途Bの内容を追加"
  checkout script-b
  merge edit-b
  checkout main
  branch edit-main
  checkout edit-main
  commit id: "本編の進行を修正"
  checkout main
  merge edit-main
  checkout script-a
  branch edit-a-2
  checkout edit-a-2
  commit id: "用途Aの後半を編集"
  checkout script-a
  merge edit-a-2
  commit id: "用途Aの最終調整"
  checkout main
  commit id: "本編の最終調整"
```

### 現行版での扱い

[ts/notify-discord.ts](../ts/notify-discord.ts) は特定のブランチ名や見出しを持たない汎用的な実装に戻し、通知ワークフローは台本リポジトリへ写して使う雛形 ([templates/workflows/build-and-notify.yml](../templates/workflows/build-and-notify.yml)) として分離しました。複数のブランチを対象にしたい場合は、ブランチ名を個別に並べる方法に加えて、[README.md](../README.md#対象のブランチを変える) に記載したパターン指定 (`'script/**'` など) が使えます。

## ツールと台本のリポジトリ構成

### 課題

当初はツール本体のリポジトリの `src/` に台本だけのリポジトリを入れ子で置く運用を想定していましたが、実際にはルートまで含めた 1 つのリポジトリでツールと台本を管理する形になりました。その結果、ツール側の修正と台本側の編集が同じ履歴・同じブランチに混ざりました。

### 原因・制約

運用を始めた段階では改ページや BOM 除去、通知調整などツール自体の修正が継続的に必要だったため、台本だけを別リポジトリに分離したままではツール側の変更を取り込みにくい状況でした。また、`src/` だけを別の git リポジトリとして入れ子にした場合、ルートで実行する `git diff -- src` はツール側リポジトリの履歴しか見ないため差分 PDF が空になり、ワークフローの前提とも噛み合いません。

### 対応

運用時はツールと台本を 1 つのリポジトリにまとめ、ツール側の修正をその場で反映しながら台本を更新しました。

### 現行版での扱い

現在の [README.md](../README.md#台本を-git-で管理する) では、ツールと同じリポジトリで台本を管理し、ツールの更新を `upstream` から `git fetch` と `git merge` で取り込む手順を標準として案内しています。ツール自体の検証用ワークフロー (`.github/workflows/ci.yml`) は台本リポジトリ側で削除する前提とし、通知用ワークフローは雛形として分けました。なお、`src/` だけを別リポジトリにする構成では、PDF の生成 (`npm start`、`npm run watch`) のみが動作し、差分 PDF と通知雛形は使えない制限があることも明記しています。
