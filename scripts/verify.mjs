/**
 * 产物校验：确认打包结果是「能被 Tampermonkey 直接装」的状态。
 *
 * 检查的都是会静默坏掉的东西：头部字段缺一项、版本号与 package.json 不同步、
 * 打包漏了模块导致 import 残留、语法错误只在浏览器里才暴露。
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ARTIFACT = join(ROOT, 'weibo-following-search.user.js');

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const source = readFileSync(ARTIFACT, 'utf8');

const problems = [];

function check(condition, message) {
  if (!condition) {
    problems.push(message);
  }
}

check(source.startsWith('// ==UserScript=='), '产物开头不是 UserScript 头');
check(source.includes('// ==/UserScript=='), '缺少 UserScript 头结束标记');

for (const field of [
  '@name',
  '@namespace',
  '@version',
  '@author',
  '@description',
  '@run-at',
  '@license'
]) {
  check(new RegExp(`^// ${field}\\s`, 'm').test(source), `头部缺少 ${field}`);
}

const versionMatch = source.match(/^\/\/ @version\s+(\S+)$/m);
check(
  versionMatch && versionMatch[1] === pkg.version,
  `头部 @version 与 package.json 不一致：${versionMatch ? versionMatch[1] : '缺失'} vs ${pkg.version}`
);

const matches = source.match(/^\/\/ @match\s+(\S+)$/gm) || [];
for (const host of ['s.weibo.com', 'weibo.com']) {
  check(
    matches.some(line => line.includes(host)),
    `缺少 @match ${host}`
  );
}

for (const grant of ['GM_openInTab', 'GM_setValue', 'GM_getValue', 'GM_registerMenuCommand']) {
  check(
    new RegExp(`^// @grant\\s+${grant}$`, 'm').test(source),
    `缺少 @grant ${grant}`
  );
}

check(!/^\s*import\s/m.test(source), '产物里残留 import，说明没打成一个文件');
check(!/^\s*export\s/m.test(source), '产物里残留 export，说明没打成一个文件');
check(!source.includes('__VERSION__'), '版本占位符没有被替换');

// 只数真实调用，头部 @grant 行不算
const menuCount = (source.match(/GM_registerMenuCommand\(/g) || []).length;
check(menuCount >= 10, `菜单注册次数只有 ${menuCount} 次，预期至少 10 次`);

try {
  execFileSync(process.execPath, ['--check', ARTIFACT], { stdio: 'pipe' });
} catch (error) {
  problems.push(`node --check 未通过：${error.stderr?.toString().trim() || error.message}`);
}

if (problems.length) {
  console.error('产物校验未通过：');
  for (const problem of problems) {
    console.error(' - ' + problem);
  }
  process.exit(1);
}

console.log(`产物校验通过：${ARTIFACT}（v${pkg.version}，${menuCount} 个菜单项）`);
