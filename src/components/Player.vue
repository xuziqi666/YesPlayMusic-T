<template>
  <div
    class="player"
    :class="{ collapsed: barCollapsed }"
    role="region"
    aria-label="播放器"
    @keydown.space.stop
    @pointerenter="barHovered = true"
    @pointerleave="barHovered = false"
  >
    <button
      v-if="!barPinned"
      class="player-reveal"
      aria-label="展开播放栏"
      :aria-expanded="!barCollapsed"
      :tabindex="barCollapsed ? 0 : -1"
      @click="revealBar"
    ></button>
    <div
      class="controls"
      :inert="barCollapsed"
      @pointerdown.capture="barKeyboardFocus = false"
      @focusin="barKeyboardFocus = $event.target.matches(':focus-visible')"
      @focusout="barKeyboardFocus = false"
      @keydown="barKeyboardFocus = true"
    >
      <div class="transport">
        <button-icon
          class="mode-btn"
          :disabled="!hasTrack || player.isPersonalFM"
          :class="{ active: player.repeatMode !== 'off' || player.shuffle }"
          :title="`${modeLabel} · 点击切换播放模式`"
          @click="cycleMode"
        >
          <svg-icon :icon-class="modeIcon" />
        </button-icon>
        <button-icon
          v-if="player.isPersonalFM"
          class="fm-trash-btn"
          title="不喜欢"
          :disabled="!hasTrack"
          @click="moveToFMTrash"
        >
          <svg-icon icon-class="thumbs-down" />
        </button-icon>
        <button-icon
          v-else
          class="prev-btn"
          :title="$t('player.previous')"
          :disabled="!hasTrack"
          @click="playPrevTrack"
        >
          <svg-icon icon-class="play" />
          <svg-icon icon-class="play" />
        </button-icon>
        <button-icon
          ref="playButton"
          class="play"
          :title="$t(playing ? 'player.pause' : 'player.play')"
          :disabled="!hasTrack"
          @click="playOrPause"
        >
          <svg-icon :icon-class="playing ? 'pause' : 'play'" />
        </button-icon>
        <button-icon
          class="next-btn"
          :title="$t('player.next')"
          :disabled="!hasTrack"
          @click="playNextTrack"
        >
          <svg-icon icon-class="play" />
          <svg-icon icon-class="play" />
        </button-icon>
      </div>

      <div class="playing">
        <button
          class="cover-wrap"
          :disabled="!hasTrack"
          :title="
            player.loading ? loadingLabel : hasTrack ? '展开沉浸式歌词' : ''
          "
          @click="toggleLyrics"
        >
          <span aria-hidden="true">♪</span>
          <img
            v-if="coverSrc"
            :key="coverSrc"
            v-cached-image:small="coverSrc"
            alt=""
            @error="$event.target.hidden = true"
          />
          <span v-if="player.loading" class="cover-loading-overlay">
            <span class="cover-spinner"></span>
          </span>
          <span v-else-if="hasTrack" class="cover-hover-hint">
            <svg-icon icon-class="arrow-up" />
          </span>
        </button>
        <div class="track-info" :title="hasTrack ? audioSource : ''">
          <div class="metadata" :class="{ 'hide-time': !showTime }">
            <span v-if="showTime" class="time-display">{{
              formattedProgress
            }}</span>
            <div class="labels">
              <button
                class="name"
                :disabled="!hasTrack"
                :title="hasTrack ? `${trackFullTitle} · 展开沉浸式歌词` : ''"
                @click="toggleLyrics"
                >{{ hasTrack ? trackFullTitle : $appName }}</button
              >
              <div v-if="player.loading" class="artist" role="status">{{
                loadingLabel
              }}</div>
              <div
                v-else-if="hasTrack && currentTrack.ar?.length"
                class="artist"
              >
                <template
                  v-for="(artist, index) in currentTrack.ar"
                  :key="`${artist.id}-${index}`"
                >
                  <span v-if="index"> / </span>
                  <button
                    v-if="canUseNetease && artist.id"
                    :title="artist.name"
                    @click="goToArtist(artist.id)"
                    >{{ artist.name }}</button
                  >
                  <span v-else>{{ artist.name }}</span>
                </template>
              </div>
              <div v-else class="artist">{{
                hasTrack ? '未知歌手' : '选择歌曲开始聆听'
              }}</div>
            </div>
            <span v-if="showTime" class="time-display">{{
              formattedDuration
            }}</span>
          </div>
          <div
            class="progress-bar"
            :class="{
              nyancat: duration > 0 && settings.nyancatStyle,
              'nyancat-stop': settings.nyancatStyle && !playing,
            }"
          >
            <vue-slider
              v-if="duration > 0"
              v-model="displayProgress"
              :max="duration"
              :dot-size="9"
              :height="3"
              :tooltip-formatter="formatTrackTime"
              :lazy="true"
              @drag-start="barDragging = true"
              @drag-end="barDragging = false"
              @vue:before-unmount="barDragging = false"
            />
            <span v-else class="empty-progress"></span>
          </div>
        </div>
      </div>

      <div class="actions">
        <div class="volume-control" @wheel.prevent="handleVolumeWheel">
          <button-icon
            :title="volume === 0 ? '取消静音' : $t('player.mute')"
            @click="mute"
          >
            <svg-icon v-if="volume === 0" icon-class="volume-mute" />
            <svg-icon v-else-if="volume <= 0.5" icon-class="volume-half" />
            <svg-icon v-else icon-class="volume" />
          </button-icon>
          <div class="volume-bar">
            <vue-slider
              v-model="volume"
              :max="1"
              :interval="0.01"
              :dot-size="9"
              :tooltip-formatter="volumePercent"
              @drag-start="barDragging = true"
              @drag-end="barDragging = false"
            />
          </div>
        </div>
        <button-icon
          class="like-button"
          :class="{ active: liked }"
          :title="liked ? $t('player.unlike') : $t('player.like')"
          :disabled="!canUseNetease"
          @click="likeATrack(currentTrack.id)"
        >
          <svg-icon :icon-class="liked ? 'heart-solid' : 'heart'" />
        </button-icon>
        <button-icon
          class="queue-btn"
          :title="$t('player.nextUp')"
          :class="{ active: showQueueDrawer }"
          :disabled="!hasTrack || player.isPersonalFM"
          @click="goToNextTracksPage"
        >
          <svg-icon icon-class="list" />
        </button-icon>
        <button-icon
          ref="moreButton"
          class="more-btn"
          :class="{ active: sleepTimer.mode !== 'off' || desktopLyricOn }"
          :title="
            sleepTimer.mode === 'off' ? '更多播放选项' : sleepTimerTooltip
          "
          aria-haspopup="true"
          @mousedown.left.prevent
          @click="openPlayerMenu('moreMenu')"
        >
          <svg-icon icon-class="more" />
        </button-icon>
        <button-icon
          ref="pinButton"
          class="pin-btn"
          :class="{ active: barPinned }"
          aria-label="固定播放栏"
          :aria-pressed="barPinned"
          :title="barPinned ? '取消固定，移开鼠标后自动收起' : '固定播放栏'"
          @click="toggleBarPin"
        >
          <svg-icon icon-class="pin" />
        </button-icon>
      </div>
    </div>

    <ContextMenu ref="moreMenu">
      <div
        v-if="canUseNetease"
        class="item"
        :title="qualityBadgeTooltip"
        @click="openPlayerMenu('qualityMenu')"
      >
        音质 · {{ qualityBadgeLabel }}
      </div>
      <div v-else-if="qqSongUrl" class="item-info">{{
        qualityBadgeTooltip
      }}</div>
      <div v-else-if="hasTrack" class="item-info" :title="qualityBadgeTooltip">
        本地音乐 · {{ qualityBadgeLabel }}
      </div>
      <div
        class="item"
        :title="sleepTimerTooltip"
        @click="openPlayerMenu('sleepMenu')"
      >
        睡眠定时{{ sleepTimerLabel ? ` · ${sleepTimerLabel}` : '' }}
      </div>
      <div v-if="isDesktopApp" class="item" @click="toggleDesktopLyric">
        {{ desktopLyricOn ? '关闭桌面歌词' : '开启桌面歌词' }}
      </div>
      <template v-if="hasTrack && !player.isPersonalFM">
        <hr />
        <div class="item" @click="player.switchRepeatMode()">
          {{
            player.repeatMode === 'off' ? '启用循环播放' : `${repeatLabel} ✓`
          }}
        </div>
        <div class="item" @click="player.switchShuffle()">
          {{ $t('player.shuffle') }}{{ player.shuffle ? ' ✓' : '' }}
        </div>
        <div
          v-if="settings.enableReversedMode"
          class="item"
          @click="switchReversed"
        >
          {{ $t('player.reversed') }}{{ player.reversed ? ' ✓' : '' }}
        </div>
      </template>
      <template v-if="canUseNetease || qqSongUrl">
        <hr />
        <div v-if="qqSongUrl" class="item" @click="openQQSong"
          >在 QQ 音乐中打开</div
        >
        <div v-else-if="currentTrack.al?.id" class="item" @click="goToAlbum"
          >查看专辑</div
        >
        <div v-if="hasList()" class="item" @click="goToList">查看播放来源</div>
        <div v-if="canUseNetease" class="item" @click="addToPlaylist">{{
          $t('contextMenu.addToPlaylist')
        }}</div>
      </template>
    </ContextMenu>
    <ContextMenu ref="qualityMenu">
      <div class="item" @click="selectQuality('auto')">
        {{ isAutoQualityActive ? '✓ ' : '' }}最高音质优先（自动）
      </div>
      <hr />
      <div
        v-for="opt in qualityOptions"
        :key="opt.value"
        class="item"
        @click="selectQuality(opt.value)"
      >
        {{ isQualityOptionActive(opt) ? '✓ ' : '' }}{{ opt.label }}
      </div>
    </ContextMenu>

    <ContextMenu ref="sleepMenu">
      <div class="item" @click="startSleepCountdown(15)">15 分钟后</div>
      <div class="item" @click="startSleepCountdown(30)">30 分钟后</div>
      <div class="item" @click="startSleepCountdown(45)">45 分钟后</div>
      <div class="item" @click="startSleepCountdown(60)">60 分钟后</div>
      <div v-if="hasTrack" class="item" @click="startSleepAfterTrack"
        >播完当前歌曲</div
      >
      <hr v-if="isDesktopApp || sleepTimer.mode !== 'off'" />
      <div v-if="isDesktopApp" class="item" @click="toggleSleepAction">
        到期动作：{{
          sleepAction === 'exit' ? '退出应用' : '暂停播放'
        }}（点击切换）
      </div>
      <div
        v-if="sleepTimer.mode !== 'off'"
        class="item"
        @click="cancelSleepTimer"
      >
        取消定时
      </div>
    </ContextMenu>
  </div>
