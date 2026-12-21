import { markRaw } from 'vue';
import { nativeOutput } from './audioOutput';
import { AudioEvents, clampVolume, HtmlAudioSlot } from './htmlAudioSlot';
import { powerState } from './powerState';

// 打开音源允许并行，混音器的控制命令按触发顺序执行，避免切歌时旧指令影响新槽位。
let controls = Promise.resolve();
function control(id, action, params = {}) {
  return nativeRequest({ op: 'control', id, action, ...params });
}

export function nativeRequest(request) {
  const result = controls.then(() =>
    window.__TAURI__.core.invoke('native_audio', { request })
  );
  controls = result.catch(() => {});
  return result;
}

function nativeSource(src) {
  const url = Array.isArray(src) ? src[0] : src;
  if (!url) return null;
  if (url.startsWith('/local/audio?')) {
    return new URL(url, window.location.origin).searchParams.get('id');
  }
  if (url.startsWith('/audio-proxy?')) return url;
  if (/^https?:\/\//i.test(url) && !url.startsWith(window.location.origin)) {
    return `/audio-proxy?url=${encodeURIComponent(url)}`;
  }
  return null;
}

class NativeAudioSlot extends AudioEvents {
  constructor(options, source, deviceId, snapshot = null) {
    super();
    this.options = options;
    this._state = 'loading';
    this._volume = clampVolume(options.volume);
    this._gain = 1;
    this._duration = 0;
    this._position = 0;
    this._clock = null;
    this._playing = false;
    this._revision = 0;
    this._playToken = 0;
    this._queueToken = 0;
    this._outputToken = 0;
    this._deviceId = deviceId || 'default';
    this._fade = null;
    this._timer = null;
    this._fallback = null;
    this.nativeId = null;
    this.queued = false;
    if (snapshot) {
      this.nativeId = snapshot.id;
      this._gain = 10 ** ((snapshot.gainDb || 0) / 20);
      this._duration = snapshot.duration;
      this._position = snapshot.progress || 0;
      this._state = 'loaded';
      this.queued = Boolean(snapshot.queued);
      this._playing = Boolean(snapshot.playing);
      if (this._playing && !snapshot.stalled) this._clock = performance.now();
    } else {
      this._open(source);
    }
  }

  suspendClock() {
    clearTimeout(this._timer);
    this._revision++;
  }

  resumeClock() {
    if (this._playing && this.nativeId) this._poll();
  }

  async _open(source) {
    let stream;
    try {
      stream = await window.__TAURI__.core.invoke('native_audio', {
        request: { op: 'open', source },
      });
    } catch (_) {
      // 当前格式或设备无法原生解码时，继续使用原始 URL。
    }
    if (this._state === 'unloaded' || this._fallback) {
      if (stream?.id) control(stream.id, 'unload');
      return;
    }
    if (!stream?.id) {
      this.useHtmlAudio();
      return;
    }
    this.nativeId = stream.id;
    this._duration = stream.duration;
    this._state = 'loaded';
    this._sendGain(this._volume);
    if (this._eq) this.setEqualizer(this._eq);
    if (this._position > 0) this.seek(this._position);
    if (this._playing) this.play();
    this._emit('load', 1);
  }

  useHtmlAudio() {
    if (this._fallback || this._state === 'unloaded') return;
    const pos = this.seek();
    const finishFade = this._fade !== null;
    this._release();
    const audio = new HtmlAudioSlot({ ...this.options, volume: this._volume });
    audio._listeners = this._listeners;
    this._fallback = audio;
    if (pos > 0) audio.seek(pos);
    this._emit('fallback');
    if (this._playing) audio.play();
    // 回退时音量已设为淡变终值。通知监听器完成暂停，避免计时器销毁后静音继续播放。
    if (finishFade) this._emit('fade', 1);
  }

  get _sounds() {
    return this._fallback?._sounds;
  }

  state() {
    return this._fallback?.state() ?? this._state;
  }

