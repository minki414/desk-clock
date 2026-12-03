const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const rendererDir = path.join(__dirname, '..', 'src', 'renderer');

function cssFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return cssFiles(file);
    return entry.isFile() && file.endsWith('.css') ? [file] : [];
  });
}

function rules(css) {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (source[i] === '}') {
      depth--;
      if (depth === 0) {
        const header = source.slice(0, start).slice(source.lastIndexOf('}', start - 1) + 1).trim();
        const body = source.slice(start + 1, i);
        if (/^@keyframes\b/i.test(header) || /^@-webkit-keyframes\b/i.test(header)) continue;
        if (header.startsWith('@')) found.push(...rules(body));
        else found.push({ selector: header, body });
      }
    }
  }
  return found;
}

function infiniteAnimationViolations(file, css) {
  return rules(css).filter(({ selector, body }) => {
    const infiniteAnimation = /(?:^|;)\s*(?:animation|animation-iteration-count)\s*:[^;]*\binfinite\b/i;
    return infiniteAnimation.test(body) && !selector.includes('t-ringing');
  }).map(({ selector }) => `${path.relative(rendererDir, file)}: ${selector}`);
}

test('무한 CSS 애니메이션은 타이머가 울릴 때만 허용한다', () => {
  const violations = cssFiles(rendererDir).flatMap((file) =>
    infiniteAnimationViolations(file, fs.readFileSync(file, 'utf8')));
  assert.deepEqual(violations, [], `무한 애니메이션 선택자를 확인하세요:\n${violations.join('\n')}`);
});

test('렌더러 JavaScript는 requestAnimationFrame을 사용하지 않는다', () => {
  const files = [];
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && file.endsWith('.js')) files.push(file);
    }
  }
  visit(rendererDir);
  const violations = files.filter((file) => /requestAnimationFrame/.test(fs.readFileSync(file, 'utf8')))
    .map((file) => path.relative(rendererDir, file));
  assert.deepEqual(violations, [], `requestAnimationFrame 사용 파일: ${violations.join(', ')}`);
});
