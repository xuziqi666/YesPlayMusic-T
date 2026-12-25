import store from '@/store';
import { watch } from 'vue';
import request from '@/utils/request';
import { getCookie } from '@/utils/auth';
import { mapTrackPlayableStatus } from '@/utils/common';
import { LEVEL_TO_BR, resolveQualityLevel } from '@/utils/audioFormat';
import { loadLocalMusicState } from '@/utils/localMusicClient';
import { powerState } from '@/utils/powerState';
import { getQQLyrics, getQQTrack } from '@/utils/qqMusic';
import {
  isLocalTrackId,
  isNeteaseTrackId,
  isQQTrackId,
} from '@/utils/trackSource';
import {
  cacheTrackDetailsBulk,
  getTrackDetailFromCache,
  cacheLyric,
  getLyricFromCache,
  getCacheClearEpoch,
} from '@/utils/db';

/**
 * 获取音乐 url
 * 优先请求 /api/song/url/v1（按 standard / higher / exhigh / lossless / hires 标准 level），
 * 若接口异常或未返回有效播放链接，再回退旧接口 /song/url。
 * !!!未登录状态返回试听片段(返回字段包含被截取的正常歌曲的开始时间和结束时间)
 * @param {string|number} id - 音乐的 id，例如 id=405998841,33894312
 * @param {string|number|null} [levelOverride] - 可选覆盖音质/level（用于降级重试）
 */
export async function getMP3(id, levelOverride = null) {
  if (!String(id).split(',').every(isNeteaseTrackId)) return { data: [] };
  const level = resolveQualityLevel(
    levelOverride ?? store.state.settings?.musicQuality ?? 'auto'
  );
  const fallbackBr = LEVEL_TO_BR[level] || '320000';

  try {
    const res = await request({
      url: '/song/url/v1',
      method: 'get',
      params: {
        id,
        level,
      },
    });
    if (
      Array.isArray(res?.data) &&
      res.data.some(item => item && typeof item.url === 'string' && item.url)
    ) {
      return res;
    }
  } catch (err) {
    console.warn(
      `[track.js] /song/url/v1 请求失败(level=${level})，回退旧 /song/url`,
      err
    );
  }

  return request({
    url: '/song/url',
    method: 'get',
    params: {
      id,
      br: fallbackBr,
    },
  });
}

const TRACK_DETAIL_TTL_MS = 15 * 60 * 1000;
const trackDetailRequests = new Map();

/**
 * 获取歌曲详情（带 TTL 缓存与并发请求去重，缓存新鲜时跳过冗余网络请求）
 * @param {string|number} ids - 音乐 id, 例如 ids=405998841,33894312
 */
export function getTrackDetail(ids) {
  const orderedIds = String(ids ?? '')
    .split(',')
    .map(id => id.trim())
    .filter(Boolean);
  if (!orderedIds.length) return Promise.resolve({ songs: [], privileges: [] });
  if (orderedIds.every(isNeteaseTrackId)) return getNeteaseDetails(orderedIds);
  return getMixedDetails(orderedIds);
}

async function getLocalDetails(ids) {
  const library = store.state.localMusic;
  if (!library.loaded && !library.tracks.length) {
    await loadLocalMusicState(store, { setLoading: true });
  }
  const tracks = store.state.localMusic.tracks;
  if (ids.size === 1) return [tracks.find(track => ids.has(track.id))];
  return tracks.filter(track => ids.has(track.id));
}

async function getQQDetails(ids) {
  // QQ 的公开详情接口一次查询一首，恢复长队列时限制并发数。
  const tracks = [];
  for (let i = 0; i < ids.length; i += 4) {
    const batch = ids.slice(i, i + 4);
    const results = await Promise.all(
      batch.map(id => getQQTrack(id).catch(() => null))
    );
    tracks.push(...results);
  }
  return tracks;
}

async function getMixedDetails(orderedIds) {
  const uniqueIds = [...new Set(orderedIds)];
  const netease = uniqueIds.filter(isNeteaseTrackId);
  const local = uniqueIds.filter(isLocalTrackId);
  const qq = uniqueIds.filter(isQQTrackId);
  const [online, files, qqSongs] = await Promise.all([
    netease.length ? getNeteaseDetails(netease).catch(() => null) : null,
    local.length ? getLocalDetails(new Set(local)) : [],
    getQQDetails(qq),
  ]);
  // 不同来源独立失败，按原队列顺序恢复成功项，包括重复曲目。
  const byId = new Map();
  for (const song of [...(online?.songs || []), ...files, ...qqSongs]) {
    if (song?.id != null) byId.set(String(song.id), song);
  }
  return {
    songs: orderedIds.map(id => byId.get(id)).filter(Boolean),
    privileges: online?.privileges || [],
  };
}

