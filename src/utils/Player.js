import { getAlbum } from '@/api/album';
import { getArtist } from '@/api/artist';
import { trackScrobble, trackUpdateNowPlaying } from '@/api/lastfm';
import { fmTrash, personalFM } from '@/api/others';
import { getPlaylistDetail, intelligencePlaylist } from '@/api/playlist';
import {
  getLyric,
  getMP3,
  getTrackDetail,
  scrobble,
  scrobbleBeacon,
} from '@/api/track';
import store from '@/store';
import { isAccountLoggedIn } from '@/utils/auth';
import {
  cacheTrackSource,
  getSourceCacheVersion,
  getTrackSource,
  deleteTrackSource,
  migrateTrackSourceToBlob,
} from '@/utils/db';
import { isAndroidEnv, mobileState, syncAndroidPlayback } from '@/utils/mobile';
import { prewarmImage } from '@/utils/imageCache';
import { powerState, runForegroundCommand } from '@/utils/powerState';
import { lxResolveMusicUrl } from '@/utils/downloadClient';
import { getQQAudio } from '@/utils/qqMusic';
import {
  getTrackCover,
  isLocalTrackId,
  isNeteaseTrack,
  isNeteaseTrackId,
  isQQTrackId,
} from '@/utils/trackSource';
import {
  adoptLocalSlot,
  createAudioSlot,
  nativeRequest,
  retireOutgoingSlot,
} from '@/utils/nativeAudioSlot';
import { nativeOutput, setBrowserOutput } from '@/utils/audioOutput';
import { markRaw, shallowReactive } from 'vue';
import { decode as base642Buffer } from '@/utils/base64';

