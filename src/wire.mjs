// 换行分隔 JSON 的分片重组：分片边界没有消息含义，按 0x0A 切分完整行。
// 同一份重组器同时服务旧的回环报文和新装夹事件流。

export function reassemble(chunks, encoding = 'hex') {
  const bytes = Buffer.concat(chunks.map((c) => Buffer.from(c, encoding)));
  const text = bytes.toString('utf8');
  const records = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    records.push(JSON.parse(line));
  }
  return records;
}

// 从已接收的字节流增量解析（TCP 场景），返回完整记录与残余半包
export function frameStream() {
  let buffer = '';
  return {
    push(chunk) {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop();
      return lines.filter((l) => l.trim()).map((l) => JSON.parse(l));
    },
    flush() {
      const tail = buffer.trim() ? [JSON.parse(buffer)] : [];
      buffer = '';
      return tail;
    },
  };
}

// 把事件列表编码为若干十六进制分片（测试夹具生成用）
export function encodeSessions(recordsPerSession, { chunkSize = 24 } = {}) {
  return recordsPerSession.map((records) => {
    const text = records.map((r) => JSON.stringify(r)).join('\n') + '\n';
    const hex = Buffer.from(text, 'utf8').toString('hex');
    const chunks = [];
    for (let i = 0; i < hex.length; i += chunkSize * 2) chunks.push(hex.slice(i, i + chunkSize * 2));
    return chunks;
  });
}