</template>

<script>
import { mapState, mapMutations, mapActions } from 'vuex';
import '@/assets/css/slider.css';

import ButtonIcon from '@/components/ButtonIcon.vue';
import ContextMenu from '@/components/ContextMenu.vue';
import VueSlider from '@/components/VueSlider.vue';
import { goToListSource, hasListSource } from '@/utils/playList';
import { formatPlayerTime, getTrackSubTitle } from '@/utils/common';
import { isAccountLoggedIn } from '@/utils/auth';
import { getQQSongUrl } from '@/utils/qqMusic';
import { getTrackCover } from '@/utils/trackSource';
import { vCachedImage } from '@/utils/imageCache';
import { powerState } from '@/utils/powerState';
import playbackOptions from '@/components/cirrus/playbackOptions';
import { isAndroidEnv } from '@/utils/mobile';

export default {
  name: 'Player',
  directives: { cachedImage: vCachedImage },
  components: {
    ButtonIcon,
    ContextMenu,
    VueSlider,
  },
  mixins: [playbackOptions],
  data() {
    return {
      desktopLyricOn: false,
      sleepAction: 'pause',
      barCollapsed: true,
      barHovered: false,
      barKeyboardFocus: false,
      barDragging: false,
      activeBarMenu: null,
    };
  },
  computed: {
    ...mapState([
      'player',
      'settings',
      'showLyrics',
      'showQueueDrawer',
      'sleepTimer',
    ]),
    barPinned() {
      return this.settings.playerBarPinned !== false;
    },
    keepBarOpen() {
      return (
        this.barPinned ||
        this.barHovered ||
        this.barKeyboardFocus ||
        this.barDragging ||
        this.activeBarMenu?.showMenu ||
        this.showQueueDrawer
      );
    },
    playing() {
      return this.hasTrack && this.player.playing;
    },
    showTime() {
      return this.settings.showPlayerTime !== false;
    },
    liked() {
      return this.canUseNetease && this.player.isCurrentTrackLiked;
    },
    qqSongUrl() {
      return this.hasTrack ? getQQSongUrl(this.currentTrack?.id) : '';
    },
    modeIcon() {
      if (this.player.repeatMode === 'one') return 'repeat-1';
      return this.player.shuffle ? 'shuffle' : 'repeat';
    },
    repeatLabel() {
      if (this.player.repeatMode === 'off') return '顺序播放';
      return this.$t(
        this.player.repeatMode === 'one'
          ? 'player.repeatTrack'
          : 'player.repeat'
      );
    },
    modeLabel() {
      return this.modeIcon === 'shuffle'
        ? this.$t('player.shuffle')
        : this.repeatLabel;
    },
    trackSubTitle() {
      return getTrackSubTitle(
        this.currentTrack,
        Boolean(this.settings?.subTitleDefault)
      );
    },
    trackFullTitle() {
      const name = this.currentTrack?.name || '';
      return this.trackSubTitle ? `${name} (${this.trackSubTitle})` : name;
    },
    coverSrc() {
      return this.hasTrack ? getTrackCover(this.currentTrack, 128) : '';
    },
    loadingLabel() {
      return this.player.loadingStage || '正在加载音源…';
    },
    displayProgress: {
      get(_vm, previous) {
        // 底栏不可见时停止订阅进度，歌词开始收起时立即显示当前播放位置。
        if (powerState.level >= 2 || this.barCollapsed || this.showLyrics) {
          return previous ?? 0;
        }
        return this.hasTrack ? this.player.progress : 0;
      },
      set(value) {
        this.player.progress = value;
      },
    },
    formattedProgress() {
      return this.formatTrackTime(this.displayProgress);
    },
    duration() {
      // currentTrackDuration 为自动切歌预留了一秒，界面显示完整时长。
      return this.hasTrack ? Math.floor((this.currentTrack.dt || 0) / 1000) : 0;
    },
    formattedDuration() {
      return this.formatTrackTime(this.duration);
    },
    sleepTimerLabel() {
      if (this.sleepTimer.mode === 'afterTrack') return '播完本首';
      if (this.sleepTimer.mode === 'countdown') {
        const s = this.sleepTimer.remainingSec || 0;
        const m = Math.floor(s / 60);
        const r = String(s % 60).padStart(2, '0');
        return `${m}:${r}`;
      }
      return '';
    },
    sleepTimerTooltip() {
      if (this.sleepTimer.mode === 'off') return '睡眠定时';
      const act = this.sleepTimer.action === 'exit' ? '退出应用' : '暂停播放';
      return `睡眠定时中：${this.sleepTimerLabel}后${act}（点击调整）`;
    },
    volume: {
      get() {
        return this.player.volume;
      },
      set(value) {
        this.player.volume = value;
      },
    },
    audioSource() {
      if (this.player._howler?._src?.includes?.('kuwo.cn')) {
        return '音源来自酷我音乐';
      }
      return this.player.audioSourceBadge?.detail || '';
    },
    isDesktopApp() {
      return (
        (process.env.IS_ELECTRON === true || process.env.IS_TAURI === true) &&
        !isAndroidEnv()
      );
    },
  },
  watch: {
    keepBarOpen: {
      immediate: true,
      handler(keepOpen) {
        clearTimeout(this.barHideTimer);
        if (keepOpen) {
          this.barCollapsed = false;
        } else if (!this.barCollapsed) {
          this.barHideTimer = setTimeout(() => {
            this.barCollapsed = true;
          }, 600);
        }
      },
    },
    'player.enabled'(enabled) {
      // 存在历史播放记录时播放器会在初始化时自行注册媒体控制。
      if (enabled) this.player._initMediaSession();
    },
  },
  mounted() {
    window.addEventListener('keydown', this.handleKeydown);
    window.addEventListener('focus', this.refreshDesktopLyricState);
    window.addEventListener('blur', this.resetBarPointer);
    this.refreshDesktopLyricState();
    // 由 Rust osd 窗口开关直接事件推送，消除 1.5s 后台 IPC 轮询
    const ipc = this.getIpc();
    this._unlistenOsdState = ipc?.on?.('osdStateChanged', (_, on) => {
      this.desktopLyricOn = on === true;
    });
  },
  beforeUnmount() {
    clearTimeout(this.barHideTimer);
    clearTimeout(this.osdRefreshTimer);
    this._unlistenOsdState?.();
    this._unlistenOsdState = null;
    window.removeEventListener('keydown', this.handleKeydown);
    window.removeEventListener('focus', this.refreshDesktopLyricState);
    window.removeEventListener('blur', this.resetBarPointer);
  },
  methods: {
    ...mapMutations(['toggleLyrics', 'updateModal']),
    ...mapActions(['showToast', 'likeATrack']),
    toggleBarPin() {
      this.$store.commit('updateSettings', {
        key: 'playerBarPinned',
        value: !this.barPinned,
      });
    },
    revealBar(event) {
      // 鼠标移到底边时已经展开，键盘唤回时把焦点移入播放栏。
      if (event.detail !== 0) return;
      this.barCollapsed = false;
      this.$nextTick(() => {
        const button = this.hasTrack
          ? this.$refs.playButton
          : this.$refs.pinButton;
        button.$el.focus({ preventScroll: true });
      });
    },
    resetBarPointer() {
      this.barHovered = false;
      this.barDragging = false;
    },
    getIpc() {
      try {
        return window.require && window.require('electron')?.ipcRenderer;
      } catch (e) {
        return null;
      }
    },
    refreshDesktopLyricState() {
      if (!this.isDesktopApp) return;
      const ipc = this.getIpc();
      if (!ipc?.invoke) return;
      ipc
        .invoke('osdIsOpen')
        .then(on => {
          this.desktopLyricOn = on === true;
        })
        .catch(() => {});
    },
    toggleDesktopLyric() {
      if (!this.isDesktopApp) return;
      const ipc = this.getIpc();
      if (!ipc?.send) return;
      // 乐观更新，避免等托盘/窗口回调
      this.desktopLyricOn = !this.desktopLyricOn;
      ipc.send('osdToggle');
      // 稍后与 Rust 真实状态对齐
      clearTimeout(this.osdRefreshTimer);
      this.osdRefreshTimer = setTimeout(this.refreshDesktopLyricState, 300);
    },
    cycleMode() {
      const { player } = this;
      if (player.shuffle) {
        player.repeatMode = 'off';
        player.switchShuffle();
      } else {
        player.switchRepeatMode();
        if (player.repeatMode === 'off') player.switchShuffle();
      }
      this.showToast(this.modeLabel);
    },
    goToNextTracksPage() {
      if (!this.hasTrack || this.player.isPersonalFM) return;
      this.$store.commit('toggleQueueDrawer');
    },
    addToPlaylist() {
      if (!isAccountLoggedIn())
        return this.showToast(this.$t('toast.needToLogin'));
      const modalName = 'addTrackToPlaylistModal';
      this.updateModal({ modalName, key: 'selectedTrackIDs', value: [] });
      this.updateModal({
        modalName,
        key: 'selectedTrackID',
        value: this.currentTrack.id,
      });
      this.updateModal({ modalName, key: 'show', value: true });
    },
    async openPlayerMenu(name) {
      // 等父菜单的点击事件收起后再打开子菜单，保持滚动锁定。
      await this.$nextTick();
      const menu = this.$refs[name];
      if (!menu) return;
      if (menu.showMenu) return menu.closeMenu();
      if (name === 'moreMenu') {
        for (const child of [this.$refs.qualityMenu, this.$refs.sleepMenu]) {
          if (child.showMenu) child.closeMenu();
        }
      }
      const { right, top } = this.$el.getBoundingClientRect();
      // 菜单挂载到 body，切换子菜单时只跟踪当前面板的显隐。
      this.activeBarMenu = menu;
      menu.openMenu({ x: right, y: top });
      await this.$nextTick();
      const panel = menu.$refs.menu;
      if (!panel) return;
      panel.style.maxHeight = `${Math.max(100, top - 16)}px`;
      panel.style.overflowY = 'auto';
      menu.setMenu(top - panel.offsetHeight - 8, right - panel.offsetWidth);
      panel.addEventListener('keydown', this.handleMenuKeydown);
    },
    handleMenuKeydown(event) {
      const menu = event.currentTarget;
      const items = [...menu.querySelectorAll('.item')];
      const current = items.findIndex(item =>
        item.classList.contains('highlighted')
      );
      if (event.key === 'Escape') {
        this.$refs.moreButton.$el.focus();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const forward = event.key === 'ArrowDown';
        const next = forward
          ? current + 1
          : current <= 0
            ? items.length - 1
            : current - 1;
        const item = items[next % items.length];
        items[current]?.classList.remove('highlighted');
        item.classList.add('highlighted');
        item.scrollIntoView({ block: 'nearest' });
      } else if (event.key === 'Enter' || event.key === ' ') {
        items[current]?.click();
      } else return;
      event.stopPropagation();
      event.preventDefault();
    },
    startSleepCountdown(minutes) {
      this.player.setSleepTimer(minutes, this.sleepAction);
      this.showToast(
        `已设定时：${minutes} 分钟后${
          this.sleepAction === 'exit' ? '退出应用' : '暂停播放'
        }`
      );
    },
    startSleepAfterTrack() {
      this.player.setSleepTimerAfterTrack(this.sleepAction);
      this.showToast(
        `已设定时：播完当前歌曲后${
          this.sleepAction === 'exit' ? '退出应用' : '暂停播放'
        }`
      );
    },
    toggleSleepAction() {
      this.sleepAction = this.sleepAction === 'pause' ? 'exit' : 'pause';
      if (this.sleepTimer.mode !== 'off') {
        this.player.sleepTimer.action = this.sleepAction;
        this.$store.commit('updateSleepTimer', { action: this.sleepAction });
      }
    },
    cancelSleepTimer() {
      this.player.clearSleepTimer();
      this.showToast('已取消睡眠定时');
    },
    volumePercent(value) {
      return `${Math.round(value * 100)}%`;
    },
    formatTrackTime: formatPlayerTime,
    hasList: hasListSource,
    goToList: goToListSource,
    openQQSong() {
      if (this.qqSongUrl) window.open(this.qqSongUrl);
    },
    goToAlbum() {
      if (this.player.currentTrack.al.id === 0) return;
      this.$router.push({ path: '/album/' + this.player.currentTrack.al.id });
    },
    goToArtist(id) {
      this.$router.push({ path: '/artist/' + id });
    },
    moveToFMTrash() {
      this.player.moveToFMTrash();
    },
    switchReversed() {
      this.player.switchReversed();
    },
    mute() {
      this.player.mute();
    },

    handleKeydown(event) {
      if (!this.hasTrack || event.defaultPrevented || event.repeat) return;
      switch (event.code) {
        case 'MediaPlayPause':
          this.playOrPause();
          break;
        case 'MediaTrackPrevious':
          this.playPrevTrack();
          break;
        case 'MediaTrackNext':
          this.playNextTrack();
          break;
        default:
          return;
      }
      event.preventDefault();
    },
  },
};
</script>

