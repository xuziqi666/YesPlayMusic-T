import { watch } from 'vue';
import { mobileState } from '@/utils/mobile';
import { powerState } from '@/utils/powerState';

// 限制应用额外持有的解码图和派生纹理。浏览器仍自行管理可见 DOM 和 HTTP 缓存。
const limitsMiB = {
  low: { small: 4, medium: 8, large: 8 },
  balanced: { small: 8, medium: 16, large: 16 },
  high: { small: 16, medium: 32, large: 32 },
};
const pools = {
  small: { entries: new Map(), bytes: 0 },
  medium: { entries: new Map(), bytes: 0 },
  large: { entries: new Map(), bytes: 0 },
};
const inflight = new Map();
const bindings = new Map();

function budget(tier) {
  if (powerState.releaseImages && tier !== 'small') return 0;
  const policy = limitsMiB[powerState.imageCachePolicy] || limitsMiB.balanced;
  const idle = powerState.level === 1 && tier !== 'small';
  return policy[tier] * 1024 * 1024 * (idle ? 0.5 : 1);
}

function trim(tier) {
  const pool = pools[tier];
  const limit = budget(tier);
  while (pool.bytes > limit) {
    const oldest = pool.entries.keys().next().value;
    pool.bytes -= pool.entries.get(oldest).bytes;
    pool.entries.delete(oldest);
  }
}

function remember(tier, key, { value, bytes }) {
  // 小图同样要计入 URL 和对象开销，尤其是本地 data URL 壁纸。
  const cost = Math.max(1024, bytes + key.length * 2);
  if (cost > budget(tier)) return;
  const pool = pools[tier];
  pool.entries.set(key, { value, bytes: cost });
  pool.bytes += cost;
  trim(tier);
}

export function peekArtwork(key) {
  for (const { entries } of Object.values(pools)) {
    const hit = entries.get(key);
    if (!hit) continue;
    entries.delete(key);
    entries.set(key, hit);
    return hit.value;
  }
}

// 一个原图可能同时服务于背景、光斑、阴影和取色。只在最后一个调用者离开时中断。
export function requestArtwork(key, tier, prepare, signal) {
  if (signal?.aborted) return Promise.resolve(null);
  if (mobileState.isMobile) {
    return prepare(signal || new AbortController().signal)
      .then(result => result?.value || null)
      .catch(() => null);
  }
  if (powerState.level >= 2) return Promise.resolve(null);
  const cached = peekArtwork(key);
  if (cached !== undefined) return Promise.resolve(cached);

  let job = inflight.get(key);
  if (!job) {
    const controller = new AbortController();
    job = { controller, users: 0 };
    inflight.set(key, job);
    job.promise = Promise.resolve()
      .then(() => !controller.signal.aborted && prepare(controller.signal))
      .then(result => {
        if (!result || controller.signal.aborted) return null;
        remember(result.tier || tier, key, result);
        return result.value;
      })
      .catch(() => null)
      .finally(() => {
        if (inflight.get(key) === job) inflight.delete(key);
      });
  }
  job.users++;
  if (!signal) return job.promise;
  return new Promise(resolve => {
    const cancel = () => {
      if (--job.users === 0 && inflight.get(key) === job) {
        inflight.delete(key);
        job.controller.abort();
      }
      resolve(null);
    };
    signal.addEventListener('abort', cancel, { once: true });
    job.promise.then(value => {
      signal.removeEventListener('abort', cancel);
      resolve(value);
    });
  });
}

function loadImage(url, tier, readable, signal) {
  if (!url || typeof Image === 'undefined') return Promise.resolve(null);
  // 只有跨域读像素才需要匿名 CORS，普通 img 继续兼容未开放 CORS 的 CDN。
  const cors =
    readable &&
    /^(https?:)?\/\//i.test(url) &&
    !url.startsWith(`${location.origin}/`);
  const key = `${cors ? 'cors' : 'img'}|${url}`;
  return requestArtwork(key, tier, open, signal);

  function open(abort) {
    return new Promise(resolve => {
      const image = new Image();
      if (cors) image.crossOrigin = 'anonymous';
      image.decoding = 'async';
      const finish = result => {
        image.onload = image.onerror = null;
        abort.removeEventListener('abort', cancel);
        if (!result) image.removeAttribute('src');
        resolve(result);
      };
      const cancel = () => finish(null);
      abort.addEventListener('abort', cancel, { once: true });
      image.onerror = cancel;
      image.onload = () => {
        const { naturalWidth, naturalHeight } = image;
        // 有些本地/QQ 封面只提供原图，不能让大图常驻缩略图池。
        const edge = Math.max(naturalWidth, naturalHeight);
        let actualTier = tier;
        if (edge > 384) actualTier = 'large';
        else if (edge > 144 && tier === 'small') actualTier = 'medium';
        finish({
          value: image,
          bytes: naturalWidth * naturalHeight * 4,
          tier: actualTier,
        });
      };
      image.src = url;
    });
  }
}

