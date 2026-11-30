// 资料包读取：manifest.json 保存原件 SHA-256，字节不符即拒绝。
// 兼容旧 fixtures（program.txt + records.json）与新的多文件包。

import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export async function readBundle(folder) {
  const manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'));
  const files = {};
  for (const [name, digest] of Object.entries(manifest)) {
    const bytes = await readFile(join(folder, name));
    if (createHash('sha256').update(bytes).digest('hex') !== digest) {
      throw new Error('资料原始字节与清单不符 ' + name);
    }
    files[name] = bytes;
  }
  return { manifest, files };
}

// 旧入口签名保持不变：返回 {source: Buffer, records: object}
export async function readInput(folder = 'fixtures') {
  const bundle = await readBundle(folder);
  return {
    source: bundle.files['program.txt'],
    records: JSON.parse(bundle.files['records.json'].toString('utf8')),
  };
}