<style lang="scss" scoped>
.player {
  --bar-offset: 18px;
  position: fixed;
  bottom: var(--bar-offset);
  left: var(--pt-rail, 0px);
  right: 0;
  margin-inline: auto;
  width: min(820px, calc(100% - var(--pt-rail, 0px) - 42px));
  height: 64px;
  border-radius: 28px;
  z-index: 100;
  container-type: inline-size;
  color: var(--color-text);
  transition:
    left 240ms ease,
    width 240ms ease;
  -webkit-app-region: no-drag;
  user-select: none;

  &::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    background: linear-gradient(
      120deg,
      color-mix(in srgb, var(--pt-card, var(--color-navbar-bg)) 96%, white),
      var(--pt-glass, var(--color-navbar-bg))
    );
    backdrop-filter: blur(var(--pt-blur, 24px)) saturate(145%);
    border: 1px solid var(--pt-edge, rgb(255 255 255 / 50%));
    box-shadow:
      inset 0 1px 0 var(--color-popup-highlight),
      0 6px 26px rgb(0 0 0 / 10%);
    pointer-events: none;
  }

  &.collapsed {
    border-top-color: transparent;
    pointer-events: none;

    &::before,
    .controls {
      transform: translateY(calc(100% + var(--bar-offset) + 24px));
    }
  }

  @media (prefers-reduced-motion: no-preference) {
    &::before,
    .controls {
      transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
    }
  }

  button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }
}