function getNeteaseDetails(idsInArray) {
  const idsStr = idsInArray.join(',');
  const clearEpoch = getCacheClearEpoch();
  const pending = trackDetailRequests.get(idsStr);
  if (pending && pending.clearEpoch === clearEpoch) {
    return pending.promise;
  }

  const fetchLatest = () =>
    request({
      url: '/song/detail',
      method: 'get',
      params: { ids: idsStr },
    }).then(data => {
      // 接口可能通过 HTTP 200 返回业务错误。保留空数组给现有调用方，并让分页可以区分失败和空页。
      if (
        !Array.isArray(data?.songs) ||
        (data.code != null && data.code !== 200)
      ) {
        return {
          ...data,
          songs: [],
          error: data?.msg || data?.message || '歌曲详情加载失败',
        };
      }
      const privilegeById = new Map(
        (data.privileges || []).filter(Boolean).map(item => [item.id, item])
      );
      cacheTrackDetailsBulk(data.songs, privilegeById, clearEpoch);
      data.songs = mapTrackPlayableStatus(data.songs, data.privileges);
      return data;
    });

  const promise = getTrackDetailFromCache(idsInArray)
    .catch(() => undefined)
    .then(result => {
      if (result) {
        result.songs = mapTrackPlayableStatus(result.songs, result.privileges);
        if (Date.now() - (result.updateTime || 0) >= TRACK_DETAIL_TTL_MS) {
          fetchLatest().catch(() => {});
        }
        return result;
      }
      return fetchLatest();
    })
    .finally(() => {
      if (trackDetailRequests.get(idsStr)?.promise === promise) {
        trackDetailRequests.delete(idsStr);
      }
    });

  trackDetailRequests.set(idsStr, { promise, clearEpoch });
  return promise;
}

const LYRIC_MEM_CACHE_MAX = 32;
const lyricMemCache = new Map();
const lyricRequests = new Map();
const LYRIC_TTL_MS = 15 * 60 * 1000;
const EMPTY_LYRIC_TTL_MS = 30_000;
const hasLyrics = result =>
  Boolean(result?.yrc?.lyric || result?.lrc?.lyric || result?.tlyric?.lyric);
const lyricTtl = result =>
  hasLyrics(result) ? LYRIC_TTL_MS : EMPTY_LYRIC_TTL_MS;

function lyricMemoryLimit() {
  if (powerState.level >= 2) return 4;
  if (powerState.level === 1) return 8;
  return LYRIC_MEM_CACHE_MAX;
}

function rememberLyric(id, data, clearEpoch, updateTime = Date.now()) {
  if (id == null || !data) return;
  if (clearEpoch !== getCacheClearEpoch()) return;
  const key = String(id);
  const limit = lyricMemoryLimit();
  if (lyricMemCache.has(key)) {
    lyricMemCache.delete(key);
  } else if (lyricMemCache.size >= limit) {
    const firstKey = lyricMemCache.keys().next().value;
    lyricMemCache.delete(firstKey);
  }
  lyricMemCache.set(key, { data, updateTime, clearEpoch });
}

function trimLyricMemoryCache(maxEntries = LYRIC_MEM_CACHE_MAX) {
  const limit = Math.max(
    0,
    Math.min(LYRIC_MEM_CACHE_MAX, Number(maxEntries) || 0)
  );
  while (lyricMemCache.size > limit) {
    const firstKey = lyricMemCache.keys().next().value;
    lyricMemCache.delete(firstKey);
  }
}

watch(
  () => powerState.level,
  () => {
    trimLyricMemoryCache(lyricMemoryLimit());
  }
);

/** 同步读取内存歌词缓存，供全屏歌词首次挂载第 0 帧即确定有词/无词布局，杜绝横向跳动 */
export function peekLyricCache(id) {
  if (id == null) return null;
  const entry = lyricMemCache.get(String(id));
  return entry?.clearEpoch === getCacheClearEpoch() ? entry.data : null;
}

/**
 * 获取歌词
 * 说明 : 调用此接口 , 传入音乐 id 可获得对应音乐的歌词 ( 不需要登录 )
 * @param {number|string} id - 音乐 id
 */
