import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readInput as readBundleInput } from './src/bundle.mjs';

// 旧入口保持原签名；实现委托给带 SHA-256 校验的资料包读取。
export async function readInput(folder = 'fixtures') {
  return readBundleInput(folder);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const input = await readInput(process.argv[2]);
  console.log(JSON.stringify({ bytes: input.source.length, fields: Object.keys(input.records).sort() }));
}
