import { isQQTrackId } from '@/utils/trackSource';

const tracks = new Map();
const pending = new Map();
const TRACK_TTL = 15 * 60 * 1000;
const TRACK_LIMIT = 500;

export function qqSearchTerm(input) {
  return /^qq\s*[:：](.*)$/i.exec(input.trim())?.[1].trim() ?? null;
}

function songMid(id) {
  return isQQTrackId(id) ? id.slice(3) : null;
}

export function getQQSongUrl(id) {
  const mid = songMid(id);
  return mid ? `https://y.qq.com/n/ryqq/songDetail/${mid}` : '';
}

function request(command, args) {
  const key = JSON.stringify([command, args]);
  if (pending.has(key)) return pending.get(key);
  const task = Promise.resolve()
    .then(() => {
      const core = window.__TAURI__?.core;
      if (!core?.invoke) throw new Error('请在桌面客户端中使用 QQ 音乐');
      return core.invoke(command, args);
    })
    .catch(error => {
      throw error instanceof Error ? error : new Error(String(error));
    })
    .finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

function remember(track) {
  if (!track?.id || !track.dt) return;
  tracks.delete(track.id);
  if (tracks.size >= TRACK_LIMIT) tracks.delete(tracks.keys().next().value);
  tracks.set(track.id, { track, expires: Date.now() + TRACK_TTL });
}

export async function searchQQTracks(keyword, limit = 40, offset = 0) {
  const term = keyword.trim();
  if (!term) return [];
  const result = await request('qq_search', { keyword: term, limit, offset });
  result.forEach(remember);
  return result;
}

export async function getQQTrack(id) {
  const mid = songMid(id);
  if (!mid) return null;
  const cached = tracks.get(id);
  if (cached?.expires > Date.now()) return cached.track;
  const track = await request('qq_track', { mid });
  remember(track);
  return track;
}

export async function getQQAudio(track) {
  const mid = songMid(track?.id);
  return mid ? request('qq_audio', { mid }) : null;
}

export async function getQQLyrics(id) {
  const mid = songMid(id);
  return mid ? request('qq_lyrics', { mid }) : { lrc: { lyric: '' } };
}