export function getLyric(id, { reloadLocal = false } = {}) {
  const key = String(id);
  const local = isLocalTrackId(id);
  const clearEpoch = getCacheClearEpoch();
  const pending = lyricRequests.get(key);
  if (pending?.clearEpoch === clearEpoch && !(local && reloadLocal)) {
    return pending.result;
  }
  const entry = local ? undefined : lyricMemCache.get(key);
  const memory = entry?.clearEpoch === clearEpoch ? entry : undefined;
  if (memory && Date.now() - memory.updateTime < lyricTtl(memory.data)) {
    rememberLyric(id, memory.data, clearEpoch, memory.updateTime);
    return Promise.resolve(memory.data);
  }

  const fetchLatest = async () => {
    const empty = { code: 200, lrc: { lyric: '' } };
    if (local) {
      const result = process.env.IS_TAURI
        ? await request({
            baseURL: '',
            url: '/local/lyric',
            method: 'get',
            params: { id },
            headers: reloadLocal ? { 'Cache-Control': 'no-cache' } : undefined,
          }).catch(() => empty)
        : empty;
      if (lyricRequests.get(key)?.result === resultPromise) {
        rememberLyric(id, result || empty, clearEpoch);
      }
      return result || empty;
    }
    if (isQQTrackId(id)) {
      const result = (await getQQLyrics(id).catch(() => null)) || empty;
      rememberLyric(id, result, clearEpoch);
      if (hasLyrics(result)) cacheLyric(id, result, clearEpoch);
      return result;
    }
    if (!isNeteaseTrackId(id)) return empty;
    let result = await request({
      url: '/lyric/new',
      method: 'get',
      params: { id },
    }).catch(() => null);
    if (!hasLyrics(result)) {
      result = await request({
        url: '/lyric',
        method: 'get',
        params: { id },
      }).catch(() => null);
    }
    result ||= empty;
    rememberLyric(id, result, clearEpoch);
    if (hasLyrics(result)) cacheLyric(id, result, clearEpoch);
    return result;
  };

  let backgroundRefresh;
  const load = async () => {
    if (local) return fetchLatest();
    const cached =
      memory ||
      (await getLyricFromCache(id)
        .then(
          record =>
            record && { data: record.lyrics, updateTime: record.updateTime }
        )
        .catch(() => undefined));
    if (clearEpoch === getCacheClearEpoch() && hasLyrics(cached?.data)) {
      rememberLyric(id, cached.data, clearEpoch, cached.updateTime);
      if (Date.now() - cached.updateTime >= LYRIC_TTL_MS) {
        backgroundRefresh = fetchLatest().catch(() => {});
      }
      return cached.data;
    }
    return fetchLatest();
  };

  const forgetRequest = () => {
    if (lyricRequests.get(key)?.result === resultPromise)
      lyricRequests.delete(key);
  };
  const resultPromise = Promise.resolve()
    .then(load)
    .finally(() => {
      if (backgroundRefresh) {
        backgroundRefresh.then(forgetRequest);
      } else {
        forgetRequest();
      }
    });
  lyricRequests.set(key, { result: resultPromise, clearEpoch });
  return resultPromise;
}

/**
 * 喜欢音乐
 * 说明 : 调用此接口 , 传入音乐 id, 可喜欢该音乐
 * - id - 歌曲 id
 * - like - 默认为 true 即喜欢 , 若传 false, 则取消喜欢
 * @param {Object} params
 * @param {number} params.id
 * @param {boolean=} [params.like]
 */
export function likeATrack(params) {
  return request({
    url: '/like',
    method: 'get',
    params: {
      ...params,
      timestamp: Date.now(),
    },
  });
}

/**
 * 听歌打卡
 * 说明 : 调用此接口 , 传入音乐 id, 来源 id，歌曲时间 time，更新听歌排行数据
 * - id - 歌曲 id
 * - sourceid - 歌单或专辑 id
 * - time - 歌曲播放时间,单位为秒
 * @param {Object} params
 * @param {number} params.id
 * @param {number} params.sourceid
 * @param {number=} params.time
 */
function buildLoopbackCookieFallback() {
  const pairs = [];
  for (const key of ['MUSIC_U', '__csrf', 'NMTID', 'JSESSIONID-WYYY']) {
    const val = getCookie(key);
    if (val) pairs.push(`${key}=${val}`);
  }
  return pairs.join('; ');
}

function getProxyUrlForScrobble() {
  const proxy = store.state.settings?.proxyConfig || {};
  if (
    ['HTTP', 'HTTPS'].includes(proxy.protocol) &&
    proxy.server &&
    proxy.port
  ) {
    return `${proxy.protocol}://${proxy.server}:${proxy.port}`;
  }
  return '';
}

function buildScrobblePostBody(params) {
  return {
    ...params,
    id: Number(params.id) || 0,
    sourceid: params.sourceid != null ? String(params.sourceid) : '',
    time: Number(params.time) || 0,
    total: Number(params.total) || 0,
    bitrate: Number(params.bitrate) || 0,
    fee: Number(params.fee) || 0,
    vipType: params.vipType != null ? String(params.vipType) : '',
    cookie: buildLoopbackCookieFallback(),
    proxy: getProxyUrlForScrobble(),
  };
}

export function scrobble(params) {
  if (process.env.IS_TAURI) {
    return request({
      baseURL: '',
      url: '/scrobble-eapi',
      method: 'post',
      data: buildScrobblePostBody(params),
    });
  }
  const query = {
    ...params,
    timestamp: new Date().getTime(),
  };
  return request({
    url: '/scrobble',
    method: 'get',
    params: query,
  });
}

export function scrobbleBeacon(params) {
  if (
    !process.env.IS_TAURI ||
    typeof navigator === 'undefined' ||
    typeof navigator.sendBeacon !== 'function'
  ) {
    return false;
  }
  try {
    const blob = new Blob([JSON.stringify(buildScrobblePostBody(params))], {
      type: 'application/json',
    });
    return navigator.sendBeacon('/scrobble-eapi', blob);
  } catch (_) {
    return false;
  }
}
