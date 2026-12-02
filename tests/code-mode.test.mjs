import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { moduleContents } from '../scripts/bun-sea-extract.mjs';
import { patchSplitEsm } from '../scripts/esm-split-patch.mjs';

const { replTransform } = createRequire(import.meta.url)('../templates/bun-transpiler-compat.cjs');

test('E11 and E13 require each runtime check on 2.1.334', async t => {
  const fixture = await readFile(new URL('./fixtures/headless-channel.js', import.meta.url), 'utf8');
  const modeSwitch = 'function notice(){return enabled()&&isBun()&&networkLocked()&&engineOk()}';
  const compile = 'function compile(){if(!runtime())return metric("workflow_compile","unsupported_runtime"),{ok:false}}';
  for (const [name, mode, workflow, error] of [
    ['all anchors', modeSwitch, compile],
    ['missing Code Mode anchor', '', compile, /E11: expected one Code Mode runtime check each/],
    ['missing Workflow anchor', modeSwitch, '', /E13: expected one Workflow runtime check per site/],
  ]) {
    await t.test(name, async t => {
      const extractDir = await mkdtemp(join(tmpdir(), 'cc-code-mode-'));
      t.after(() => rm(extractDir, { recursive: true, force: true }));
      const entryPath = join(extractDir, 'cli.js');
      await writeFile(entryPath, `// Version: 2.1.334
        import { runtime as isBun } from './runtime.js';
        function active(){if(enabled()){if(!isBun()||!optedIn())return false;return isEngineCheckDone()}}
        function prime(){if(enabled()){if(isBun()&&check())return doesEngineResultHold(engineCheckResult())}}
        function engineOk(){return 'primeReplEngineCheck'}
        function networkLocked(){return state().commandNetworkListsOffered}
        function admit(){if(!isBun())return 'unsupported_runtime'}
        function warmup(){if(!isBun()||disabled())return true;return !flag('tengu_workflows_enabled')}
        function available(){if(!isBun())return {available:false,defaultOn:false};return flag('tengu_workflows_enabled')}
        ${mode}
        ${fixture}`);
      const compilerPath = join(extractDir, 'compiler.js');
      await writeFile(compilerPath, `import { runtime } from './runtime.js'; ${workflow}`);
      await writeFile(join(extractDir, 'runtime.js'), 'function runtime(){return process.versions?.bun!==void 0} export {runtime};');
      const patch = patchSplitEsm({ extractDir, entryPath });
      if (error) return assert.rejects(patch, error);
      const stats = await patch;
      assert.deepEqual(stats.codeModeRuntime, { active: 1, prime: 1, switch: 1 });
      assert.deepEqual(stats.workflowRuntime, { admission: 1, warmup: 1, availability: 1, compile: 1 });
      const patched = await readFile(entryPath, 'utf8');
      assert.equal(patched.match(/isBun\(\)\|\|typeof process\.versions\.bun!=="string"&&/g)?.length, 3);
      assert.equal(patched.match(/isBun\(\)\|\|typeof process\.versions\.bun!=="string"\)/g)?.length, 3);
      assert.match(await readFile(compilerPath, 'utf8'), /runtime\(\)\|\|typeof process\.versions\.bun!=="string"\)/);
    });
  }
});

test('replMode envelope keeps bindings across calls and returns the last expression', async () => {
  const context = vm.createContext({ setTimeout, fetchPair: async () => ({ a: 1, b: [2, { c: 3 }] }) });
  const run = async (code) => {
    const value = (await vm.runInContext(replTransform(code), context))?.value;
    return value === undefined ? value : JSON.parse(JSON.stringify(value));
  };
  const calls = [
    ['1+1', 2],
    ['const x = 40; let y; var z = 1; x + 1', 41],
    ['x + z', 41],
    ['const { a, b: [first, { c = 0, d = 9 }], ...rest } = await fetchPair(); [a, first, c, d, rest]', [1, 2, 3, 9, {}]],
    ['const [p, , ...more] = [1, 2, 3, 4]; ({ p, more })', { p: 1, more: [3, 4] }],
    ['[a, first, c, d, p, more.length]', [1, 2, 3, 9, 1, 2]],
    ['const t = twice(4)\nfunction twice(n) { return n * 2 }\nt', 8],
    ['class Box { constructor(v) { this.v = v } }\nnew Box(twice(x)).v', 80],
    ['await new Promise((r) => setTimeout(r, 1)); x', 40],
    ['const done = 1', undefined],
  ];
  for (const [code, expected] of calls) assert.deepEqual(await run(code), expected, code);
  assert.match(replTransform('const { a } = f()\nlet [b] = g()\na + b'), /^var a, b;\n\(async \(\) => \{/);
});

test('UTF-16LE text assets are written as UTF-8', () => {
  const text = '# Title — ×2\n';
  const asset = moduleContents({ encoding: 'utf8', contents: Buffer.from(text, 'utf16le') });
  assert.equal(asset.toString('utf8'), text);
  const utf8 = Buffer.from(text, 'utf8');
  assert.equal(moduleContents({ encoding: 'utf8', contents: utf8 }), utf8);
  assert.equal(moduleContents({ encoding: 'binary', contents: Buffer.from(text, 'utf16le') }).length, text.length * 2);
});
