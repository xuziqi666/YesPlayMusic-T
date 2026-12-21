<template>
  <div
    id="app"
    :data-power="stopPower ? power.level : undefined"
    :inert="restoringPlayback"
    :class="{
      'user-select-none': userSelectNone,
      'has-player': showPlayer && (!isMobile || enablePlayer),
    }"
  >
    <div
      v-if="hasCustomBackground || hasWindowBackdrop"
      class="app-bg-layer"
      aria-hidden="true"
    >
      <div
        v-if="hasCustomBackground"
        class="app-bg-image"
        :class="{ 'is-preblurred': customBgPreblurred }"
        :style="customBgImageStyle"
      ></div>
      <div class="app-bg-veil"></div>
    </div>
    <CoverBackdrop
      v-else-if="!isMobile"
      :track="enablePlayer ? player.currentTrack : null"
    />
    <Scrollbar
      v-if="!isMobile"
      ref="scrollbar"
      :style="
        lyricsOverlayActive
          ? { visibility: 'hidden', pointerEvents: 'none' }
          : null
      "
    />
    <Navbar v-if="!isMobile" v-show="showNavbar" ref="navbar" />
    <MobileTopBar v-if="isMobile" v-show="showNavbar" />
    <MobileSearchOverlay v-if="isMobile" />
    <main
      ref="main"
      class="main-stage"
      :class="{ 'scroll-locked': !enableScrolling }"
    >
      <div
        v-if="visitedTabs.home"
        ref="scrollerHome"
        class="tab-scroller primary-tab-pane home-pane"
        :class="[$route.name === 'home' ? 'is-active' : 'is-inactive']"
        :inert="$route.name !== 'home'"
        @scroll="handleScroll"
      >
        <MobileHome v-if="isMobile" :active="$route.name === 'home'" />
        <HomeView v-else :active="$route.name === 'home'" />
      </div>
      <div
        v-if="visitedTabs.explore"
        ref="scrollerExplore"
        class="tab-scroller primary-tab-pane"
        :class="[$route.name === 'explore' ? 'is-active' : 'is-inactive']"
        :inert="$route.name !== 'explore'"
        @scroll="handleScroll"
      >
        <MobileExplore v-if="isMobile" :active="$route.name === 'explore'" />
        <ExploreView v-else :active="$route.name === 'explore'" />
      </div>
      <div
        v-if="visitedTabs.library && isLooseLoggedIn"
        ref="scrollerLibrary"
        class="tab-scroller primary-tab-pane"
        :class="[$route.name === 'library' ? 'is-active' : 'is-inactive']"
        :inert="$route.name !== 'library'"
        @scroll="handleScroll"
      >
        <MobileLibrary v-if="isMobile" :active="$route.name === 'library'" />
        <LibraryView v-else :active="$route.name === 'library'" />
      </div>
      <div
        ref="scrollerSecondary"
        class="tab-scroller secondary-route-pane"
        :class="{
          'is-active': !isPrimaryRoute,
          'is-inactive': isPrimaryRoute,
          'settings-pane': !isMobile && $route.name === 'settings',
          'player-pinned': !isMobile && settings.playerBarPinned !== false,
        }"
        @scroll="handleScroll"
      >
        <router-view v-slot="{ Component, route }">
          <keep-alive
            :include="isMobile ? mobileKeepAliveComponents : cachedDesktopPages"
            :max="isMobile ? 1 : 6"
          >
            <component
              :is="resolveSecondaryComponent(Component, route)"
              :key="route.fullPath"
            />
          </keep-alive>
        </router-view>
      </div>
    </main>
    <transition name="slide-up">
      <Player
        v-if="!isMobile && $route.name !== 'lastfmCallback'"
        v-show="showPlayer"
        ref="player"
      />
    </transition>
    <transition name="slide-up">
      <MobilePlayerBar
        v-if="enablePlayer && isMobile"
        v-show="showPlayer && !showLyrics"
      />
    </transition>
    <MobileTabBar v-if="isMobile" :show="showNavbar && !showLyrics" />
    <PlayQueueDrawer v-if="enablePlayer && mountedOverlays.queue" />
    <DownloadDrawer v-if="isTauri && mountedOverlays.download" />
    <ModalBatchDownload v-if="isTauri && mountedOverlays.batchDownload" />
    <Toast />
    <ModalAddTrackToPlaylist
      v-if="isAccountLoggedIn && mountedOverlays.addTrack"
    />
    <ModalNewPlaylist v-if="isAccountLoggedIn && mountedOverlays.newPlaylist" />
    <transition v-if="enablePlayer && isMobile" name="slide-up">
      <MobileLyrics v-if="lyricsMounted" v-show="showLyrics" />
    </transition>
    <Lyrics
      v-if="enablePlayer && !isMobile && lyricsMounted"
      :desktop-lyric-on="Boolean($refs.player?.desktopLyricOn)"
      @toggle-desktop-lyric="$refs.player?.toggleDesktopLyric()"
    />
  </div>
