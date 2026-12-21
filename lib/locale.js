/**
 * 界面词典：唯一来源是包内的 locale/zh.json 与 locale/en.json 的 `ui` 字段（`meta` 给宿主插件列表用）。
 * Host 读取后随 GET /settings 下发，客户端不再内联整套中文/英文字典；启动期只保留少量兜底键。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 支持的界面语言（与 locale/*.json 一一对应）。 */
export const LOCALE_IDS = ['zh', 'en'];

const HERE = dirname(fileURLToPath(import.meta.url));
const LOCALE_DIR = join(dirname(HERE), 'locale');

/**
 * 读取 locale/<id>.json 的 ui 字段，返回 { zh: {...}, en: {...} }。
 * 某个文件缺失或损坏时该语言退化为空对象（不抛错，避免拖垮设置接口），并在结果里记下错误。
 */
export function loadLocaleDictionaries(dir = LOCALE_DIR, logger = null) {
  const result = {};
  const errors = [];
  for (const id of LOCALE_IDS) {
    try {
      const raw = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8'));
      const ui = raw && typeof raw.ui === 'object' && raw.ui !== null ? raw.ui : {};
      result[id] = Object.fromEntries(Object.entries(ui).map(([key, value]) => [key, String(value)]));
    } catch (error) {
      result[id] = {};
      errors.push(`${id}.json: ${error?.message ?? error}`);
    }
  }
  if (errors.length) {
    try { (logger ?? console)?.warn?.(`[dsh-model-bench] 读取界面词典失败：${errors.join('；')}`); } catch { /* 日志不可用 */ }
  }
  return errors.length ? Object.assign(result, { errors }) : result;
}

/**
 * 只取 ui 字段。每次调用都重新读盘（两个几十 KB 的 JSON，开销可忽略）：
 * 之前做了进程级缓存，结果是词典文件新增键之后，已经在跑的宿主进程仍下发旧词典，
 * 新功能（任务适配等）的文案全部回退成键名——必须重新读盘才能让热更新生效。
 */
export function uiDictionaries() {
  return loadLocaleDictionaries();
}
