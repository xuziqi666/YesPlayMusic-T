<template>
  <div>
    <nav class="sidebar-nav" :class="{ collapsed }" aria-label="主导航">
      <div class="brand" data-tauri-drag-region @dblclick="onNavDblClick">
        <button
          class="brand-mark"
          :title="collapsed ? '展开侧边栏' : '收起侧边栏'"
          :aria-expanded="!collapsed"
          @click="collapsed = !collapsed"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 10v4 M7.5 6.5v11 M12 3v18 M16.5 7v10 M21 10v4" />
          </svg>
        </button>
        <strong data-tauri-drag-region>{{ $appName }}</strong>
        <button class="nav-back-btn" title="返回上一页" @click="go('back')">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 5l-7 7 7 7M5 12h15" />
          </svg>
        </button>
        <button
          class="collapse-btn"
          title="收起侧边栏"
          @click="collapsed = true"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <path d="M9 5v14" />
          </svg>
        </button>
      </div>
      <div class="search-box">
        <div class="container" :class="{ active: inputFocus }">
          <div class="input">
            <input
              ref="searchInput"
              v-model="keywords"
              type="search"
              title="输入歌曲、歌手或专辑，使用 qq:关键词 搜索 QQ 音乐"
              :aria-label="$t('nav.search')"
              :placeholder="inputFocus ? '' : $t('nav.search')"
              @input="onSearchInput"
              @keydown.down.prevent="moveSuggestCursor(1)"
              @keydown.up.prevent="moveSuggestCursor(-1)"
              @keydown.enter.prevent="onSearchEnter"
              @keydown.esc="closeSuggestions"
              @focus="onSearchFocus"
              @blur="onSearchBlur"
            />
          </div>
          <button
            :title="$t('nav.search')"
            tabindex="-1"
            @mousedown.prevent
            @click="
              keywords.trim() && inputFocus
                ? doSearch()
                : $refs.searchInput.focus()
            "
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="M15.5 15.5L21 21" />
            </svg>
          </button>
        </div>
        <transition
          name="suggest-fade"
          @enter="onSuggestEnter"
          @before-leave="onSuggestBeforeLeave"
        >
          <div
            v-if="showSuggestPanel"
            ref="suggestPanel"
            class="search-suggest-panel"
            @mousedown.prevent
          >
            <div
              class="suggest-search-all"
              :class="{ highlighted: suggestActiveIdx === -1 }"
              @mouseenter="suggestActiveIdx = -1"
              @click="doSearch"
            >
              <svg-icon icon-class="search" />
              <span class="suggest-label"
                >搜索「<strong>{{ keywords.trim() }}</strong
                >」的全部结果</span
              >
            </div>
            <div
              v-for="group in suggestGroups"
              :key="group.key"
              class="suggest-group"
            >
              <div class="suggest-group-title">{{ group.label }}</div>
              <div
                v-for="item in group.items"
                :key="`${group.key}-${item.id}`"
                class="suggest-item"
                :class="{
                  highlighted: suggestActiveIdx === item.flatIndex,
                }"
                @mouseenter="suggestActiveIdx = item.flatIndex"
                @click="selectSuggestion(item)"
              >
                <img
                  v-if="item.cover"
                  v-cached-image:small="item.cover"
                  class="suggest-thumb"
                  :class="{ round: item.kind === 'artist' }"
                  loading="lazy"
                />
                <div class="suggest-meta">
                  <div class="suggest-name">{{ item.title }}</div>
                  <div v-if="item.subtitle" class="suggest-sub">
                    {{ item.subtitle }}
                  </div>
                </div>
                <span v-if="item.kind === 'song'" class="suggest-badge"
                  >播放</span
                >
              </div>
            </div>
            <div
              v-if="suggestLoading && suggestGroups.length === 0"
              class="suggest-empty"
            >
              搜索联想中…
            </div>
          </div>
        </transition>
      </div>
      <div class="navigation-links">
        <router-link
          to="/"
          title="主页"
          :class="{ active: $route.name === 'home' }"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="m16.5 7.5-3 6-6 3 3-6z" />
          </svg>
          <span>{{ settings.lang === 'zh-CN' ? '主页' : $t('nav.home') }}</span>
        </router-link>
        <router-link
          to="/daily/songs"
          title="每日推荐"
          :class="{ active: $route.name === 'dailySongs' }"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="6" width="18" height="14" rx="2" />
            <path d="M7.5 4v4m9-4v4M3 11h18" />
            <circle cx="12" cy="15.5" r="1.2" fill="currentColor" />
          </svg>
          <span>每日推荐</span>
        </router-link>
        <button title="歌曲漫游" @click="startRoam">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M6 8.5c-4.7 0-4.7 7 0 7s7.6-7 12-7 4.7 7 0 7-7.6-7-12-7z"
            />
          </svg>
          <span>歌曲漫游</span>
        </button>
        <router-link
          to="/library?tab=cloudDisk"
          title="音乐云盘"
          :class="{
            active:
              $route.name === 'library' && $route.query.tab === 'cloudDisk',
          }"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M7 19h11a3.8 3.8 0 0 0 .6-7.6A5.7 5.7 0 0 0 7.4 10 4.5 4.5 0 1 0 7 19Z"
            />
          </svg>
          <span>音乐云盘</span>
        </router-link>
        <router-link
          to="/library/liked-songs"
          :title="$t('library.likedSongs')"
          :class="{ active: $route.name === 'likedSongs' }"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M12 20S3.5 14.7 3.5 9a4.7 4.7 0 0 1 8.5-2.6A4.7 4.7 0 0 1 20.5 9C20.5 14.7 12 20 12 20Z"
            />
          </svg>
          <span>{{ $t('library.likedSongs') }}</span>
        </router-link>
        <router-link
          v-if="isTauri"
          to="/local"
          title="本地音乐"
          :class="{ active: $route.name === 'local' }"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"
            />
          </svg>
          <span>本地音乐</span>
        </router-link>
      </div>
      <div class="sidebar-playlists">
        <section v-for="group in playlistGroups" :key="group.key">
          <div v-if="!collapsed" class="playlist-heading">
            <button
              class="group-toggle"
              :aria-expanded="expanded[group.key]"
              @click="expanded[group.key] = !expanded[group.key]"
            >
              {{ group.title }} <span>({{ group.items.length }})</span>
              <svg-icon
                :icon-class="expanded[group.key] ? 'arrow-down' : 'arrow-right'"
              />
            </button>
            <button
              v-if="group.key === 'created' && isAccountLoggedIn"
              title="新建歌单"
              @click="createPlaylist"
            >
              <svg-icon icon-class="plus" />
            </button>
          </div>
          <template v-if="expanded[group.key] || collapsed">
            <router-link
              v-for="list in group.items"
              :key="list.id"
              class="playlist-row"
              :class="{
                active:
                  $route.name === 'playlist' &&
                  String(list.id) === $route.params.id,
              }"
              :to="`/playlist/${list.id}`"
              :title="list.name"
            >
              <img
                v-if="list.coverImgUrl"
                v-cached-image:small="
                  $filters.resizeImage(list.coverImgUrl, 80)
                "
                loading="lazy"
                alt=""
              />
              <span v-else class="cover-placeholder"
                ><svg-icon icon-class="list"
              /></span>
              <span v-if="!collapsed" class="meta">
                <span>{{ list.name }}</span>
                <small>{{ list.trackCount ?? 0 }} 首</small>
              </span>
            </router-link>
          </template>
        </section>
      </div>
      <div class="user-card">
        <button
          class="profile"
          :title="isLooseLoggedIn ? data.user.nickname : '登录网易云音乐'"
          @click="isLooseLoggedIn ? showUserProfileMenu($event) : toLogin()"
        >
          <img
            v-if="avatarUrl"
            v-cached-image:small="avatarUrl"
            class="avatar"
            alt=""
          />
          <span v-else class="avatar">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="8" r="4" />
              <path d="M4 20a8 6 0 0 1 16 0" />
            </svg>
          </span>
          <span v-if="!collapsed" class="meta">
            <strong>{{
              isLooseLoggedIn ? data.user.nickname : '未登录'
            }}</strong>
            <small>{{
              isLooseLoggedIn ? accountLabel : '点击登录网易云音乐'
            }}</small>
          </span>
        </button>
        <button
          v-if="isTauri"
          class="download-nav-btn"
          :class="{
            active: showDownloadDrawer,
            'has-active': downloadActiveCount > 0,
          }"
          :title="
            downloadActiveCount > 0
              ? `下载管理（${downloadActiveCount} 首进行中）`
              : '下载管理'
          "
          @click="toggleDownloadDrawer"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" />
          </svg>
          <span v-if="downloadActiveCount > 0" class="dl-badge">{{
            downloadActiveCount > 99 ? '99+' : downloadActiveCount
          }}</span>
        </button>
        <button
          title="更多选项"
          class="options"
          :class="{ active: isLibraryPage || $route.name === 'explore' }"
          @click="showUserProfileMenu"
        >
          <svg-icon icon-class="more" />
        </button>
      </div>
    </nav>
    <div class="titlebar" data-tauri-drag-region @dblclick="onNavDblClick">
      <div class="win-controls" @mousedown.stop>
        <button class="win-btn settings-btn" title="设置" @click="toSettings">
          <svg-icon icon-class="settings" />
        </button>
        <button
          v-if="!showWin32Controls || isFullscreen"
          class="win-btn fullscreen-button"
          :title="isFullscreen ? '退出全屏 (F11)' : '全屏 (F11)'"
          @click="toggleFullscreen"
        >
          <svg-icon
            :icon-class="isFullscreen ? 'fullscreen-exit' : 'fullscreen'"
          />
        </button>
        <WindowButtons
          v-else
          :active="!lyricsOverlayActive && $route.name !== 'lastfmCallback'"
        />
      </div>
    </div>
    <ContextMenu ref="userProfileMenu">
      <div
        class="item"
        :class="{ selected: $route.name === 'explore' }"
        @click="navigatePrimary('/explore')"
      >
        <svg-icon icon-class="fm" />{{ $t('nav.explore') }}
      </div>
      <div
        class="item"
        :class="{ selected: isLibraryPage }"
        @click="navigatePrimary('/library')"
      >
        <svg-icon icon-class="list" />{{ $t('nav.library') }}
      </div>
      <div class="item" @click="toggleFullscreen">
        <svg-icon
          :icon-class="isFullscreen ? 'fullscreen-exit' : 'fullscreen'"
        />
        {{ isFullscreen ? '退出全屏' : '全屏' }}
      </div>
      <div class="item" @click="go('forward')">
        <svg-icon icon-class="arrow-right" />前进
      </div>
      <hr />
      <div class="item" @click="toSettings">
        <svg-icon icon-class="settings" />
        {{ $t('library.userProfileMenu.settings') }}
      </div>
      <div v-if="!isLooseLoggedIn" class="item" @click="toLogin">
        <svg-icon icon-class="login" />
        {{ $t('login.login') }}
      </div>
      <div v-if="isLooseLoggedIn" class="item" @click="logout">
        <svg-icon icon-class="logout" />
        {{ $t('library.userProfileMenu.logout') }}
      </div>
      <hr />
      <div class="item" @click="toGitHub">
        <svg-icon icon-class="github" />
        {{ $t('nav.github') }}
      </div>
    </ContextMenu>
  </div>