.player-reveal {
  position: absolute;
  top: 100%;
  inset-inline: 0;
  margin-inline: auto;
  width: min(160px, 100%);
  height: var(--bar-offset);
  padding: 0;
  display: grid;
  place-items: end center;
  background: none;
  pointer-events: auto;
  cursor: pointer;

  &::after {
    content: '';
    width: 64px;
    height: 3px;
    border-radius: 4px 4px 0 0;
    background: var(--pt-muted, var(--color-text));
    opacity: 0;
  }

  .collapsed &::after {
    opacity: 0.75;
  }

  &:focus-visible::after {
    opacity: 1;
    background: var(--color-primary);
  }
}

.controls {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 14px;
  height: 100%;
  padding: 0 16px;
}

.transport,
.actions,
.volume-control {
  display: flex;
  align-items: center;
}

.transport {
  gap: 4px;
  padding-right: 10px;
  border-right: 1px solid var(--pt-edge, rgb(128 128 128 / 18%));
}

.controls .button-icon {
  color: inherit;
  width: 32px;
  height: 32px;
  padding: 0;
  margin: 0;
  border-radius: 50%;
  flex-shrink: 0;

  .svg-icon {
    color: inherit;
    width: 15px;
    height: 15px;
  }

  &.play {
    width: 36px;
    height: 36px;
    .svg-icon {
      width: 18px;
      height: 18px;
    }
  }

  &.prev-btn,
  &.next-btn {
    .svg-icon {
      width: 8px;
      height: 13px;
      transform: scaleY(1.45);
    }
  }

  &.prev-btn .svg-icon {
    transform: scale(-1, 1.45);
  }

  &.active {
    color: var(--color-primary);
  }

  &.pin-btn .svg-icon {
    width: 16px;
    height: 16px;
  }

  &.pin-btn:not(.active) .svg-icon {
    fill: none;
  }

  &:disabled {
    cursor: default;
    opacity: 0.38;
    background: none;
    transform: none;
  }
}

