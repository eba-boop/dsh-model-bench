#!/usr/bin/env node
/**
 * 客户端构建脚本（P2）：
 * - 从 locale/zh.json、locale/en.json 的 ui 字段生成唯一词典源 client/src/05-dict.js；
 * - 按文件名顺序把所有模块拼接进 entry.template.js，输出仓库根目录 client.js；
 * - 使用 esbuild（仅 devDependency）做语法降级与压缩，运行时仍零依赖；
 * - --check 只做一致性校验，不修改任何文件，不一致时以非零码退出。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = join(ROOT, 'client', 'src');
const DICT_FILE = join(SRC_DIR, '05-dict.js');
const TEMPLATE_FILE = join(SRC_DIR, 'entry.template.js');
const OUTPUT_FILE = join(ROOT, 'client.js');
const TEMPLATE_NAME = 'entry.template.js';
const DICT_NAME = '05-dict.js';
const MARKER = '/* __CLIENT_MODULES__ */';

function readUi(lang) {
  const file = join(ROOT, 'locale', `${lang}.json`);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  if (!data.ui || typeof data.ui !== 'object' || Array.isArray(data.ui)) {
    throw new Error(`${file} 缺少 ui 对象`);
  }
  return data.ui;
}

/** 唯一词典来源：由 locale/*.json 的 ui 对象生成，不允许手写。 */
function generateDictSource() {
  const zh = readUi('zh');
  const en = readUi('en');
  return [
    '/* 自动生成：请勿手改；运行 npm run build:client 会从 locale/zh.json、locale/en.json 的 ui 字段刷新。 */',
    `const FALLBACK_ZH = ${JSON.stringify(zh, null, 2)};`,
    '',
    `const FALLBACK_EN = ${JSON.stringify(en, null, 2)};`,
    '',
  ].join('\n');
}

function indent(text, spaces = 4) {
  const pad = ' '.repeat(spaces);
  return text.split('\n').map((line) => (line === '' ? '' : `${pad}${line}`)).join('\n');
}

function assemble(dictSource) {
  const template = readFileSync(TEMPLATE_FILE, 'utf8').replace(/\r\n/g, '\n');
  if (!template.includes(MARKER)) throw new Error(`${TEMPLATE_NAME} 缺少占位符 ${MARKER}`);
  const names = readdirSync(SRC_DIR)
    .filter((name) => name.endsWith('.js') && name !== TEMPLATE_NAME)
    .sort();
  if (!names.includes(DICT_NAME)) throw new Error(`缺少 ${DICT_NAME}`);
  // 注册表与词典保持 factory 顶层可见；其余模块各自放进一个块作用域，避免多个模块导出的
  // `const { fmtScore, ... } = __clientUse(...)` 在同一个作用域里重名。模块工厂闭包仍能捕获各自块内的绑定。
  const globalModules = new Set(['00-registry.js', DICT_NAME]);
  const blocks = names.map((name) => {
    const raw = name === DICT_NAME ? dictSource : readFileSync(join(SRC_DIR, name), 'utf8');
    const source = raw.replace(/\r\n/g, '\n').replace(/\n+$/g, '');
    const body = globalModules.has(name)
      ? indent(source, 4)
      : `    {\n${indent(source, 8)}\n    }`;
    return `/* ---- ${name} ---- */\n${body}`;
  });
  const output = template.replace(MARKER, () => blocks.join('\n\n'));
  return output.endsWith('\n') ? output : `${output}\n`;
}

/** esbuild 构建：目标 ES2020，压缩标识符/空白，保留字符串字面量（词典与界面文案需要原样存在）。 */
function buildOutput(dictSource) {
  const source = assemble(dictSource);
  return transformSync(source, { loader: 'js', target: 'es2020', minify: true, legalComments: 'none', charset: 'utf8' }).code;
}

const check = process.argv.includes('--check');
const dictSource = generateDictSource();

if (check) {
  const currentDict = existsSync(DICT_FILE) ? readFileSync(DICT_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
  if (currentDict !== dictSource) {
    console.error('client/src/05-dict.js 与 locale/*.json 不一致，请运行: npm run build:client');
    process.exit(1);
  }
  const expectedBuilt = buildOutput(dictSource);
  const actual = existsSync(OUTPUT_FILE) ? readFileSync(OUTPUT_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
  if (actual !== expectedBuilt) {
    console.error('client.js 与 client/src 不一致，请运行: npm run build:client');
    process.exit(1);
  }
  console.log('client build is up to date');
} else {
  writeFileSync(DICT_FILE, dictSource, 'utf8');
  const built = buildOutput(dictSource);
  writeFileSync(OUTPUT_FILE, built, 'utf8');
  const count = readdirSync(SRC_DIR).filter((name) => name.endsWith('.js') && name !== TEMPLATE_NAME).length;
  console.log(`built client.js from ${count} modules with esbuild (${Buffer.byteLength(built)} bytes)`);
}
