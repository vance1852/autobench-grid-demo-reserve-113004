// 重新生成资料目录的 SHA-256 清单（program.txt、records.json）。
// 用法：node tools/make-manifest.mjs fixtures [fixtures2 ...]

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

for (const folder of process.argv.slice(2)) {
  const manifest = {};
  for (const name of ['program.txt', 'records.json']) {
    const bytes = await readFile(join(folder, name));
    manifest[name] = createHash('sha256').update(bytes).digest('hex');
  }
  await writeFile(join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log('已更新', join(folder, 'manifest.json'));
}