.playing {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  align-items: center;
  column-gap: 11px;
}

.cover-wrap {
  display: grid;
  place-items: center;
  position: relative;
  width: 44px;
  height: 44px;
  border-radius: 12px;
  overflow: hidden;
  background: var(--color-secondary-bg-for-transparent);
  color: var(--pt-muted, var(--color-secondary));
  font-size: 18px;
  box-shadow: 0 3px 9px rgb(0 0 0 / 18%);
  cursor: pointer;

  &:disabled {
    cursor: default;
  }

  > img:not([hidden]) {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    user-select: none;
  }
}

.cover-hover-hint,
.cover-loading-overlay {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  z-index: 1;
  color: white;
  background: rgb(0 0 0 / 42%);
  opacity: 0;
  transition: opacity 160ms ease;
  pointer-events: none;

  .svg-icon {
    width: 15px;
    height: 15px;
  }
}

.cover-wrap:hover .cover-hover-hint,
.cover-loading-overlay {
  opacity: 1;
}

.cover-spinner {
  width: 17px;
  height: 17px;
  border: 2px solid rgb(255 255 255 / 40%);
  border-top-color: white;
  border-radius: 50%;
  animation: player-cover-spin 0.72s linear infinite;
}

.track-info,
.metadata,
.labels {
  min-width: 0;
}