  duration() {
    return this._fallback?.duration() ?? this._duration;
  }

  playing() {
    return this._fallback?.playing() ?? this._playing;
  }

  setOutputDevice(deviceId, notify = false) {
    const target = nativeOutput(deviceId);
    if (!target) {
      this.useHtmlAudio();
      return;
    }
    this._deviceId = deviceId || 'default';
    const token = ++this._outputToken;
    if (!this.nativeId || !this._playing) return;
    control(this.nativeId, 'output', target)
      .then(result => this._reportOutput(token, result, notify))
      .catch(() => {
        if (token === this._outputToken) this.useHtmlAudio();
      });
  }

  _reportOutput(token, result, notify = false) {
    if (token !== this._outputToken || !result?.device) return;
    const requested = this._deviceId;
    if (result.warning) {
      this._deviceId = result.exclusive
        ? `exclusive:${result.device}`
        : result.device;
    }
    if (result.warning || notify) {
      this._emit('output', requested, this._deviceId, result.warning);
    }
  }

  setEqualizer(gains) {
    this._eq = gains;
    if (this.nativeId) control(this.nativeId, 'eq', { gains });
  }

  setNormalization(db) {
    this._gain = 10 ** (db / 20);
    if (!this._fade) this._sendGain(this._volume);
  }

  _sendGain(volume, ms = 0) {
    if (this.nativeId) {
      control(this.nativeId, 'gain', { value: volume * this._gain, ms });
    }
  }

  volume(value) {
    if (this._fallback) return this._fallback.volume(value);
    if (value === undefined) return this._volume;
    clearTimeout(this._fade);
    this._fade = null;
    this._volume = clampVolume(value);
    this._sendGain(this._volume);
    return this;
  }

  fade(from, to, duration) {
    if (this._fallback) return this._fallback.fade(from, to, duration);
    this.volume(from);
    const ms = Math.max(0, Math.round(duration));
    this._volume = clampVolume(to);
    this._sendGain(this._volume, ms);
    this._fade = setTimeout(() => {
      this._fade = null;
      this._emit('fade', 1);
    }, ms);
    return this;
  }

  seek(position) {
    if (this._fallback) return this._fallback.seek(position);
    if (position == null) {
      // 歌词逐帧读取本地时钟，仅播放时低频校准，网络停顿时冻结。
      const elapsed =
        this._clock == null ? 0 : (performance.now() - this._clock) / 1000;
      return Math.min(this._duration || Infinity, this._position + elapsed);
    }
    this._position = Math.min(
      this._duration || Infinity,
      Math.max(0, Number(position) || 0)
    );
    this._clock = null;
    if (this.nativeId) {
      clearTimeout(this._timer);
      const revision = ++this._revision;
      control(this.nativeId, 'seek', { position: this._position })
        .then(() => {
          if (revision === this._revision && this._playing) this._poll();
        })
        .catch(() => {
          if (revision === this._revision) this.useHtmlAudio();
        });
    }
    return this;
  }

  async _poll() {
    clearTimeout(this._timer);
    if (!this._playing || !this.nativeId) return;
    const revision = ++this._revision;
    const token = this._outputToken;
    const status = await control(this.nativeId, 'status').catch(() => null);
    if (revision !== this._revision) return;
    if (!status) return this.useHtmlAudio();
    this._reportOutput(token, status);
    if (Number.isFinite(status.position)) this._position = status.position;
    if (status.ended) {
      this._clock = null;
      this._playing = false;
      clearTimeout(this._fade);
      this._fade = null;
      if (this._duration && status.position == null)
        this._position = this._duration;
      this._emit('end', 1);
      return;
    }
    this._clock = status.stalled ? null : performance.now();
    const remaining = this._duration - this._position;
    // 空闲时由本地时钟插值。接近曲尾或缓冲中仍需及时校准。
    const idle = powerState.level === 1 && remaining > 3 && !status.stalled;
    const interval =
      document.hidden || powerState.level >= 2 || idle ? 1000 : 350;
    const delay =
      status.drainMs ||
      (remaining > 0
        ? Math.min(interval, Math.max(50, remaining * 1000))
        : interval);
    // 隐藏窗口的 JS 计时器会被合并。曲尾直接等待 BASS 通知，保留设备缓冲排空时间。
    const nearEnd = remaining > 0 && remaining <= 3 && !status.stalled;
    if (document.hidden && (status.drainMs || nearEnd)) {
      const ms = status.drainMs || Math.max(50, Math.ceil(remaining * 1000));
      try {
        // 等待期间允许暂停、跳转和交接，返回后只复核仍然有效的槽位。
        await window.__TAURI__.core.invoke('native_audio', {
          request: { op: 'waitForEnd', ms },
        });
        if (revision === this._revision) this._poll();
        return;
      } catch (_) {
        if (revision !== this._revision) return;
      }
    }
    this._timer = setTimeout(() => this._poll(), delay);
  }

