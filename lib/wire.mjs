// 分片 TCP 流重组：分片边界没有消息含义，按换行分隔还原 JSON 记录。
// 处理跨分片的不完整 UTF-8 字节（TextDecoder stream 模式）。

export function decodeSessions(sessions) {
  return sessions.map(chunks => {
    const decoder = new TextDecoder('utf-8');
    const text = chunks.map(c => decoder.decode(Buffer.from(c, 'hex'), { stream: true })).join('') + decoder.decode();
    return text
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => JSON.parse(line));
  });
}

// 从报文流中提取原始事件（{channel, session, record} 解包为 record）。
export function recordsFromWire(sessions) {
  const out = [];
  for (const messages of decodeSessions(sessions)) {
    for (const m of messages) out.push(m);
  }
  return out.map(m => ({ ...m.record, _channel: m.channel, _session: m.session }));
}