</template>

<script>
import { markRaw } from 'vue';
import { mapState } from 'vuex';
import { isAccountLoggedIn, isLooseLoggedIn, doLogout } from '@/utils/auth';
import { searchSuggest } from '@/api/others';
import { qqSearchTerm, searchQQTracks } from '@/utils/qqMusic';
import {
  observeBackdropCutout,
  unobserveBackdropCutout,
} from '@/utils/backdropMask';
import {
  fullscreenState,
  initFullscreenSync,
  toggleFullscreen as toggleAppFullscreen,
} from '@/utils/fullscreen';
import { mobileState, isAndroidEnv } from '@/utils/mobile';
import { vCachedImage } from '@/utils/imageCache';

import ContextMenu from '@/components/ContextMenu.vue';
import WindowButtons, {
  toggleMaximize,
} from '@/components/cirrus/WindowButtons.vue';

export default {
  name: 'Navbar',
  directives: { cachedImage: vCachedImage },
  components: {
    ContextMenu,
    WindowButtons,
  },
  data() {
    return {
      expanded: { created: true, collected: true },
      inputFocus: false,
      keywords: '',
      suggestOpen: false,
      suggestLoading: false,
      suggestResult: null,
      suggestActiveIdx: -1,
      suggestTimer: null,
      suggestSeq: 0,
      suggestCache: markRaw(new Map()),
    };
  },
  computed: {
    ...mapState([
      'settings',
      'liked',
      'data',
      'lyricsOverlayActive',
      'player',
      'showDownloadDrawer',
      'downloadState',
    ]),
    collapsed: {
      get() {
        return Boolean(this.settings.sidebarCollapsed);
      },
      set(value) {
        this.$store.commit('updateSettings', {
          key: 'sidebarCollapsed',
          value,
        });
      },
    },
    isAccountLoggedIn() {
      return this.data.loginMode === 'account' && isAccountLoggedIn();
    },
    isLibraryPage() {
      return (
        this.$route.name === 'library' && this.$route.query.tab !== 'cloudDisk'
      );
    },
    accountLabel() {
      if (!this.isAccountLoggedIn) return '网易云音乐 · 只读';
      return this.data.user.vipType
        ? '黑胶 VIP · 已登录'
        : '网易云音乐 · 已登录';
    },
    playlistGroups() {
      if (!this.isLooseLoggedIn) return [];
      const created = [];
      const collected = [];
      for (const list of this.liked.playlists) {
        const owner = list.creator?.userId ?? list.userId;
        if (owner === this.data.user.userId) created.push(list);
        else collected.push(list);
      }
      return [
        {
          key: 'created',
          title: this.$t('contextMenu.minePlaylists'),
          items: created,
        },
        {
          key: 'collected',
          title: this.$t('contextMenu.likedPlaylists'),
          items: collected,
        },
      ];
    },
    isTauri() {
      return process.env.IS_TAURI === true;
    },
    downloadActiveCount() {
      return this.downloadState?.summary?.active || 0;
    },
    suggestGroups() {
      const res = this.suggestResult;
      if (!res) return [];
      const groups = [];
      let flatIndex = 0;
      const pushGroup = (key, label, items) => {
        if (!items.length) return;
        const mapped = items.map(it => ({ ...it, flatIndex: flatIndex++ }));
        groups.push({ key, label, items: mapped });
      };
      const songs = (res.songs || []).slice(0, 5).map(s => ({
        kind: 'song',
        id: s.id,
        title: s.name || '',
        subtitle: (s.artists || s.ar || []).map(a => a.name).join(' / '),
        cover: s.source === 'qq' ? s.al?.picUrl : '',
      }));
      const artists = (res.artists || []).slice(0, 3).map(a => ({
        kind: 'artist',
        id: a.id,
        title: a.name || '',
        subtitle: a.alias?.[0] || '',
        cover: a.img1v1Url
          ? `${String(a.img1v1Url).replace(/^http:/, 'https:')}?param=64y64`
          : '',
      }));
      const albums = (res.albums || []).slice(0, 3).map(al => ({
        kind: 'album',
        id: al.id,
        title: al.name || '',
        subtitle: al.artist?.name || '',
        cover: al.picUrl
          ? `${String(al.picUrl).replace(/^http:/, 'https:')}?param=64y64`
          : '',
      }));
      const playlists = (res.playlists || []).slice(0, 3).map(p => ({
        kind: 'playlist',
        id: p.id,
        title: p.name || '',
        subtitle: p.trackCount ? `${p.trackCount} 首歌曲` : '',
        cover: p.coverImgUrl
          ? `${String(p.coverImgUrl).replace(/^http:/, 'https:')}?param=64y64`
          : '',
      }));
      pushGroup(
        'songs',
        qqSearchTerm(this.keywords) === null ? '单曲' : 'QQ 音乐',
        songs
      );
      pushGroup('artists', '歌手', artists);
      pushGroup('albums', '专辑', albums);
      pushGroup('playlists', '歌单', playlists);
      return groups;
    },
    flatSuggestions() {
      return this.suggestGroups.flatMap(g => g.items);
    },
    showSuggestPanel() {
      return (
        this.inputFocus &&
        this.suggestOpen &&
        Boolean(String(this.keywords || '').trim())
      );
    },
    isFullscreen() {
      return fullscreenState.active;
    },
    isMobile() {
      return mobileState.isMobile;
    },
    showWin32Controls() {
      return (
        this.isTauri &&
        process.platform === 'win32' &&
        !this.isMobile &&
        !isAndroidEnv()
      );
    },
    isLooseLoggedIn() {
      void this.data?.loginMode;
      return isLooseLoggedIn();
    },
    avatarUrl() {
      return this.data?.user?.avatarUrl && this.isLooseLoggedIn
        ? `${this.data?.user?.avatarUrl.replace(/^http:/, 'https:')}?param=80y80`
        : '';
    },
  },
  watch: {
    collapsed: {
      immediate: true,
      handler(collapsed) {
        const root = document.documentElement;
        root.style.setProperty('--pt-rail', collapsed ? '78px' : '262px');
        root.dataset.sidebar = collapsed ? 'collapsed' : 'expanded';
      },
    },
  },
  created() {
    initFullscreenSync();
  },
  beforeUnmount() {
    document.documentElement.style.removeProperty('--pt-rail');
    delete document.documentElement.dataset.sidebar;
    if (this.suggestTimer) {
      clearTimeout(this.suggestTimer);
      this.suggestTimer = null;
    }
    unobserveBackdropCutout('search-suggest');
  },
  methods: {
    onNavDblClick(e) {
      if (!this.showWin32Controls) return;
      if (e.target.closest('button, a, input, .avatar, .win-controls')) return;
      toggleMaximize();
    },
    toggleFullscreen() {
      toggleAppFullscreen();
    },
    startRoam() {
      if (this.player.isPersonalFM && this.player.enabled) {
        this.$store.commit('setShowLyrics', true);
      } else if (this.player.personalFMTrack?.id) {
        this.player.playPersonalFM();
      } else {
        this.$router.push({ name: 'explore', query: { category: '推荐歌单' } });
      }
    },
    createPlaylist() {
      this.$store.commit('updateModal', {
        modalName: 'newPlaylistModal',
        key: 'show',
        value: true,
      });
    },
    navigatePrimary(path) {
      if (this.$route.path === path && !Object.keys(this.$route.query).length) {
        return;
      }
      this.$router.push(path);
    },
    go(where) {
      if (where === 'back') this.$router.go(-1);
      else this.$router.go(1);
    },
    onSearchFocus() {
      if (this.collapsed) this.collapsed = false;
      this.inputFocus = true;
      const kw = String(this.keywords || '').trim();
      if (kw) {
        this.suggestOpen = true;
        if (!this.suggestResult) {
          this.scheduleSuggestFetch(kw);
        }
      }
    },
    onSearchBlur() {
      this.inputFocus = false;
      this.suggestOpen = false;
      this.suggestActiveIdx = -1;
      clearTimeout(this.suggestTimer);
      this.suggestTimer = null;
    },
    onSearchInput() {
      this.suggestSeq++;
      const kw = String(this.keywords || '').trim();
      this.suggestActiveIdx = -1;
      this.suggestResult = null;
      if (!kw) {
        this.suggestOpen = false;
        this.suggestLoading = false;
        if (this.suggestTimer) {
          clearTimeout(this.suggestTimer);
          this.suggestTimer = null;
        }
        return;
      }
      this.inputFocus = true;
      this.suggestOpen = true;
      this.scheduleSuggestFetch(kw);
    },
    scheduleSuggestFetch(kw) {
      if (this.suggestTimer) {
        clearTimeout(this.suggestTimer);
        this.suggestTimer = null;
      }
      if (this.suggestCache.has(kw)) {
        this.suggestResult = this.suggestCache.get(kw);
        this.suggestLoading = false;
        return;
      }
      this.suggestLoading = true;
      this.suggestTimer = setTimeout(() => {
        this.suggestTimer = null;
        const seq = ++this.suggestSeq;
        const term = qqSearchTerm(kw);
        const suggestions =
          term === null
            ? searchSuggest(kw)
            : searchQQTracks(term, 5).then(songs => ({ result: { songs } }));
        suggestions
          .then(res => {
            if (seq !== this.suggestSeq) return;
            const result = res?.result || null;
            this.suggestResult = result;
            this.suggestLoading = false;
            if (result) {
              if (this.suggestCache.size >= 24) {
                const firstKey = this.suggestCache.keys().next().value;
                this.suggestCache.delete(firstKey);
              }
              this.suggestCache.set(kw, result);
            }
          })
          .catch(() => {
            if (seq !== this.suggestSeq) return;
            this.suggestLoading = false;
          });
      }, 220);
    },
    moveSuggestCursor(delta) {
      if (!this.showSuggestPanel) return;
      const total = this.flatSuggestions.length;
      if (total === 0) {
        this.suggestActiveIdx = -1;
        return;
      }
      let next = this.suggestActiveIdx + delta;
      if (next < -1) next = total - 1;
      else if (next >= total) next = -1;
      this.suggestActiveIdx = next;
    },
    closeSuggestions() {
      this.suggestOpen = false;
      this.suggestActiveIdx = -1;
      this.$refs.searchInput?.blur();
    },
    onSuggestEnter(el) {
      observeBackdropCutout('search-suggest', el, 12);
    },
    onSuggestBeforeLeave() {
      unobserveBackdropCutout('search-suggest');
    },
    onSearchEnter() {
      if (
        this.showSuggestPanel &&
        this.suggestActiveIdx >= 0 &&
        this.flatSuggestions[this.suggestActiveIdx]
      ) {
        this.selectSuggestion(this.flatSuggestions[this.suggestActiveIdx]);
        return;
      }
      this.doSearch();
    },
    selectSuggestion(item) {
      if (!item) return;
      this.closeSuggestions();
      if (item.kind === 'song') {
        this.player?.addTrackToPlayNext(item.id, true);
      } else if (item.kind === 'artist') {
        this.$router.push(`/artist/${item.id}`);
      } else if (item.kind === 'album') {
        this.$router.push(`/album/${item.id}`);
      } else if (item.kind === 'playlist') {
        this.$router.push(`/playlist/${item.id}`);
      }
    },
    doSearch() {
      const kw = String(this.keywords || '').trim();
      if (!kw) return;
      this.closeSuggestions();
      const sameQuery =
        this.$route.name === 'search' && this.$route.params.keywords === kw;
      this.$router.push({
        name: 'search',
        params: { keywords: kw },
        force: sameQuery,
        replace: sameQuery,
      });
    },
    toggleDownloadDrawer() {
      this.$store.commit('toggleDownloadDrawer');
    },
    showUserProfileMenu(e) {
      const rect = e.currentTarget?.getBoundingClientRect?.();
      if (rect) {
        this.$refs.userProfileMenu.openMenu({
          x: this.collapsed ? Math.round(rect.right + 8) : 30,
          y: Math.round(rect.top - 320),
          preventDefault() {},
        });
      } else {
        this.$refs.userProfileMenu.openMenu(e);
      }
    },
    logout() {
      if (!confirm('确定要退出登录吗？')) return;
      doLogout();
      this.$router.push({ name: 'home' });
    },
    toSettings() {
      this.$router.push({ name: 'settings' });
    },
    toGitHub() {
      window.open('https://github.com/Saki201/YesPlayMusic-T');
    },
    toLogin() {
      if (process.env.IS_ELECTRON === true) {
        this.$router.push({ name: 'loginAccount' });
      } else {
        this.$router.push({ name: 'login' });
      }
    },
  },
};
</script>

