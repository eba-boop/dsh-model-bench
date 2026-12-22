/** 客户端模块注册表：所有源文件拼接进同一个 factory 作用域，用注册表避免顶层命名冲突。 */
const __clientModules = new Map();
function __clientDef(name, factory) {
  if (__clientModules.has(name)) throw new Error('client module duplicated: ' + name);
  __clientModules.set(name, factory);
}
function __clientUse(name) {
  const factory = __clientModules.get(name);
  if (!factory) throw new Error('client module missing: ' + name);
  return factory();
}
