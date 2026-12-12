import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const frontend = new URL('..', import.meta.url).pathname;

// 冷开档案页只查询和重下既有结轮回执时，定位复检（source-map 解析）的脚本不应下发。
test('档案页仅查询既有回执时不加载定位复检脚本，实际补检仍可按需加载', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'archive-lazy-build-'));
  try {
    execFileSync(process.execPath, [join(frontend, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', outDir, '--emptyOutDir'], {
      cwd: frontend,
      stdio: 'pipe',
    });
    const assets = join(outDir, 'assets');
    const chunks = new Map(
      readdirSync(assets).filter(name => name.endsWith('.js')).map(name => [name, readFileSync(join(assets, name), 'utf8')]),
    );
    const locate = [...chunks].find(([, code]) => code.includes('originalPositionFor'));
    assert.ok(locate, '构建产物中应存在定位复检脚本块');
    const [locateName] = locate;

    const html = readFileSync(join(outDir, 'diagnostic-archive.html'), 'utf8');
    assert.ok(!html.includes(locateName), '档案页不应预加载定位复检脚本块');

    // 从档案页入口出发，静态依赖闭包中不应出现定位复检脚本块。
    const referenced = [...html.matchAll(/(?:src|href)="\/assets\/([^"]+\.js)"/g)].map(match => match[1]);
    assert.ok(referenced.length > 0, '档案页应有入口脚本');
    const staticImports = code => [...code.matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g)].map(match => match[1]);
    const seen = new Set();
    const queue = [...referenced];
    while (queue.length) {
      const name = queue.shift();
      if (seen.has(name)) continue;
      seen.add(name);
      const code = chunks.get(name);
      assert.ok(code, `档案页静态依赖 ${name} 应存在`);
      queue.push(...staticImports(code));
    }
    assert.ok(!seen.has(locateName), '档案页静态依赖闭包不应包含定位复检脚本块');

    // 实际补检路径仍应能按需加载定位复检脚本块（动态引用存在于某个块中）。
    const dynamicallyReferenced = [...chunks.values()].some(code => code.includes(`./${locateName}`));
    assert.ok(dynamicallyReferenced, '定位复检脚本块应保留动态加载入口');
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