</template>

<script>
import { defineAsyncComponent } from 'vue';
import {
  observeDesktopPower,
  powerState,
  runForegroundCommand,
} from '@/utils/powerState';
import Toast from './components/Toast.vue';
import CoverBackdrop from './components/cirrus/CoverBackdrop.vue';
import { initLxAndDownloadBridge } from '@/utils/downloadClient';
import { ipcRenderer } from '@/utils/ipcRenderer';
import { isAccountLoggedIn, isLooseLoggedIn } from '@/utils/auth';
import { refreshBackdropMask, setBackdropMaskHost } from '@/utils/backdropMask';
import { getBlurredImage } from '@/utils/blurImage';
import { isWindowsTauri, mobileState, setMobileHeader } from '@/utils/mobile';
import { mapState } from 'vuex';

import {
  Scrollbar,
  Navbar,
  Player,
  Lyrics,
  HomeView,
  ExploreView,
  LibraryView,
  MobileTabBar,
  MobileTopBar,
  MobileSearchOverlay,
  MobilePlayerBar,
  MobileLyrics,
  MobileHome,
  MobileExplore,
  MobileLibrary,
} from '@/shells/activeShell';

// 默认关闭的抽屉与弹窗改为首次打开时再按需异步加载，避免启动期编译/挂载冗余组件
const PlayQueueDrawer = defineAsyncComponent(
  () => import('./components/PlayQueueDrawer.vue')
);
const DownloadDrawer = defineAsyncComponent(
  () => import('./components/DownloadDrawer.vue')
);
const ModalBatchDownload = defineAsyncComponent(
  () => import('./components/ModalBatchDownload.vue')
);
const ModalAddTrackToPlaylist = defineAsyncComponent(
  () => import('./components/ModalAddTrackToPlaylist.vue')
);
const ModalNewPlaylist = defineAsyncComponent(
  () => import('./components/ModalNewPlaylist.vue')
);

const MobileArtist = defineAsyncComponent(
  () => import('./views/mobile/MobileArtist.vue')
);
const MobileAlbum = defineAsyncComponent(
  () => import('./views/mobile/MobileAlbum.vue')
);
const MobilePlaylist = defineAsyncComponent(
  () => import('./views/mobile/MobilePlaylist.vue')
);
const MobileDailyTracks = defineAsyncComponent(
  () => import('./views/mobile/MobileDailyTracks.vue')
);
const MobileSearch = defineAsyncComponent(
  () => import('./views/mobile/MobileSearch.vue')
);
const IMMERSIVE_MOBILE_ROUTES = new Set([
  'artist',
  'album',
  'playlist',
  'likedSongs',
  'dailySongs',
]);

