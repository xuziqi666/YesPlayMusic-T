// 网易云的历史队列中既有数字也有数字字符串。其他来源保留带前缀的原始 ID。
export function isNeteaseTrackId(id) {
  return typeof id === 'number'
    ? Number.isInteger(id) && id > 0
    : typeof id === 'string' && /^[1-9]\d*$/.test(id);
}

export function isNeteaseTrack(track) {
  return !track?._local && isNeteaseTrackId(track?.id);
}

export function isLocalTrackId(id) {
  return typeof id === 'string' && id.startsWith('local:');
}

export function isQQTrackId(id) {
  return typeof id === 'string' && /^qq:[A-Za-z0-9]{1,64}$/.test(id);
}

export function getTrackCover(track, size) {
  const pic = track?.al?.picUrl || track?.album?.picUrl || '';
  if (!isNeteaseTrack(track) || !/^https?:/i.test(pic)) return pic;
  return `${pic.replace(/^http:/, 'https:')}?param=${size}y${size}`;
}