export function prewarmImage(url, tier = 'medium', signal) {
  return loadImage(url, tier, false, signal);
}

export function loadCanvasImage(url, signal) {
  return loadImage(url, 'large', true, signal);
}

function syncImage(state) {
  const { el, url, tier, visible } = state;
  const paused = powerState.level >= 2;
  const release =
    powerState.releaseImages &&
    (tier !== 'small' || Math.max(el.naturalWidth, el.naturalHeight) > 144);
  const offscreen = !visible || state.pane?.inert;
  if (offscreen || paused || !url) {
    state.request?.abort();
    state.request = null;
    // L2 保留最后一帧。只有真的隐藏时才卸下仍处于视口内的大图。
    if (release || (!paused && (offscreen || !url))) {
      el.removeAttribute('src');
      state.shown = '';
    }
    return;
  }
  if (state.shown === url || state.request) return;
  const request = new AbortController();
  state.request = request;
  prewarmImage(url, tier, request.signal).then(image => {
    if (request.signal.aborted || powerState.level >= 2) return;
    state.request = null;
    state.shown = url;
    if (!image) {
      el.removeAttribute('src');
      el.dispatchEvent(new Event('error'));
      return;
    }
    // 使用原始 URL，以便原有 CDN 重试、错误占位和原生图片操作继续生效。
    el.src = url;
  });
}

let observer;
let paneObserver;
export const vCachedImage = {
  mounted(el, { value, arg }) {
    if (mobileState.isMobile) {
      if (value) el.src = value;
      return;
    }
    if (!observer && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        entries => {
          for (const { target, isIntersecting } of entries) {
            const state = bindings.get(target);
            if (!state) continue;
            state.visible = isIntersecting;
            syncImage(state);
          }
        },
        { rootMargin: '160px' }
      );
    }
    // 主标签页以 visibility 和 inert 切换，几何交集本身不能判断该标签是否激活。
    const pane = el.closest('.tab-scroller');
    if (pane && typeof MutationObserver !== 'undefined') {
      if (!paneObserver) {
        paneObserver = new MutationObserver(changes => {
          const panes = new Set(changes.map(change => change.target));
          for (const state of bindings.values()) {
            if (panes.has(state.pane)) syncImage(state);
          }
        });
      }
      paneObserver.observe(pane, { attributeFilter: ['inert'] });
    }
    const state = {
      el,
      pane,
      url: value,
      tier: arg || 'medium',
      visible: !observer,
    };
    bindings.set(el, state);
    if (observer) observer.observe(el);
    else syncImage(state);
  },
  updated(el, { value, oldValue }) {
    if (value === oldValue) return;
    const state = bindings.get(el);
    if (!state) {
      if (value) el.src = value;
      else el.removeAttribute('src');
      return;
    }
    state.request?.abort();
    state.request = null;
    state.url = value;
    syncImage(state);
  },
  unmounted(el) {
    bindings.get(el)?.request?.abort();
    bindings.delete(el);
    observer?.unobserve(el);
    if (!bindings.size) paneObserver?.disconnect();
  },
};

watch(
  () => [
    powerState.level,
    powerState.releaseImages,
    powerState.imageCachePolicy,
  ],
  () => {
    if (mobileState.isMobile) return;
    if (powerState.level >= 2) {
      for (const job of inflight.values()) job.controller.abort();
      inflight.clear();
    }
    for (const tier of Object.keys(pools)) trim(tier);
    for (const state of bindings.values()) syncImage(state);
  }
);