<style lang="scss" scoped>
.context-menu .menu .item.selected {
  color: var(--color-primary);
  background: var(--color-primary-bg-for-transparent);
}

.sidebar-nav,
.win-controls {
  color: var(--color-text);
  box-sizing: border-box;
  user-select: none;
  background: var(--pt-glass);
  border: 1px solid var(--pt-edge);
  box-shadow:
    inset 0 1px 0 #ffffff40,
    0 4px 20px #1314200d;
  backdrop-filter: blur(var(--pt-blur)) saturate(142%);

  button {
    display: flex;
    align-items: center;
    justify-content: center;
    color: inherit;
    padding: 0;
    border-radius: 8px;
    -webkit-app-region: no-drag;
  }
  a:hover,
  button:hover {
    background: var(--color-secondary-bg-for-transparent);
    text-decoration: none;
  }
  :is(a, button):focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }
}

.sidebar-nav {
  position: fixed;
  inset: 14px auto 14px 14px;
  width: calc(var(--pt-rail) - 14px);
  z-index: 110;
  border-radius: 22px;
  display: flex;
  flex-direction: column;
  padding-top: 12px;
  white-space: nowrap;
  font-size: 13px;
  svg:not(.svg-icon) {
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
}

.brand {
  display: flex;
  align-items: center;
  height: 34px;
  flex-shrink: 0;
  margin: 0 10px 10px 17px;
  gap: 2px;
  -webkit-app-region: drag;
  strong {
    flex: 1;
    margin-left: 7px;
    font-size: 15px;
  }
  button {
    width: 28px;
    height: 28px;
    svg:not(.svg-icon) {
      width: 16px;
      height: 16px;
    }
  }
  .brand-mark {
    background: var(--color-primary);
    color: white;
    svg:not(.svg-icon) {
      stroke-width: 2.5;
    }
    &:hover {
      background: var(--color-primary);
      filter: brightness(1.08);
    }
  }
}

.navigation-links {
  display: grid;
  gap: 2px;
  margin: 12px 8px 0;
  a,
  button {
    height: 38px;
    justify-content: flex-start;
    gap: 16px;
    padding-left: 20px;
    font-size: 13px;
  }
}
.navigation-links a,
.navigation-links button,
.playlist-row {
  position: relative;
  display: flex;
  align-items: center;
  border-radius: 10px;
  transition: background-color 0.18s ease;
  &.active {
    background-color: var(--color-secondary-bg-for-transparent);
    &::before {
      content: '';
      position: absolute;
      left: 3px;
      width: 3px;
      height: 18px;
      border-radius: 2px;
      background: var(--color-primary);
    }
  }
}

.sidebar-playlists {
  flex: 1;
  overflow-y: auto;
  padding: 0 8px;
  margin-top: 14px;
  scrollbar-width: none;
  &::-webkit-scrollbar {
    width: 0;
  }
  section + section {
    margin-top: 14px;
  }
}

.playlist-heading {
  display: flex;
  align-items: center;
  margin: 0 4px 4px;
  color: var(--pt-muted);
  button {
    width: 26px;
    height: 30px;
    font-size: 11px;
    font-weight: 600;
    gap: 5px;
  }
  .group-toggle {
    flex: 1;
    padding: 0 7px;
    .svg-icon {
      margin-left: auto;
    }
    span {
      opacity: 0.75;
    }
  }
}
.playlist-row {
  padding: 6px 10px;
  margin: 4px 0;
  gap: 8px;
  img,
  .cover-placeholder {
    flex: none;
    width: 32px;
    height: 32px;
    object-fit: cover;
    border-radius: 7px;
  }
  .cover-placeholder {
    display: grid;
    place-items: center;
    background: var(--color-secondary-bg);
  }
}
.meta {
  min-width: 0;
  text-align: left;
  line-height: 1.4;
  > * {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  small {
    font-size: 10.5px;
    color: var(--pt-muted);
  }
}
.user-card {
  display: flex;
  align-items: center;
  border-top: 1px solid var(--pt-edge);
  margin: 0 10px;
  padding: 6px 0;
  gap: 2px;
  .profile {
    justify-content: flex-start;
    gap: 10px;
    flex: 1;
    min-width: 0;
    height: 42px;
    padding: 0 5px;
    font-size: 13px;
  }
  .avatar {
    display: grid;
    place-items: center;
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--color-secondary-bg-for-transparent);
  }
  .options,
  .download-nav-btn {
    position: relative;
    width: 28px;
    height: 28px;
    font-size: 16px;
    &.has-active,
    &.active {
      color: var(--color-primary);
    }
  }
  .dl-badge {
    position: absolute;
    top: -2px;
    right: -2px;
    border-radius: 8px;
    padding: 0 4px;
    background: var(--color-primary);
    color: white;
    font-size: 10px;
    line-height: 14px;
  }
}

.titlebar {
  position: fixed;
  inset: 0 0 auto var(--pt-rail);
  height: 46px;
  z-index: 109;
  -webkit-app-region: drag;
  display: flex;
  justify-content: flex-end;
  align-items: flex-start;
}
.win-controls {
  display: flex;
  margin: 10px 14px 0 0;
  border-radius: 20px;
  overflow: hidden;
  background: var(--pt-card);
  -webkit-app-region: no-drag;
  .win-btn {
    width: 32px;
    height: 30px;
    border-radius: 0;
    font-size: 14px;
    &.settings-btn {
      width: 38px;
      border-right: 1px solid var(--pt-edge);
    }
  }
}
.search-box {
  position: relative;
  z-index: 2;
  margin: 0 12px;
  .container {
    display: flex;
    align-items: center;
    box-sizing: border-box;
    height: 34px;
    border: 1px solid var(--pt-edge);
    background: var(--pt-card);
    border-radius: 18px;
    padding: 0 4px 0 13px;
    &.active {
      border-color: var(--color-primary);
    }
    button {
      width: 26px;
      height: 26px;
      color: var(--pt-muted);
      border-radius: 50%;
    }
    svg:not(.svg-icon) {
      width: 14px;
      height: 14px;
    }
  }
  .input {
    flex: 1;
    min-width: 0;
  }
  input {
    background: none;
    border: none;
    padding: 0;
    width: 100%;
    font-size: 13px;
    color: var(--color-text);
    &::placeholder {
      color: var(--pt-muted);
    }
  }
  .search-suggest-panel {
    position: absolute;
    top: calc(100% + 8px);
    left: 0;
    width: 320px;
    max-height: min(440px, calc(100vh - 150px));
    overflow-y: auto;
    padding: 6px;
    border-radius: 12px;
    background: var(--color-solid-bg);
    border: 1px solid var(--color-popup-border, rgba(128, 128, 128, 0.16));
    box-shadow:
      inset 0 1px 0 var(--color-popup-highlight, rgba(255, 255, 255, 0.45)),
      var(--color-popup-shadow, 0 12px 32px rgba(0, 0, 0, 0.18));
    z-index: 300;
    color: var(--color-text);
    text-align: left;

    &::-webkit-scrollbar {
      width: 5px;
    }
    &::-webkit-scrollbar-track {
      background: transparent;
      border: none;
    }
    &::-webkit-scrollbar-thumb {
      border-radius: 999px;
      background: rgba(128, 128, 128, 0.3);
    }
  }

  .suggest-search-all {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 10px;
    border-radius: 8px;
    font-size: 13px;
    cursor: pointer;
    .svg-icon {
      margin: 0;
      opacity: 0.6;
      flex-shrink: 0;
    }
    .suggest-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    &.highlighted {
      background: var(--color-primary-bg-for-transparent);
      color: var(--color-primary);
    }
  }

  .suggest-group {
    margin-top: 4px;
    padding-top: 4px;
    border-top: 1px solid rgba(128, 128, 128, 0.1);
  }

  .suggest-group-title {
    padding: 4px 10px 2px;
    font-size: 11px;
    font-weight: 700;
    opacity: 0.55;
    letter-spacing: 0.04em;
  }

  .suggest-item {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 10px;
    border-radius: 8px;
    cursor: pointer;
    transition: background-color 0.12s;
    &.highlighted {
      background: var(--color-primary-bg-for-transparent);
      .suggest-name {
        color: var(--color-primary);
      }
      .suggest-badge {
        opacity: 1;
      }
    }
  }

  .suggest-thumb {
    width: 30px;
    height: 30px;
    border-radius: 5px;
    object-fit: cover;
    flex-shrink: 0;
    &.round {
      border-radius: 50%;
    }
  }

  .suggest-meta {
    flex: 1;
    min-width: 0;
  }

  .suggest-name {
    font-size: 13px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .suggest-sub {
    font-size: 11px;
    opacity: 0.62;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .suggest-badge {
    font-size: 11px;
    font-weight: 600;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--color-primary-bg-for-transparent);
    color: var(--color-primary);
    opacity: 0.65;
    flex-shrink: 0;
  }

  .suggest-empty {
    padding: 12px;
    text-align: center;
    font-size: 12px;
    opacity: 0.55;
  }

  .suggest-fade-enter-active,
  .suggest-fade-leave-active {
    transition: opacity 0.12s ease;
  }
  .suggest-fade-enter-from,
  .suggest-fade-leave-to {
    opacity: 0;
  }

  .svg-icon {
    height: 15px;
    width: 15px;
    color: var(--color-text);
    opacity: 0.28;
    margin: {
      left: 8px;
      right: 4px;
    }
  }
}

.collapsed {
  .brand {
    height: auto;
    margin: 3px 0 5px;
    flex-direction: column;
    gap: 8px;
    strong,
    .collapse-btn {
      display: none;
    }
  }
  .search-box {
    margin: 0 12px;
    .container {
      justify-content: center;
      background: none;
      border: 0;
      padding: 0;
    }
    .input {
      position: absolute;
      width: 1px;
      opacity: 0;
      pointer-events: none;
    }
    button {
      width: 34px;
      height: 34px;
      color: var(--color-text);
    }
    svg:not(.svg-icon) {
      width: 18px;
      height: 18px;
    }
  }
  .navigation-links {
    margin-top: 4px;
    a,
    button {
      justify-content: center;
      padding: 0;
    }
    span {
      display: none;
    }
  }
  .playlist-row {
    padding: 6px 7px;
  }
  .user-card {
    flex-direction: column-reverse;
    .profile {
      flex: none;
    }
    .options {
      height: 24px;
    }
  }
}
</style>