.track-info {
  display: grid;
  height: 44px;
  grid-template-rows: 1fr 10px;
  align-items: center;
}

.metadata {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: end;
  column-gap: 6px;
  min-height: 27px;

  &.hide-time {
    grid-template-columns: minmax(0, 1fr);
  }
}

.labels {
  display: grid;
  justify-items: center;
  align-content: center;
  overflow: hidden;
}

.name,
.artist {
  display: block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: center;
  color: var(--color-text);
}

.name {
  padding: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.18;
  cursor: pointer;

  &:disabled {
    cursor: default;
  }
}

.artist {
  color: var(--pt-muted, var(--color-secondary));
  font-size: 11px;
  line-height: 1.3;
  opacity: 0.83;

  button {
    max-width: 150px;
    padding: 0;
    overflow: hidden;
    color: inherit;
    text-overflow: ellipsis;
    white-space: nowrap;
    vertical-align: bottom;
    cursor: pointer;

    &:hover {
      text-decoration: underline;
    }
  }
}

.time-display {
  padding-bottom: 1px;
  color: var(--pt-muted, var(--color-secondary));
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  opacity: 0.85;
}

.progress-bar {
  height: 10px;
  margin-inline: 0;

  :deep(.vue-slider) {
    width: 100%;
  }

  :deep(.vue-slider-rail),
  :deep(.vue-slider-process) {
    height: 3px;
    border-radius: 2px;
  }

  :deep(.vue-slider-rail) {
    background: rgb(128 128 128 / 22%);
  }

  &:not(.nyancat) :deep(.vue-slider-process) {
    background: var(--color-primary);
  }

  :deep(.vue-slider-dot) {
    width: 9px !important;
    height: 9px !important;
  }

  &:not(.nyancat) :deep(.vue-slider-dot-handle) {
    border: 2px solid var(--color-primary);
    background: var(--color-solid-bg);
  }
}

