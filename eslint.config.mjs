// P1 最小静态门禁：零第三方 ESLint 规则包，仅启用与运行时正确性强相关的核心规则。
// 浏览器端 client/src 使用宿主注入的 React/window 等全局对象，因此不开 no-undef；语法与未使用变量仍会检查。
export default [
  {
    ignores: ['node_modules/**', 'client.js', 'client/src/05-dict.js', 'test/fixtures/**'],
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      'no-dupe-keys': 'error',
      'no-unreachable': 'error',
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-unsafe-negation': 'error',
    },
  },
  {
    // 生产源码（Host 侧 + 构建脚本）启用未使用变量检查；client/src 由宿主注入大量上下文解构，交由构建检查兜底。
    files: ['index.js', 'lib/**/*.js', 'scripts/**/*.mjs'],
    rules: {
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
    },
  },
];
