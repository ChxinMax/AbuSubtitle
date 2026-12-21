// 对拍测试的前端侧输出：把 fixture 逐用例跑 karaoke-timing.js，输出 JSON 到 stdout。
// 由 test_parity.py 调用，不直接运行。
import { readFileSync } from 'node:fs';
import { karaTiming, remapSyllablesForDelay } from '../../frontend/src/karaoke-timing.js';

const cases = JSON.parse(readFileSync(new URL('./fixtures/karaoke-cases.json', import.meta.url), 'utf8'));
const out = cases.map((c) => {
  const kt = karaTiming(c.sub, c.style);
  return { name: c.name, kt };
});
process.stdout.write(JSON.stringify(out));