function shuffle(list) {
  const arr = Array.isArray(list) ? list.slice() : [];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
import audioEngine, { computeTrackNormalizationDb } from '@/utils/audioEngine';
import {
  LEVEL_DISPLAY_LABELS,
  LEVEL_TO_BR,
  detectAudioMagic,
  extToAudioMime,
  extractExtFromUrl,
  formatQualityBadge,
  getNextDowngradeLevel,
  mimeToAudioExt,
  normalizeExt,
  resolveQualityLevel,
  resolveTrackQualityLevel,
} from '@/utils/audioFormat';

const PLAY_PAUSE_FADE_DURATION = 200;
const PRELOAD_TRIGGER_ELAPSED_SEC = 8;
const PRELOAD_TRIGGER_REMAINING_SEC = 30;
const PRELOAD_URL_TTL_MS = 12 * 60 * 1000;
const LOAD_WATCHDOG_ONLINE_MS = 15000;
const LOAD_WATCHDOG_LOCAL_MS = 8000;
const MAX_CONSECUTIVE_FAILURES = 5;

// 使用轻量原生 HtmlAudioSlot 替代 Howler.js 及其私有连接池猴补丁：
// 每首曲目独占干净 `<audio>`，在写入 src 前按需预设 crossOrigin='anonymous'，以 canplay 判定就绪。
const isDesktopTray = () => process.env.IS_TAURI === true && !isAndroidEnv();

function localBadge(track) {
  return formatQualityBadge(
    'local',
    (track._bitrate || 0) * 1000,
    normalizeExt(track._ext)
  );
}

export { isLocalTrackId };

const ONLINE_SOURCE_ORDER = {
  netease: ['netease', 'lx', 'unm'],
  lx: ['lx', 'netease', 'unm'],
  unm: ['unm', 'netease', 'lx'],
};

const INDEX_IN_PLAY_NEXT = -1;

/** ytdl 可执行文件仅允许 PATH 中的 basename，拒绝路径/参数注入 */
function sanitizeYtDlExe(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  if (/[\\/]|\.\.|\s|["'|&;]/.test(s) || /^[a-zA-Z]:/.test(s)) return null;
  const base = s.replace(/\.exe$/i, '').toLowerCase();
  const allowed = ['yt-dlp', 'youtube-dl', 'yt-dlp_x86', 'yt-dlp_min'];
  return allowed.includes(base) ? s : null;
}

/**
 * @readonly
 * @enum {string}
 */
const UNPLAYABLE_CONDITION = {
  PLAY_NEXT_TRACK: 'playNextTrack',
  PLAY_PREV_TRACK: 'playPrevTrack',
};

const electron =
  process.env.IS_ELECTRON === true ? window.require('electron') : null;
const ipcRenderer =
  process.env.IS_ELECTRON === true ? electron.ipcRenderer : null;

function resolveAudioProxyUrl(url) {
  return url.startsWith('/audio-proxy?')
    ? new URL(url, window.location.origin).href
    : url;
}

function resolveBilibiliSource(track, url, from, cacheVersion) {
  const streaming =
    typeof url === 'string' &&
    (url.startsWith('/audio-proxy?') || /^https?:\/\//i.test(url));
  let sourceUrl = null;
  let buffer = null;
  let mime = 'audio/mp4';
  let ext = 'm4a';
  if (streaming) {
    sourceUrl = resolveAudioProxyUrl(url);
    ext = extractExtFromUrl(sourceUrl) || ext;
    mime = extToAudioMime(ext) || mime;
  } else {
    buffer = base642Buffer(url);
    const magic = detectAudioMagic(buffer);
    if (!magic.valid) return null;
    mime = magic.mime || mime;
    ext = magic.ext || ext;
  }
  if (store.state.settings.automaticallyCacheSongs) {
    cacheTrackSource(
      track,
      sourceUrl || `data:${mime};base64,${url}`,
      128000,
      from,
      {
        mime,
        ext,
        cacheVersion,
      }
    ).catch(() => {});
  }
  return { sourceUrl, buffer, mime, ext };
}

function unmSourcesWithoutBilibili() {
  const sources = String(store.state.settings.unmSource || '')
    .split(',')
    .map(source => source.trim().toLowerCase())
    .filter(source => source && source !== 'bilibili');
  if (isAndroidEnv()) return 'kugou';
  return sources.join(',') || 'pyncm,kugou,ytdl';
}

const delay = ms =>
  new Promise(resolve => {
    setTimeout(() => {
      resolve('');
    }, ms);
  });
const excludeSaveKeys = [
  '_playing',
  '_loadedTrack',
  'createdBlobRecords',
  '_loading',
  '_pendingTrackId',
  '_loadingStage',
  '_switchSeq',
  '_consecutiveFailures',
  '_loadWatchdog',
  '_pendingHowler',
  '_pendingBlobUrl',
  '_pendingContext',
  '_personalFMLoading',
  '_personalFMNextLoading',
  '_audioSourceMeta',
  '_trackQualityOverride',
  '_currentPlayContext',
  '_playRequestSeq',
  '_preloadedTrack',
  '_preloadSeq',
  '_preloadAttemptedKey',
  '_metaPrewarmKey',
  '_metaPrewarmPromise',
  '_seekGraceUntil',
  '_lastExplicitSeekGrace',
  '_lastAndroidForcedSeekGrace',
  '_lastScrobbledKey',
  '_startedPlayKey',
  '_lastNotifiedTrackKey',
  '_crossfadeTriggeredId',
  '_outgoingHowler',
  '_gaplessTimer',
  '_gaplessTriggeredKey',
  '_sleepFadeOrigVolume',
  '_sleepTimer',
  '_lastIpcPlaying',
  '_lastIpcLiked',
];

function setTitle(track) {
  const appName = import.meta.env.VITE_APP_NAME;
  const artistName = track?.ar?.[0]?.name || track?.artists?.[0]?.name || '';
  document.title = track?.name
    ? artistName
      ? `${track.name} · ${artistName} - ${appName}`
      : `${track.name} - ${appName}`
    : appName;
  if (isDesktopTray()) {
    ipcRenderer?.send('updateTrayTooltip', document.title);
  }
  store.commit('updateTitle', document.title);
}

function setTrayLikeState(isLiked) {
  if (isDesktopTray()) {
    ipcRenderer?.send('updateTrayLikeState', isLiked);
  }
}

export default class {
  constructor() {
    // 播放器状态
    this._playing = false; // 是否正在播放中
    this._progress = 0; // 当前播放歌曲的进度
    this._enabled = false; // 是否启用Player
    this._repeatMode = 'off'; // off | on | one
    this._shuffle = false; // true | false
    this._reversed = false;
    this._volume = 1; // 0 to 1
    this._volumeBeforeMuted = 1; // 用于保存静音前的音量
    this._personalFMLoading = false; // 是否正在私人FM中加载新的track
    this._personalFMNextLoading = false; // 是否正在缓存私人FM的下一首歌曲

    // 播放信息
    this._list = []; // 播放列表
    this._current = 0; // 当前播放歌曲在播放列表里的index
    this._shuffledList = []; // 被随机打乱的播放列表，随机播放模式下会使用此播放列表
    this._shuffleOrder = []; // 每个随机队列项在原始列表中的索引，区分重复歌曲
    this._shuffledCurrent = 0; // 当前播放歌曲在随机列表里面的index
    this._playlistSource = { type: 'album', id: 123 }; // 当前播放列表的信息
    this._currentTrack = { id: 86827685 }; // 当前播放歌曲的详细信息
    this._playNextList = []; // 当这个list不为空时，会优先播放这个list的歌
    this._isPersonalFM = false; // 是否是私人FM模式
    this._personalFMTrack = { id: 0 }; // 私人FM当前歌曲
    this._personalFMNextTrack = {
      id: 0,
    }; // 私人FM下一首歌曲信息（为了快速加载下一首）

    /**
     * The blob records for cleanup.
     *
     * @private
     * @type {string[]}
     */
    this.createdBlobRecords = [];

    // howler (https://github.com/goldfire/howler.js)
    this._howler = null;
    Object.defineProperty(this, '_howler', {
      enumerable: false,
    });
    this._outgoingHowler = null;
    Object.defineProperty(this, '_outgoingHowler', {
      enumerable: false,
    });
    this._pendingHowler = null;
    Object.defineProperty(this, '_pendingHowler', {
      enumerable: false,
    });
    this._pendingBlobUrl = null;
    Object.defineProperty(this, '_pendingBlobUrl', {
      enumerable: false,
    });
    this._pendingContext = null;
    Object.defineProperty(this, '_pendingContext', {
      enumerable: false,
    });
    this._loading = false;
    this._pendingTrackId = null;
    this._loadingStage = '';
    this._switchSeq = 0;
    this._consecutiveFailures = 0;
    this._loadWatchdog = null;
    this._audioSourceMeta = {
      label: '',
      source: '',
      bitRate: 0,
      format: '',
      level: '',
      detail: '',
    };
    this._trackQualityOverride = null;
    this._currentPlayContext = null;
    this._playRequestSeq = 0;
    this._preloadedTrack = null;
    Object.defineProperty(this, '_preloadedTrack', {
      enumerable: false,
    });
    this._preloadSeq = 0;
    this._preloadAttemptedKey = '';
    this._metaPrewarmKey = '';
    this._metaPrewarmPromise = null;
    this._seekGraceUntil = 0;
    this._lastExplicitSeekGrace = 0;
    this._lastAndroidForcedSeekGrace = 0;
    this._lastScrobbledKey = '';
    this._startedPlayKey = '';
    this._lastNotifiedTrackKey = '';
    this._crossfadeTriggeredId = null;
    this._gaplessTimer = null;
    this._gaplessTriggeredKey = '';
    Object.defineProperty(this, '_background', {
      value: shallowReactive({
        token: '',
        pending: null,
        skipSlot: null,
        timer: null,
      }),
    });
    this._sleepFadeOrigVolume = null;
    this._sleepTimer = {
      mode: 'off',
      action: 'pause',
      endAt: 0,
      remainingSec: 0,
    };
  }

  /** 由 store/index.js 在挂入 Vuex 响应式代理后调用，确保所有回调内 this 均为响应式代理 */
  init() {
    this._init();
  }

  get repeatMode() {
    return this._repeatMode;
  }
  set repeatMode(mode) {
    if (this._isPersonalFM) return;
    if (!['off', 'on', 'one'].includes(mode)) {
      console.warn("repeatMode: invalid args, must be 'on' | 'off' | 'one'");
      return;
    }
    this._repeatMode = mode;
    this._invalidatePreloadIfNeeded();
  }
  get shuffle() {
    return this._shuffle;
  }
  set shuffle(shuffle) {
    if (this._isPersonalFM) return;
    if (shuffle !== true && shuffle !== false) {
      console.warn('shuffle: invalid args, must be Boolean');
      return;
    }
    const anchor = this.shuffle
      ? this._shuffleOrder[this.current]
      : this.current;
    this._shuffle = shuffle;
    if (shuffle) {
      this._shuffleTheList(anchor);
      this.current = this.list.length ? 0 : -1;
    } else {
      // 插播时仍以主队列中原来的位置为锚点。
      this.current = anchor ?? -1;
      this._setShuffleOrder([]);
    }
    this._invalidatePreloadIfNeeded();
  }
  get reversed() {
    return this._reversed;
  }
  set reversed(reversed) {
    if (this._isPersonalFM) return;
    if (reversed !== true && reversed !== false) {
      console.warn('reversed: invalid args, must be Boolean');
      return;
    }
    console.log('changing reversed to:', reversed);
    this._reversed = reversed;
    this._invalidatePreloadIfNeeded();
  }
  get volume() {
    return this._volume;
  }
  set volume(volume) {
    this._volume = volume;
    this._howler?.volume(volume);
    if (this._preloadedTrack?.howler.queued) {
      this._preloadedTrack.howler.volume(volume);
    }
  }
  get list() {
    return this.shuffle ? this._shuffledList : this._list;
  }
  set list(list) {
    this._list = list;
  }
  get current() {
    return this.shuffle ? this._shuffledCurrent : this._current;
  }
  set current(current) {
    if (this.shuffle) {
      this._shuffledCurrent = current;
    } else {
      this._current = current;
    }
  }
  get enabled() {
    return this._enabled;
  }
  get playing() {
    return this._playing;
  }
  get loading() {
    return this._loading;
  }
  get pendingTrackId() {
    return this._pendingTrackId;
  }
  get loadingStage() {
    return this._loadingStage;
  }
  get currentTrack() {
    return this._currentTrack;
  }
  get currentTrackID() {
    return this._currentTrack?.id ?? 0;
  }
  get playlistSource() {
    return this._playlistSource;
  }
  get playNextList() {
    return this._playNextList;
  }
  get isPersonalFM() {
    return this._isPersonalFM;
  }
  get personalFMTrack() {
    return this._personalFMTrack;
  }
  get currentTrackDuration() {
    const trackDuration = this._currentTrack.dt || 1000;
    let duration = ~~(trackDuration / 1000);
    return duration > 1 ? duration - 1 : duration;
  }
  _seekHowler(targetTime, { explicit = true } = {}) {
    const currentTrack = this._currentTrack;
    const howlerDur = this._howler?.duration();
    const fallbackDur = (currentTrack?.dt || 0) / 1000;
    const maxDur =
      typeof howlerDur === 'number' && howlerDur > 0 ? howlerDur : fallbackDur;
    const num = Number(targetTime);
    const clamped = Number.isFinite(num)
      ? Math.max(0, maxDur > 0 ? Math.min(maxDur, num) : num)
      : 0;
    // 立即同步响应式 _progress，避免松手瞬间 VueSlider 回弹到旧位置（暂停态同理）
    this._progress = clamped;
    this._seekGraceUntil = Math.max(
      Date.now() + 1200,
      this._seekGraceUntil + 1
    );
    if (explicit) {
      this._clearGaplessTimer();
      this._gaplessTriggeredKey = '';
      this._lastExplicitSeekGrace = this._seekGraceUntil;
    }
    if (this._howler) {
      const soundId = this._howler._sounds?.[0]?._id;
      if (soundId !== undefined) {
        this._howler.seek(clamped, soundId);
      } else {
        this._howler.seek(clamped);
      }
    }
    if (explicit && isAndroidEnv() && mobileState.isMobile) {
      if (
        syncAndroidPlayback(currentTrack, clamped, this._playing === true, true)
      ) {
        this._lastAndroidForcedSeekGrace = this._seekGraceUntil;
      }
    }
    return clamped;
  }
  get progress() {
    return this._progress;
  }
  set progress(value) {
    const clamped = this._seekHowler(value);
    // Tauri 桌面歌词依赖 seeked 即时校准进度
    if (process.env.IS_TAURI) {
      ipcRenderer?.send('seeked', clamped);
    }
    if (this._playing) {
      this._playDiscordPresence(this._currentTrack, clamped);
    }
  }
  get isCurrentTrackLiked() {
    if (!isNeteaseTrack(this.currentTrack)) return false;
    const liked = store.state.liked;
    void liked.songsRev;
    if (liked.songsSet) {
      return liked.songsSet.has(this.currentTrack?.id);
    }
    return liked.songs.includes(this.currentTrack?.id);
  }
  get audioSourceBadge() {
    return (
      this._audioSourceMeta || {
        label: '',
        source: '',
        bitRate: 0,
        format: '',
        level: '',
        detail: '',
      }
    );
  }
  get trackQualityOverride() {
    return this._trackQualityOverride;
  }
  get sleepTimer() {
    return this._sleepTimer;
  }

  get nativeBackground() {
    return Boolean(this._background.token);
  }
  get nativeBackgroundTransitioning() {
    return Boolean(this._background.pending);
  }

  setNativeBackground(enabled) {
    const state = this._background;
    if (!state.pending && enabled === this.nativeBackground) {
      return Promise.resolve(enabled);
    }
    const change = async () => {
      if (enabled === this.nativeBackground) return enabled;
      if (enabled) return this._transferNativePlayback();
      const snapshot = await nativeRequest({
        op: 'release',
        token: state.token,
      });
      this._restoreNativePlayback(snapshot);
      return false;
    };
    const task = (state.pending || Promise.resolve())
      .then(change, change)
      .finally(() => {
        if (state.pending === task) state.pending = null;
      });
    state.pending = task;
    return task;
  }

  async _transferNativePlayback() {
    const slot = this._howler;
    const state = this._background;
    const settings = store.state.settings;
    const target = nativeOutput(settings.outputDevice);
    // 仅移交完全自足的队列，依赖前端的音源、通知、上报和淡出仍由 JS 负责。
    if (
      !isDesktopTray() ||
      !target ||
      !slot?.nativeId ||
      slot.nativeId === state.skipSlot ||
      !this.playing ||
      !slot.playing() ||
      slot._fade ||
      this.loading ||
      this._isPersonalFM ||
      this._outgoingHowler ||
      this._preloadedTrack?.howler.queued ||
      this._sleepFadeOrigVolume !== null ||
      store.state.lastfm.key !== undefined ||
      settings.enableDiscordRichPresence ||
      (settings.trackChangeNotify || 'off') !== 'off' ||
      !isLocalTrackId(this.currentTrackID) ||
      this.current < 0 ||
      this.current >= this.list.length ||
      !this.list.every(isLocalTrackId) ||
      !this._playNextList.every(isLocalTrackId)
    ) {
      return false;
    }
    const token = crypto.randomUUID();
    this.saveSelfToLocalStorage();
    localStorage.setItem('playerCurrentTrackTime', slot.seek());
    localStorage.setItem('nativePlaybackToken', token);
    state.token = token;
    this.clearPreloadedTrack();
    slot.suspendClock();
    this._setIntervals();
    const album = this._playlistSource?.type === 'album' && !this.shuffle;
    const mode = settings.loudnessNormalization || 'off';
    try {
      const accepted = await nativeRequest({
        op: 'takeover',
        token,
        id: slot.nativeId,
        track: this.currentTrackID,
        duration: slot.duration(),
        list: [...this.list],
        index: this.current,
        playNext: [...this._playNextList],
        reversed: this.reversed,
        repeat: this.repeatMode,
        volume: this.volume,
        target,
        normalization: mode === 'smart' ? (album ? 'album' : 'track') : mode,
        preload: settings.preloadNextTrack !== false,
        gapless: settings.enableGaplessPlayback === true,
        crossfade: Number(settings.crossfadeSeconds) || 0,
        sleep: { ...this._sleepTimer },
      });
      if (accepted === true) return true;
    } catch (error) {
      console.warn('[Player] 本次播放继续使用前端调度', error);
    }
    localStorage.removeItem('nativePlaybackToken');
    state.token = '';
    slot.resumeClock();
    this._setIntervals();
    return false;
  }

  _restoreNativePlayback(snapshot) {
    const state = this._background;
    const track = snapshot.currentTrack;
    if (snapshot.token !== state.token || !track?._local) {
      throw new Error('原生会话与播放列表不匹配');
    }
    const target = snapshot.target;
    const deviceId = target.exclusive
      ? `exclusive:${target.device}`
      : target.device;
    this._howler?.off();
    this._howler = null;
    this._applyBackgroundCursor(snapshot);
    this._currentTrack = track;
    this._loadedTrack = track;
    this._seekGraceUntil = 0;
    this._gaplessTriggeredKey = '';
    this._crossfadeTriggeredId = null;
    this._currentPlayContext = this._createPlayContext(track.id, track);
    this._currentPlayContext.sourceType = 'local';
    this._audioSourceMeta = localBadge(track);
    const slot = adoptLocalSlot(track, snapshot, this.volume, deviceId);
    if (store.state.settings.outputDevice !== deviceId) {
      store.commit('changeOutputDevice', deviceId);
    }
    this._activateHowler(slot, { autoplay: false, adopted: true });
    if (snapshot.standby) {
      const next = snapshot.standby;
      const howler = adoptLocalSlot(next.track, next, this.volume, deviceId);
      this._preloadedTrack = markRaw({
        trackId: next.track.id,
        track: next.track,
        howler,
        contextSnapshot: { sourceType: 'local' },
        audioSourceMeta: localBadge(next.track),
        eqEnabled: this._isWebAudioNeeded(),
      });
    }
    if (snapshot.outgoing) retireOutgoingSlot(snapshot.outgoing);
    if (snapshot.sleepFired) this.clearSleepTimer();
    state.token = '';
    this._setPlaying(snapshot.playing);
    this._setIntervals();
    slot.resumeClock();
    this.saveSelfToLocalStorage();
    localStorage.setItem('playerCurrentTrackTime', this._progress);
    localStorage.removeItem('nativePlaybackToken');
    if (snapshot.warning) store.dispatch('showToast', snapshot.warning);
    setTitle(snapshot.playing ? track : null);
    this._updateMediaSessionMetaData(track);
  }

  _applyBackgroundCursor(snapshot) {
    this.current = snapshot.index;
    this._playNextList = this._playNextList.slice(snapshot.consumed);
    this._progress = snapshot.progress;
    if (Number.isFinite(snapshot.volume)) this._volume = snapshot.volume;
  }

  async _recoverNativePlayback(token) {
    const state = this._background;
    const seq = this._switchSeq;
    try {
      // 刷新页面时原生会话仍可用。重启进程后则只恢复最近的曲目和位置。
      const snapshot = await nativeRequest({ op: 'recover', token });
      if (snapshot?.active) {
        state.token = token;
        await this.setNativeBackground(false);
        return;
      }
      if (seq !== this._switchSeq) return;
      if (snapshot && this.list[snapshot.index] !== undefined) {
        this._applyBackgroundCursor(snapshot);
        this._currentTrack = { id: snapshot.track };
        localStorage.setItem('playerCurrentTrackTime', this._progress);
        this.saveSelfToLocalStorage();
      }
    } catch (error) {
      console.warn('[Player] 上次播放快照不可用', error);
    }
    if (state.token || seq !== this._switchSeq) return;
    localStorage.removeItem('nativePlaybackToken');
    this._replaceCurrentTrack(this.currentTrackID, false);
  }

  _init() {
    this._loadSelfFromLocalStorage();
    if (
      this._isPersonalFM &&
      String(this.currentTrackID) !== String(this._personalFMTrack?.id)
    ) {
      this._isPersonalFM = false;
    }
    this._howler?.volume(this.volume);
    if (isDesktopTray()) {
      ipcRenderer?.on('native-background-release', (_, token) => {
        if (token !== this._background.token) return;
        this.setNativeBackground(false).then(() => {
          this._background.skipSlot = this._howler?.nativeId;
        });
      });
    }

    if (this._enabled) {
      // 在异步加载前保存进度，避免等待曲库时被定时落盘覆盖。
      this._progress =
        Number(
          localStorage.getItem('playerCurrentTrackTime') ?? this._progress
        ) || 0;
      const token =
        isDesktopTray() && localStorage.getItem('nativePlaybackToken');
      if (token) this._recoverNativePlayback(token);
      else this._replaceCurrentTrack(this.currentTrackID, false);
      this._initMediaSession();
    }

    this._setIntervals();

    // 初始化私人FM
    if (!this._personalFMTrack?.id) {
      personalFM()
        .then(result => {
          if (this._personalFMTrack?.id || !result?.data?.[0]) return;
          this._personalFMTrack = result.data[0];
          this._personalFMNextTrack = result.data[1];
        })
        .catch(() => {});
    } else if (
      !this._personalFMNextTrack?.id ||
      this._personalFMNextTrack.id === this._personalFMTrack.id
    ) {
      this._loadPersonalFMNextTrack();
    }
  }
  _setPlaying(isPlaying) {
    this._playing = isPlaying;
    if (!isPlaying) {
      if (this._currentPlayContext) this._currentPlayContext.autoplay = false;
      audioEngine.suspend();
    }
    if (isDesktopTray()) {
      this._setIntervals();
      ipcRenderer?.send('updateTrayPlayState', this._playing);
    }
  }
  _setIntervals() {
    const state = this._background;
    if (
      isDesktopTray() &&
      (this.nativeBackground ||
        (!this._playing && this._sleepTimer.mode !== 'countdown'))
    ) {
      clearInterval(state.timer);
      state.timer = null;
      return;
    }
    if (state.timer != null) return;
    // 同步播放进度 + 睡眠定时倒计时 + 交叉淡入淡出检测
    let tickCount = 0;
    state.timer = setInterval(() => {
      this._tickSleepTimer();
      if (this._howler === null || !this._playing) return;
      const audioNode = this._howler?._sounds?.[0]?._node;
      if (!audioNode?.seeking) {
        const seek = this._howler.seek();
        if (typeof seek === 'number') {
          const inSeekGrace = Date.now() < this._seekGraceUntil;
          // HTML5 <audio> 异步 Range seek 未完成前忽略旧位置，防止定时器把进度拉回弹
          if (inSeekGrace) {
            if (Math.abs(seek - this._progress) <= 3) {
              if (!isAndroidEnv()) this._seekGraceUntil = 0;
              if (Math.abs(seek - this._progress) >= 0.2) {
                this._progress = seek;
              }
            }
          } else if (Math.abs(seek - this._progress) >= 0.2) {
            this._progress = seek;
          }
        }
      }
      tickCount += 1;
      // 每 5 秒落盘一次当前进度（退出时由 beforeunload 兜底刷盘），避免每秒同步写盘卡顿
      if (tickCount % 5 === 0) {
        localStorage.setItem('playerCurrentTrackTime', this._progress);
      }
      // 仅当用户实际收听满 12 秒后再后台落盘缓存，避免 T=0s 与流媒体抢带宽及快速切歌浪费 50-100MB 流量
      const pendingCache = this._currentPlayContext?.pendingCacheSpec;
      if (pendingCache && this._progress >= 12) {
        this._currentPlayContext.pendingCacheSpec = null;
        if (store.state.settings.automaticallyCacheSongs) {
          cacheTrackSource(
            pendingCache.track,
            pendingCache.url,
            pendingCache.bitRate,
            pendingCache.from,
            pendingCache.meta
          ).catch(() => {});
        }
      }
      this._checkCrossfade();
      this._checkGapless();
      this._maybePreloadNextTrack();
    }, 1000);
  }
  _clearGaplessTimer() {
    this._preloadedTrack?.howler.cancelQueue?.();
    if (this._gaplessTimer) {
      clearTimeout(this._gaplessTimer);
      this._gaplessTimer = null;
    }
  }
  _applySleepFade(remainingSec) {
    if (!this._playing || !this._howler) return;
    const FADE_WINDOW = 20;
    if (remainingSec > 0 && remainingSec <= FADE_WINDOW) {
      if (this._sleepFadeOrigVolume === null) {
        this._sleepFadeOrigVolume = this._volume;
      }
      const ratio = Math.max(0.03, remainingSec / FADE_WINDOW);
      const targetVol = this._sleepFadeOrigVolume * ratio;
      try {
        const curVol = this._howler.volume();
        if (typeof curVol === 'number' && Number.isFinite(curVol)) {
          this._howler.fade(curVol, targetVol, 900);
        } else {
          this._howler.volume(targetVol);
        }
      } catch (_) {
        /* ignore */
      }
    }
  }
  _restoreSleepFadeVolume() {
    if (this._sleepFadeOrigVolume !== null) {
      const orig = this._sleepFadeOrigVolume;
      this._sleepFadeOrigVolume = null;
      try {
        this._howler?.volume(orig);
      } catch (_) {
        /* ignore */
      }
    }
  }
  _tickSleepTimer() {
    const st = this._sleepTimer;
    if (!st || st.mode === 'off') return;
    if (st.mode === 'afterTrack') {
      const dur =
        this._howler?.duration() || (this._currentTrack?.dt || 0) / 1000;
      const pos = typeof this._progress === 'number' ? this._progress : 0;
      if (dur > 25 && dur - pos > 0 && dur - pos <= 20) {
        this._applySleepFade(dur - pos);
      }
      return;
    }
    if (st.mode !== 'countdown') return;
    const left = Math.max(0, Math.ceil((st.endAt - Date.now()) / 1000));
    st.remainingSec = left;
    store.commit('updateSleepTimer', { ...st });
    if (left > 0 && left <= 20) {
      this._applySleepFade(left);
    }
    if (left <= 0) {
      const action = st.action;
      this.clearSleepTimer();
      this._triggerSleepAction(action);
    }
  }
  _triggerSleepAction(action) {
    this._pausePendingPlayback();
    if (this._sleepFadeOrigVolume !== null) {
      const orig = this._sleepFadeOrigVolume;
      this._sleepFadeOrigVolume = null;
      try {
        this._howler?.pause();
        this._howler?.volume(orig);
        this._setPlaying(false);
        setTitle(null);
        this._pauseDiscordPresence(this._currentTrack);
      } catch (_) {
        this.pause();
      }
    } else {
      this.pause();
    }
    if (action === 'exit' && process.env.IS_ELECTRON) {
      store.dispatch('showToast', '睡眠定时到达，即将退出应用');
      setTimeout(() => ipcRenderer?.send('exitApp'), 600);
    } else {
      store.dispatch('showToast', '睡眠定时到达，已暂停播放');
    }
  }
  setSleepTimer(minutes, action = 'pause') {
    this._restoreSleepFadeVolume();
    const mins = Math.max(1, Number(minutes) || 0);
    const endAt = Date.now() + mins * 60 * 1000;
    this._sleepTimer = {
      mode: 'countdown',
      action,
      endAt,
      remainingSec: mins * 60,
    };
    store.commit('updateSleepTimer', { ...this._sleepTimer });
    this._setIntervals();
  }
  setSleepTimerAfterTrack(action = 'pause') {
    this._clearGaplessTimer();
    this._restoreSleepFadeVolume();
    this._sleepTimer = {
      mode: 'afterTrack',
      action,
      endAt: 0,
      remainingSec: 0,
    };
    store.commit('updateSleepTimer', { ...this._sleepTimer });
    this._setIntervals();
  }
  clearSleepTimer() {
    this._restoreSleepFadeVolume();
    this._sleepTimer = {
      mode: 'off',
      action: 'pause',
      endAt: 0,
      remainingSec: 0,
    };
    store.commit('updateSleepTimer', { ...this._sleepTimer });
    this._setIntervals();
  }
  _checkCrossfade() {
    if (store.state.settings?.enableGaplessPlayback === true) return;
    const cf = Number(store.state.settings?.crossfadeSeconds) || 0;
    if (
      cf <= 0 ||
      !this._playing ||
      this._loading ||
      this._currentPlayContext?.autoplay === false ||
      this._isPersonalFM ||
      this._repeatMode === 'one' ||
      this._sleepTimer?.mode === 'afterTrack'
    ) {
      return;
    }
    const dur =
      this._howler?.duration() || (this._currentTrack?.dt || 0) / 1000;
    const pos = typeof this._progress === 'number' ? this._progress : 0;
    if (!dur || dur < cf + 5) return;
    const remaining = dur - pos;
    const trackKey = this._currentPlayContext?.seq ?? this.currentTrackID;
    if (
      remaining > 0.3 &&
      remaining <= cf &&
      this._crossfadeTriggeredId !== trackKey
    ) {
      const [nextId] = this._getNextTrack();
      if (nextId === undefined) return;
      this._crossfadeTriggeredId = trackKey;
      this._crossfadeToNext(cf * 1000);
    }
  }
  _checkGapless() {
    if (
      store.state.settings?.enableGaplessPlayback !== true ||
      !this._playing ||
      this._loading ||
      this._currentPlayContext?.autoplay === false ||
      !this._howler ||
      this._isPersonalFM ||
      this._repeatMode === 'one' ||
      this._sleepTimer?.mode === 'afterTrack'
    ) {
      this._clearGaplessTimer();
      return;
    }
    const dur = this._howler.duration() || 0;
    const pos = this._howler.seek();
    if (!dur || typeof pos !== 'number' || !Number.isFinite(pos)) return;
    const remaining = dur - pos;
    const trackKey = `${this.currentTrackID}:${this.current}`;
    if (
      remaining <= 0.04 ||
      remaining > 1.6 ||
      this._gaplessTriggeredKey === trackKey ||
      this._gaplessTimer
    ) {
      return;
    }
    const [nextId] = this._getNextTrack();
    if (nextId === undefined) return;
    if (
      !this._isPreloadedEntryValid(this._preloadedTrack, nextId) ||
      this._preloadedTrack.howler.state() !== 'loaded'
    ) {
      return;
    }
    const next = this._preloadedTrack;
    if (this._howler.nativeId && next.howler.nativeId) {
      if (!next.howler.queued) {
        next.howler.setNormalization(
          this._computeNormGainDb(next.track, next.contextSnapshot.actualLevel)
        );
        next.howler.volume(this.volume);
        next.howler.queueAfter(this._howler.nativeId);
      }
      return;
    }
    // 提前 45ms 触发零淡入切换，桥接 Chromium HTML5 Audio 起播缓冲，实现无缝衔接
    const delayMs = Math.max(10, Math.round((remaining - 0.045) * 1000));
    const curHowler = this._howler;
    this._gaplessTimer = setTimeout(() => {
      this._gaplessTimer = null;
      if (
        !this._playing ||
        this._howler !== curHowler ||
        `${this.currentTrackID}:${this.current}` !== trackKey
      ) {
        return;
      }
      this._gaplessTriggeredKey = trackKey;
      if (!this._currentTrack?._local) {
        this._scrobble(this._currentTrack, 0, true);
      }
      // 让旧实例自然走完最后 ~50ms 再卸载，消除截断爆音
      this._outgoingHowler = curHowler;
      setTimeout(() => {
        this._destroyHowler(curHowler);
        if (this._outgoingHowler === curHowler) {
          this._outgoingHowler = null;
        }
      }, 120);
      this._playNextTrack(false, -1);
    }, delayMs);
  }
  _isWebAudioNeeded() {
    return (
      store.state.settings?.eqEnabled === true ||
      (store.state.settings?.loudnessNormalization || 'off') !== 'off'
    );
  }
  _computeNormGainDb(track, level) {
    const mode = store.state.settings?.loudnessNormalization || 'off';
    if (mode === 'off') return 0;
    const isAlbumContext =
      this._playlistSource?.type === 'album' && !this._shuffle;
    const activeLevel =
      level ??
      (this._audioSourceMeta?.level ||
        this._currentPlayContext?.actualLevel ||
        '');
    return computeTrackNormalizationDb(track, mode, {
      isAlbumContext,
      activeLevel,
    });
  }
  _syncNativeEffects() {
    const slot = this._howler;
    if (!slot?.setEqualizer || slot._sounds) return false;
    const { eqEnabled, eqGains } = store.state.settings;
    slot.setEqualizer(
      eqEnabled && eqGains?.length === 10 ? [...eqGains] : Array(10).fill(0)
    );
    slot.setNormalization(this._computeNormGainDb(this._currentTrack));
    const next = this._preloadedTrack;
    if (next && next.eqEnabled !== this._isWebAudioNeeded()) {
      this.clearPreloadedTrack();
      this._maybePreloadNextTrack();
      return true;
    }
    if (next?.howler.queued) {
      next.howler.setNormalization(
        this._computeNormGainDb(next.track, next.contextSnapshot.actualLevel)
      );
    }
    return true;
  }
  _ensureWebAudioAttachedForCurrent() {
    if (!this._howler) return;
    const eqEnabled = store.state.settings?.eqEnabled === true;
    const eqGains = store.state.settings?.eqGains;
    const normMode = store.state.settings?.loudnessNormalization || 'off';
    const normGainDb = this._computeNormGainDb(this._currentTrack);
    const node = this._howler?._sounds?.[0]?._node;
    const src = node?.src || '';
    const isSameOrigin =
      src.startsWith('blob:') ||
      src.startsWith(window.location.origin) ||
      src.startsWith('/');
    if (node && isSameOrigin) {
      audioEngine.attachAudioElement(
        node,
        eqEnabled,
        eqGains,
        normMode,
        normGainDb
      );
      this.setOutputDevice();
      if (this._playing) audioEngine.resume(node);
      else audioEngine.suspend();
    } else if (this.currentTrack?.id) {
      const pos = this.seek(null, false) || 0;
      const wasPlaying = this.playing;
      this._replaceCurrentTrackAudio(
        this.currentTrack,
        wasPlaying,
        false,
        UNPLAYABLE_CONDITION.PLAY_NEXT_TRACK,
        0,
        { resumeProgress: pos, stage: '正在启用音效处理…' }
      );
    }
  }
  updateLoudnessNormalization(mode) {
    if (this._syncNativeEffects()) return;
    const wasActive = audioEngine.isActive;
    const normGainDb = this._computeNormGainDb(this._currentTrack);
    audioEngine.updateNormalization(mode, normGainDb);
    const nowActive = audioEngine.isActive;
    if (nowActive !== wasActive) {
      this.clearPreloadedTrack();
    }
    if (nowActive && !wasActive && this._howler) {
      this._ensureWebAudioAttachedForCurrent();
    }
  }
  _notifyTrackChange(track) {
    if (typeof Notification === 'undefined' || !track?.id || !track?.name) {
      return;
    }
    const mode = store.state.settings?.trackChangeNotify || 'off';
    if (mode === 'off') return;
    if (
      mode === 'background' &&
      !document.hidden &&
      typeof document.hasFocus === 'function' &&
      document.hasFocus()
    ) {
      return;
    }
    const key = this._getScrobbleSessionKey(track.id);
    if (this._lastNotifiedTrackKey === key) return;
    this._lastNotifiedTrackKey = key;

    const artists = (track.ar || [])
      .map(a => a.name)
      .filter(Boolean)
      .join(' / ');
    const album = track.al?.name || '';
    const body = album && artists ? `${artists} · ${album}` : artists || album;
    const pic = getTrackCover(track, 128);
    const icon = pic.startsWith('/')
      ? `${window.location.origin}${pic}`
      : pic || undefined;

    const showNotice = () => {
      try {
        const n = new Notification(track.name, {
          body,
          icon,
          silent: true,
          tag: 'cirrus-now-playing',
        });
        n.onclick = () => {
          ipcRenderer?.send('restoreWindow');
          window.focus?.();
          n.close();
        };
      } catch (_) {
        /* ignore */
      }
    };

    if (Notification.permission === 'granted') {
      showNotice();
    } else if (Notification.permission === 'default') {
      Notification.requestPermission()
        .then(perm => {
          if (perm === 'granted') showNotice();
        })
        .catch(() => {});
    }
  }
  _crossfadeToNext(fadeMs) {
    const outgoing = this._howler;
    if (outgoing) {
      this._outgoingHowler = outgoing;
      try {
        outgoing.fade(this.volume, 0, fadeMs);
      } catch (_) {
        /* ignore */
      }
      setTimeout(() => {
        this._destroyHowler(outgoing);
        if (this._outgoingHowler === outgoing) {
          this._outgoingHowler = null;
        }
      }, fadeMs + 250);
    }
    this._playNextTrack(false, fadeMs);
  }
  updateEqualizer(enabled, gains) {
    if (this._syncNativeEffects()) return;
    const wasActive = audioEngine.isActive;
    audioEngine.update(enabled, gains);
    const nowActive = audioEngine.isActive;
    if (nowActive !== wasActive) {
      this.clearPreloadedTrack();
    }
    if (nowActive && !wasActive && this._howler) {
      this._ensureWebAudioAttachedForCurrent();
    }
  }
  _getNextTrack() {
    const next = this._reversed ? this.current - 1 : this.current + 1;

    if (this._playNextList.length > 0) {
      let trackID = this._playNextList[0];
      return [trackID, INDEX_IN_PLAY_NEXT];
    }

    // 循环模式开启，则重新播放当前模式下的相对的下一首
    if (this.repeatMode === 'on') {
      if (this._reversed && this.current === 0) {
        // 倒序模式，当前歌曲是第一首，则重新播放列表最后一首
        return [this.list[this.list.length - 1], this.list.length - 1];
      } else if (!this._reversed && this.list.length === this.current + 1) {
        // 正序模式，当前歌曲是最后一首，则重新播放第一首
        return [this.list[0], 0];
      }
    }

    // 返回 [trackID, index]
    return [this.list[next], next];
  }
  _getPrevTrack() {
    const next = this._reversed ? this.current + 1 : this.current - 1;

    // 循环模式开启，则重新播放当前模式下的相对的上一首
    if (this.repeatMode === 'on' && this.list.length > 0) {
      if (this._reversed && this.current >= this.list.length - 1) {
        // 倒序模式，上一首向索引增大方向移动，到末尾则绕回第一首
        return [this.list[0], 0];
      } else if (!this._reversed && this.current <= 0) {
        // 正序模式，当前歌曲是第一首，则绕回列表最后一首
        return [this.list[this.list.length - 1], this.list.length - 1];
      }
    }

    // 返回 [trackID, index]
    return [this.list[next], next];
  }
  _setShuffleOrder(order) {
    this._shuffleOrder = order;
    this._shuffledList = order.map(index => this._list[index]);
  }
  _shuffleTheList(firstIndex) {
    const order = shuffle(this._list.map((_, index) => index));
    const index = order.indexOf(firstIndex);
    if (index > 0) {
      order.splice(index, 1);
      order.unshift(firstIndex);
    }
    this._setShuffleOrder(order);
  }
  _restoreShuffleOrder() {
    if (!this.shuffle) return;
    if (
      this._shuffleOrder.length === this._list.length &&
      this._shuffleOrder.length === this._shuffledList.length
    )
      return;
    // 旧快照只保存两份 ID 列表。按各 ID 的出现顺序匹配，旧随机列表里已删除的项不再恢复。
    const slots = new Map();
    for (let i = this._shuffledList.length - 1; i >= 0; i--) {
      const key = String(this._shuffledList[i]);
      if (!slots.has(key)) slots.set(key, []);
      slots.get(key).push(i);
    }
    const order = [];
    const retained = [];
    for (const id of this._list) {
      const index = slots.get(String(id))?.pop();
      if (index === undefined) continue;
      order[index] = retained.length;
      retained.push(id);
    }
    if (retained.length !== this._shuffledList.length) {
      this._shuffleTheList(this._current);
      this._shuffledCurrent = 0;
      return;
    }
    this._list = retained;
    this._setShuffleOrder(order);
  }
  _getScrobbleSource() {
    if (this._isPersonalFM) return 'fm';
    const type = this._playlistSource?.type;
    if (type === 'album') return 'album';
    if (type === 'artist') return 'artist';
    return 'list';
  }
  _getScrobbleSessionKey(trackId) {
    const seq =
      this._currentPlayContext &&
      String(this._currentPlayContext.trackId) === String(trackId)
        ? this._currentPlayContext.seq
        : 0;
    return `${trackId}:${seq}`;
  }
  _buildScrobblePayload(track, { action, time = 0, completed = false }) {
    const totalSec = Math.max(0, Math.round((track?.dt || 0) / 1000));
    const sourceId = String(
      isNeteaseTrackId(this.playlistSource?.id)
        ? this.playlistSource.id
        : track?.al?.id || track?.id || ''
    );
    const bitrateKbps = Math.max(
      0,
      Math.round((Number(this._audioSourceMeta?.bitRate) || 0) / 1000)
    );
    const level =
      this._audioSourceMeta?.level ||
      this._currentPlayContext?.actualLevel ||
      '';
    return {
      id: Number(track.id) || 0,
      sourceid: sourceId,
      source: this._getScrobbleSource(),
      action,
      time: Math.max(0, Math.round(Number(time) || 0)),
      total: totalSec,
      end: completed ? 'playend' : 'interrupt',
      bitrate: bitrateKbps,
      level,
      fee: Number(track?.fee) || 0,
      vipType: String(store.state.data?.user?.vipType ?? ''),
    };
  }
  _reportStartPlay(track) {
    if (!isNeteaseTrack(track)) return;
    if (!isAccountLoggedIn()) return;
    const key = this._getScrobbleSessionKey(track.id);
    if (this._startedPlayKey === key) return;
    this._startedPlayKey = key;
    scrobble(
      this._buildScrobblePayload(track, {
        action: 'startplay',
        time: 0,
        completed: false,
      })
    ).catch(() => {});
  }
  flushScrobbleBeforeUnload() {
    const track = this._loadedTrack ?? this._currentTrack;
    if (!isNeteaseTrack(track)) return;
    if (!isAccountLoggedIn()) return;
    const sessionKey = this._getScrobbleSessionKey(track.id);
    if (this._lastScrobbledKey === sessionKey) return;
    const rawSeek = this._howler?.seek();
    const elapsed =
      typeof rawSeek === 'number' && Number.isFinite(rawSeek) && rawSeek > 0
        ? rawSeek
        : this._progress;
    const playedSec = Math.max(0, ~~(Number(elapsed) || 0));
    if (playedSec < 5) return;
    this._lastScrobbledKey = sessionKey;
    scrobbleBeacon(
      this._buildScrobblePayload(track, {
        action: 'play',
        time: playedSec,
        completed: false,
      })
    );
  }
  async _scrobble(track, time, completed = false) {
    if (!isNeteaseTrack(track)) return;
    const sessionKey = this._getScrobbleSessionKey(track.id);
    // 防止自然播完时 _nextTrackCallback 与紧随其后的 _replaceCurrentTrack 连续双发（第二次 time=0）
    if (this._lastScrobbledKey === sessionKey) {
      return;
    }
    const trackDuration = Math.max(0, Math.round((track.dt || 0) / 1000));
    const playedSec = completed
      ? trackDuration
      : Math.max(0, ~~(Number(time) || 0));
    // 未登录或播放不足 5 秒的快速切歌不上报网易云，减少无效打卡记录
    const shouldReportNetease =
      isAccountLoggedIn() && (completed || playedSec >= 5);
    const shouldReportLastfm =
      store.state.lastfm.key !== undefined &&
      (playedSec >= trackDuration / 2 || playedSec >= 240);

    if (!shouldReportNetease && !shouldReportLastfm) {
      return;
    }
    this._lastScrobbledKey = sessionKey;

    console.debug(
      `[debug][Player.js] scrobble track 👉 ${track.name} by ${track.ar?.[0]?.name || ''} 👉 time:${playedSec} completed: ${completed}`
    );
    if (shouldReportNetease) {
      scrobble(
        this._buildScrobblePayload(track, {
          action: 'play',
          time: playedSec,
          completed,
        })
      ).catch(() => {});
    }
    if (shouldReportLastfm) {
      const timestamp = ~~(new Date().getTime() / 1000) - playedSec;
      trackScrobble({
        artist: track.ar?.[0]?.name || '',
        track: track.name,
        timestamp,
        album: track.al?.name || '',
        trackNumber: track.no,
        duration: trackDuration,
      });
    }
  }
  _createPlayContext(trackId, track = null) {
    // 使用 markRaw + 递增原始序号 seq，避免 Vue 3 响应式 Proxy 包装导致引用比较失配
    return markRaw({
      seq: ++this._playRequestSeq,
      switchSeq: this._switchSeq,
      trackId,
      track,
      sourceType: '', // 'cache' | 'netease' | 'netease-outer' | 'lx' | 'unm' | 'local' | 'qq'
      requestedLevel: resolveTrackQualityLevel(
        store.state.settings?.musicQuality,
        track || this._currentTrack
      ),
      actualLevel: '',
      ext: '',
      autoplay: true,
      ifUnplayableThen: UNPLAYABLE_CONDITION.PLAY_NEXT_TRACK,
      crossfadeMs: 0,
      resumeProgress: 0,
      failedLevels: new Set(),
      cacheDeleted: false,
      neteaseTried: false,
      lxTried: false,
      lxRefreshed: false,
      lxScriptId: '',
      lxGeneration: 0,
      unmTried: false,
      unmSource: '',
      bilibiliRefreshed: false,
      bilibiliFallbackTried: false,
      networkRetries: 0,
      playRetries: 0,
      recovering: false,
    });
  }
  _destroyHowler(howler) {
    if (!howler) return;
    try {
      const sounds = Array.isArray(howler._sounds)
        ? howler._sounds.slice()
        : [];
      for (const s of sounds) {
        const node = s?._node;
        if (node) {
          try {
            audioEngine.detachAudioElement(node);
            node._unlocked = false;
            node.pause?.();
            node.removeAttribute?.('src');
            node.load?.();
          } catch (_) {
            /* ignore */
          }
        }
      }
      howler.off();
      howler.unload();
    } catch (_) {
      /* ignore */
    }
  }
  _clearLoadWatchdog() {
    if (this._loadWatchdog) {
      clearTimeout(this._loadWatchdog);
      this._loadWatchdog = null;
    }
  }
  _cancelPendingSwitch(clearUi = false) {
    this._clearLoadWatchdog();
    if (this._pendingHowler) {
      const h = this._pendingHowler;
      this._pendingHowler = null;
      this._destroyHowler(h);
    }
    if (this._pendingBlobUrl) {
      try {
        URL.revokeObjectURL(this._pendingBlobUrl);
      } catch (_) {
        /* ignore */
      }
      this._pendingBlobUrl = null;
    }
    this._pendingContext = null;
    if (clearUi) {
      this._loading = false;
      this._pendingTrackId = null;
      this._loadingStage = '';
    }
  }
  _beginPendingTrack(id, stage = '正在加载歌曲…') {
    this._clearGaplessTimer();
    this._cancelPendingSwitch(false);
    this._loading = true;
    this._pendingTrackId = id === 'first' ? null : id;
    this._loadingStage = stage;
    return ++this._switchSeq;
  }
  _handleUnplayableTrack(
    track,
    ifUnplayableThen = UNPLAYABLE_CONDITION.PLAY_NEXT_TRACK,
    switchSeq = this._switchSeq,
    toastMsg = ''
  ) {
    if (switchSeq !== this._switchSeq) return false;
    const autoplay =
      (this._pendingContext ?? this._currentPlayContext)?.autoplay !== false;
    this._cancelPendingSwitch(true);
    // playerror 发生时旧曲可能已卸载，停止重试后播放栏也应反映实际状态。
    if (this._playing && !this._howler?.playing()) this.pause();
    const fallback = isQQTrackId(track?.id)
      ? `QQ 音乐暂无可用音源，可右键在 QQ 音乐中打开 ${track.name || ''}`
      : `无法播放 ${track?.name || ''}`;
    const msg = toastMsg || fallback.trim();
    if (!autoplay) {
      if (msg) store.dispatch('showToast', msg);
      return false;
    }
    this._consecutiveFailures += 1;
    if (this._consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      this._consecutiveFailures = 0;
      store.dispatch(
        'showToast',
        isQQTrackId(track?.id) ? msg : '连续多首曲目无法播放，已停止自动切歌'
      );
      return false;
    }
    if (msg) store.dispatch('showToast', msg);
    if (
      this.repeatMode === 'on' &&
      !this.isPersonalFM &&
      !this.playNextList.length &&
      this.list.length === 1 &&
      String(this.list[0]) === String(track?.id)
    )
      return false;
    switch (ifUnplayableThen) {
      case UNPLAYABLE_CONDITION.PLAY_NEXT_TRACK:
        this._playNextTrack(this.isPersonalFM, 0, true);
        break;
      case UNPLAYABLE_CONDITION.PLAY_PREV_TRACK:
        this.playPrevTrack(true);
        break;
      default:
        break;
    }
    return false;
  }
  async _recoverBilibiliSource(track, ctx, isStale, onStage) {
    const attempts = [
      ['bilibiliRefreshed', 'bilibili', 'Bilibili 音源链接失效，正在刷新…'],
      [
        'bilibiliFallbackTried',
        unmSourcesWithoutBilibili(),
        '正在匹配其他解灰音源…',
      ],
    ];
    for (const [flag, unmSources, stage] of attempts) {
      if (ctx[flag] || isStale()) continue;
      ctx[flag] = true;
      onStage?.(stage);
      const resolved = await this._resolveUnmSource(track, unmSources).catch(
        () => null
      );
      if (isStale()) {
        if (resolved?.blobUrl) URL.revokeObjectURL(resolved.blobUrl);
        return null;
      }
      if (resolved?.sourceUrl) return resolved;
    }
    return null;
  }
  async _handlePendingLoadError(errCode, howler, ctx) {
    if (
      this._pendingHowler !== howler ||
      !ctx ||
      ctx.switchSeq !== this._switchSeq
    ) {
      return;
    }
    if (ctx.recovering) return;
    ctx.recovering = true;
    this._clearLoadWatchdog();
    this._pendingHowler = null;
    this._destroyHowler(howler);
    if (this._pendingBlobUrl) {
      try {
        URL.revokeObjectURL(this._pendingBlobUrl);
      } catch (_) {
        /* ignore */
      }
      this._pendingBlobUrl = null;
    }

    const track = ctx.track;
    const switchSeq = ctx.switchSeq;
    const isStale = () => switchSeq !== this._switchSeq;

    try {
      if (!track?.id) {
        this._cancelPendingSwitch(true);
        return;
      }

      if (isQQTrackId(track.id)) {
        this._handleUnplayableTrack(track, ctx.ifUnplayableThen, switchSeq);
        return;
      }

      // 本地文件无云端降级源，直接给出原因并跳过
      if (track._local || isLocalTrackId(track.id)) {
        const msg =
          errCode === 3
            ? `无法播放本地文件 ${track.name || ''}: 音频解码失败`
            : `无法播放本地文件 ${track.name || ''}: 格式不受支持或文件不可读`;
        this._handleUnplayableTrack(
          track,
          ctx.ifUnplayableThen,
          switchSeq,
          msg.trim()
        );
        return;
      }

      if (ctx.sourceType === 'unm' && ctx.unmSource === 'bilibili') {
        const recovered = await this._recoverBilibiliSource(
          track,
          ctx,
          isStale,
          stage => (this._loadingStage = stage)
        );
        if (isStale()) return;
        if (recovered) {
          ctx.recovering = false;
          this._bufferPendingHowler(ctx, recovered);
          return;
        }
      }

      // 0. 偶发网络断流（code 1/2）：允许同源重试一次，避免无限循环
      if (
        !ctx.bilibiliFallbackTried &&
        (errCode === 1 || errCode === 2) &&
        ctx.networkRetries < 1
      ) {
        ctx.networkRetries += 1;
        this._loadingStage = '网络波动，正在重新连接…';
        const retried = await this._resolveTrackSource(track, {
          skipCache: ctx.cacheDeleted,
          levelOverride: ctx.actualLevel || null,
          skipLx: ctx.lxTried,
          skipUnm: ctx.unmTried,
        }).catch(() => null);
        if (isStale()) {
          if (retried?.blobUrl) URL.revokeObjectURL(retried.blobUrl);
          return;
        }
        if (retried?.sourceUrl) {
          ctx.recovering = false;
          this._bufferPendingHowler(ctx, retried);
          return;
        }
      }

      // 1. 缓存音源失败：清损坏缓存并重新在线拉取
      if (ctx.sourceType === 'cache' && !ctx.cacheDeleted) {
        ctx.cacheDeleted = true;
        this._loadingStage = '缓存损坏，正在重新拉取音源…';
        await deleteTrackSource(track.id).catch(() => {});
        const fresh = await this._resolveTrackSource(track, {
          skipCache: true,
        }).catch(() => null);
        if (isStale()) {
          if (fresh?.blobUrl) URL.revokeObjectURL(fresh.blobUrl);
          return;
        }
        if (fresh?.sourceUrl) {
          ctx.recovering = false;
          this._bufferPendingHowler(ctx, fresh);
          return;
        }
      }

      // 2. 网易云高音质播放失败：逐档降级 hires -> lossless -> exhigh(320K)
      if (
        (ctx.sourceType === 'netease' || ctx.sourceType === 'cache') &&
        isAccountLoggedIn()
      ) {
        if (ctx.requestedLevel) ctx.failedLevels.add(ctx.requestedLevel);
        if (ctx.actualLevel) ctx.failedLevels.add(ctx.actualLevel);
        let nextLevel = getNextDowngradeLevel(
          ctx.failedLevels,
          ctx.actualLevel || ctx.requestedLevel
        );
        while (nextLevel) {
          ctx.failedLevels.add(nextLevel);
          const nextLabel = LEVEL_DISPLAY_LABELS[nextLevel] || nextLevel;
          this._loadingStage = `当前音质不可用，降级尝试 ${nextLabel}…`;
          const downgraded = await this._resolveTrackSource(track, {
            skipCache: true,
            skipLx: true,
            skipUnm: true,
            levelOverride: nextLevel,
          }).catch(() => null);
          if (isStale()) {
            if (downgraded?.blobUrl) URL.revokeObjectURL(downgraded.blobUrl);
            return;
          }
          if (downgraded?.sourceUrl) {
            store.dispatch(
              'showToast',
              `当前音质播放失败，已自动降级为 ${downgraded.audioSourceMeta?.label || nextLabel}`
            );
            ctx.recovering = false;
            this._bufferPendingHowler(ctx, downgraded);
            return;
          }
          nextLevel = getNextDowngradeLevel(ctx.failedLevels, nextLevel);
        }
      }

      // LX 链接失效时先刷新一次，再按偏好尝试剩余音源。
      if (ctx.sourceType === 'lx' && !ctx.lxRefreshed) {
        ctx.lxRefreshed = true;
        ctx.lxTried = true;
        this._loadingStage = 'LX 音源链接失效，正在刷新…';
        const lxRefreshed = await this._resolveTrackSource(track, {
          skipCache: true,
          skipNetease: true,
          skipLx: false,
          skipUnm: true,
        }).catch(() => null);
        if (isStale()) {
          if (lxRefreshed?.blobUrl) URL.revokeObjectURL(lxRefreshed.blobUrl);
          return;
        }
        if (lxRefreshed?.sourceUrl) {
          ctx.recovering = false;
          this._bufferPendingHowler(ctx, lxRefreshed);
          return;
        }
      }

      const fallback = await this._resolveRemainingSources(track, ctx);
      if (isStale()) {
        if (fallback?.blobUrl) URL.revokeObjectURL(fallback.blobUrl);
        return;
      }
      if (fallback) {
        this._notifySourceFallback(fallback);
        ctx.recovering = false;
        this._bufferPendingHowler(ctx, fallback);
        return;
      }

      // 4. 所有可用源耗尽
      const reason =
        errCode === 3
          ? '音频解码失败（已尝试降级与解灰）'
          : errCode === 'timeout'
            ? '音频缓冲超时（已尝试降级与解灰）'
            : '音源链接失效或格式不受支持（已尝试降级与解灰）';
      this._handleUnplayableTrack(
        track,
        ctx.ifUnplayableThen,
        switchSeq,
        `无法播放 ${track.name || ''}: ${reason}`.trim()
      );
    } finally {
      if (this._pendingContext?.seq === ctx.seq) {
        ctx.recovering = false;
      }
    }
  }
  async _handleMediaLoadError(errCode, howler) {
    if (this._howler !== howler || this._loading) return;
    const track = this.currentTrack;
    if (!track?.id) return;

    if (
      !this._currentPlayContext ||
      this._currentPlayContext.trackId !== track.id
    ) {
      this._currentPlayContext = this._createPlayContext(track.id, track);
    }
    const ctx = this._currentPlayContext;
    const ctxSeq = ctx.seq;
    if (ctx.recovering) return;
    ctx.recovering = true;

    const resumeProgress = this.progress || 0;
    const switchSeq = this._switchSeq;
    const isStale = () =>
      this._switchSeq !== switchSeq ||
      this._howler !== howler ||
      this.currentTrackID !== track.id ||
      this._currentPlayContext?.seq !== ctxSeq;

    try {
      if (isQQTrackId(track.id)) {
        if (ctx.autoplay) {
          this._handleUnplayableTrack(track, ctx.ifUnplayableThen, switchSeq);
        }
        return;
      }
      // 本地文件无云端降级源，直接给出准确原因并切歌
      if (track._local || isLocalTrackId(track.id)) {
        const msg =
          errCode === 3
            ? '无法播放本地文件: 音频解码失败'
            : '无法播放本地文件: 格式不受支持或文件已损坏';
        this._handleUnplayableTrack(
          track,
          ctx.ifUnplayableThen,
          switchSeq,
          msg
        );
        return;
      }

      if (ctx.sourceType === 'unm' && ctx.unmSource === 'bilibili') {
        const recovered = await this._recoverBilibiliSource(
          track,
          ctx,
          isStale
        );
        if (isStale()) return;
        if (recovered) {
          ctx.unmSource = recovered.unmSource || '';
          ctx.ext = recovered.ext || '';
          ctx.recovering = false;
          this._audioSourceMeta = recovered.audioSourceMeta;
          this._replaceBlobRecords(recovered.blobUrl);
          this._playAudioSource(recovered.sourceUrl, ctx.autoplay !== false);
          this._seekHowler(resumeProgress, { explicit: false });
          return;
        }
      }

      // 1. 若当前播放来自 IndexedDB 缓存，先删除可能损坏/失效的缓存并重新在线拉取
      if (ctx.sourceType === 'cache' && !ctx.cacheDeleted) {
        ctx.cacheDeleted = true;
        console.warn(
          `[Player] 缓存音源播放失败(code ${errCode})，清理缓存并重新获取 id=${track.id}`
        );
        await deleteTrackSource(track.id).catch(() => {});
        const fresh = await this._resolveOnlineSource(track);
        if (isStale()) {
          if (fresh?.blobUrl) URL.revokeObjectURL(fresh.blobUrl);
          return;
        }
        if (fresh) {
          this._applySourceContext(ctx, fresh);
          this._audioSourceMeta = fresh.audioSourceMeta;
          this._replaceBlobRecords(fresh.blobUrl);
          ctx.recovering = false;
          this._playAudioSource(fresh.sourceUrl, ctx.autoplay);
          if (resumeProgress > 1) this._howler?.seek(resumeProgress);
          return;
        }
      }

      // 2. 网易云高音质（Hi-Res / FLAC）播放失败：自动逐档降级 hires -> lossless -> exhigh(320K)
      if (
        (ctx.sourceType === 'netease' || ctx.sourceType === 'cache') &&
        isAccountLoggedIn()
      ) {
        if (ctx.requestedLevel) ctx.failedLevels.add(ctx.requestedLevel);
        if (ctx.actualLevel) ctx.failedLevels.add(ctx.actualLevel);

        let nextLevel = getNextDowngradeLevel(
          ctx.failedLevels,
          ctx.actualLevel || ctx.requestedLevel
        );
        while (nextLevel) {
          ctx.failedLevels.add(nextLevel);
          console.warn(
            `[Player] 音源播放失败(code ${errCode})，自动降级尝试 level=${nextLevel} id=${track.id}`
          );
          const downgraded = await this._resolveNeteaseSource(track, {
            levelOverride: nextLevel,
          }).catch(() => null);
          if (isStale()) {
            if (downgraded?.blobUrl) URL.revokeObjectURL(downgraded.blobUrl);
            return;
          }
          if (downgraded?.sourceUrl) {
            this._applySourceContext(ctx, downgraded);
            this._audioSourceMeta = downgraded.audioSourceMeta;
            this._replaceBlobRecords(downgraded.blobUrl);
            const downgradedLabel =
              this._audioSourceMeta?.label ||
              LEVEL_DISPLAY_LABELS[nextLevel] ||
              nextLevel;
            store.dispatch(
              'showToast',
              `当前音质播放失败，已自动降级为 ${downgradedLabel}`
            );
            ctx.recovering = false;
            this._playAudioSource(downgraded.sourceUrl, ctx.autoplay);
            if (resumeProgress > 1) this._howler?.seek(resumeProgress);
            return;
          }
          nextLevel = getNextDowngradeLevel(ctx.failedLevels, nextLevel);
        }
      }

      // 播放中途 LX 链接失效时允许同源刷新一次。
      if (ctx.sourceType === 'lx' && !ctx.lxRefreshed) {
        ctx.lxRefreshed = true;
        ctx.lxTried = true;
        console.warn(
          `[Player] LX 音源播放失败(code ${errCode})，刷新 LX 代理链接重试 id=${track.id}`
        );
        const lxSource = await this._resolveLxSource(track, {}).catch(
          () => null
        );
        if (isStale()) {
          if (lxSource?.blobUrl) URL.revokeObjectURL(lxSource.blobUrl);
          return;
        }
        if (lxSource?.sourceUrl) {
          this._applySourceContext(ctx, lxSource);
          this._audioSourceMeta = lxSource.audioSourceMeta;
          this._replaceBlobRecords(lxSource.blobUrl);
          ctx.recovering = false;
          this._playAudioSource(lxSource.sourceUrl, ctx.autoplay);
          if (resumeProgress > 1) this._howler?.seek(resumeProgress);
          return;
        }
      }

      const fallback = await this._resolveRemainingSources(track, ctx);
      if (isStale()) {
        if (fallback?.blobUrl) URL.revokeObjectURL(fallback.blobUrl);
        return;
      }
      if (fallback) {
        this._notifySourceFallback(fallback);
        this._applySourceContext(ctx, fallback);
        this._audioSourceMeta = fallback.audioSourceMeta;
        this._replaceBlobRecords(fallback.blobUrl);
        ctx.recovering = false;
        this._playAudioSource(fallback.sourceUrl, ctx.autoplay);
        this._seekHowler(resumeProgress, { explicit: false });
        return;
      }

      // 4. 所有可用源均已耗尽，提示准确原因并切下一首
      const reason =
        errCode === 3
          ? '音频解码失败（已尝试降级与解灰）'
          : '音源链接失效或格式不受支持（已尝试降级与解灰）';
      this._handleUnplayableTrack(
        track,
        ctx.ifUnplayableThen,
        switchSeq,
        `无法播放 ${track.name || ''}: ${reason}`.trim()
      );
    } finally {
      if (this._currentPlayContext?.seq === ctxSeq) {
        ctx.recovering = false;
      }
    }
  }
  _unloadActiveHowlers(crossfadeMs = 0) {
    this._clearGaplessTimer();
    if (crossfadeMs !== 0 && this._outgoingHowler === this._howler) return;
    if (this._outgoingHowler) {
      const out = this._outgoingHowler;
      this._outgoingHowler = null;
      if (out !== this._howler) this._destroyHowler(out);
    }
    if (this._howler) {
      const cur = this._howler;
      this._howler = null;
      this._destroyHowler(cur);
    }
  }
  _getPlayUrl(source, eqEnabled) {
    if (
      eqEnabled &&
      process.env.IS_TAURI &&
      typeof source === 'string' &&
      /^https?:\/\//i.test(source) &&
      !source.startsWith(window.location.origin)
    ) {
      return `/audio-proxy?url=${encodeURIComponent(source)}`;
    }
    return source;
  }
  _replaceBlobRecords(newBlobUrl = null, deferMs = 0) {
    const staleUrls = this.createdBlobRecords.filter(
      url => url && url !== newBlobUrl
    );
    this.createdBlobRecords = newBlobUrl ? [newBlobUrl] : [];
    if (!staleUrls.length) return;
    const revokeAll = () => {
      for (const url of staleUrls) {
        try {
          URL.revokeObjectURL(url);
        } catch (_) {
          /* ignore */
        }
      }
    };
    if (deferMs > 0) {
      setTimeout(revokeAll, deferMs + 500);
    } else {
      revokeAll();
    }
  }
  _activateHowler(
    howler,
    {
      autoplay = true,
      crossfadeMs = 0,
      eqEnabled = false,
      adopted = false,
    } = {}
  ) {
    // 清除预加载待命阶段挂载的静默回调，避免重复绑定
    howler.off('end');
    howler.off('loaderror');
    howler.off('playerror');
    if (!adopted) howler.volume(crossfadeMs > 0 ? 0 : this.volume);

    howler.on('end', () => {
      // 仅当前活跃实例才响应 end（切歌后旧实例可能仍异步触发）
      if (this._howler !== howler) return;
      // 若用户正在等待另一首新歌缓冲，旧歌自然播完时仅停止旧歌，不劫持用户目标切歌
      if (this._loading) {
        this._setPlaying(false);
        return;
      }
      const ctx = this._currentPlayContext;
      if (ctx?.autoplay === false) return;
      // 试听片段 / 损坏文件常在几秒内触发 end；过短则先尝试重载音源
      const played = howler.seek() || 0;
      const duration = howler.duration() || 0;
      const expected = (this.currentTrack?.dt || 0) / 1000;
      const tooShort =
        isNeteaseTrack(this.currentTrack) &&
        ((duration > 0 && duration < 45 && expected > 90) ||
          (played > 0 && played < 20 && expected > 60));
      if (tooShort && !ctx?.shortEndRetried) {
        console.warn('[Player] 音频过早结束，尝试重载音源', {
          played,
          duration,
          expected,
          id: this.currentTrackID,
        });
        if (ctx) ctx.shortEndRetried = true;
        this._replaceCurrentTrackAudio(
          this.currentTrack,
          true,
          false,
          ctx?.ifUnplayableThen,
          0,
          { retryContext: ctx }
        );
        return;
      }
      this._nextTrackCallback();
    });

    this._howler = howler;
    if (!adopted) this._syncNativeEffects();
    howler.on('output', (requested, actual, warning) => {
      if (
        this._howler !== howler ||
        store.state.settings.outputDevice !== requested
      )
        return;
      if (requested !== actual) store.commit('changeOutputDevice', actual);
      const message = nativeOutput(actual)?.exclusive
        ? '已开启 WASAPI 独占播放，暂停时释放设备'
        : '已切换至共享播放';
      store.dispatch('showToast', warning || message);
    });
    howler.on('fallback', () => {
      if (this._howler !== howler) return;
      this._clearGaplessTimer();
      if (this._isWebAudioNeeded()) this._ensureWebAudioAttachedForCurrent();
      else this.setOutputDevice();
    });

    // Android 端由 Chromium WebView 独占管理 AudioFocus；若外部应用/来电抢占焦点触发原生 pause，同步回播放状态
    if (mobileState.isMobile && isAndroidEnv()) {
      const audioNode = howler._sounds?.[0]?._node;
      if (audioNode && !audioNode.__ypmAndroidPauseBound) {
        audioNode.__ypmAndroidPauseBound = true;
        audioNode.addEventListener('pause', () => {
          if (this._howler !== howler || this._loading) return;
          if (Date.now() < (this._seekGraceUntil || 0)) return;
          if (audioNode.paused && !audioNode.ended && this._playing) {
            this._setPlaying(false);
          }
        });
      }
      if (audioNode && !audioNode.__ypmAudioEnginePlayBound) {
        audioNode.__ypmAudioEnginePlayBound = true;
        const resume = () => {
          if (this._howler === howler && !audioNode.paused) {
            audioEngine.resume(audioNode);
          }
        };
        audioNode.addEventListener('play', resume);
        audioNode.addEventListener('playing', resume);
      }
    }

    // 挂载 10 段 Web Audio EQ + 响度归一化（两者皆关闭时直通零开销）
    const normMode = store.state.settings?.loudnessNormalization || 'off';
    const needsWebAudio = eqEnabled || normMode !== 'off';
    if (needsWebAudio) {
      const node = howler._sounds?.[0]?._node;
      if (node) {
        audioEngine.attachAudioElement(
          node,
          store.state.settings?.eqEnabled === true,
          store.state.settings?.eqGains,
          normMode,
          this._computeNormGainDb(this._currentTrack)
        );
        if (!autoplay && !this._playing) audioEngine.suspend();
      }
    }

    howler.on('loaderror', (_, errCode) => {
      if (this._howler !== howler || this._loading) return;
      // https://developer.mozilla.org/en-US/docs/Web/API/MediaError/code
      // code 3: MEDIA_ERR_DECODE, code 4: MEDIA_ERR_SRC_NOT_SUPPORTED
      const ctx = this._currentPlayContext;
      const retries = ctx?.networkRetries || 0;
      if (
        ctx?.autoplay === false ||
        ctx?.unmSource === 'bilibili' ||
        ctx?.bilibiliFallbackTried ||
        errCode === 3 ||
        errCode === 4 ||
        typeof errCode === 'string' ||
        retries >= 1
      ) {
        this._handleMediaLoadError(errCode, howler);
      } else {
        if (ctx) ctx.networkRetries = retries + 1;
        const t = this.progress;
        this._replaceCurrentTrackAudio(
          this.currentTrack,
          true,
          false,
          ctx?.ifUnplayableThen,
          0,
          {
            resumeProgress: t,
            stage: '网络波动，正在重新连接…',
            retryContext: ctx,
          }
        );
      }
    });
    howler.on('playerror', () => {
      if (this._howler !== howler || this._loading) return;
      const ctx = this._currentPlayContext;
      if (ctx?.autoplay === false) return;
      const retries = ctx?.playRetries || 0;
      if (
        ctx?.unmSource === 'bilibili' ||
        ctx?.bilibiliFallbackTried ||
        retries >= 1
      ) {
        this._handleMediaLoadError(4, howler);
        return;
      }
      if (ctx) ctx.playRetries = retries + 1;
      const t = this.progress;
      this._replaceCurrentTrackAudio(
        this.currentTrack,
        true,
        false,
        ctx?.ifUnplayableThen,
        0,
        { resumeProgress: t, stage: '播放中断，正在重试…', retryContext: ctx }
      );
    });
    if (!adopted) this.setOutputDevice();
    if (autoplay) {
      this.play(crossfadeMs);
      if (this._currentTrack.name) {
        setTitle(this._currentTrack);
      }
      setTrayLikeState(this.isCurrentTrackLiked);
    }
  }
  _playAudioSource(source, autoplay = true, crossfadeMs = 0) {
    // 仅释放当前/淡出实例，避免误杀后台预加载的待命实例
    this._unloadActiveHowlers(crossfadeMs);
    this._crossfadeTriggeredId = null;
    if (this._currentPlayContext) {
      this._currentPlayContext.autoplay = autoplay;
    }

    // 开启 10 段均衡器或音量均衡时，外部 HTTP(S) 音源走同源 /audio-proxy 避免 Web Audio CORS 限制
    const eqEnabled = this._isWebAudioNeeded();
    const playUrl = this._getPlayUrl(source, eqEnabled);

    const howler = createAudioSlot(
      {
        src: [playUrl],
        preload: true,
        volume: crossfadeMs > 0 ? 0 : this.volume,
      },
      eqEnabled,
      store.state.settings.outputDevice
    );
    this._activateHowler(howler, { autoplay, crossfadeMs, eqEnabled });
  }
  async _readAudioSourceHeader(source) {
    if (!source) return null;
    if (typeof Blob !== 'undefined' && source instanceof Blob) {
      return source.slice(0, Math.min(source.size, 65536)).arrayBuffer();
    }
    return source;
  }
  _createTypedAudioBlobURL(data, mime = '') {
    // 磁盘托管 Blob 直接零拷贝挂接 ObjectURL，兼容历史 ArrayBuffer 缓存
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
      const typed =
        mime && data.type !== mime ? data.slice(0, data.size, mime) : data;
      return URL.createObjectURL(typed);
    }
    const blobOptions = mime ? { type: mime } : undefined;
    return URL.createObjectURL(new Blob([data], blobOptions));
  }
  _sourceQualityRequest(
    track,
    { levelOverride = null, prefetch = false } = {}
  ) {
    const activeOverride =
      !prefetch &&
      String(this._trackQualityOverride?.trackId) === String(track.id)
        ? this._trackQualityOverride?.level
        : null;
    const override = levelOverride || activeOverride;
    return {
      requestedLevel: override
        ? resolveQualityLevel(override)
        : resolveTrackQualityLevel(store.state.settings?.musicQuality, track),
      override,
    };
  }
  _isSourceCacheQualityCompatible(record, { requestedLevel, override }) {
    if (record.from?.startsWith('unm:')) return !override;
    const level = String(record.level || '')
      .trim()
      .toLowerCase();
    if (level) return level === requestedLevel;
    if (override) return false;
    const targetBitRate = Number(LEVEL_TO_BR[requestedLevel]);
    const cachedBitRate = Number(record.bitRate);
    // 旧记录没有档位，只有两边的码率都已知时才做粗略比对。
    return (
      !targetBitRate ||
      !cachedBitRate ||
      Math.abs(cachedBitRate - targetBitRate) <= targetBitRate * 0.1
    );
  }
  _isTrialSongUrl(info) {
    if (!info) return true;
    // 明确试听片段
    if (info.freeTrialInfo != null) return true;
    // 部分接口用 privilege 标记试听消耗
    const ftp = info.freeTrialPrivilege;
    if (ftp && (ftp.resConsumable === true || ftp.userConsumable === true)) {
      // 黑胶 VIP 正常全曲时这两项多为 false；true 表示仍是试听策略
      return true;
    }
    // type === 1 在部分版本表示试听；仅当同时没有正常 br 时才判试听
    // 不单靠 type，避免 VIP 正常返回被误杀
    return false;
  }
  _isLxCacheStale(cached) {
    if (!cached || !String(cached.from || '').startsWith('lx:')) return false;
    const lxCfg = store.state.lxSourceState?.config;
    const lxRt = store.state.lxSourceState?.runtime;
    if (!lxCfg?.enabled || !lxCfg?.activeScriptId) return true;
    if (cached.lxScriptId && cached.lxScriptId !== lxCfg.activeScriptId) {
      return true;
    }
    if (
      cached.lxScriptVersion &&
      lxRt?.scriptId === cached.lxScriptId &&
      lxRt?.scriptVersion &&
      cached.lxScriptVersion !== lxRt.scriptVersion
    ) {
      return true;
    }
    return false;
  }
  _getUpcomingTrackID() {
    if (this._isPersonalFM) {
      const fmNextId = this._personalFMNextTrack?.id;
      if (!fmNextId || fmNextId == this._personalFMTrack?.id) {
        return undefined;
      }
      return fmNextId;
    }
    if (this._repeatMode === 'one') return undefined;
    const [nextId] = this._getNextTrack();
    return nextId;
  }
  _disposePreloadedEntry(entry) {
    if (!entry) return;
    if (entry.howler) {
      this._destroyHowler(entry.howler);
    }
    if (entry.blobUrl) {
      try {
        URL.revokeObjectURL(entry.blobUrl);
      } catch (_) {
        /* ignore */
      }
    }
  }
  _clearMetaPrewarm() {
    this._metaPrewarmKey = '';
    this._metaPrewarmPromise = null;
  }
  clearPreloadedTrack(bumpSeq = true) {
    this._clearGaplessTimer();
    this._clearMetaPrewarm();
    if (bumpSeq) {
      this._preloadSeq += 1;
    }
    this._preloadAttemptedKey = '';
    if (this._preloadedTrack) {
      const stale = this._preloadedTrack;
      this._preloadedTrack = null;
      this._disposePreloadedEntry(stale);
    }
  }
  _invalidatePreloadIfNeeded() {
    const nextId = this._getUpcomingTrackID();
    if (
      !this._preloadedTrack ||
      String(this._preloadedTrack.trackId) !== String(nextId)
    ) {
      this.clearPreloadedTrack();
    }
  }
  _isPreloadedEntryValid(entry, targetId) {
    if (!entry || String(entry.trackId) !== String(targetId)) return false;
    if (!entry.howler || entry.howler.state() === 'unloaded') return false;
    const eqEnabled = this._isWebAudioNeeded();
    if (entry.eqEnabled !== eqEnabled) return false;
    const isLocal = entry.contextSnapshot?.sourceType === 'local';
    if (!isLocal) {
      const qualityKey = String(store.state.settings?.musicQuality ?? 'auto');
      if (entry.qualityKey !== qualityKey) return false;
      if (
        !entry.blobUrl &&
        Date.now() - entry.createdAt >= PRELOAD_URL_TTL_MS
      ) {
        return false;
      }
      // LX 预加载条目需与当前启用状态、运行态就绪、脚本 ID 与运行时世代全部严格一致
      if (
        entry.contextSnapshot?.sourceType === 'lx' ||
        entry.contextSnapshot?.lxScriptId
      ) {
        const lxCfg = store.state.lxSourceState?.config;
        const lxRt = store.state.lxSourceState?.runtime;
        if (!lxCfg?.enabled || !lxCfg?.activeScriptId) return false;
        if (lxRt?.status !== 'ready' || lxRt?.scriptId !== lxCfg.activeScriptId)
          return false;
        if (entry.contextSnapshot.lxScriptId !== lxCfg.activeScriptId) {
          return false;
        }
        const entryGen = Number(entry.contextSnapshot.lxGeneration) || 0;
        const runtimeGen = Number(lxRt?.generation) || 0;
        if (entryGen <= 0 || runtimeGen <= 0 || entryGen !== runtimeGen) {
          return false;
        }
      }
    }
    return true;
  }
  _takePreloadedTrack(targetId) {
    if (this._isPreloadedEntryValid(this._preloadedTrack, targetId)) {
      const entry = this._preloadedTrack;
      this._preloadedTrack = null;
      this._preloadSeq += 1;
      this._preloadAttemptedKey = '';
      return entry;
    }
    this.clearPreloadedTrack();
    return null;
  }
  _promotePreloadedTrack(entry, autoplay = true, crossfadeMs = 0) {
    this._unloadActiveHowlers(crossfadeMs);
    this._crossfadeTriggeredId = null;
    this._progress = 0;
    this._audioSourceMeta = entry.audioSourceMeta;

    const ctx = this._createPlayContext(entry.trackId, entry.track);
    ctx.autoplay = autoplay;
    this._applySourceContext(ctx, entry.contextSnapshot);
    this._currentPlayContext = ctx;

    this._replaceBlobRecords(entry.blobUrl || null, crossfadeMs);
    this._activateHowler(entry.howler, {
      autoplay,
      crossfadeMs,
      eqEnabled: entry.eqEnabled,
    });
    console.debug(
      `[debug][Player.js] promoted preloaded track 👉 ${entry.track?.name} (${entry.audioSourceMeta?.label || ''})`
    );
  }
  _prewarmTrackCover(track, includeHiRes = false) {
    const pic = track?.al?.picUrl || '';
    if (!pic) return;
    if (pic.startsWith('/') || isQQTrackId(track.id)) {
      prewarmImage(pic);
      return;
    }
    const httpsPic = pic.replace(/^http:/, 'https:');
    prewarmImage(`${httpsPic}?param=224y224`);
    if (includeHiRes || store.state.showLyrics) {
      prewarmImage(`${httpsPic}?param=512y512`, 'large');
    }
  }
  async _resolveTrackSource(track, options = {}) {
    const { skipCache = false } = options;
    if (!track?.id) return null;
    if (isQQTrackId(track.id)) {
      options.onStage?.('正在获取 QQ 音乐音源…');
      const audio = await getQQAudio(track);
      if (!audio?.url) return null;
      const ext = normalizeExt(audio.format || extractExtFromUrl(audio.url));
      return {
        sourceUrl: audio.url,
        audioSourceMeta: formatQualityBadge('qq', audio.bitrate, ext),
        sourceType: 'qq',
        ext,
      };
    }
    if (track._local || isLocalTrackId(track.id)) {
      const ext = normalizeExt(track._ext);
      return {
        sourceUrl: `/local/audio?id=${encodeURIComponent(track.id)}`,
        blobUrl: null,
        audioSourceMeta: localBadge(track),
        sourceType: 'local',
        requestedLevel: '',
        actualLevel: '',
        ext,
        lxTried: false,
        unmTried: false,
      };
    }

    if (!isNeteaseTrack(track)) return null;
    // 1. 优先查 IndexedDB 缓存（若来自已停用/切换的 LX 脚本则跳过陈旧缓存）
    if (!skipCache) {
      const cached = await getTrackSource(String(track.id)).catch(() => null);
      const quality = this._sourceQualityRequest(track, options);
      if (
        cached?.source &&
        !this._isLxCacheStale(cached) &&
        this._isSourceCacheQualityCompatible(cached, quality)
      ) {
        const size =
          cached.source.size ??
          cached.source.byteLength ??
          (cached.source.length || 0);
        const headerBuf = await this._readAudioSourceHeader(cached.source);
        const magic = detectAudioMagic(headerBuf);
        if ((size > 0 && size < 200 * 1024) || !magic.valid) {
          deleteTrackSource(track.id).catch(() => {});
        } else {
          const mime =
            cached.mime || magic.mime || extToAudioMime(cached.ext) || '';
          const ext = cached.ext || magic.ext || mimeToAudioExt(mime) || '';
          let blobSrc = cached.source;
          if (typeof Blob !== 'undefined' && !(blobSrc instanceof Blob)) {
            blobSrc = new Blob([blobSrc], mime ? { type: mime } : undefined);
            migrateTrackSourceToBlob(cached, blobSrc, mime, ext);
          }
          const blobUrl = this._createTypedAudioBlobURL(blobSrc, mime);
          return {
            sourceUrl: blobUrl,
            blobUrl,
            audioSourceMeta: formatQualityBadge(
              cached.from || 'netease',
              cached.bitRate,
              ext,
              cached.level || ''
            ),
            sourceType: 'cache',
            requestedLevel: quality.requestedLevel,
            actualLevel: cached.level || '',
            ext,
            lxScriptId: String(cached.from || '').startsWith('lx:')
              ? cached.lxScriptId || ''
              : '',
            lxGeneration: String(cached.from || '').startsWith('lx:')
              ? Number(store.state.lxSourceState?.runtime?.generation) || 0
              : 0,
            unmTried: false,
          };
        }
      }
    }

    return this._resolveOnlineSource(track, options);
  }
  _onlineSourceOrder() {
    const preferred = store.state.settings.preferredAudioSource;
    return Object.hasOwn(ONLINE_SOURCE_ORDER, preferred)
      ? ONLINE_SOURCE_ORDER[preferred]
      : ONLINE_SOURCE_ORDER.netease;
  }
  async _resolveOnlineSource(track, options = {}) {
    const { skipNetease, skipLx, skipUnm, onStage } = options;
    const lxConfig = store.state.lxSourceState?.config;
    const attempted = new Set();
    for (const name of this._onlineSourceOrder()) {
      let source;
      if (name === 'netease' && !skipNetease) {
        onStage?.('正在获取网易云音源…');
        source = await this._resolveNeteaseSource(track, options).catch(
          () => null
        );
      } else if (
        name === 'lx' &&
        !skipLx &&
        process.env.IS_TAURI &&
        lxConfig?.enabled !== false &&
        lxConfig?.activeScriptId
      ) {
        onStage?.('正在通过 LX 自定义源解析…');
        source = await this._resolveLxSource(track, options).catch(() => null);
      } else if (
        name === 'unm' &&
        !skipUnm &&
        ipcRenderer &&
        store.state.settings.enableUnblockNeteaseMusic !== false
      ) {
        onStage?.('正在解灰匹配音源…');
        source = await this._resolveUnmSource(track).catch(() => null);
      } else {
        continue;
      }
      attempted.add(name);
      if (source?.sourceUrl) {
        return {
          ...source,
          neteaseTried: attempted.has('netease'),
          lxTried: attempted.has('lx'),
          unmTried: attempted.has('unm'),
        };
      }
    }
    return null;
  }
  _resolveRemainingSources(track, ctx) {
    return this._resolveOnlineSource(track, {
      skipNetease: ctx.neteaseTried,
      skipLx: ctx.lxTried,
      skipUnm: ctx.unmTried,
    });
  }
  _notifySourceFallback(source) {
    const name = { lx: 'LX 自定义音源', unm: 'UNM 解灰音源' }[
      source.sourceType
    ];
    store.dispatch('showToast', `播放失败，已切换至${name || '网易云音乐'}`);
  }
  async _resolveNeteaseSource(track, options) {
    if (isAccountLoggedIn()) {
      const { requestedLevel } = this._sourceQualityRequest(track, options);
      const cacheVersion = getSourceCacheVersion(track.id);
      const result = await getMP3(track.id, requestedLevel).catch(() => null);
      const info = result?.data?.[0];
      if (info?.url && !this._isTrialSongUrl(info)) {
        const sourceUrl = String(info.url).replace(/^http:/, 'https:');
        const actualExt =
          normalizeExt(info.type) || extractExtFromUrl(sourceUrl);
        const actualLevel = String(info.level || '')
          .trim()
          .toLowerCase();
        const cacheSpec = store.state.settings.automaticallyCacheSongs
          ? {
              track,
              url: sourceUrl,
              bitRate: info.br,
              from: 'netease',
              meta: { ext: actualExt, level: actualLevel, cacheVersion },
            }
          : null;
        return {
          sourceUrl,
          blobUrl: null,
          cacheSpec,
          audioSourceMeta: formatQualityBadge(
            'netease',
            info.br,
            actualExt,
            actualLevel
          ),
          sourceType: 'netease',
          requestedLevel,
          actualLevel: actualLevel || requestedLevel,
          ext: actualExt,
          unmTried: false,
        };
      }
    } else if (!options.levelOverride) {
      return {
        sourceUrl: `https://music.163.com/song/media/outer/url?id=${track.id}`,
        blobUrl: null,
        audioSourceMeta: formatQualityBadge(
          'netease',
          128000,
          'mp3',
          'standard'
        ),
        sourceType: 'netease-outer',
        requestedLevel: 'standard',
        actualLevel: 'standard',
        ext: 'mp3',
        unmTried: false,
      };
    }
    return null;
  }

  async _resolveLxSource(track, options) {
    const { requestedLevel } = this._sourceQualityRequest(track, options);
    const cacheVersion = getSourceCacheVersion(track.id);
    const lxRes = await lxResolveMusicUrl(
      track,
      requestedLevel,
      options.prefetch
    ).catch(() => null);
    if (lxRes?.url) {
      const sourceUrl = resolveAudioProxyUrl(lxRes.proxyUrl || lxRes.url);
      const lxFrom = `lx:${lxRes.scriptName || 'LX'}`;
      const ext =
        normalizeExt(lxRes.ext) || extractExtFromUrl(lxRes.url) || 'mp3';
      const bitRate = Number(lxRes.bitRate) || 320000;
      const actualLevel = String(lxRes.level || '').toLowerCase();
      const cacheSpec = store.state.settings.automaticallyCacheSongs
        ? {
            track,
            url: sourceUrl,
            bitRate,
            from: lxFrom,
            meta: {
              ext,
              level: actualLevel,
              lxScriptId: lxRes.scriptId || '',
              lxScriptVersion: lxRes.scriptVersion || '',
              cacheVersion,
            },
          }
        : null;
      return {
        sourceUrl,
        blobUrl: null,
        cacheSpec,
        audioSourceMeta: formatQualityBadge(lxFrom, bitRate, ext, actualLevel),
        sourceType: 'lx',
        requestedLevel,
        actualLevel: actualLevel || requestedLevel,
        ext,
        lxTried: true,
        lxScriptId: lxRes.scriptId || '',
        lxGeneration:
          Number(lxRes.generation) ||
          Number(store.state.lxSourceState?.runtime?.generation) ||
          0,
        unmTried: false,
      };
    }
    return null;
  }
  async _resolveUnmSource(track, unmSources = store.state.settings.unmSource) {
    if (
      !ipcRenderer ||
      store.state.settings.enableUnblockNeteaseMusic === false
    ) {
      return null;
    }
    const searchMode =
      store.state.settings.unmSearchMode === 'order-first' ? 1 : 0;
    const cacheVersion = getSourceCacheVersion(track.id);
    const retrieveSongInfo = await ipcRenderer
      .invoke('unblock-music', unmSources, track, {
        enableFlac: store.state.settings.unmEnableFlac || null,
        proxyUri: store.state.settings.unmProxyUri || null,
        searchMode,
        config: {
          'joox:cookie': store.state.settings.unmJooxCookie || null,
          'qq:cookie': store.state.settings.unmQQCookie || null,
          'ytdl:exe': sanitizeYtDlExe(store.state.settings.unmYtDlExe) || null,
        },
      })
      .catch(() => null);
    if (!retrieveSongInfo?.url) return null;

    const unmFrom = `unm:${retrieveSongInfo.source || 'unm'}`;
    if (retrieveSongInfo.source === 'bilibili') {
      const source = resolveBilibiliSource(
        track,
        retrieveSongInfo.url,
        unmFrom,
        cacheVersion
      );
      if (!source) return null;
      const { sourceUrl, buffer, mime, ext } = source;
      const blobUrl = sourceUrl
        ? null
        : this._createTypedAudioBlobURL(buffer, mime);
      return {
        sourceUrl: sourceUrl || blobUrl,
        blobUrl,
        audioSourceMeta: formatQualityBadge(unmFrom, 128000, ext),
        sourceType: 'unm',
        unmSource: sourceUrl ? 'bilibili' : '',
        requestedLevel: '',
        actualLevel: '',
        ext,
        unmTried: true,
      };
    }

    const ext = extractExtFromUrl(retrieveSongInfo.url);
    const cacheSpec = store.state.settings.automaticallyCacheSongs
      ? {
          track,
          url: retrieveSongInfo.url,
          bitRate: 128000,
          from: unmFrom,
          meta: { ext, cacheVersion },
        }
      : null;
    return {
      sourceUrl: retrieveSongInfo.url,
      blobUrl: null,
      cacheSpec,
      audioSourceMeta: formatQualityBadge(unmFrom, 128000, ext),
      sourceType: 'unm',
      requestedLevel: '',
      actualLevel: '',
      ext,
      unmTried: true,
    };
  }
  async _resolvePreloadAudioSource(track) {
    return this._resolveTrackSource(track, { prefetch: true });
  }
  _getUpcomingTrackIDs(maxCount = 4) {
    if (this._isPersonalFM || this._repeatMode === 'one') return [];
    const ids = [];
    const seen = new Set([this.currentTrackID]);
    const pushId = id => {
      if (id == null || seen.has(id) || ids.length >= maxCount) return;
      seen.add(id);
      ids.push(id);
    };
    for (const id of this._playNextList) {
      pushId(id);
      if (ids.length === maxCount) return ids;
    }
    const list = this.list;
    const total = list.length;
    if (total > 1) {
      let idx = this.current;
      for (let step = 0; step < Math.min(total, maxCount + 2); step++) {
        idx = this._reversed ? idx - 1 : idx + 1;
        if (idx < 0 || idx >= total) {
          if (this.repeatMode === 'on') {
            idx = this._reversed ? total - 1 : 0;
          } else {
            break;
          }
        }
        pushId(list[idx]);
      }
    }
    return ids;
  }
  _prewarmUpcomingTracks() {
    // 空闲、遮挡或托盘状态都只保留必要的音频预加载，避免歌词和封面对象驻留。
    if (powerState.level > 0) {
      this._clearMetaPrewarm();
      return null;
    }
    const ids = this._getUpcomingTrackIDs(4).filter(id => !isLocalTrackId(id));
    if (!ids.length) {
      this._clearMetaPrewarm();
      return null;
    }
    const key = `${this.currentTrackID}|${ids.join(',')}`;
    if (this._metaPrewarmKey === key && this._metaPrewarmPromise) {
      return this._metaPrewarmPromise;
    }
    this._metaPrewarmKey = key;

    // 批量预热队列后续 3–4 首的详情、封面与歌词（纯元信息，极低内存开销，连续切歌几乎零等待）
    const promise = getTrackDetail(ids.join(','))
      .then(data => {
        const songs = data?.songs || [];
        if (key !== this._metaPrewarmKey || powerState.level > 0) {
          if (key === this._metaPrewarmKey) this._clearMetaPrewarm();
          return [];
        }
        for (const t of songs) {
          this._prewarmTrackCover(t);
          if (t?.id) {
            getLyric(t.id).catch(() => {});
          }
        }
        return songs;
      })
      .catch(() => []);
    this._metaPrewarmPromise = promise;
    return promise;
  }
  _maybePreloadNextTrack(force = false) {
    if (store.state.settings?.preloadNextTrack === false) return;
    if (!force) {
      if (!this._playing || !this._howler) return;
      const pos = typeof this._progress === 'number' ? this._progress : 0;
      const dur =
        this._howler.duration() || (this._currentTrack?.dt || 0) / 1000;
      const reachedElapsed = pos >= PRELOAD_TRIGGER_ELAPSED_SEC;
      const nearEnd = dur > 0 && dur - pos <= PRELOAD_TRIGGER_REMAINING_SEC;
      if (!reachedElapsed && !nearEnd) return;
    }

    const nextTrackID = this._getUpcomingTrackID();
    if (!nextTrackID || nextTrackID === this.currentTrackID) return;
    if (this._isPreloadedEntryValid(this._preloadedTrack, nextTrackID)) return;

    const qualityKey = String(store.state.settings?.musicQuality ?? 'auto');
    const eqEnabled = this._isWebAudioNeeded();
    const attemptKey = `${this.currentTrackID}->${nextTrackID}|q:${qualityKey}|eq:${eqEnabled}`;
    if (!force && this._preloadAttemptedKey === attemptKey) return;
    this._preloadAttemptedKey = attemptKey;

    // 下一首本地歌曲不需要在线元数据预热，避免启动一个不会被消费的批量 Promise。
    const prewarmPromise = isLocalTrackId(nextTrackID)
      ? null
      : this._prewarmUpcomingTracks();
    this._preloadNextTrack(nextTrackID, prewarmPromise);
  }
  async _preloadNextTrack(nextTrackID, prewarmPromise = null) {
    if (
      store.state.settings?.preloadNextTrack === false ||
      !nextTrackID ||
      nextTrackID === this.currentTrackID
    ) {
      return false;
    }

    const seq = ++this._preloadSeq;
    const qualityKey = String(store.state.settings?.musicQuality ?? 'auto');
    const eqEnabled = this._isWebAudioNeeded();

    let track = null;
    if (prewarmPromise && !isLocalTrackId(nextTrackID)) {
      const prewarmed = await prewarmPromise.catch(() => []);
      track =
        prewarmed.find(s => String(s?.id) === String(nextTrackID)) || null;
      if (this._metaPrewarmPromise === prewarmPromise) {
        this._clearMetaPrewarm();
      }
    }
    if (!track) {
      const data = await getTrackDetail(nextTrackID).catch(() => null);
      track = data?.songs?.[0] || null;
    }
    if (seq !== this._preloadSeq || !track) {
      return false;
    }

    // 后台只准备音频，独立桌面歌词窗口自行获取当前曲目的歌词。
    if (powerState.level === 0) {
      this._prewarmTrackCover(track, true);
      if (!track._local && !prewarmPromise) getLyric(track.id).catch(() => {});
    }

    let resolved = await this._resolvePreloadAudioSource(track).catch(
      () => null
    );
    if (seq !== this._preloadSeq || !resolved?.sourceUrl) {
      if (resolved?.blobUrl) {
        try {
          URL.revokeObjectURL(resolved.blobUrl);
        } catch (_) {
          /* ignore */
        }
      }
      return false;
    }

    // 预加载阶段若开启自动缓存且尚未命中本地缓存：先单流下载写入 IndexedDB，再直接从 Blob 创建音频实例，
    // 彻底消除「cacheTrackSource + <audio> 双倍重复下载 50–100MB 无损音频」的带宽浪费！
    if (
      resolved.cacheSpec &&
      !resolved.blobUrl &&
      store.state.settings.automaticallyCacheSongs
    ) {
      const spec = resolved.cacheSpec;
      const cached = await cacheTrackSource(
        spec.track,
        spec.url,
        spec.bitRate,
        spec.from,
        spec.meta
      ).catch(() => null);
      if (seq !== this._preloadSeq) {
        return false;
      }
      if (cached?.blob instanceof Blob) {
        const blobUrl = this._createTypedAudioBlobURL(
          cached.blob,
          cached.mime || ''
        );
        resolved = {
          ...resolved,
          sourceUrl: blobUrl,
          blobUrl,
          cacheSpec: null,
          sourceType: 'cache',
        };
      }
    }

    const playUrl = this._getPlayUrl(resolved.sourceUrl, eqEnabled);
    const howler = createAudioSlot(
      {
        src: [playUrl],
        preload: true,
        volume: 0,
      },
      eqEnabled,
      store.state.settings.outputDevice
    );

    const entry = markRaw({
      trackId: track.id,
      track,
      sourceUrl: resolved.sourceUrl,
      playUrl,
      blobUrl: resolved.blobUrl || null,
      howler,
      audioSourceMeta: resolved.audioSourceMeta,
      contextSnapshot: {
        neteaseTried: resolved.neteaseTried,
        sourceType: resolved.sourceType,
        requestedLevel: resolved.requestedLevel,
        actualLevel: resolved.actualLevel,
        ext: resolved.ext,
        lxTried: Boolean(resolved.lxTried),
        lxScriptId: resolved.lxScriptId || '',
        lxGeneration: Number(resolved.lxGeneration) || 0,
        unmTried: resolved.unmTried,
        unmSource: resolved.unmSource,
      },
      qualityKey,
      eqEnabled,
      createdAt: Date.now(),
    });

    // 失败后立即释放备用音轨及 Blob URL，保留本首的尝试标记以免重复下载。
    howler.on('loaderror', () => {
      if (this._preloadedTrack?.howler === howler) {
        this._preloadedTrack = null;
        this._disposePreloadedEntry(entry);
      }
    });

    const prev = this._preloadedTrack;
    this._preloadedTrack = entry;
    if (prev) {
      this._disposePreloadedEntry(prev);
    }
    console.debug(
      `[debug][Player.js] preloaded next track 👉 ${track.name} (${resolved.audioSourceMeta?.label || ''})`
    );
    return true;
  }
  _applySourceContext(ctx, resolved) {
    ctx.sourceType = resolved.sourceType || ctx.sourceType;
    ctx.requestedLevel = resolved.requestedLevel || ctx.requestedLevel;
    ctx.actualLevel = resolved.actualLevel || '';
    ctx.ext = resolved.ext || '';
    ctx.neteaseTried ||= Boolean(resolved.neteaseTried);
    ctx.lxTried ||= Boolean(resolved.lxTried);
    ctx.unmTried ||= Boolean(resolved.unmTried);
    ctx.lxScriptId = resolved.lxScriptId || '';
    ctx.lxGeneration = Number(resolved.lxGeneration) || 0;
    ctx.unmSource = resolved.unmSource || '';
    ctx.pendingCacheSpec = resolved.blobUrl ? null : resolved.cacheSpec || null;
  }
  _bufferPendingHowler(ctx, resolved) {
    this._clearLoadWatchdog();
    if (this._pendingHowler) {
      const oldPending = this._pendingHowler;
      this._pendingHowler = null;
      this._destroyHowler(oldPending);
    }
    if (this._pendingBlobUrl && this._pendingBlobUrl !== resolved.blobUrl) {
      try {
        URL.revokeObjectURL(this._pendingBlobUrl);
      } catch (_) {
        /* ignore */
      }
    }

    this._applySourceContext(ctx, resolved);

    const track = ctx.track;
    const eqEnabled = this._isWebAudioNeeded();
    const playUrl = this._getPlayUrl(resolved.sourceUrl, eqEnabled);

    this._loading = true;
    this._pendingTrackId = track.id;
    this._loadingStage = '正在缓冲音频…';
    this._pendingBlobUrl = resolved.blobUrl || null;
    this._pendingContext = ctx;

    const pendingHowler = createAudioSlot(
      {
        src: [playUrl],
        preload: true,
        volume: ctx.crossfadeMs > 0 ? 0 : this.volume,
      },
      eqEnabled,
      store.state.settings.outputDevice
    );
    this._pendingHowler = pendingHowler;

    const watchdogMs =
      track._local || isLocalTrackId(track.id)
        ? LOAD_WATCHDOG_LOCAL_MS
        : LOAD_WATCHDOG_ONLINE_MS;
    this._loadWatchdog = setTimeout(() => {
      if (
        this._pendingHowler === pendingHowler &&
        ctx.switchSeq === this._switchSeq
      ) {
        console.warn(
          '[Player] 音频缓冲超时，尝试恢复或跳过',
          track.id,
          track.name
        );
        this._handlePendingLoadError('timeout', pendingHowler, ctx);
      }
    }, watchdogMs);

    let committed = false;
    const commitReady = () => {
      if (committed) return;
      if (
        this._pendingHowler !== pendingHowler ||
        ctx.switchSeq !== this._switchSeq
      ) {
        return;
      }
      committed = true;
      this._clearLoadWatchdog();
      this._pendingHowler = null;
      const blobUrl = this._pendingBlobUrl;
      this._pendingBlobUrl = null;
      this._pendingContext = null;

      // 1. 先为旧歌上报实际已播时长（此时旧 _howler 仍保持完整进度）
      const outgoingTrack = this._loadedTrack ?? this._currentTrack;
      if (
        ctx.autoplay !== false &&
        outgoingTrack?.name &&
        !outgoingTrack._local &&
        String(outgoingTrack.id) !== String(track.id)
      ) {
        const rawSeek = this._howler?.seek();
        const elapsed =
          typeof rawSeek === 'number' && Number.isFinite(rawSeek) && rawSeek > 0
            ? rawSeek
            : this._progress;
        this._scrobble(outgoingTrack, elapsed);
      }

      // 2. 卸载旧音频实例（crossfade / gapless 交由各自的淡出定时器处理）
      this._unloadActiveHowlers(ctx.crossfadeMs);
      this._crossfadeTriggeredId = null;

      // 3. 原子同步提交曲目元数据、音质标记、进度与上下文：封面/歌名/进度与新音频严格同步
      this._loadedTrack = track;
      this._currentTrack = track;
      this._audioSourceMeta = resolved.audioSourceMeta;
      this._currentPlayContext = ctx;
      this._progress = ctx.resumeProgress > 1 ? ctx.resumeProgress : 0;
      this._loading = false;
      this._pendingTrackId = null;
      this._loadingStage = '';
      this._replaceBlobRecords(blobUrl || null, ctx.crossfadeMs);
      this._updateMediaSessionMetaData(track);
      // 静默预热当前曲目歌词写入内存缓存，确保首次打开全屏歌词第 0 帧即确定布局不跳动
      if (track?.id && powerState.level === 0)
        getLyric(track.id).catch(() => {});

      // 缓冲期间可能已收到暂停指令，此时只切换曲目和已就绪的音频实例。
      if (!ctx.autoplay) this._setPlaying(false);
      this._activateHowler(pendingHowler, {
        autoplay: ctx.autoplay !== false,
        crossfadeMs: ctx.crossfadeMs,
        eqEnabled,
      });
      if (ctx.resumeProgress > 1) {
        this._howler?.seek(ctx.resumeProgress);
      }
    };

    pendingHowler.once('load', commitReady);
    pendingHowler.on('loaderror', (_, errCode) => {
      if (
        this._pendingHowler !== pendingHowler ||
        ctx.switchSeq !== this._switchSeq
      ) {
        return;
      }
      this._handlePendingLoadError(errCode, pendingHowler, ctx);
    });

    if (pendingHowler.state() === 'loaded') {
      commitReady();
    }
  }
  async _replaceCurrentTrack(
    id,
    autoplay = true,
    ifUnplayableThen = UNPLAYABLE_CONDITION.PLAY_NEXT_TRACK,
    crossfadeMs = 0,
    options = {}
  ) {
    const { isAutoAdvance = false } = options;
    if (!isAutoAdvance) {
      this._consecutiveFailures = 0;
    }

    const switchSeq = ++this._switchSeq;
    this._cancelPendingSwitch(false);
    if (
      this._trackQualityOverride &&
      String(this._trackQualityOverride.trackId) !== String(id)
    ) {
      this._trackQualityOverride = null;
    }
    this._clearGaplessTimer();
    this._gaplessTriggeredKey = '';
    this._preloadAttemptedKey = '';
    this._metaPrewarmKey = '';
    this._metaPrewarmPromise = null;

    // 命中已预热的下一首待命实例：零等待直接同步切换元数据与音频
    const preloaded = this._takePreloadedTrack(id);
    if (preloaded) {
      const outgoingTrack = this._loadedTrack ?? this._currentTrack;
      if (autoplay && outgoingTrack?.name && !outgoingTrack._local) {
        const rawSeek = this._howler?.seek();
        const elapsed =
          typeof rawSeek === 'number' && Number.isFinite(rawSeek) && rawSeek > 0
            ? rawSeek
            : this._progress;
        this._scrobble(outgoingTrack, elapsed);
      }
      const track = preloaded.track;
      this._loading = false;
      this._pendingTrackId = null;
      this._loadingStage = '';
      this._loadedTrack = track;
      this._currentTrack = track;
      this._updateMediaSessionMetaData(track);
      if (track?.id && powerState.level === 0)
        getLyric(track.id).catch(() => {});
      this._promotePreloadedTrack(preloaded, autoplay, crossfadeMs);
      return true;
    }

    // 切歌加载中：保持当前正在播的音频和底栏封面/歌名不变，仅在底栏封面与目标行显示转圈提示
    this._loading = true;
    this._pendingTrackId = id;
    this._loadingStage = isLocalTrackId(id)
      ? '正在加载本地音频…'
      : '正在加载歌曲信息…';
    this._pendingContext = markRaw({ autoplay });

    const data = await getTrackDetail(id).catch(() => null);
    const track = data?.songs?.[0];

    if (switchSeq !== this._switchSeq) return false;
    if (!track) {
      if (autoplay && id) {
        return this._handleUnplayableTrack(
          { id },
          ifUnplayableThen,
          switchSeq,
          isLocalTrackId(id) ? '未找到本地歌曲，请重新扫描音乐文件夹' : ''
        );
      }
      this._cancelPendingSwitch(true);
      return false;
    }

    // 拿到目标曲目元数据后立即并行预热封面（224 + 512），与音源解析/缓冲并发，
    // 确保音频就绪切换瞬间新封面已命中缓存，杜绝歌已换而旧封面滞留
    if (powerState.level === 0) this._prewarmTrackCover(track, true);

    const ctx = this._createPlayContext(track.id, track);
    ctx.autoplay = this._pendingContext.autoplay;
    ctx.ifUnplayableThen = ifUnplayableThen;
    ctx.crossfadeMs = ctx.autoplay ? crossfadeMs : 0;
    this._pendingContext = ctx;

    // 启动恢复（autoplay === false）：立即恢复元数据与音频实例，无需等待缓冲即可展示上次曲目
    if (!autoplay) {
      this._loadedTrack = track;
      this._currentTrack = track;
      this._updateMediaSessionMetaData(track);
      if (track?.id && powerState.level === 0)
        getLyric(track.id).catch(() => {});
      const resolved = await this._resolveTrackSource(track).catch(() => null);
      if (switchSeq !== this._switchSeq) {
        if (resolved?.blobUrl) URL.revokeObjectURL(resolved.blobUrl);
        return false;
      }
      this._cancelPendingSwitch(true);
      if (!resolved?.sourceUrl) return false;
      this._applySourceContext(ctx, resolved);
      this._currentPlayContext = ctx;
      this._audioSourceMeta = resolved.audioSourceMeta;
      this._replaceBlobRecords(resolved.blobUrl || null, 0);
      this._playAudioSource(resolved.sourceUrl, ctx.autoplay, 0);
      this._seekHowler(this._progress, { explicit: false });
      return true;
    }

    const resolved = await this._resolveTrackSource(track, {
      onStage: stage => {
        if (switchSeq === this._switchSeq) {
          this._loadingStage = stage;
        }
      },
    }).catch(() => null);

    if (switchSeq !== this._switchSeq) {
      if (resolved?.blobUrl) {
        try {
          URL.revokeObjectURL(resolved.blobUrl);
        } catch (_) {
          /* ignore */
        }
      }
      return false;
    }

    if (!resolved?.sourceUrl) {
      return this._handleUnplayableTrack(track, ifUnplayableThen, switchSeq);
    }

    // 启动恢复期间用户按下播放键时，沿用同一首歌曲的进度。
    if (!this._howler && this.currentTrackID === id) {
      ctx.resumeProgress = this.progress;
    }
    this._bufferPendingHowler(ctx, resolved);
    return true;
  }
  /**
   * 重载当前曲目音源（用于切换音质、切换 Web Audio/EQ、播放中断恢复）
   * @returns 是否成功触发音频替换
   */
  _replaceCurrentTrackAudio(
    track,
    autoplay,
    isCacheNextTrack,
    ifUnplayableThen = UNPLAYABLE_CONDITION.PLAY_NEXT_TRACK,
    crossfadeMs = 0,
    options = {}
  ) {
    const {
      resumeProgress = 0,
      stage = '正在重新加载音源…',
      retryContext,
    } = options;
    const switchSeq = this._beginPendingTrack(track.id, stage);
    // 同一首的错误恢复保留已尝试的来源和重试次数，旧实例的 end 不得改变新实例的播放意图。
    const ctx = retryContext
      ? markRaw({ ...retryContext })
      : this._createPlayContext(track.id, track);
    ctx.switchSeq = switchSeq;
    ctx.autoplay = autoplay;
    ctx.ifUnplayableThen = ifUnplayableThen;
    ctx.crossfadeMs = crossfadeMs;
    ctx.resumeProgress = resumeProgress;
    this._pendingContext = ctx;

    return this._resolveTrackSource(track, {
      onStage: s => {
        if (switchSeq === this._switchSeq) {
          this._loadingStage = s;
        }
      },
    })
      .catch(() => null)
      .then(resolved => {
        if (
          switchSeq !== this._switchSeq ||
          String(track.id) !== String(this.currentTrackID)
        ) {
          if (resolved?.blobUrl) {
            try {
              URL.revokeObjectURL(resolved.blobUrl);
            } catch (_) {
              /* ignore */
            }
          }
          return false;
        }
        if (!resolved?.sourceUrl) {
          return this._handleUnplayableTrack(
            track,
            ifUnplayableThen,
            switchSeq
          );
        }
        if (ctx.autoplay) {
          this._bufferPendingHowler(ctx, resolved);
          return true;
        }
        this._cancelPendingSwitch(true);
        this._applySourceContext(ctx, resolved);
        this._currentPlayContext = ctx;
        this._audioSourceMeta = resolved.audioSourceMeta;
        this._replaceBlobRecords(resolved.blobUrl || null, crossfadeMs);
        this._playAudioSource(resolved.sourceUrl, false, crossfadeMs);
        if (resumeProgress > 1) {
          this._howler?.seek(resumeProgress);
        }
        return true;
      });
  }
  _loadSelfFromLocalStorage() {
    let player = null;
    try {
      player = JSON.parse(localStorage.getItem('player'));
    } catch {
      player = null;
    }
    if (!player || typeof player !== 'object') return;
    for (const [key, value] of Object.entries(player)) {
      if (excludeSaveKeys.includes(key)) continue;
      this[key] = value;
    }
    this._restoreShuffleOrder();
  }
  _initMediaSession() {
    // Android 端由原生 MediaPlaybackService 的 MediaSessionCompat 统一接管，避免与 Chromium 内置 MediaSession 双会话互抢导致 ColorOS 16 秒暂停
    if (isAndroidEnv()) return;
    if ('mediaSession' in navigator) {
      // WebView 的媒体键也可能在原生队列交接时到达，和 IPC 指令按同一顺序执行。
      const onCommand = (action, handler) =>
        navigator.mediaSession.setActionHandler(action, event =>
          runForegroundCommand(() => handler(event))
        );
      onCommand('play', () => {
        this.play();
      });
      onCommand('pause', () => {
        this.pause();
      });
      onCommand('previoustrack', () => {
        this.playPrevTrack();
      });
      onCommand('nexttrack', () => {
        this._playNextTrack(this.isPersonalFM);
      });
      onCommand('stop', () => {
        this.pause();
      });
      onCommand('seekto', event => {
        this.seek(event.seekTime);
        this._updateMediaSessionPositionState();
      });
      onCommand('seekbackward', event => {
        this.seek(this.seek() - (event.seekOffset || 10));
        this._updateMediaSessionPositionState();
      });
      onCommand('seekforward', event => {
        this.seek(this.seek() + (event.seekOffset || 10));
        this._updateMediaSessionPositionState();
      });
    }
  }
  _updateMediaSessionMetaData(track) {
    if (isAndroidEnv() || 'mediaSession' in navigator === false) {
      return;
    }
    let artists = (track.ar || []).map(a => a.name);
    const pic = getTrackCover(track, 224);
    const artwork = [];
    if (pic.startsWith('/')) {
      artwork.push({ src: `${window.location.origin}${pic}` });
    } else if (pic && isNeteaseTrack(track)) {
      artwork.push(
        { src: pic, type: 'image/jpeg', sizes: '224x224' },
        { src: getTrackCover(track, 512), type: 'image/jpeg', sizes: '512x512' }
      );
    } else if (pic) {
      artwork.push({ src: pic });
    }
    const metadata = {
      title: track.name,
      artist: artists.join(','),
      album: track.al?.name || '',
      artwork,
      length: this.currentTrackDuration,
      trackId: this.current,
      url: '/trackid/' + track.id,
    };

    navigator.mediaSession.metadata = new window.MediaMetadata(metadata);
  }
  _updateMediaSessionPositionState() {
    if (isAndroidEnv() || 'mediaSession' in navigator === false) {
      return;
    }
    if ('setPositionState' in navigator.mediaSession) {
      navigator.mediaSession.setPositionState({
        duration: ~~(this.currentTrack.dt / 1000),
        playbackRate: 1.0,
        position: this.seek(),
      });
    }
  }
  _nextTrackCallback() {
    if (!this._currentTrack?._local) {
      this._scrobble(this._currentTrack, 0, true);
    }
    if (this._sleepTimer?.mode === 'afterTrack') {
      const action = this._sleepTimer.action;
      this.clearSleepTimer();
      this._triggerSleepAction(action);
      return;
    }
    if (!this.isPersonalFM && this.repeatMode === 'one') {
      this._replaceCurrentTrack(this.currentTrackID);
    } else {
      const next = this._preloadedTrack;
      if (
        next?.howler.queued &&
        this._isPreloadedEntryValid(next, this._getUpcomingTrackID())
      ) {
        // BASSmix 已在采样边界接管下一首。移交槽位时保留已输出的位置。
        next.howler.queued = false;
        this._playNextTrack(false, -1);
      } else {
        this._playNextTrack(this.isPersonalFM);
      }
    }
  }
  _loadPersonalFMNextTrack() {
    if (this._personalFMNextLoading) {
      return [false, undefined];
    }
    this._personalFMNextLoading = true;
    return personalFM()
      .then(result => {
        if (!result || !result.data) {
          this._personalFMNextTrack = undefined;
        } else {
          this._personalFMNextTrack = result.data[0];
          this._invalidatePreloadIfNeeded();
        }
        this._personalFMNextLoading = false;
        return [true, this._personalFMNextTrack];
      })
      .catch(() => {
        this._personalFMNextTrack = undefined;
        this._personalFMNextLoading = false;
        return [false, this._personalFMNextTrack];
      });
  }
  _playDiscordPresence(track, seekTime = 0) {
    if (
      process.env.IS_ELECTRON !== true ||
      store.state.settings.enableDiscordRichPresence === false
    ) {
      return null;
    }
    let copyTrack = { ...track };
    copyTrack.dt -= seekTime * 1000;
    ipcRenderer?.send('playDiscordPresence', copyTrack);
  }
  _pauseDiscordPresence(track) {
    if (
      process.env.IS_ELECTRON !== true ||
      store.state.settings.enableDiscordRichPresence === false
    ) {
      return null;
    }
    ipcRenderer?.send('pauseDiscordPresence', track);
  }
  _playNextTrack(isPersonal, crossfadeMs = 0, isAutoAdvance = false) {
    if (isPersonal) {
      this.playNextFMTrack(isAutoAdvance);
    } else {
      this.playNextTrack(crossfadeMs, isAutoAdvance);
    }
  }

  playNextTrack(crossfadeMs = 0, isAutoAdvance = false) {
    const [trackID, index] = this._getNextTrack();
    if (trackID === undefined) {
      this._switchSeq++;
      this._clearGaplessTimer();
      this._cancelPendingSwitch(true);
      this._howler?.stop();
      this._setPlaying(false);
      return false;
    }
    this._isPersonalFM = false;
    let next = index;
    if (index === INDEX_IN_PLAY_NEXT) {
      this._playNextList.shift();
      next = this.current;
    }
    this.current = next;
    this._replaceCurrentTrack(
      trackID,
      true,
      UNPLAYABLE_CONDITION.PLAY_NEXT_TRACK,
      crossfadeMs,
      { isAutoAdvance }
    );
    return true;
  }
  async playNextFMTrack(isAutoAdvance = false) {
    if (this._personalFMLoading) {
      return false;
    }

    if (!this._personalFMNextTrack?.id) {
      const seq = this._beginPendingTrack(null, '正在加载私人 FM…');
      this._personalFMLoading = true;
      let result = null;
      let retryCount = 5;
      for (; retryCount >= 0; retryCount--) {
        result = await personalFM().catch(() => null);
        if (seq !== this._switchSeq) {
          this._personalFMLoading = false;
          return false;
        }
        if (!result) {
          this._personalFMLoading = false;
          this._cancelPendingSwitch(true);
          store.dispatch('showToast', 'personal fm timeout');
          return false;
        }
        if (result.data?.length > 0) {
          break;
        } else if (retryCount > 0) {
          await delay(1000);
        }
      }
      this._personalFMLoading = false;

      if (retryCount < 0) {
        this._cancelPendingSwitch(true);
        let content = '获取私人FM数据时重试次数过多，请手动切换下一首';
        store.dispatch('showToast', content);
        console.log(content);
        return false;
      }
      // 这里只能拿到一条数据
      this._personalFMTrack = result.data[0];
    } else {
      if (this._personalFMNextTrack.id === this._personalFMTrack.id) {
        return false;
      }
      this._personalFMTrack = this._personalFMNextTrack;
    }
    this._isPersonalFM = true;
    this._replaceCurrentTrack(
      this._personalFMTrack.id,
      true,
      UNPLAYABLE_CONDITION.PLAY_NEXT_TRACK,
      0,
      { isAutoAdvance }
    );
    this._loadPersonalFMNextTrack();
    return true;
  }
  playPrevTrack(isAutoAdvance = false) {
    const [trackID, index] = this._getPrevTrack();
    if (trackID === undefined) return false;
    this._isPersonalFM = false;
    this.current = index;
    this._replaceCurrentTrack(
      trackID,
      true,
      UNPLAYABLE_CONDITION.PLAY_PREV_TRACK,
      0,
      { isAutoAdvance }
    );
    return true;
  }
  saveSelfToLocalStorage() {
    let player = {};
    for (let [key, value] of Object.entries(this)) {
      if (excludeSaveKeys.includes(key)) continue;
      player[key] = value;
    }

    localStorage.setItem('player', JSON.stringify(player));
  }

  _pausePendingPlayback() {
    if (this._pendingContext) {
      this._pendingContext.autoplay = false;
      this._pendingContext.crossfadeMs = 0;
    } else if (this._loading) {
      // 专辑、歌单或 FM 请求还未选定目标歌曲，取消后续自动切换。
      this._switchSeq++;
      this._cancelPendingSwitch(true);
    }
  }
  pause() {
    this._pausePendingPlayback();
    this._clearGaplessTimer();
    if (this._outgoingHowler && this._outgoingHowler !== this._howler) {
      this._outgoingHowler.pause();
    }
    if (this._currentPlayContext) this._currentPlayContext.autoplay = false;
    const targetHowler = this._howler;
    if (!targetHowler) {
      this._setPlaying(false);
      return;
    }
    if (
      this._loading ||
      targetHowler.state() !== 'loaded' ||
      !targetHowler.playing()
    ) {
      targetHowler.pause();
      this._setPlaying(false);
      setTitle(null);
      this._pauseDiscordPresence(this._currentTrack);
      return;
    }
    targetHowler.once('fade', () => {
      // 防止切歌时旧实例卸载触发 _stopFade 误暂停新歌
      if (this._howler !== targetHowler) return;
      targetHowler.pause();
      this._setPlaying(false);
      setTitle(null);
      this._pauseDiscordPresence(this._currentTrack);
    });
    targetHowler.fade(this.volume, 0, PLAY_PAUSE_FADE_DURATION);
  }
  play(fadeInMs = 0) {
    if (this._loading) {
      if (this._pendingContext) this._pendingContext.autoplay = true;
      return;
    }
    const targetHowler = this._howler;
    if (!targetHowler) return;
    if (this._currentPlayContext) this._currentPlayContext.autoplay = true;
    if (targetHowler.playing() && this._playing) return;

    const isGapless = fadeInMs < 0;
    const fadeDuration = fadeInMs > 0 ? fadeInMs : PLAY_PAUSE_FADE_DURATION;
    if (!isGapless && targetHowler.nativeId) targetHowler.volume(0);
    targetHowler.once('play', () => {
      if (this._howler !== targetHowler) return;
      this._consecutiveFailures = 0;
      if (isGapless) {
        targetHowler.volume(this.volume);
      } else {
        targetHowler.fade(0, this.volume, fadeDuration);
      }

      // 播放时确保开启player.
      // 避免因"忘记设置"导致在播放时播放器不显示的Bug
      this._enabled = true;
      this._setPlaying(true);
      this._reportStartPlay(this._currentTrack);
      this._notifyTrackChange(this._currentTrack);
      if (this._currentTrack.name) {
        setTitle(this._currentTrack);
      }
      this._playDiscordPresence(this._currentTrack, this.seek());
      if (store.state.lastfm.key !== undefined && this.currentTrack?.name) {
        trackUpdateNowPlaying({
          artist:
            this.currentTrack.ar?.[0]?.name ||
            this.currentTrack.artists?.[0]?.name ||
            '',
          track: this.currentTrack.name,
          album:
            this.currentTrack.al?.name || this.currentTrack.album?.name || '',
          trackNumber: this.currentTrack.no,
          duration: ~~((this.currentTrack.dt || 0) / 1000),
        });
      }
    });
    audioEngine.resume(targetHowler._sounds?.[0]?._node);
    targetHowler.play();
  }
  playOrPause() {
    if (this._playing && (this._loading || this._howler?.playing())) {
      this.pause();
      return;
    }
    if (this._loading) {
      this.play();
      return;
    }
    // 若音频实例为空、已卸载，或处于异常卡锁状态（Howler 认为在播但实际未发声），自动重载恢复
    const state = this._howler?.state?.();
    if (
      !this._howler ||
      state === 'unloaded' ||
      (this._howler.playing() && !this._playing)
    ) {
      if (this.currentTrackID) {
        this._replaceCurrentTrack(this.currentTrackID, true);
      }
      return;
    }
    this.play();
  }
  seek(time = null, sendMpris = true) {
    // Tauri 桌面歌词依赖 seeked 即时校准进度（Linux mpris 同理）；
    // 判 null 而非 truthy：seek(0) 也应发送，seek(null) 为读取用法不发
    if (time !== null) {
      const clamped = this._seekHowler(time);
      if (process.env.IS_TAURI && sendMpris) {
        ipcRenderer?.send('seeked', clamped);
      }
      if (this._playing) {
        this._playDiscordPresence(this._currentTrack, clamped);
      }
      return clamped;
    }
    if (this._howler === null) return 0;
    const pos = this._howler.seek();
    if (typeof pos !== 'number') return this._progress;
    const audioNode = this._howler?._sounds?.[0]?._node;
    if (
      audioNode?.seeking ||
      (Date.now() < this._seekGraceUntil && Math.abs(pos - this._progress) > 3)
    ) {
      return this._progress;
    }
    return pos;
  }
  mute() {
    if (this.volume === 0) {
      this.volume = this._volumeBeforeMuted;
    } else {
      this._volumeBeforeMuted = this.volume;
      this.volume = 0;
    }
  }
  setOutputDevice(notify = false) {
    const deviceId = store.state.settings.outputDevice || 'default';
    const slot = this._howler;
    if (!slot) return;
    // 原生混音器的设备对当前、淡出和排队源同时生效。待命槽位在激活前读取最新选择。
    if (notify && this._outgoingHowler && this._outgoingHowler !== slot) {
      const outgoing = this._outgoingHowler._sounds?.[0]?._node;
      if (outgoing) setBrowserOutput(outgoing, deviceId);
    }
    const node = slot._sounds?.[0]?._node;
    if (!node) {
      slot.setOutputDevice?.(deviceId, notify);
      return;
    }
    setBrowserOutput(node, deviceId).then(warning => {
      if (
        this._howler !== slot ||
        store.state.settings.outputDevice !== deviceId
      )
        return;
      if (warning) store.dispatch('showToast', warning);
    });
  }

  replacePlaylist(
    trackIDs,
    playlistSourceID,
    playlistSourceType,
    autoPlayTrackID = 'first'
  ) {
    this._isPersonalFM = false;
    this.clearPreloadedTrack();
    this.list = trackIDs;
    this.current = 0;
    this._playlistSource = {
      type: playlistSourceType,
      id: playlistSourceID,
    };
    if (this.shuffle) {
      const anchor =
        autoPlayTrackID === 'first'
          ? -1
          : trackIDs.findIndex(id => String(id) === String(autoPlayTrackID));
      this._shuffleTheList(anchor);
    }
    if (autoPlayTrackID === 'first') {
      this._replaceCurrentTrack(this.list[0]);
    } else {
      this.current = this.list.findIndex(
        id => String(id) === String(autoPlayTrackID)
      );
      this._replaceCurrentTrack(autoPlayTrackID);
    }
  }
  playAlbumByID(id, trackID = 'first') {
    const seq = this._beginPendingTrack(trackID, '正在加载专辑…');
    getAlbum(id)
      .then(data => {
        if (seq !== this._switchSeq) return;
        let trackIDs = (data?.songs || []).map(t => t.id);
        if (!trackIDs.length) {
          this._cancelPendingSwitch(true);
          return;
        }
        this.replacePlaylist(trackIDs, id, 'album', trackID);
      })
      .catch(() => {
        if (seq === this._switchSeq) {
          this._cancelPendingSwitch(true);
          store.dispatch('showToast', '获取专辑信息失败');
        }
      });
  }
  playPlaylistByID(id, trackID = 'first', noCache = false) {
    console.debug(
      `[debug][Player.js] playPlaylistByID 👉 id:${id} trackID:${trackID} noCache:${noCache}`
    );
    const seq = this._beginPendingTrack(trackID, '正在加载歌单…');
    getPlaylistDetail(id, noCache)
      .then(data => {
        if (seq !== this._switchSeq) return;
        let trackIDs = (data?.playlist?.trackIds || []).map(t => t.id);
        if (!trackIDs.length) {
          this._cancelPendingSwitch(true);
          return;
        }
        this.replacePlaylist(trackIDs, id, 'playlist', trackID);
      })
      .catch(() => {
        if (seq === this._switchSeq) {
          this._cancelPendingSwitch(true);
          store.dispatch('showToast', '获取歌单信息失败');
        }
      });
  }
  playArtistByID(id, trackID = 'first') {
    const seq = this._beginPendingTrack(trackID, '正在加载艺人歌曲…');
    getArtist(id)
      .then(data => {
        if (seq !== this._switchSeq) return;
        let trackIDs = (data?.hotSongs || []).map(t => t.id);
        if (!trackIDs.length) {
          this._cancelPendingSwitch(true);
          return;
        }
        this.replacePlaylist(trackIDs, id, 'artist', trackID);
      })
      .catch(() => {
        if (seq === this._switchSeq) {
          this._cancelPendingSwitch(true);
          store.dispatch('showToast', '获取艺人歌曲失败');
        }
      });
  }
  playTrackOnListByID(id, listName = 'default', listIndex = -1) {
    this._isPersonalFM = false;
    if (listName === 'default') {
      this.current =
        String(this.list[listIndex]) === String(id)
          ? listIndex
          : this.list.findIndex(t => String(t) === String(id));
    }
    this._replaceCurrentTrack(id);
  }
  async playIntelligenceListById(id, trackID = 'first', noCache = false) {
    const seq = this._beginPendingTrack(trackID, '正在加载歌单…');
    try {
      const data = await getPlaylistDetail(id, noCache);
      if (seq !== this._switchSeq) return;
      const trackIds = data?.playlist?.trackIds || [];
      const songId = trackIds[Math.floor(Math.random() * trackIds.length)]?.id;
      if (!songId) return;
      const result = await intelligencePlaylist({ id: songId, pid: id });
      if (seq !== this._switchSeq) return;
      const trackIDs = result.data.map(t => t.id);
      if (trackIDs.length)
        this.replacePlaylist(trackIDs, id, 'playlist', trackID);
    } catch {
      if (seq === this._switchSeq)
        store.dispatch('showToast', '获取歌单信息失败');
    } finally {
      if (seq === this._switchSeq) this._cancelPendingSwitch(true);
    }
  }
  addTrackToPlayNext(trackID, playNow = false) {
    if (playNow) {
      this._playNextList.unshift(trackID);
      this.playNextTrack();
    } else {
      this._playNextList.push(trackID);
      this._invalidatePreloadIfNeeded();
    }
  }
  playPersonalFM() {
    if (!this._personalFMTrack?.id) return;
    this._isPersonalFM = true;
    if (this._loading || this.currentTrackID !== this._personalFMTrack.id) {
      this._replaceCurrentTrack(this._personalFMTrack.id, true);
    } else {
      this.playOrPause();
    }
  }
  async moveToFMTrash(cardTrackId) {
    // 首页 FM 卡片可以独立操作。播放栏只能对实际正在展示的 FM 曲目反馈。
    const id = cardTrackId ?? (this.isPersonalFM ? this.currentTrackID : null);
    if (!id || String(id) !== String(this._personalFMTrack?.id)) return;
    if (await this.playNextFMTrack()) {
      await fmTrash(id).catch(() =>
        store.dispatch('showToast', '私人 FM 反馈失败')
      );
    }
  }

  sendSelfToIpcMain() {
    if (!isDesktopTray()) return false;
    const playing = this.playing === true;
    const liked = this.isCurrentTrackLiked;
    if (this._lastIpcPlaying === playing && this._lastIpcLiked === liked) {
      return false;
    }
    this._lastIpcPlaying = playing;
    this._lastIpcLiked = liked;
    setTrayLikeState(liked);
  }

  switchRepeatMode() {
    if (this._repeatMode === 'on') {
      this.repeatMode = 'one';
    } else if (this._repeatMode === 'one') {
      this.repeatMode = 'off';
    } else {
      this.repeatMode = 'on';
    }
    this._invalidatePreloadIfNeeded();
  }
  switchShuffle() {
    this.shuffle = !this.shuffle;
    this._invalidatePreloadIfNeeded();
  }
  switchReversed() {
    this.reversed = !this.reversed;
    this._invalidatePreloadIfNeeded();
  }
  /**
   * 切换音质后重载当前曲目音源：
   * - 传入 overrideQuality 时仅对当前曲目临时生效（不破坏全局「最高音质优先」策略）；
   * - 不传或传 null 时清除单曲覆盖并按当前全局策略重载；
   * 先清除该曲音源缓存（避免命中旧音质），再重新获取音源，保持进度与播放状态
   */
  switchQuality(overrideQuality = null) {
    this.clearPreloadedTrack();
    if (!isNeteaseTrack(this.currentTrack)) {
      this._trackQualityOverride = null;
      return;
    }
    if (overrideQuality) {
      this._trackQualityOverride = markRaw({
        trackId: this.currentTrack.id,
        level: resolveQualityLevel(overrideQuality),
      });
    } else {
      this._trackQualityOverride = null;
    }
    const progress = this.progress;
    const switchSeq = this._beginPendingTrack(
      this.currentTrack.id,
      '正在切换音质…'
    );
    this._pendingContext = markRaw({ autoplay: this.playing });
    deleteTrackSource(this.currentTrack.id)
      .catch(() => {})
      .then(() => {
        if (switchSeq !== this._switchSeq) return;
        return this._replaceCurrentTrackAudio(
          this.currentTrack,
          this._pendingContext.autoplay,
          false,
          UNPLAYABLE_CONDITION.PLAY_NEXT_TRACK,
          0,
          { resumeProgress: progress, stage: '正在切换音质…' }
        );
      });
  }

  clearPlayNextList() {
    this._playNextList = [];
    this._invalidatePreloadIfNeeded();
  }
  removeTrackFromQueue(index) {
    this._playNextList.splice(index, 1);
    this._invalidatePreloadIfNeeded();
  }
  movePlayNextTrack(fromIndex, toIndex) {
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= this._playNextList.length ||
      toIndex >= this._playNextList.length
    ) {
      return;
    }
    const copy = this._playNextList.slice();
    const [item] = copy.splice(fromIndex, 1);
    copy.splice(toIndex, 0, item);
    this._playNextList = copy;
    this._invalidatePreloadIfNeeded();
  }
  moveTrackInList(fromIndex, toIndex) {
    const arr = (this.shuffle ? this._shuffleOrder : this._list).slice();
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= arr.length ||
      toIndex >= arr.length
    ) {
      return;
    }
    const current = this.current;
    const [item] = arr.splice(fromIndex, 1);
    arr.splice(toIndex, 0, item);
    if (this.shuffle) {
      this._setShuffleOrder(arr);
    } else {
      this._list = arr;
    }
    if (fromIndex === current) this.current = toIndex;
    else if (fromIndex < current && toIndex >= current) this.current--;
    else if (fromIndex > current && toIndex <= current) this.current++;
    this._invalidatePreloadIfNeeded();
  }
  removeTrackFromList(index) {
    if (index < 0 || index >= this.list.length) return;
    const curIdx = this.current;
    const originalIndex = this.shuffle ? this._shuffleOrder[index] : index;
    const original = this._list.slice();
    original.splice(originalIndex, 1);
    this._list = original;
    if (this.shuffle) {
      const order = this._shuffleOrder
        .filter(i => i !== originalIndex)
        .map(i => (i > originalIndex ? i - 1 : i));
      this._setShuffleOrder(order);
    }
    const arr = this.list;
    if (index < curIdx) {
      this.current = Math.max(0, curIdx - 1);
      this._invalidatePreloadIfNeeded();
    } else if (index === curIdx && arr.length > 0) {
      const nextIdx = Math.min(curIdx, arr.length - 1);
      this.current = nextIdx;
      if (!this.isPersonalFM) this._replaceCurrentTrack(arr[nextIdx]);
    } else if (arr.length === 0) {
      this.current = 0;
      this.clearPreloadedTrack();
    } else {
      this._invalidatePreloadIfNeeded();
    }
  }
  clearPlaylist() {
    this._playNextList = [];
    this._list = [];
    this._setShuffleOrder([]);
    this.current = 0;
    this.clearPreloadedTrack();
  }
}
