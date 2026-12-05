/**
 * 构建脚本：把 src/app.js 打成仓库根目录的单文件 userscript。
 *
 * 版本号只有一个来源，就是 package.json。头部 @version 与日志前缀都从它注入，
 * 不要在源码里手写版本字符串。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_FILE = join(ROOT, 'weibo-following-search.user.js');

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const header = `// ==UserScript==
// @name              Weibo Following Keyword Search
// @name:zh-CN        微博关注列表关键词搜索与导出
// @namespace         https://github.com/Yijun-Linda/weibo-following-keyword-search
// @version           ${pkg.version}
// @author            @tuzizhang99
// @description       Search Weibo posts by keyword from accounts you follow, then export matched posts as JSON.
// @description:zh-CN 按关键词搜索你关注的人发布的微博，自动翻页采集，三并发补全正文，断点续跑，导出 JSON
// @match             https://s.weibo.com/weibo*
// @match             https://weibo.com/*
// @match             https://www.weibo.com/*
// @grant             GM_openInTab
// @grant             GM_setValue
// @grant             GM_getValue
// @grant             GM_registerMenuCommand
// @run-at            document-idle
// @license           MIT
// @supportURL        https://github.com/Yijun-Linda/weibo-following-keyword-search/issues
// ==/UserScript==
`;

await build({
  entryPoints: [join(ROOT, 'src', 'app.js')],
  outfile: OUT_FILE,
  bundle: true,
  format: 'iife',
  target: ['es2020'],
  charset: 'utf8',
  banner: { js: header },
  define: { __VERSION__: JSON.stringify(pkg.version) },
  legalComments: 'none',
  logLevel: 'warning'
});

console.log(`built ${OUT_FILE} (v${pkg.version})`);