export default {
  name: 'App',
  components: {
    CoverBackdrop,
    Navbar,
    MobileTabBar,
    MobileTopBar,
    MobileSearchOverlay,
    MobilePlayerBar,
    MobileLyrics,
    Player,
    PlayQueueDrawer,
    DownloadDrawer,
    ModalBatchDownload,
    Toast,
    ModalAddTrackToPlaylist,
    ModalNewPlaylist,
    Lyrics,
    Scrollbar,
    HomeView,
    ExploreView,
    LibraryView,
    MobileHome,
    MobileExplore,
    MobileLibrary,
  },
  data() {
    return {
      isElectron: process.env.IS_ELECTRON, // true || undefined
      userSelectNone: false,
      visitedTabs: {
        home: false,
        explore: false,
        library: false,
      },
      keepAliveComponents: [
        'Playlist',
        'Album',
        'DailyTracks',
        'Artist',
        'ArtistMV',
        'Search',
        'Login',
      ],
      mobileKeepAliveComponents: ['Login'],
      lyricsMounted: false,
      mountedOverlays: {
        queue: false,
        download: false,
        batchDownload: false,
        addTrack: false,
        newPlaylist: false,
      },
      lyricsPrewarmTimer: null,
      hiddenTrimTimer: null,
      power: powerState,
      stopPower: null,
      customBgBlurredUrl: '',
      customBgBlurSeq: 0,
      customBgRequest: null,
    };
  },
  computed: {
    ...mapState([
      'showLyrics',
      'lyricsOverlayActive',
      'settings',
      'player',
      'enableScrolling',
      'data',
      'showQueueDrawer',
      'showDownloadDrawer',
      'batchDownloadModal',
      'modals',
    ]),
    cachedDesktopPages() {
      if (!this.power.trimPages) return this.keepAliveComponents;
      const name = this.$route.matched.at(-1)?.components?.default?.name;
      return name && this.keepAliveComponents.includes(name) ? [name] : [];
    },
    restoringPlayback() {
      // 交回播放槽位之前，避免点击歌单或拖动滑块操作旧曲目。窗口级快捷键继续排队。
      return Boolean(
        this.stopPower &&
        !this.power.tray &&
        this.player.nativeBackgroundTransitioning
      );
    },
    isAccountLoggedIn() {
      void this.data?.loginMode;
      return isAccountLoggedIn();
    },
    isLooseLoggedIn() {
      // 依赖 data.loginMode 以便登录/登出时响应式刷新
      void this.data?.loginMode;
      return isLooseLoggedIn();
    },
    isPrimaryRoute() {
      return ['home', 'explore', 'library'].includes(this.$route.name);
    },
    showPlayer() {
      return (
        [
          'mv',
          'loginUsername',
          'login',
          'loginAccount',
          'lastfmCallback',
        ].includes(this.$route.name) === false
      );
    },
    enablePlayer() {
      return this.player.enabled && this.$route.name !== 'lastfmCallback';
    },
    showNavbar() {
      return this.$route.name !== 'lastfmCallback';
    },
    isMobile() {
      return mobileState.isMobile;
    },
    isTauri() {
      return process.env.IS_TAURI === true;
    },
    hasCustomBackground() {
      return Boolean(String(this.settings?.customBackgroundUrl || '').trim());
    },
    hasWindowBackdrop() {
      return ['mica', 'acrylic', 'tabbed'].includes(
        this.settings?.windowBackdrop || 'none'
      );
    },
    customBgKey() {
      if (this.power.releaseImages) return '';
      if (this.power.level >= 2) return null;
      const url = String(this.settings?.customBackgroundUrl || '').trim();
      const blur = Math.max(
        0,
        Math.min(40, Number(this.settings?.backgroundBlur ?? 8) || 0)
      );
      return `${url}|${blur}`;
    },
    customBgPreblurred() {
      const blur = Number(this.settings?.backgroundBlur ?? 8) || 0;
      return blur <= 0 || Boolean(this.customBgBlurredUrl);
    },
    customBgImageStyle() {
      if (this.power.releaseImages) return {};
      const url = String(this.settings?.customBackgroundUrl || '').trim();
      if (!url) return {};
      const effectiveUrl = this.customBgBlurredUrl || url;
      const safeUrl = effectiveUrl.replace(/"/g, '%22');
      return {
        backgroundImage: `url("${safeUrl}")`,
      };
    },
  },
  watch: {
    'power.level'(level, previous) {
      if (level < 2 && previous >= 2) refreshBackdropMask();
    },
    '$route.name': {
      immediate: true,
      handler(name) {
        if (name === 'home' || name === 'explore' || name === 'library') {
          this.visitedTabs[name] = true;
        }
        if (this.isMobile && !IMMERSIVE_MOBILE_ROUTES.has(name)) {
          setMobileHeader({
            immersive: false,
            lightOnHero: false,
            scrolled: false,
            title: '',
          });
        }
      },
    },
    '$route.fullPath'() {
      if (this.isPrimaryRoute) return;
      if (this.isMobile) {
        mobileState.header.scrolled = false;
        this.$nextTick(() => {
          this.$refs.scrollerSecondary?.scrollTo(0, 0);
        });
      } else if (!this.$route.meta?.savePosition) {
        this.$nextTick(() => {
          this.$refs.scrollerSecondary?.scrollTo(0, 0);
        });
      }
    },
    'power.trimPages'(trim) {
      if (trim) this.releaseIdlePages();
    },
    customBgKey: {
      immediate: true,
      handler(key) {
        this.customBgRequest?.abort();
        const seq = ++this.customBgBlurSeq;
        if (key === null) return;
        const url = String(this.settings?.customBackgroundUrl || '').trim();
        const rawBlur = Math.max(
          0,
          Math.min(40, Number(this.settings?.backgroundBlur ?? 8) || 0)
        );
        if (!url || rawBlur <= 0 || this.power.releaseImages) {
          this.customBgBlurredUrl = '';
          return;
        }
        const scaledBlur = Math.max(
          1,
          Math.round(
            rawBlur * (640 / Math.max(window.innerWidth || 1440, 1280))
          )
        );
        this.customBgRequest = new AbortController();
        getBlurredImage(url, {
          signal: this.customBgRequest.signal,
          size: 640,
          blur: scaledBlur,
          mode: 'wallpaper',
        }).then(dataUrl => {
          if (seq !== this.customBgBlurSeq) return;
          this.customBgBlurredUrl = dataUrl || '';
        });
      },
    },
    showQueueDrawer: {
      immediate: true,
      handler(val) {
        if (val) this.mountedOverlays.queue = true;
      },
    },
    showDownloadDrawer: {
      immediate: true,
      handler(val) {
        if (val) this.mountedOverlays.download = true;
      },
    },
    'batchDownloadModal.show': {
      immediate: true,
      handler(val) {
        if (val) this.mountedOverlays.batchDownload = true;
      },
    },
    'modals.addTrackToPlaylistModal.show': {
      immediate: true,
      handler(val) {
        if (val) this.mountedOverlays.addTrack = true;
      },
    },
    'modals.newPlaylistModal.show': {
      immediate: true,
      handler(val) {
        if (val) this.mountedOverlays.newPlaylist = true;
      },
    },
    showLyrics: {
      immediate: true,
      handler(val) {
        if (val) {
          this.lyricsMounted = true;
          this.$store.commit('setLyricsOverlayActive', true);
        } else if (this.isMobile || !this.lyricsMounted) {
          this.$store.commit('setLyricsOverlayActive', false);
        }
      },
    },
  },
  created() {
    if (this.isElectron) ipcRenderer(this);
    if (this.isTauri) {
      if (isWindowsTauri() && !this.isMobile) {
        this.stopPower = observeDesktopPower(this.$store);
      }
      initLxAndDownloadBridge().catch(() => {});
    }
    window.addEventListener('keydown', this.handleKeydown);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    this.fetchData();
  },
  mounted() {
    setBackdropMaskHost(this.$refs.main);
    // 桌面端启动空闲期静默预挂载歌词页（保持隐藏态与零定时开销），消除首次点击展开时的冷挂载掉帧
    if (!this.isMobile && !this.lyricsMounted) {
      this.lyricsPrewarmTimer = setTimeout(() => {
        this.lyricsPrewarmTimer = null;
        if (
          !this.isMobile &&
          this.power.level < 2 &&
          this.enablePlayer &&
          !this.lyricsMounted
        ) {
          this.lyricsMounted = true;
        }
      }, 1200);
    }
  },
  beforeUnmount() {
    this.customBgRequest?.abort();
    this.stopPower?.();
    setBackdropMaskHost(null);
    window.removeEventListener('keydown', this.handleKeydown);
    document.removeEventListener(
      'visibilitychange',
      this.handleVisibilityChange
    );
    if (this.lyricsPrewarmTimer) {
      clearTimeout(this.lyricsPrewarmTimer);
      this.lyricsPrewarmTimer = null;
    }
    if (this.hiddenTrimTimer) {
      clearTimeout(this.hiddenTrimTimer);
      this.hiddenTrimTimer = null;
    }
  },
  methods: {
    handleVisibilityChange() {
      if (this.stopPower) return;
      if (this.hiddenTrimTimer) {
        clearTimeout(this.hiddenTrimTimer);
        this.hiddenTrimTimer = null;
      }
      if (!document.hidden) return;
      // 窗口最小化/隐藏至托盘满 3 分钟后，释放未展示的非活跃主标签页与已收起的歌词页 DOM，
      // 前台浏览期间三页仍保持 0ms 秒切不受影响
      this.hiddenTrimTimer = setTimeout(() => {
        this.hiddenTrimTimer = null;
        if (!document.hidden) return;
        this.releaseIdlePages();
      }, 180000);
    },
    releaseIdlePages() {
      for (const tab of ['home', 'explore', 'library']) {
        if (tab !== this.$route?.name) this.visitedTabs[tab] = false;
      }
      if (!this.showLyrics) this.lyricsMounted = false;
      if (!this.isMobile) {
        if (!this.showQueueDrawer) this.mountedOverlays.queue = false;
        if (!this.showDownloadDrawer) this.mountedOverlays.download = false;
      }
    },
    handleKeydown(e) {
      if (e.code === 'Space') {
        const tag = e.target?.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'BUTTON' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          e.target?.isContentEditable
        ) {
          return false;
        }
        if (
          this.$route.name === 'mv' ||
          !this.player.enabled ||
          !this.player.currentTrack?.name
        )
          return false;
        e.preventDefault();
        if (!e.repeat) runForegroundCommand(() => this.player.playOrPause());
      }
    },
    fetchData() {
      if (!isLooseLoggedIn()) return;
      this.$store.dispatch('fetchLikedSongs');
      this.$store.dispatch('fetchLikedPlaylist');
    },
    resolveSecondaryComponent(Component, route) {
      if (this.isPrimaryRoute) return null;
      if (!this.isMobile) return Component;
      if (Component?.name?.startsWith('Mobile')) return Component;
      const name = route?.name;
      if (name === 'artist') return MobileArtist;
      if (name === 'album') return MobileAlbum;
      if (name === 'playlist' || name === 'likedSongs') return MobilePlaylist;
      if (name === 'dailySongs') return MobileDailyTracks;
      if (name === 'search' || name === 'searchType') return MobileSearch;
      return Component;
    },
    getActiveScroller() {
      const name = this.$route?.name;
      if (name === 'home') return this.$refs.scrollerHome;
      if (name === 'explore') return this.$refs.scrollerExplore;
      if (name === 'library') return this.$refs.scrollerLibrary;
      return this.$refs.scrollerSecondary;
    },
    handleScroll(e) {
      if (e?.target && e.target !== this.getActiveScroller()) return;
      if (this.isMobile) {
        const top = e?.target?.scrollTop || 0;
        const nextScrolled = top > 148;
        if (mobileState.header.scrolled !== nextScrolled) {
          mobileState.header.scrolled = nextScrolled;
        }
      }
      this.$refs.scrollbar?.handleScroll();
    },
  },
};
</script>

