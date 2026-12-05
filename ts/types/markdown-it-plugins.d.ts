/**
 * 型定義を持たない、または型定義が CommonJS の `markdown-it` と整合しない
 * `markdown-it` プラグインの型宣言。
 */

/**
 * `!!!include(path)!!!` で別の Markdown ファイルを展開するプラグイン。
 * CommonJS の `module.exports` で関数を公開している。
 */
declare module 'markdown-it-include' {
  import type MarkdownIt from 'markdown-it';

  /** `markdown-it-include` のオプション。 */
  interface MarkdownItIncludeOptions {
    /** include のパスを解決する基準のディレクトリ。既定値は `.`。 */
    root?: string;
    /**
     * include のパスを解決する基準のディレクトリを返す関数。
     * 既定では `options.root` を返す。
     */
    getRootDir?: (
      pluginOptions: MarkdownItIncludeOptions,
      state: MarkdownIt.StateCore,
      startLine: number,
      endLine: number,
    ) => string;
    /** include の記述を検出する正規表現。 */
    includeRe?: RegExp;
    /** ファイルが無い場合と循環参照の場合に、例外を投げるかどうか。既定値は `true`。 */
    throwError?: boolean;
    /** パスを囲む `()` を省略できるかどうか。既定値は `false`。 */
    bracesAreOptional?: boolean;
    /** ファイルが無い場合のメッセージ。`{{FILE}}` はパスに置き換わる。 */
    notFoundMessage?: string;
    /** 循環参照の場合のメッセージ。`{{FILE}}` と `{{PARENT}}` はパスに置き換わる。 */
    circularMessage?: string;
  }

  /** オプションには、`root` に相当するディレクトリの文字列も渡せる。 */
  const markdownItInclude: MarkdownIt.PluginWithOptions<
    MarkdownItIncludeOptions | string
  >;
  export = markdownItInclude;
}

/**
 * 見出しに、本文から作った `id` を付与するプラグイン。
 * CommonJS の `module.exports` で関数を公開している。
 */
declare module 'markdown-it-named-headers' {
  import type MarkdownIt from 'markdown-it';

  /** `markdown-it-named-headers` のオプション。 */
  interface MarkdownItNamedHeadersOptions {
    /**
     * 見出しの文字列から `id` を作る関数。
     * `usedHeaders` は、同じ見出しの出現回数を数えるために呼び出し側が渡すオブジェクトである。
     */
    slugify?: (title: string, usedHeaders: Record<string, number>) => string;
  }

  const markdownItNamedHeaders: MarkdownIt.PluginWithOptions<MarkdownItNamedHeadersOptions>;
  export = markdownItNamedHeaders;
}

/**
 * GitHub 形式のアラート (`> [!NOTE]` など) を変換するプラグイン。
 *
 * パッケージ自体が型定義を持つが、ESM 専用であるため、型定義が参照する
 * `markdown-it` の型が CommonJS 側の型と食い違い、`use()` に渡せない。
 * CommonJS 側の `markdown-it` の型を使って、同じ形で宣言し直している。
 */
declare module 'markdown-it-github-alerts' {
  import type MarkdownIt from 'markdown-it';

  /** `markdown-it-github-alerts` のオプション。 */
  interface MarkdownItGitHubAlertsOptions {
    /** 対象にするマーカー。既定値は `['TIP', 'NOTE', 'IMPORTANT', 'WARNING', 'CAUTION']`。 */
    markers?: string[] | '*';
    /** マーカーの大文字と小文字を区別するかどうか。既定値は `false`。 */
    matchCaseSensitive?: boolean;
    /** マーカーごとのアイコン (HTML)。キーは小文字のマーカー名。 */
    icons?: Record<string, string>;
    /** マーカーごとのタイトル。キーは小文字のマーカー名。 */
    titles?: Record<string, string>;
    /** クラス名の接頭辞。既定値は `markdown-alert`。 */
    classPrefix?: string;
  }

  const markdownItGitHubAlerts: MarkdownIt.PluginWithOptions<MarkdownItGitHubAlertsOptions>;
  export default markdownItGitHubAlerts;
}