.empty-progress {
  display: block;
  height: 3px;
  margin-top: 3.5px;
  border-radius: 2px;
  background: rgb(128 128 128 / 22%);
}

.actions {
  gap: 5px;
  padding-left: 4px;

  .button-icon :deep(.svg-icon) {
    width: 15px;
    height: 15px;
  }
}

.volume-control {
  gap: 5px;
}

.volume-bar {
  width: 68px;

  :deep(.vue-slider) {
    width: 100%;
  }

  :deep(.vue-slider-rail),
  :deep(.vue-slider-process) {
    height: 2.5px;
    border-radius: 2px;
  }

  :deep(.vue-slider-rail) {
    background: rgb(128 128 128 / 26%);
  }

  :deep(.vue-slider-process) {
    background: var(--pt-muted, var(--color-text));
    opacity: 0.75;
  }

  :deep(.vue-slider-dot) {
    width: 9px !important;
    height: 9px !important;
  }

  :deep(.vue-slider-dot-handle) {
    border: 1px solid rgb(128 128 128 / 20%);
    background: var(--color-solid-bg);
  }

  &:hover :deep(.vue-slider-process) {
    background: var(--color-primary);
    opacity: 1;
  }
}

.controls .like-button.active {
  color: var(--color-primary);

  :deep(.svg-icon) {
    animation: player-heart-pop 0.22s cubic-bezier(0.22, 1, 0.36, 1);
  }
}

.item.highlighted {
  color: var(--color-primary);
  background: var(--color-primary-bg-for-transparent);
}

@container (max-width: 600px) {
  .controls {
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: 4px;
    padding: 0 9px;
  }

  .transport {
    padding-right: 4px;
    border-right: 0;
  }

  .controls .mode-btn,
  .volume-bar,
  .controls .like-button {
    display: none;
  }

  .playing {
    grid-template-columns: 32px minmax(0, 1fr);
    column-gap: 7px;
  }

  .cover-wrap {
    height: 32px;
    width: 32px;
  }

  .actions {
    gap: 1px;
    padding-left: 0;
  }

  .transport {
    gap: 0;
  }
}

@container (max-width: 450px) {
  .metadata {
    grid-template-columns: minmax(0, 1fr);
  }

  .time-display {
    display: none;
  }
}

@keyframes player-heart-pop {
  0% {
    transform: scale(0.85);
  }
  55% {
    transform: scale(1.24);
  }
  100% {
    transform: scale(1);
  }
}

@keyframes player-cover-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
