<template>
  <div class="window-buttons" @mousedown.stop @dblclick.stop>
    <button class="win-btn minimize" title="最小化" @click="send('minimize')">
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <path d="M0 5h10" stroke="currentColor" stroke-width="1" />
      </svg>
    </button>
    <button
      ref="maxBtn"
      class="win-btn max-restore"
      :title="isMaximized ? '向下还原' : '最大化'"
      @click="toggleMaximize"
    >
      <svg
        v-if="isMaximized"
        width="10"
        height="10"
        viewBox="0 0 10 10"
        aria-hidden="true"
      >
        <path
          d="M2.5 2.5v-2h7v7h-2M0.5 2.5h7v7h-7z"
          fill="none"
          stroke="currentColor"
          stroke-width="1"
        />
      </svg>
      <svg v-else width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <rect
          x="0.5"
          y="0.5"
          width="9"
          height="9"
          fill="none"
          stroke="currentColor"
          stroke-width="1"
        />
      </svg>
    </button>
    <button class="win-btn close" title="关闭" @click="send('close')">
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <path
          d="M0.5 0.5l9 9M9.5 0.5l-9 9"
          stroke="currentColor"
          stroke-width="1"
        />
      </svg>
    </button>
  </div>
</template>

<script>
import { ref } from 'vue';
import { fullscreenState, toggleFullscreen } from '@/utils/fullscreen';

const ipc = process.env.IS_TAURI
  ? window.require('electron').ipcRenderer
  : null;
// 主页面与歌词共用窗口状态，全屏切换卸载按钮时仍能接收还原事件。
const isMaximized = ref(null);
const unlisten = ipc?.on('isMaximized', (_, value) => {
  isMaximized.value = Boolean(value);
});
// 启动时窗口可能已经最大化。若查询期间收到了状态事件，以事件为准。
window.__TAURI__?.window
  ?.getCurrentWindow?.()
  ?.isMaximized?.()
  .then(value => {
    isMaximized.value ??= value;
  })
  .catch(() => {});
if (import.meta.hot) import.meta.hot.dispose(() => unlisten?.());

export function toggleMaximize() {
  if (fullscreenState.active) toggleFullscreen();
  else ipc?.send('maximizeOrUnmaximize');
}

export default {
  name: 'WindowButtons',
  props: {
    active: { type: Boolean, default: true },
  },
  setup() {
    return { isMaximized, toggleMaximize };
  },
  watch: {
    active(value) {
      if (value) this.scheduleSync();
      else this.clearRect();
    },
    isMaximized() {
      this.scheduleSync();
    },
  },
  mounted() {
    this.scheduleSync();
    window.addEventListener('resize', this.scheduleSync, { passive: true });
    document.addEventListener('fullscreenchange', this.scheduleSync);
    document.addEventListener('visibilitychange', this.scheduleSync);
  },
  beforeUnmount() {
    window.removeEventListener('resize', this.scheduleSync);
    document.removeEventListener('fullscreenchange', this.scheduleSync);
    document.removeEventListener('visibilitychange', this.scheduleSync);
    if (this.active) this.clearRect();
  },
  methods: {
    send(channel) {
      ipc?.send(channel);
    },
    clearRect() {
      cancelAnimationFrame(this.syncFrame);
      this.syncFrame = 0;
      ipc?.send('setMaxButtonRect', 0, 0, 0, 0);
    },
    scheduleSync() {
      if (!this.active || this.syncFrame || document.hidden) return;
      this.syncFrame = requestAnimationFrame(() => {
        this.syncFrame = 0;
        if (!this.active || !this.$refs.maxBtn || document.hidden) return;
        if (document.fullscreenElement || fullscreenState.active) {
          this.clearRect();
          return;
        }
        // Windows 11 贴靠布局使用物理像素，只上报当前页面的最大化按钮。
        const { left, top, width, height } =
          this.$refs.maxBtn.getBoundingClientRect();
        const scale = window.devicePixelRatio || 1;
        const rect = [left, top, width, height].map(value =>
          Math.round(value * scale)
        );
        ipc?.send('setMaxButtonRect', ...rect);
      });
    },
  },
};
</script>

<style lang="scss" scoped>
.window-buttons {
  display: flex;
  user-select: none;
  -webkit-app-region: no-drag;
}
.win-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  color: inherit;
  width: 32px;
  height: 30px;
  border-radius: 0;
  font-size: 14px;
  -webkit-app-region: no-drag;
  &:hover {
    background: var(--color-secondary-bg-for-transparent);
  }
  &:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }
  &.close:hover {
    background: #c42b1c;
    color: white;
  }
}
</style>