<style lang="scss">
#app {
  width: 100%;
}

#app[data-power] .tab-scroller.is-inactive,
#app[data-power='2'],
#app[data-power='3'] {
  *,
  *::before,
  *::after {
    animation-play-state: paused !important;
  }
}

.app-bg-layer {
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
  contain: strict;

  .app-bg-image {
    position: absolute;
    inset: -48px;
    background-size: cover;
    background-position: center;
    background-repeat: no-repeat;
    filter: blur(var(--custom-bg-blur, 0px));
    transform: translateZ(0);

    &.is-preblurred {
      inset: 0;
      filter: none;
    }
  }

  .app-bg-veil {
    position: absolute;
    inset: 0;
    background-color: var(--color-body-bg);
  }
}

main.main-stage {
  position: fixed;
  top: 0;
  bottom: 0;
  right: 0;
  left: 0;
  z-index: 1;
  overflow: hidden;
  padding: 0;
  box-sizing: border-box;
}

.tab-scroller {
  position: absolute;
  inset: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 64px 10vw 96px 10vw;
  box-sizing: border-box;
  scrollbar-width: none; // firefox
  contain: strict;
  &::-webkit-scrollbar {
    width: 0px;
  }
  &.is-active {
    opacity: 1;
    visibility: visible;
    z-index: 2;
    pointer-events: auto;
  }
  &.is-inactive {
    opacity: 0;
    visibility: hidden;
    z-index: 0;
    pointer-events: none;
  }
}

.secondary-route-pane.is-inactive {
  display: none;
}

main.main-stage.scroll-locked .tab-scroller {
  overflow: hidden;
}

@media (max-width: 1336px) {
  .tab-scroller {
    padding: 64px 5vw 96px 5vw;
  }
}

.slide-up-enter-active,
.slide-up-leave-active {
  transition: transform 0.26s cubic-bezier(0.22, 1, 0.36, 1);
  will-change: transform;
}
.slide-up-enter-from,
.slide-up-leave-to {
  transform: translate3d(0, 100%, 0);
}
</style>