  play() {
    if (this._fallback) return this._fallback.play();
    if (this._state === 'unloaded') return 1;
    this._playing = true;
    if (!this.nativeId) return 1;
    const token = ++this._playToken;
    const outputToken = ++this._outputToken;
    const id = this.nativeId;
    control(id, 'play', nativeOutput(this._deviceId))
      .then(result => {
        if (token !== this._playToken) return;
        this._reportOutput(outputToken, result);
        this._emit('play', 1);
        this._poll();
      })
      .catch(() => {
        if (token === this._playToken) this.useHtmlAudio();
      });
    return 1;
  }

  pause() {
    if (this._fallback) return this._fallback.pause();
    this._position = this.seek();
    this._clock = null;
    this._playing = false;
    this._playToken++;
    this._outputToken++;
    this._revision++;
    clearTimeout(this._timer);
    clearTimeout(this._fade);
    this._fade = null;
    if (this.nativeId) control(this.nativeId, 'pause');
    return this;
  }

  stop() {
    this.pause();
    this.seek(0);
    return this;
  }

  queueAfter(previous) {
    if (this.queued) return;
    this.queued = true;
    const token = ++this._queueToken;
    control(this.nativeId, 'queue', { previous }).catch(() => {
      if (token === this._queueToken) this.queued = false;
    });
  }

  cancelQueue() {
    if (!this.queued) return;
    this.queued = false;
    control(this.nativeId, 'cancelQueue');
  }

  _release() {
    this._position = this.seek();
    this._clock = null;
    this._playToken++;
    this._outputToken++;
    this._revision++;
    clearTimeout(this._timer);
    clearTimeout(this._fade);
    this._fade = null;
    if (this.nativeId) control(this.nativeId, 'unload');
    this.nativeId = null;
    this.queued = false;
  }

  unload() {
    this._release();
    this._fallback?.unload();
    this._state = 'unloaded';
    this._playing = false;
    this.off();
    return this;
  }
}

// 原生后台会话已持有打开的文件和混音器位置。交还时只重建 JS 观察器和 HTML 回退地址。
export function adoptLocalSlot(track, snapshot, volume, deviceId) {
  const options = {
    src: [`/local/audio?id=${encodeURIComponent(track.id)}`],
    preload: true,
    volume,
  };
  return markRaw(new NativeAudioSlot(options, null, deviceId, snapshot));
}

export function retireOutgoingSlot({ id, ms }) {
  setTimeout(() => control(id, 'unload').catch(() => {}), ms + 100);
}

export function createAudioSlot(options, needsWebAudio, deviceId) {
  const source = nativeSource(options.src);
  const config = { ...options, needsCors: Boolean(needsWebAudio) };
  if (
    source &&
    process.env.IS_TAURI &&
    window.__TAURI__?.core?.invoke &&
    /Windows/i.test(navigator.userAgent) &&
    nativeOutput(deviceId)
  ) {
    return markRaw(new NativeAudioSlot(config, source, deviceId));
  }
  return markRaw(new HtmlAudioSlot(config));
}
