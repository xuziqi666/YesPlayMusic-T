<template>
  <div
    class="lyrics-page desktop-sheet"
    :class="{
      'cover-focus': coverFocus,
      'is-idle': controlsIdle,
      'no-layout-transition': !layoutTransitionEnabled,
      'has-lyrics-bg': settings.lyricsBackground !== false,
      'is-closed': sheetState === 'closed',
      'is-standby': sheetState === 'standby',
      'is-opening': sheetState === 'opening',
      'is-open': sheetState === 'open',
      'is-closing': sheetState === 'closing',
      'is-not-visible': !renderingLyrics,
    }"
    :data-theme="theme"
    @pointermove="revealControls"
    @focusin="revealControls"
    @transitionend.self="onSheetTransitionEnd"
  >
    <div
      v-if="
        settings.lyricsBackground === 'blur' ||
        settings.lyricsBackground === 'dynamic'
      "
      class="lyrics-background-stack"
      :style="{ '--rotation-timing': rotationTiming }"
    >
      <div
        v-if="bgLayerA"
        class="lyrics-background"
        :class="{
          'is-preblurred': bgLayerAPreblurred,
          'dynamic-background': settings.lyricsBackground === 'dynamic',
          'is-paused': backgroundPaused,
          'is-visible': activeBgLayer === 'a',
        }"
      >
        <template v-if="bgLayerAPreblurred">
          <img class="bg-base" :src="bgLayerA" alt="" decoding="async" />
          <template v-if="settings.lyricsBackground === 'dynamic' && bgOrbA">
            <img
              class="top-right bg-orb"
              :src="bgOrbA"
              alt=""
              decoding="async"
            />
            <img
              class="bottom-left bg-orb"
              :src="bgOrbA"
              alt=""
              decoding="async"
            />
          </template>
        </template>
        <template v-else>
          <div
            class="top-right"
            :style="{ backgroundImage: bgLayerA ? `url(${bgLayerA})` : 'none' }"
          />
          <div
            class="bottom-left"
            :style="{ backgroundImage: bgLayerA ? `url(${bgLayerA})` : 'none' }"
          />
        </template>
      </div>
      <div
        v-if="bgLayerB"
        class="lyrics-background"
        :class="{
          'is-preblurred': bgLayerBPreblurred,
          'dynamic-background': settings.lyricsBackground === 'dynamic',
          'is-paused': backgroundPaused,
          'is-visible': activeBgLayer === 'b',
        }"
      >
        <template v-if="bgLayerBPreblurred">
          <img class="bg-base" :src="bgLayerB" alt="" decoding="async" />
          <template v-if="settings.lyricsBackground === 'dynamic' && bgOrbB">
            <img
              class="top-right bg-orb"
              :src="bgOrbB"
              alt=""
              decoding="async"
            />
            <img
              class="bottom-left bg-orb"
              :src="bgOrbB"
              alt=""
              decoding="async"
            />
          </template>
        </template>
        <template v-else>
          <div
            class="top-right"
            :style="{ backgroundImage: `url(${bgLayerB})` }"
          />
          <div
            class="bottom-left"
            :style="{ backgroundImage: `url(${bgLayerB})` }"
          />
        </template>
      </div>
    </div>
    <div
      v-if="settings.lyricsBackground === true"
      class="gradient-background"
      :style="{ background }"
    >
      <img v-if="ambientCover" :key="ambientCover" :src="ambientCover" alt="" />
    </div>

    <div class="left-side">
      <div>
        <div v-if="settings.showLyricsTime" class="date">
          {{ date }}
        </div>
        <div
          class="cover"
          :role="noLyric ? undefined : 'button'"
          :tabindex="noLyric ? undefined : 0"
          :aria-label="
            noLyric ? undefined : coverFocus ? '显示歌词' : '封面聚焦'
          "
          @click="toggleFocus"
          @keydown.enter.stop.prevent="toggleFocus"
          @keydown.space.stop.prevent="toggleFocus"
        >
          <div class="cover-container">
            <span
              v-if="!imageUrl || coverUnavailable"
              class="cover-placeholder"
              aria-hidden="true"
              >♪</span
            >
            <img
              v-else
              v-cached-image:large="imageUrl"
              loading="eager"
              decoding="async"
              alt=""
              @error="coverUnavailable = true"
            />
            <div
              v-if="player.loading"
              class="lyrics-cover-loading"
              :title="player.loadingStage || '正在加载音源…'"
            >
              <span class="lyrics-cover-spinner"></span>
              <span class="lyrics-cover-loading-text">{{
                player.loadingStage || '正在加载…'
              }}</span>
            </div>
            <div
              class="shadow"
              :class="{ 'is-preblurred': Boolean(shadowBlurredUrl) }"
              :style="{
                backgroundImage: shadowBlurredUrl
                  ? `url(${shadowBlurredUrl})`
                  : thumbImageUrl
                    ? `url(${thumbImageUrl})`
                    : 'none',
              }"
            ></div>
          </div>
        </div>
        <div class="controls">
          <div class="track-info">
            <div class="title" :title="currentTrack.name">
              <router-link
                v-if="hasList()"
                :to="`${getListPath()}`"
                @click="toggleLyrics"
                >{{ currentTrack.name }}
              </router-link>
              <span v-else>
                {{ currentTrack.name }}
              </span>
            </div>
            <div class="subtitle">
              <template v-for="(artist, index) in artists" :key="index">
                <span v-if="index"> / </span>
                <router-link
                  v-if="artist.id && isNetease"
                  :to="`/artist/${artist.id}`"
                  @click="toggleLyrics"
                  >{{ artist.name }}</router-link
                >
                <span v-else>{{ artist.name }}</span>
              </template>
              <span v-if="album?.name">
                —
                <router-link
                  v-if="album.id && isNetease"
                  :to="`/album/${album.id}`"
                  :title="album.name"
                  @click="toggleLyrics"
                  >{{ album.name }}</router-link
                >
                <span v-else>{{ album.name }}</span>
              </span>
            </div>
          </div>
          <ImmersiveControls
            v-model:progress="displayProgress"
            :duration="duration"
            @add="addToPlaylist"
          />
        </div>
      </div>
    </div>
    <div v-show="!coverFocus" class="right-side">
      <transition
        :name="layoutTransitionEnabled ? 'slide-fade' : ''"
        @enter="onLyricsPanelEnter"
      >
        <div
          v-show="rightPanel === 'lyrics' && (!noLyric || lyricLoading)"
          ref="lyricsContainer"
          class="lyrics-container"
          :style="lyricFontSize"
          @wheel.passive="onUserLyricScroll"
          @touchmove.passive="onUserLyricScroll"
        >
          <div id="line-1" class="line"></div>
          <div
            v-for="(line, index) in lyricToShow"
            :id="`line${index}`"
            :key="index"
            v-memo="[
              highlightLyricIndex === index,
              settings.showLyricsTranslation,
              line,
            ]"
            class="line"
            :class="{
              highlight: highlightLyricIndex === index,
            }"
            @click="clickLyricLine(line.time)"
            @dblclick="clickLyricLine(line.time, true)"
          >
            <div class="content">
              <span
                v-if="
                  highlightLyricIndex === index &&
                  line.words &&
                  line.words.length
                "
                class="yrc-line"
                @click.right="openLyricMenu($event, line, 0)"
              >
                <span
                  v-for="(w, wi) in line.words"
                  :key="wi"
                  class="yrc-word"
                  >{{ w.txt }}</span
                >
              </span>
              <span
                v-else-if="line.contents[0]"
                @click.right="openLyricMenu($event, line, 0)"
                >{{ line.contents[0] }}</span
              >
              <br />
              <span
                v-if="
                  line.contents[1] &&
                  $store.state.settings.showLyricsTranslation
                "
                class="translation"
                @click.right="openLyricMenu($event, line, 1)"
                >{{ line.contents[1] }}</span
              >
            </div>
          </div>
          <ContextMenu v-if="!noLyric" ref="lyricMenu">
            <div class="item" @click="copyLyric(false)">{{
              $t('contextMenu.copyLyric')
            }}</div>
            <div
              v-if="
                rightClickLyric &&
                rightClickLyric.contents[1] &&
                $store.state.settings.showLyricsTranslation
              "
              class="item"
              @click="copyLyric(true)"
              >{{ $t('contextMenu.copyLyricWithTranslation') }}</div
            >
          </ContextMenu>
        </div>
      </transition>
      <transition name="back-pill-fade">
        <button
          v-show="
            isUserScrollingLyrics &&
            !lyricLoading &&
            !noLyric &&
            rightPanel === 'lyrics'
          "
          class="back-to-current-btn"
          aria-label="回到当前歌词"
          title="回到当前歌词"
          @click="resumeAutoScroll"
        >
          <svg-icon icon-class="arrow-up" />
        </button>
      </transition>
      <transition :name="layoutTransitionEnabled ? 'slide-fade' : ''">
        <div v-show="rightPanel === 'comments'" class="comments-container">
          <div class="comments-head">
            评论<span v-if="commentTotal">
              ({{ $filters.formatPlayCount(commentTotal) }})</span
            >
            <div class="sort-tabs">
              <a
                v-for="s in sortOptions"
                :key="s.value"
                class="sort-tab"
                :class="{ active: commentSortType === s.value }"
                @click="changeSort(s.value)"
                >{{ s.label }}</a
              >
            </div>
          </div>
          <div class="comments-list">
            <CommentItem
              v-for="c in comments"
              :key="c.commentId"
              :comment="c"
              @like="likeAComment"
              @reply="startReply"
              @seek="seekFromComment"
            >
              <div
                v-if="c.replyCount"
                class="expand-replies"
                @click="toggleReplies(c)"
                >{{
                  floorOf(c).open ? '收起回复' : `共 ${c.replyCount} 条回复 >`
                }}</div
              >
              <div v-if="floorOf(c).open" class="replies">
                <CommentItem
                  v-for="r in floorOf(c).list"
                  :key="r.commentId"
                  :comment="r"
                  is-reply
                  @like="likeAComment"
                  @reply="startReply"
                  @seek="seekFromComment"
                />
                <a
                  v-if="floorOf(c).hasMore && !floorOf(c).loading"
                  class="more-replies"
                  @click="loadFloor(c)"
                  >更多回复</a
                >
                <span v-if="floorOf(c).loading" class="more-replies"
                  >加载中...</span
                >
              </div>
            </CommentItem>
            <CommentPageEnd
              v-if="
                rightPanel === 'comments' &&
                renderingLyrics &&
                hasMoreComments &&
                !commentsLoading &&
                !commentLoadFailed
              "
              @load="loadComments"
            />
            <button
              v-if="commentLoadFailed"
              class="load-more"
              @click="loadComments"
              >重新加载评论</button
            >
            <div v-if="commentsLoading" class="list-hint">加载中...</div>
            <div
              v-if="!commentsLoading && !commentLoadFailed && !comments.length"
              class="list-hint"
              >暂无评论</div
            >
          </div>
          <div class="comment-input-bar">
            <div v-if="replyTo" class="replying-tip">
              回复 @{{ replyTo.user.nickname }}
              <a @click="cancelReply">取消</a>
            </div>
            <div class="row">
              <input
                v-model="commentInput"
                type="text"
                maxlength="140"
                :placeholder="
                  replyTo
                    ? `回复 @${replyTo.user.nickname}：`
                    : '随乐而起，有感而发'
                "
                @keyup.enter="submitComment"
                @keydown.stop
              />
              <button
                :disabled="!commentInput.trim() || commentPosting"
                @click="submitComment"
                >发送</button
              >
            </div>
          </div>
        </div>
      </transition>
    </div>
    <header class="lyric-toolbar" data-tauri-drag-region>
      <button
        class="close-button"
        @mousedown.left.prevent.stop="onCloseBtnMouseDown"
        @click="onCloseBtnClick"
      >
        <svg-icon icon-class="arrow-down" />收起歌词
      </button>
      <button
        v-if="isTauri"
        :aria-pressed="desktopLyricOn"
        @click="$emit('toggle-desktop-lyric')"
        >桌面歌词 · {{ desktopLyricOn ? '开' : '关' }}</button
      >
      <button
        v-if="hasTimedWords && !coverFocus && rightPanel === 'lyrics'"
        class="word-toggle"
        :aria-pressed="timedWords"
        @click="updateSettings({ key: 'wordByWordLyrics', value: !timedWords })"
        >逐词 · {{ timedWords ? '开' : '关' }}</button
      >
      <button
        v-if="
          isShowLyricTypeSwitch &&
          settings.showLyricsTranslation &&
          !coverFocus &&
          rightPanel === 'lyrics'
        "
        @click="switchLyricType"
        >{{ lyricType === 'translation' ? '译文' : '罗马音' }}</button
      >
      <button v-if="!noLyric" class="focus-toggle" @click="toggleFocus">
        {{ coverFocus ? '显示歌词' : '封面聚焦' }}
      </button>
      <button
        v-if="isNetease"
        class="desktop-comment-btn"
        :aria-pressed="rightPanel === 'comments'"
        @click="toggleComments"
        >{{ rightPanel === 'comments' ? '返回播放页' : '评论' }}</button
      >
      <button
        class="fullscreen-button"
        :title="isFullscreen ? '退出全屏' : '全屏'"
        @click="fullscreen"
      >
        <svg-icon
          :icon-class="isFullscreen ? 'fullscreen-exit' : 'fullscreen'"
        />
      </button>
      <WindowButtons
        v-if="isTauri && !isFullscreen && isWindows"
        :active="
          renderingLyrics &&
          sheetState === 'open' &&
          !sheetAnimating &&
          !controlsIdle
        "
      />
    </header>
  </div>
</template>

<script>
// The lyrics page of Apple Music is so gorgeous, so I copy the design.
// Some of the codes are from https://github.com/sl1673495/vue-netease-music

import { mapState, mapMutations, mapActions } from 'vuex';
import ImmersiveControls from '@/components/cirrus/ImmersiveControls.vue';
import ContextMenu from '@/components/ContextMenu.vue';
import { formatPlayerTime } from '@/utils/common';
import WindowButtons from '@/components/cirrus/WindowButtons.vue';
import { getLyric, peekLyricCache } from '@/api/track';
import {
  getMusicCommentsNew,
  getCommentFloor,
  likeComment,
  postComment,
} from '@/api/comment';
import {
  createLyricProgress,
  lyricParser,
  copyLyric,
  matchSecondaryLyrics,
} from '@/utils/lyrics';
import {
  fullscreenState,
  initFullscreenSync,
  toggleFullscreen as toggleAppFullscreen,
} from '@/utils/fullscreen';
import CommentItem from '@/components/CommentItem.vue';
import CommentPageEnd from '@/components/CommentPageEnd.vue';
import { extractCoverGradient } from '@/utils/coverPalette';
import { isAccountLoggedIn } from '@/utils/auth';
import { hasListSource, getListSourcePath } from '@/utils/playList';
import {
  getTrackCover,
  isLocalTrackId,
  isNeteaseTrack,
} from '@/utils/trackSource';
import { getBlurredImage, peekBlurredImage } from '@/utils/blurImage';
import { vCachedImage } from '@/utils/imageCache';
import { powerState } from '@/utils/powerState';
import locale from '@/locale';

const USER_SCROLL_RESUME_MS = 4500;

export default {
  name: 'Lyrics',
  directives: { cachedImage: vCachedImage },
  components: {
    WindowButtons,
    ImmersiveControls,
    ContextMenu,
    CommentItem,
    CommentPageEnd,
  },
  props: { desktopLyricOn: Boolean },
  emits: ['toggle-desktop-lyric'],
  data() {
    return {
      documentHidden: document.hidden,
      lyric: [],
      tlyric: [],
      romalyric: [],
      lyricLoading: false,
      lyricRequestSeq: 0,
      layoutTransitionEnabled: false,
      layoutTransitionTimer: null,
      sheetState: 'closed',
      sheetAnimating: false,
      sheetTimer: null,
      standbyTimer: null,
      sheetRaf: 0,
      sheetRaf2: 0,
      frozenProgress: 0,
      lastScrolledLyricKey: '',
      suppressNextCloseClick: false,
      suppressCloseClickTimer: null,
      lyricType: 'translation', // or 'romaPronunciation'
      highlightLyricIndex: -1,
      isUserScrollingLyrics: false,
      userScrollTimer: null,
      minimize: true,
      background: '',
      bgLayerA: '',
      bgLayerB: '',
      bgOrbA: '',
      bgOrbB: '',
      bgLayerAPreblurred: false,
      bgLayerBPreblurred: false,
      shadowBlurredUrl: '',
      isDarkTheme: false,
      activeBgLayer: 'a',
      bgCleanupTimer: null,
      lastCoverColorUrl: '',
      date: this.formatTime(new Date()),
      rightClickLyric: null,
      // 右侧面板：歌词 / 评论
      rightPanel: 'lyrics',
      focusRequested: false,
      coverUnavailable: false,
      hideControls: false,
      comments: [],
      commentTotal: 0,
      commentPageNo: 1,
      commentCursor: '',
      commentSortType: 2, // 1 推荐 / 2 热度 / 3 时间
      hasMoreComments: false,
      commentLoadFailed: false,
      commentRequest: null,
      commentRequestSeq: 0,
      floorState: {}, // commentId -> { open, list, hasMore, time, loading }
      replyTo: null,
      commentInput: '',
      commentPosting: false,
    };
  },
  computed: {
    ...mapState(['player', 'settings', 'showLyrics']),
    windowVisible() {
      return !this.documentHidden && powerState.level < 2;
    },
    renderingLyrics() {
      return this.windowVisible && this.showLyrics;
    },
    clockVisible() {
      return this.renderingLyrics && this.settings.showLyricsTime;
    },
    animationFps() {
      return powerState.fps;
    },
    rotationTiming() {
      // 背景旋转一周 150 秒，空闲只降低装饰动画采样频率，播放时间照常推进。
      const fps = powerState.level === 1 ? 15 : this.animationFps;
      return fps ? `steps(${fps * 150}, end)` : 'linear';
    },
    backgroundPaused() {
      return (
        !this.renderingLyrics ||
        !this.player.playing ||
        this.sheetState !== 'open' ||
        this.sheetAnimating
      );
    },
    isTauri() {
      return process.env.IS_TAURI === true;
    },
    isWindows() {
      return process.platform === 'win32';
    },
    controlsIdle() {
      return (
        this.hideControls &&
        this.player.playing &&
        !this.coverFocus &&
        this.rightPanel === 'lyrics'
      );
    },
    isNetease() {
      return isNeteaseTrack(this.currentTrack);
    },
    duration() {
      return Math.floor((this.currentTrack?.dt || 0) / 1000);
    },
    coverFocus() {
      return (
        this.rightPanel === 'lyrics' &&
        (this.focusRequested || (!this.lyricLoading && this.noLyric))
      );
    },
    ambientCover() {
      if (this.activeBgLayer === 'a')
        return this.bgLayerAPreblurred ? this.bgLayerA : '';
      return this.bgLayerBPreblurred ? this.bgLayerB : '';
    },
    lyricProgressVisible() {
      return (
        this.renderingLyrics &&
        this.sheetState === 'open' &&
        !this.sheetAnimating &&
        this.rightPanel === 'lyrics' &&
        !this.coverFocus
      );
    },
    currentTrack(_vm, previous) {
      // 遮挡期间冻结歌词、封面和评论，恢复时只处理最新曲目。
      if (!this.windowVisible && previous) return previous;
      return this.player.currentTrack;
    },
    commentsLoading() {
      return this.commentRequest !== null;
    },
    // 开合动画与后台待机期间保持冻结进度值，杜绝连续开关时进度条在 0 与当前秒之间反复重绘
    displayProgress: {
      get() {
        if (
          this.renderingLyrics &&
          this.sheetState === 'open' &&
          !this.sheetAnimating
        ) {
          return this.player.progress;
        }
        return this.frozenProgress;
      },
      set(value) {
        this.player.progress = value;
      },
    },
    imageUrl() {
      if (powerState.releaseImages) return '';
      return getTrackCover(this.currentTrack, 512);
    },
    thumbImageUrl() {
      if (powerState.releaseImages) return '';
      return getTrackCover(this.currentTrack, 224);
    },
    bgImageUrl() {
      // 背景取色使用独立尺寸，避免与底栏非跨域的封面缓存冲突。
      return getTrackCover(this.currentTrack, 160);
    },
    bgBlurFilter() {
      return this.isDarkTheme || this.settings.lyricsBackground === true
        ? 'contrast(125%) brightness(50%)'
        : 'contrast(75%) brightness(150%)';
    },
    bgBlurKey() {
      if (powerState.releaseImages) return '';
      if (!this.renderingLyrics) return null;
      return `${this.bgImageUrl}|${this.bgBlurFilter}|${this.settings.lyricsBackground}`;
    },
    gradientUrl() {
      if (!this.renderingLyrics || this.settings.lyricsBackground !== true)
        return '';
      return this.thumbImageUrl;
    },
    isShowLyricTypeSwitch() {
      return this.romalyric.length > 0 && this.tlyric.length > 0;
    },
    hasTimedWords() {
      return this.lyric.some(line => line.words?.length);
    },
    timedWords() {
      return this.settings.wordByWordLyrics !== false;
    },
    isFullscreen() {
      return fullscreenState.active;
    },
    lyricToShow() {
      const lyricFiltered = this.lyric.filter(({ content }) =>
        Boolean(content)
      );
      if (!lyricFiltered.length) return [];
      const secondary =
        this.lyricType === 'translation' ? this.tlyric : this.romalyric;
      const matched = matchSecondaryLyrics(lyricFiltered, secondary);
      return lyricFiltered.map((l, idx) => {
        const contents = matched[idx] ? [l.content, matched[idx]] : [l.content];
        return {
          time: l.time,
          content: l.content,
          words: this.timedWords ? l.words : null,
          contents,
        };
      });
    },
    lyricFontSize() {
      return {
        fontSize: `${this.$store.state.settings.lyricFontSize || 28}px`,
      };
    },
    noLyric() {
      return this.lyric.length == 0;
    },
    artists() {
      return this.currentTrack?.ar?.length
        ? this.currentTrack.ar
        : [{ name: '未知歌手' }];
    },
    album() {
      return this.currentTrack?.al;
    },
    theme() {
      return this.settings.lyricsBackground === true ? 'dark' : 'auto';
    },
    sortOptions() {
      return [
        { value: 1, label: '推荐' },
        { value: 2, label: '最热' },
        { value: 3, label: '最新' },
      ];
    },
  },
  watch: {
    imageUrl() {
      this.coverUnavailable = false;
    },
    coverFocus(focused) {
      this.clearUserScrollPause();
      this.lastScrolledLyricKey = '';
      if (!focused) this.$nextTick(this.onLyricsPanelEnter);
    },
    lyricProgressVisible(visible) {
      this.lyricProgress?.refresh(visible ? 'auto' : undefined, {
        forceScroll: visible,
      });
    },
    lyricToShow() {
      this.lastScrolledLyricKey = '';
      this.lyricProgress?.refresh('auto', { forceScroll: false });
    },
    'player.playing': 'refreshLyricProgress',
    'player.progress'(progress, previous) {
      // 单曲循环或音频设备重连可能在尾奏已停帧后直接重设播放时间。
      if (
        this.lyricProgressVisible &&
        (progress < previous - 0.3 || progress > previous + 2)
      ) {
        this.lyricProgress?.refresh('auto');
      }
    },
    animationFps: 'refreshLyricProgress',
    windowVisible(visible) {
      if (!visible) {
        this.frozenProgress = this.player.progress;
        clearTimeout(this._idleTimer);
        return;
      }
      if (this.showLyrics) {
        this.revealControls();
        if (!this.lyricLoading && !this.layoutTransitionTimer)
          this.layoutTransitionEnabled = true;
      }
    },
    'player._lastExplicitSeekGrace'(until) {
      if (until > 0) this.lyricProgress?.refresh('auto', { forceScroll: true });
    },
    gradientUrl: {
      immediate: true,
      handler(url, previous, onCleanup) {
        if (!url || url === this.lastCoverColorUrl) return;
        const request = new AbortController();
        const { signal } = request;
        // 展开时先完成滑入过渡，连续切歌则直接按最新封面取色。
        const timer = setTimeout(
          async () => {
            const gradient = await extractCoverGradient(url, {
              darkMuted: true,
              signal,
            }).catch(() => '');
            if (!gradient || signal.aborted || url !== this.gradientUrl) return;
            this.lastCoverColorUrl = url;
            this.background = gradient;
          },
          previous ? 0 : 280
        );
        onCleanup(() => {
          clearTimeout(timer);
          request.abort();
        });
      },
    },
    bgBlurKey: {
      immediate: true,
      handler(key, _oldKey, onCleanup) {
        if (key === null) return;
        const newUrl = this.bgImageUrl;
        const extraFilter = this.bgBlurFilter;
        if (!key || !newUrl) {
          clearTimeout(this.bgCleanupTimer);
          this.bgCleanupTimer = null;
          this.bgLayerA = '';
          this.bgLayerB = '';
          this.bgOrbA = '';
          this.bgOrbB = '';
          this.bgLayerAPreblurred = false;
          this.bgLayerBPreblurred = false;
          this.shadowBlurredUrl = '';
          this.activeBgLayer = 'a';
          this.background = '';
          this.lastCoverColorUrl = '';
          return;
        }
        const request = new AbortController();
        const { signal } = request;
        onCleanup(() => request.abort());
        const dynamic = this.settings.lyricsBackground === 'dynamic';
        const cachedBase = peekBlurredImage(newUrl, {
          size: 128,
          blur: 18,
          extraFilter,
          mode: 'base',
        });
        const cachedOrb = dynamic
          ? peekBlurredImage(newUrl, {
              size: 128,
              blur: 14,
              extraFilter,
              mode: 'orb',
            })
          : '';
        const cachedShadow = peekBlurredImage(newUrl, {
          size: 128,
          blur: 8,
          mode: 'shadow',
        });
        if (cachedShadow) {
          this.shadowBlurredUrl = cachedShadow;
        } else {
          this.shadowBlurredUrl = '';
          getBlurredImage(newUrl, {
            size: 128,
            blur: 8,
            mode: 'shadow',
            signal,
          }).then(blurred => {
            if (signal.aborted) return;
            if (blurred) this.shadowBlurredUrl = blurred;
          });
        }

        if (this.settings.lyricsBackground === false) return;
        if (cachedBase !== undefined && cachedOrb !== undefined) {
          this.commitBgLayer(
            cachedBase || newUrl,
            cachedOrb || '',
            Boolean(cachedBase)
          );
          return;
        }
        Promise.all([
          getBlurredImage(newUrl, {
            size: 128,
            blur: 18,
            extraFilter,
            mode: 'base',
            signal,
          }),
          dynamic
            ? getBlurredImage(newUrl, {
                size: 128,
                blur: 14,
                extraFilter,
                mode: 'orb',
                signal,
              })
            : '',
        ]).then(([baseUrl, orbUrl]) => {
          if (signal.aborted) return;
          this.commitBgLayer(baseUrl || newUrl, orbUrl || '', Boolean(baseUrl));
        });
      },
    },
    'settings.appearance'() {
      this.$nextTick(() => this.syncDarkTheme());
    },
    currentTrack(newVal, oldVal) {
      // 切歌时重置评论（乐观更新会让 currentTrack 对象替换两次，按 id 去重）
      if (newVal?.id !== oldVal?.id) {
        this.getLyric();
        this.lastScrolledLyricKey = '';
        this.clearUserScrollPause();
        this.resetComments();
        if (!this.isNetease) this.rightPanel = 'lyrics';
        if (this.renderingLyrics && this.rightPanel === 'comments') {
          this.loadComments();
        }
      }
    },
    showLyrics(show) {
      this.revealControls();
      this.clearUserScrollPause();
      this.clearSheetTimers();
      this.clearStandbyTimer();
      if (show) {
        const curProgress = this.player.progress || 0;
        if (this.frozenProgress !== curProgress) {
          this.frozenProgress = curProgress;
        }
        this.$store.commit('setLyricsOverlayActive', true);
        this.sheetAnimating = true;
        if (this.sheetState === 'closed') {
          // 冷启动首次唤醒：先提交 1 帧 visibility: visible 位于底部 100%，下一帧纯 GPU 滑入
          this.sheetState = 'opening';
          this.sheetRaf = requestAnimationFrame(() => {
            this.sheetRaf = 0;
            if (!this.showLyrics) return;
            this.sheetState = 'open';
            this.scheduleOpenSettle();
          });
        } else {
          // 热保活（standby）或关闭中途折返（closing）：零延迟直接启动/无缝反转 GPU transform
          this.sheetState = 'open';
          this.scheduleOpenSettle();
        }
        if (isLocalTrackId(this.currentTrack?.id) && this.lyric.length === 0) {
          this.getLyric(true);
        }
        if (
          !this.layoutTransitionEnabled ||
          this.lyricLoading ||
          this.noLyric
        ) {
          this.lockLayoutTransitionDuringOpen();
        }
        this.syncInitialLyricPosition();
        if (
          this.rightPanel === 'comments' &&
          !this.comments.length &&
          !this.commentsLoading
        ) {
          this.loadComments();
        }
      } else {
        this.clearLayoutTransitionTimer();
        this.frozenProgress = this.player.progress || 0;
        if (this.sheetState === 'open') {
          // 直接触发纯 GPU transform 收起（无 prepare-close 离屏 FBO 与双 rAF 冻结，支持中途无缝折返）
          this.sheetAnimating = true;
          this.sheetState = 'closing';
          this.sheetTimer = setTimeout(() => {
            this.sheetTimer = null;
            this.finishSheetClose();
          }, 250);
        } else if (this.sheetState === 'opening') {
          this.finishSheetClose();
        } else {
          this.sheetAnimating = false;
          this.$store.commit('setLyricsOverlayActive', false);
        }
      }
    },
    clockVisible: {
      immediate: true,
      handler(visible) {
        clearInterval(this.timer);
        this.timer = null;
        if (visible) this.initDate();
      },
    },
  },
  created() {
    this.syncDarkTheme();
    initFullscreenSync();
    this.getLyric();
    if (this.showLyrics) {
      this.frozenProgress = this.player.progress || 0;
      this.sheetAnimating = true;
      this.sheetState = 'opening';
      this.sheetRaf = requestAnimationFrame(() => {
        this.sheetRaf = 0;
        if (!this.showLyrics) return;
        this.sheetState = 'open';
        this.scheduleOpenSettle();
      });
      this.lockLayoutTransitionDuringOpen();
    }
  },
  mounted() {
    this.revealControls();
    this.syncDarkTheme();
    this._themeObserver =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => this.syncDarkTheme())
        : null;
    if (this._themeObserver && document.body) {
      this._themeObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
    }
    this.lyricProgress = createLyricProgress(
      this,
      'line',
      () => this.animationFps
    );
    document.addEventListener('visibilitychange', this.syncVisibility);
    this.refreshLyricProgress();
  },
  beforeUnmount() {
    clearTimeout(this._idleTimer);
    this._themeObserver?.disconnect?.();
    this._themeObserver = null;
    document.removeEventListener('visibilitychange', this.syncVisibility);
    this.lyricRequestSeq++;
    this.lyricProgress.dispose();
    clearTimeout(this.bgCleanupTimer);
    this.clearUserScrollPause();
    this.clearLayoutTransitionTimer();
    this.clearSheetTimers();
    this.clearStandbyTimer();
    if (this.suppressCloseClickTimer) {
      clearTimeout(this.suppressCloseClickTimer);
      this.suppressCloseClickTimer = null;
    }
    this.commentRequest = null;
    if (this.timer) {
      clearInterval(this.timer);
    }
    if (!this.showLyrics) {
      this.$store.commit('setLyricsOverlayActive', false);
    }
  },
  methods: {
    syncVisibility() {
      this.documentHidden = document.hidden;
    },
    revealControls() {
      this.hideControls = false;
      clearTimeout(this._idleTimer);
      if (this.renderingLyrics) {
        this._idleTimer = setTimeout(() => {
          this.hideControls = true;
        }, 2800);
      }
    },
    toggleFocus() {
      if (this.noLyric) return;
      this.focusRequested = !this.coverFocus;
      this.rightPanel = 'lyrics';
      this.revealControls();
    },
    ...mapMutations(['toggleLyrics', 'updateModal', 'updateSettings']),
    ...mapActions(['showToast']),
    onCloseBtnMouseDown() {
      this.suppressNextCloseClick = true;
      if (this.suppressCloseClickTimer) {
        clearTimeout(this.suppressCloseClickTimer);
      }
      this.suppressCloseClickTimer = setTimeout(() => {
        this.suppressNextCloseClick = false;
        this.suppressCloseClickTimer = null;
      }, 400);
      this.toggleLyrics();
    },
    onCloseBtnClick() {
      if (this.suppressNextCloseClick) {
        this.suppressNextCloseClick = false;
        if (this.suppressCloseClickTimer) {
          clearTimeout(this.suppressCloseClickTimer);
          this.suppressCloseClickTimer = null;
        }
        return;
      }
      this.toggleLyrics();
    },
    syncDarkTheme() {
      if (typeof document === 'undefined') return;
      this.isDarkTheme = document.body?.getAttribute('data-theme') === 'dark';
    },
    clearSheetTimers() {
      if (this.sheetTimer) {
        clearTimeout(this.sheetTimer);
        this.sheetTimer = null;
      }
      if (this.sheetRaf) {
        cancelAnimationFrame(this.sheetRaf);
        this.sheetRaf = 0;
      }
      if (this.sheetRaf2) {
        cancelAnimationFrame(this.sheetRaf2);
        this.sheetRaf2 = 0;
      }
    },
    clearStandbyTimer() {
      if (this.standbyTimer) {
        clearTimeout(this.standbyTimer);
        this.standbyTimer = null;
      }
    },
    scheduleOpenSettle() {
      if (this.sheetTimer) clearTimeout(this.sheetTimer);
      this.sheetTimer = setTimeout(() => {
        this.sheetTimer = null;
        this.finishSheetOpen();
      }, 260);
    },
    finishSheetOpen() {
      if (!this.showLyrics || this.sheetState !== 'open') {
        return;
      }
      this.sheetAnimating = false;
    },
    syncInitialLyricPosition() {
      if (this.rightPanel !== 'lyrics') return;
      const lines = this.lyricToShow;
      if (!lines.length) return;
      const progress = this.player.seek(null, false) ?? 0;
      let low = 0;
      let high = lines.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (lines[mid].time <= progress) low = mid + 1;
        else high = mid;
      }
      const index = low - 1;
      const key = `${this.currentTrack?.id || ''}:${index}:${this.rightPanel}`;
      const needHighlight = index !== this.highlightLyricIndex;
      if (needHighlight) this.highlightLyricIndex = index;
      if (key === this.lastScrolledLyricKey && !needHighlight) return;
      this.$nextTick(() => {
        if (!this.showLyrics || this.rightPanel !== 'lyrics') return;
        this.scrollToCurrentLyric('auto');
      });
    },
    commitBgLayer(layerUrl, orbUrl, preblurred) {
      const curActive =
        this.activeBgLayer === 'a' ? this.bgLayerA : this.bgLayerB;
      if (curActive === layerUrl) {
        if (this.activeBgLayer === 'a') this.bgOrbA = orbUrl;
        else this.bgOrbB = orbUrl;
        return;
      }
      clearTimeout(this.bgCleanupTimer);
      if (!curActive) {
        this.bgLayerA = layerUrl;
        this.bgOrbA = orbUrl;
        this.bgLayerAPreblurred = preblurred;
        this.activeBgLayer = 'a';
        return;
      }
      const toA = this.activeBgLayer === 'b';
      const incoming = toA ? 'bgLayerA' : 'bgLayerB';
      const incomingOrb = toA ? 'bgOrbA' : 'bgOrbB';
      const incomingFlag = toA ? 'bgLayerAPreblurred' : 'bgLayerBPreblurred';
      const outgoing = toA ? 'bgLayerB' : 'bgLayerA';
      const outgoingOrb = toA ? 'bgOrbB' : 'bgOrbA';
      const outgoingFlag = toA ? 'bgLayerBPreblurred' : 'bgLayerAPreblurred';
      this[incoming] = layerUrl;
      this[incomingOrb] = orbUrl;
      this[incomingFlag] = preblurred;
      this.$nextTick(() => {
        if (this[incoming] !== layerUrl) return;
        if (this.renderingLyrics) {
          this.$el.querySelector('.lyrics-background')?.getBoundingClientRect();
        }
        this.activeBgLayer = toA ? 'a' : 'b';
        this.bgCleanupTimer = setTimeout(() => {
          this[outgoing] = '';
          this[outgoingOrb] = '';
          this[outgoingFlag] = false;
          this.bgCleanupTimer = null;
        }, 850);
      });
    },
    onSheetTransitionEnd(e) {
      if (e?.propertyName !== 'transform') {
        return;
      }
      if (this.sheetState === 'closing') {
        this.clearSheetTimers();
        this.finishSheetClose();
      } else if (this.sheetState === 'open' && this.sheetAnimating) {
        this.clearSheetTimers();
        this.finishSheetOpen();
      }
    },
    finishSheetClose() {
      if (this.showLyrics) return;
      this.sheetAnimating = false;
      // 进入 15 秒热保活离屏态（维持 GPU 图层与瓦片缓存），连续开合零重光栅开销
      this.sheetState = 'standby';
      this.$store.commit('setLyricsOverlayActive', false);
      this.clearStandbyTimer();
      this.standbyTimer = setTimeout(() => {
        this.standbyTimer = null;
        if (this.showLyrics || this.sheetState !== 'standby') {
          return;
        }
        this.sheetState = 'closed';
        this.layoutTransitionEnabled = false;
        // 空闲落定后再释放大评论列表 DOM，连续开关期间零主线程抖动
        if (this.comments.length > 40) {
          this.resetComments();
        }
      }, 15000);
    },
    initDate() {
      this.date = this.formatTime(new Date());
      this.timer = setInterval(() => {
        this.date = this.formatTime(new Date());
      }, 1000);
    },
    formatTime(value) {
      let hour = value.getHours().toString();
      let minute = value.getMinutes().toString();
      let second = value.getSeconds().toString();
      return (
        hour.padStart(2, '0') +
        ':' +
        minute.padStart(2, '0') +
        ':' +
        second.padStart(2, '0')
      );
    },
    fullscreen() {
      toggleAppFullscreen();
    },
    addToPlaylist() {
      if (!isAccountLoggedIn()) {
        this.showToast(locale.t('toast.needToLogin'));
        return;
      }
      this.$store.dispatch('fetchLikedPlaylist');
      this.updateModal({
        modalName: 'addTrackToPlaylistModal',
        key: 'show',
        value: true,
      });
      this.updateModal({
        modalName: 'addTrackToPlaylistModal',
        key: 'selectedTrackID',
        value: this.currentTrack?.id,
      });
    },
    toggleComments() {
      this.rightPanel = this.rightPanel === 'comments' ? 'lyrics' : 'comments';
      if (this.rightPanel === 'comments') {
        this.clearUserScrollPause();
        if (!this.comments.length && !this.commentsLoading) {
          this.loadComments();
        }
      } else {
        // 从评论页切回歌词页时立刻对齐并滚动到当前高亮句，无需等待唱到下一句
        this.clearUserScrollPause();
        this.$nextTick(() => {
          requestAnimationFrame(() => {
            this.syncHighlightAndScroll('auto');
          });
        });
      }
    },
    clearUserScrollPause() {
      if (this.userScrollTimer) {
        clearTimeout(this.userScrollTimer);
        this.userScrollTimer = null;
      }
      this.isUserScrollingLyrics = false;
    },
    onUserLyricScroll() {
      if (this.noLyric || this.rightPanel !== 'lyrics') return;
      this.lastScrolledLyricKey = '';
      this.isUserScrollingLyrics = true;
      if (this.userScrollTimer) {
        clearTimeout(this.userScrollTimer);
      }
      this.userScrollTimer = setTimeout(() => {
        this.userScrollTimer = null;
        this.isUserScrollingLyrics = false;
        if (
          this.showLyrics &&
          this.rightPanel === 'lyrics' &&
          this.player.playing === true
        ) {
          this.scrollToCurrentLyric('smooth');
        }
      }, USER_SCROLL_RESUME_MS);
    },
    resumeAutoScroll() {
      this.clearUserScrollPause();
      this.syncHighlightAndScroll('smooth');
    },
    onLyricsPanelEnter() {
      if (!this.renderingLyrics) return;
      requestAnimationFrame(() => {
        this.syncHighlightAndScroll('auto');
      });
    },
    scrollToCurrentLyric(behavior = 'auto') {
      const container = this.$refs.lyricsContainer;
      if (!container || !this.renderingLyrics || this.rightPanel !== 'lyrics')
        return;
      if (container.clientHeight <= 0) return;
      const el = document.getElementById(`line${this.highlightLyricIndex}`);
      if (!el) return;
      const key = `${this.currentTrack?.id || ''}:${this.highlightLyricIndex}:${this.rightPanel}`;
      if (behavior === 'auto' && this.lastScrolledLyricKey === key) {
        return;
      }
      const cRect = container.getBoundingClientRect();
      const eRect = el.getBoundingClientRect();
      const targetTop =
        container.scrollTop +
        (eRect.top - cRect.top) -
        container.clientHeight * 0.45 +
        eRect.height / 2;
      this.lastScrolledLyricKey = key;
      container.scrollTo({
        top: Math.max(0, targetTop),
        behavior,
      });
    },
    refreshLyricProgress() {
      this.lyricProgress?.refresh();
    },
    syncHighlightAndScroll(behavior = 'auto', options) {
      this.lyricProgress?.refresh(behavior, options);
    },
    resetComments() {
      this.commentRequest = null;
      this.commentLoadFailed = false;
      this.comments = [];
      this.commentTotal = 0;
      this.commentPageNo = 1;
      this.commentCursor = '';
      this.hasMoreComments = false;
      this.floorState = {};
      this.replyTo = null;
    },
    changeSort(sortType) {
      this.commentSortType = sortType;
      this.resetComments();
      this.loadComments();
    },
    async loadComments() {
      const id = this.currentTrack?.id;
      if (!this.isNetease || this.commentsLoading) return;
      const pageNo = this.commentPageNo;
      const params = {
        id,
        pageNo,
        pageSize: 30,
        sortType: this.commentSortType,
      };
      // sortType=3（时间排序）翻页需要 cursor
      if (params.sortType === 3 && pageNo > 1) {
        params.cursor = this.commentCursor;
      }
      // 使用原始递增序号令牌，避免 Vue 3 将对象包装成 Proxy 后 === 比较恒为 false
      const reqId = ++this.commentRequestSeq;
      this.commentRequest = reqId;
      this.commentLoadFailed = false;
      try {
        const res = await getMusicCommentsNew(params);
        const data = res?.data;
        // 切歌或切换排序后，只接受当前请求的结果。
        if (this.commentRequest !== reqId || this.currentTrack?.id !== id) {
          return;
        }
        if (!Array.isArray(data?.comments)) throw new Error('评论响应缺少列表');
        const page = data.comments;
        this.comments = pageNo === 1 ? page : this.comments.concat(page);
        this.commentTotal = data.totalCount ?? 0;
        this.hasMoreComments = Boolean(data.hasMore && page.length);
        this.commentPageNo = pageNo + 1;
        const last = this.comments[this.comments.length - 1];
        this.commentCursor = last?.time ?? '';
      } catch {
        if (this.commentRequest === reqId && this.currentTrack?.id === id) {
          this.commentLoadFailed = true;
          this.$store.dispatch('showToast', '加载评论失败');
        }
      } finally {
        if (this.commentRequest === reqId) {
          this.commentRequest = null;
        }
      }
    },
    likeAComment(comment) {
      if (!isAccountLoggedIn()) {
        this.$store.dispatch('showToast', locale.t('toast.needToLogin'));
        return;
      }
      const t = comment.liked ? 0 : 1;
      // 乐观更新，失败回滚
      comment.liked = !comment.liked;
      comment.likedCount = (comment.likedCount || 0) + (t === 1 ? 1 : -1);
      likeComment(this.currentTrack.id, comment.commentId, t)
        .then(res => {
          if (res?.code !== 200) throw new Error(res?.msg);
        })
        .catch(() => {
          comment.liked = !comment.liked;
          comment.likedCount = (comment.likedCount || 0) + (t === 1 ? -1 : 1);
          this.$store.dispatch('showToast', '操作失败');
        });
    },
    startReply(comment) {
      if (!isAccountLoggedIn()) {
        this.$store.dispatch('showToast', locale.t('toast.needToLogin'));
        return;
      }
      this.replyTo = comment;
    },
    cancelReply() {
      this.replyTo = null;
    },
    submitComment() {
      if (!isAccountLoggedIn()) {
        this.$store.dispatch('showToast', locale.t('toast.needToLogin'));
        return;
      }
      const content = this.commentInput.trim();
      if (!content || this.commentPosting) return;
      this.commentPosting = true;
      const replyTo = this.replyTo;
      const params = replyTo
        ? {
            id: this.currentTrack.id,
            content,
            t: 2,
            commentId: replyTo.commentId,
          }
        : { id: this.currentTrack.id, content, t: 1 };
      postComment(params)
        .then(res => {
          if (res?.code !== 200) {
            this.$store.dispatch(
              'showToast',
              res?.msg ?? res?.message ?? '评论失败'
            );
            return;
          }
          this.$store.dispatch('showToast', replyTo ? '回复成功' : '评论成功');
          this.commentInput = '';
          this.replyTo = null;
          // 刷新列表（新评论可能有审核延迟，未必立即可见）
          this.changeSort(this.commentSortType);
        })
        .finally(() => {
          this.commentPosting = false;
        });
    },
    floorOf(comment) {
      return (
        this.floorState[comment.commentId] ?? {
          open: false,
          list: [],
          hasMore: false,
          loading: false,
        }
      );
    },
    toggleReplies(comment) {
      const state = this.floorState[comment.commentId];
      if (!state) {
        this.floorState[comment.commentId] = {
          open: true,
          list: [],
          hasMore: false,
          time: undefined,
          loading: false,
        };
        this.loadFloor(comment);
      } else {
        state.open = !state.open;
      }
    },
    loadFloor(comment) {
      const state = this.floorState[comment.commentId];
      if (!state || state.loading) return;
      state.loading = true;
      getCommentFloor({
        parentCommentId: comment.commentId,
        id: this.currentTrack.id,
        limit: 20,
        time: state.time,
      })
        .then(res => {
          const data = res?.data;
          if (!data) return;
          state.list = state.list.concat(data.comments ?? []);
          state.hasMore = data.hasMore ?? false;
          state.time = data.time ?? state.time;
        })
        .finally(() => {
          state.loading = false;
        });
    },
    clearLayoutTransitionTimer() {
      if (this.layoutTransitionTimer) {
        clearTimeout(this.layoutTransitionTimer);
        this.layoutTransitionTimer = null;
      }
    },
    lockLayoutTransitionDuringOpen() {
      this.clearLayoutTransitionTimer();
      this.layoutTransitionEnabled = false;
      // 等 280ms slide-up 展开动画完全结束且首次歌词状态稳定后，再允许歌词/评论切换的横向过渡
      this.layoutTransitionTimer = setTimeout(() => {
        this.layoutTransitionTimer = null;
        if (this.showLyrics && !this.lyricLoading) {
          this.layoutTransitionEnabled = true;
        }
      }, 360);
    },
    applyParsedLyricData(data) {
      if (!data?.lrc?.lyric && !data?.yrc?.lyric) {
        this.lyric = [];
        this.tlyric = [];
        this.romalyric = [];
        return false;
      }
      let { lyric, tlyric, romalyric } = lyricParser(data);
      lyric = lyric.filter(l => !/^作(词|曲)\s*(:|：)\s*无$/.exec(l.content));
      let includeAM =
        lyric.length <= 10 &&
        lyric.map(l => l.content).includes('纯音乐，请欣赏');
      if (includeAM) {
        let reg = /^作(词|曲)\s*(:|：)\s*/;
        let author = this.currentTrack?.ar?.[0]?.name;
        lyric = lyric.filter(l => {
          let regExpArr = l.content.match(reg);
          return !regExpArr || l.content.replace(regExpArr[0], '') !== author;
        });
      }
      if (lyric.length === 1 && includeAM) {
        this.lyric = [];
        this.tlyric = [];
        this.romalyric = [];
        return false;
      }
      this.lyric = lyric;
      this.tlyric = tlyric;
      this.romalyric = romalyric;
      if (tlyric.length * romalyric.length > 0) {
        this.lyricType = 'translation';
      } else {
        this.lyricType = romalyric.length ? 'romaPronunciation' : 'translation';
      }
      return true;
    },
    hydrateLyricFromMemory() {
      const id = this.currentTrack?.id;
      if (!id) return false;
      const cached = peekLyricCache(id);
      if (!cached) return false;
      this.applyParsedLyricData(cached);
      this.lyricLoading = false;
      return true;
    },
    getLyric(reloadLocal = false) {
      const reqSeq = ++this.lyricRequestSeq;
      if (!this.currentTrack?.id) {
        this.lyric = [];
        this.tlyric = [];
        this.romalyric = [];
        this.lyricLoading = false;
        return;
      }
      const hydrated = this.hydrateLyricFromMemory();
      if (!hydrated) {
        this.lyricLoading = true;
      }
      return getLyric(this.currentTrack.id, { reloadLocal })
        .then(data => {
          if (reqSeq !== this.lyricRequestSeq) return false;
          const hasLyrics = this.applyParsedLyricData(data);
          this.lyricLoading = false;
          if (this.renderingLyrics && !this.layoutTransitionTimer) {
            // 首次展开期间若因冷请求延迟结束，先在无过渡态下静默就位，下一帧再恢复交互过渡
            requestAnimationFrame(() => {
              if (this.renderingLyrics && !this.layoutTransitionTimer) {
                this.layoutTransitionEnabled = true;
              }
            });
          }
          if (
            hasLyrics &&
            this.renderingLyrics &&
            this.rightPanel === 'lyrics'
          ) {
            this.$nextTick(() => {
              requestAnimationFrame(() => {
                this.syncHighlightAndScroll('auto');
              });
            });
          }
          return hasLyrics;
        })
        .catch(() => {
          if (reqSeq !== this.lyricRequestSeq) return false;
          this.lyric = [];
          this.tlyric = [];
          this.romalyric = [];
          this.lyricLoading = false;
          return false;
        });
    },
    switchLyricType() {
      this.lyricType =
        this.lyricType === 'translation' ? 'romaPronunciation' : 'translation';
      this.$nextTick(() => {
        this.scrollToCurrentLyric('auto');
      });
    },
    clickLyricLine(value, startPlay = false) {
      // TODO: 双击选择还会选中文字，考虑搞个右键菜单复制歌词
      let jumpFlag = false;
      this.lyric.filter(function (item) {
        if (item.content == '纯音乐，请欣赏') {
          jumpFlag = true;
        }
      });
      if (window.getSelection().toString().length === 0 && !jumpFlag) {
        this.clearUserScrollPause();
        this.player.seek(value);
        this.$nextTick(() => {
          this.syncHighlightAndScroll('smooth', { forceScroll: true });
        });
      }
      if (startPlay === true) {
        this.player.play();
      }
    },
    openLyricMenu(e, lyric, idx) {
      this.rightClickLyric = { ...lyric, idx };
      this.$refs.lyricMenu.openMenu(e);
      e.preventDefault();
    },
    copyLyric(withTranslation) {
      if (this.rightClickLyric) {
        const idx = this.rightClickLyric.idx;
        if (!withTranslation) {
          copyLyric(this.rightClickLyric.contents[idx]);
        } else {
          copyLyric(this.rightClickLyric.contents.join(' '));
        }
      }
    },
    seekFromComment(seconds) {
      const dur = this.duration;
      if (typeof seconds !== 'number' || seconds < 0) return;
      if (dur > 0 && seconds >= dur) {
        this.$store.dispatch('showToast', '该时间戳超出当前歌曲时长');
        return;
      }
      this.player.seek(seconds);
      if (!this.player.playing) this.player.play();
      this.$store.dispatch(
        'showToast',
        `已跳转至 ${formatPlayerTime(seconds)}`
      );
    },
    hasList: hasListSource,
    getListPath: getListSourcePath,
  },
};
</script>

<style lang="scss" scoped>
.lyrics-page {
  --art-size: min(28vw, 46vh, 440px);
  --lyric-gap: clamp(28px, 7vw, 128px);
  position: fixed;
  inset: 0;
  z-index: 200;
  background: var(--color-solid-bg, var(--color-body-bg));
  display: flex;
  justify-content: center;
  overflow: hidden;
  overscroll-behavior: contain;
  contain: layout style paint;
  backface-visibility: hidden;
  -webkit-app-region: no-drag;

  &.has-lyrics-bg {
    background: #14161a;
  }
  &.is-not-visible .lyrics-cover-spinner {
    animation-play-state: paused;
  }

  &.desktop-sheet {
    transform: translate3d(0, 100%, 0);
    will-change: transform;
    transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);

    &.is-closed {
      transform: translate3d(0, 100%, 0);
      visibility: hidden;
      pointer-events: none;
      will-change: auto;
      transition: none;
      contain: strict;
    }

    &.is-standby {
      transform: translate3d(0, 100%, 0);
      visibility: visible;
      pointer-events: none;
      transition: none;
    }

    &.is-opening {
      transform: translate3d(0, 100%, 0);
      visibility: visible;
      pointer-events: none;
      transition: none;
    }

    &.is-open {
      transform: translate3d(0, 0, 0);
      visibility: visible;
      pointer-events: auto;
      transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
    }

    &.is-closing {
      transform: translate3d(0, 100%, 0);
      visibility: visible;
      pointer-events: none;
      transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
    }
  }
}

.lyrics-background {
  --contrast-lyrics-background: 75%;
  --brightness-lyrics-background: 150%;
}

[data-theme='dark'] .lyrics-background {
  --contrast-lyrics-background: 125%;
  --brightness-lyrics-background: 50%;
}

.lyrics-background-stack {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  contain: strict;
}

/* 1/4 尺寸裁切离屏模糊 + 4x GPU 放大：overflow: hidden 严格锁死高斯模糊输入纹理尺寸，
   避免 38vmax 旋转子层溢出放大模糊画布导致展开/收起掉帧 */
.lyrics-background {
  filter: blur(14px) contrast(var(--contrast-lyrics-background))
    brightness(var(--brightness-lyrics-background));
  position: absolute;
  top: -12px;
  left: -12px;
  height: calc(25% + 24px);
  width: calc(25% + 24px);
  overflow: hidden;
  contain: strict;
  transform: scale(4) translateZ(0);
  transform-origin: 0 0;
  opacity: 0;
  transition: opacity 0.8s ease;
  &.is-visible {
    opacity: 1;
  }
  &:not(.is-visible) > .top-right,
  &:not(.is-visible) > .bottom-left {
    animation-play-state: paused;
  }
  .top-right,
  .bottom-left {
    z-index: 0;
    width: 24vmax;
    height: 24vmax;
    opacity: 0.56;
    position: absolute;
    background-size: cover;
  }

  .top-right {
    right: 0;
    top: 0;
    opacity: 0.46;
  }

  .bottom-left {
    left: 0;
    bottom: 0;
    animation-direction: reverse;
    animation-delay: 10s;
  }

  /* 离屏 128x128 预模糊 + 明暗烘焙纹理路径：全出血纯不透明底图 + 轻量径向光斑，降低 GPU 填充率 4 倍 */
  &.is-preblurred {
    filter: none;
    inset: 0;
    width: 100%;
    height: 100%;
    transform: none;
    .bg-base {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
      opacity: 1;
      pointer-events: none;
      user-select: none;
    }
    .bg-orb {
      display: block;
      object-fit: cover;
      pointer-events: none;
      user-select: none;
      width: 14vmax;
      height: 14vmax;
      opacity: 0.56;
      transform-origin: center center;
      transform: scale(4.2);
    }
    .top-right.bg-orb {
      right: 12vmax;
      top: 8vmax;
      opacity: 0.48;
    }
    .bottom-left.bg-orb {
      left: 12vmax;
      bottom: 8vmax;
    }
    &.dynamic-background > .bg-orb {
      animation: rotate-orb 150s var(--rotation-timing, linear) infinite;
    }
    &.dynamic-background.is-paused > .bg-orb,
    &:not(.is-visible) > .bg-orb {
      animation-play-state: paused;
    }
  }
}

.dynamic-background > div {
  animation: rotate 150s var(--rotation-timing, linear) infinite;
}

.dynamic-background.is-paused > div {
  animation-play-state: paused;
}

@keyframes rotate {
  0% {
    transform: rotate(0deg);
  }
  100% {
    transform: rotate(360deg);
  }
}

@keyframes rotate-orb {
  0% {
    transform: scale(4.2) rotate(0deg);
  }
  100% {
    transform: scale(4.2) rotate(360deg);
  }
}

.gradient-background {
  position: absolute;
  inset: -2px;
  transition: background 0.8s ease;

  img {
    width: 100%;
    height: 100%;
    opacity: 0.84;
  }
  &::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(150deg, rgb(0 0 0 / 38%), transparent 75%);
  }
}

.left-side {
  width: var(--art-size);
  position: relative;
  display: flex;
  margin-right: var(--lyric-gap);
  align-items: center;
  transition:
    transform 0.42s cubic-bezier(0.22, 1, 0.36, 1),
    margin-right 0.42s cubic-bezier(0.22, 1, 0.36, 1);

  z-index: 1;

  > div {
    width: 100%;
  }

  .date {
    margin: 0 0 16px;
    color: var(--color-text);
    text-align: center;
    font-size: min(4vh, 32px);
    font-weight: 600;
    opacity: 0.88;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 1;
    overflow: hidden;
  }

  .controls {
    position: relative;
    margin-top: 22px;
    color: var(--color-text);

    .track-info {
      min-width: 0;
      width: 100%;
      text-align: center;
    }

    .title {
      font-size: clamp(16px, 1.42vw, 23px);
      font-weight: 600;
      opacity: 1;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 1;
      overflow: hidden;
    }

    .subtitle {
      margin-top: 4px;
      font-size: clamp(12px, 1vw, 16px);
      opacity: 0.78;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 1;
      overflow: hidden;
    }
  }
}

.cover {
  position: relative;

  &[role='button'] {
    cursor: pointer;
    border-radius: 6.8%;
  }

  .cover-container {
    position: relative;
    width: 100%;
    aspect-ratio: 1;
    border-radius: 6.8%;
    box-shadow: 0 8px 22px rgb(0 0 0 / 22%);
    background-color: var(--color-secondary-bg-for-transparent);
  }

  .cover-placeholder {
    display: grid;
    height: 100%;
    color: var(--color-text);
    opacity: 0.6;
    place-items: center;
    font-size: calc(var(--art-size) * 0.28);
  }

  img {
    border-radius: inherit;
    width: 100%;
    height: 100%;
    user-select: none;
    object-fit: cover;
    display: block;
  }

  .lyrics-cover-loading {
    position: absolute;
    inset: 0;
    border-radius: 0.75em;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    background: rgba(0, 0, 0, 0.44);
    backdrop-filter: blur(4px);
    color: #fff;
    z-index: 2;
    pointer-events: none;
  }

  .lyrics-cover-spinner {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: 3px solid rgba(255, 255, 255, 0.28);
    border-top-color: #fff;
    animation: lyrics-cover-spin 0.75s linear infinite;
  }

  .lyrics-cover-loading-text {
    font-size: 13px;
    font-weight: 600;
    opacity: 0.92;
    letter-spacing: 0.2px;
  }

  .shadow {
    position: absolute;
    top: calc(25% + 12px);
    left: 25%;
    height: 50%;
    width: 50%;
    filter: blur(7px) opacity(0.55);
    transform: scale(1.84, 1.92) translateZ(0);
    z-index: -1;
    background-size: cover;
    border-radius: 0.375em;
    pointer-events: none;

    &.is-preblurred {
      top: calc(-18% + 12px);
      left: -18%;
      height: 136%;
      width: 136%;
      filter: none;
      opacity: 0.58;
      transform: scale(0.94, 0.96);
      border-radius: 0;
    }
  }
}

.right-side {
  position: relative;
  width: min(43vw, 560px);
  font-weight: 600;
  color: var(--color-text);
  z-index: 0;

  .back-to-current-btn {
    position: absolute;
    right: 0;
    bottom: 24px;
    z-index: 10;
    width: 44px;
    height: 44px;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 0.75rem;
    background: var(--color-secondary-bg-for-transparent);
    color: var(--color-text);
    cursor: pointer;
    opacity: 0.45;
    -webkit-app-region: no-drag;
    transition:
      opacity 0.2s,
      transform 0.2s,
      background-color 0.2s;

    .svg-icon {
      color: var(--color-text);
      height: 20px;
      width: 20px;
    }

    &:hover {
      opacity: 0.88;
      background: var(--color-secondary-bg-for-transparent);
    }

    &:active {
      transform: scale(0.94);
    }
  }

  .lyrics-container {
    height: 100%;
    display: flex;
    flex-direction: column;
    mask-image: linear-gradient(transparent, #000 18% 82%, transparent);
    overflow-y: auto;
    scrollbar-width: none; // firefox

    .line {
      margin: 4px 0;
      padding: 8px 12px;
      transition: background-color 0.2s ease;
      border-radius: 12px;

      &:hover {
        background: var(--color-secondary-bg-for-transparent);
      }

      .content {
        transform-origin: center left;
        font-size: 0.78em;
        line-height: 1.45;
        transition: transform 0.28s cubic-bezier(0.25, 0.46, 0.45, 0.94);
        user-select: none;

        span {
          opacity: 0.44;
          cursor: default;
          font-size: 1em;
          transition: opacity 0.3s ease;
        }

        span.translation {
          opacity: 0.2;
          font-size: 0.925em;
        }

        .yrc-line {
          --upcoming-word: color-mix(
            in srgb,
            var(--color-text) 52%,
            transparent
          );
          opacity: 1 !important;
          display: inline;

          .yrc-word {
            display: inline;
            opacity: 1 !important;
            transition: none;
            color: transparent;
            background-image: linear-gradient(
              90deg,
              var(--color-text) 0%,
              var(--color-text) var(--wp, 0%),
              var(--upcoming-word) var(--wp, 0%),
              var(--upcoming-word) 100%
            );
            -webkit-background-clip: text;
            background-clip: text;
            -webkit-text-fill-color: transparent;
          }
        }
      }
    }

    .line#line-1:hover {
      background: unset;
    }

    .translation {
      margin-top: 0.1em;
    }

    .line:hover .content span {
      opacity: 0.84;
    }
    .highlight div.content {
      transform: scale(1.09);
      width: 91%;
      span {
        opacity: 0.98;
        display: inline-block;
      }

      span.translation {
        opacity: 0.65;
      }
    }
  }

  ::-webkit-scrollbar {
    display: none;
  }

  .lyrics-container .line:first-child {
    margin-top: 50vh;
  }

  .lyrics-container .line:last-child {
    margin-bottom: 50vh;
  }

  .comments-container {
    height: 100vh;
    display: flex;
    flex-direction: column;
    padding-left: 78px;
    max-width: 460px;

    .comments-head {
      font-size: 28px;
      font-weight: 700;
      padding: max(6vh, 56px) 18px 8px;

      span {
        font-size: 16px;
        opacity: 0.58;
      }

      .sort-tabs {
        margin-top: 10px;
        display: flex;
        font-size: 14px;

        .sort-tab {
          margin-right: 16px;
          opacity: 0.58;
          cursor: pointer;

          &:hover {
            opacity: 0.88;
          }

          &.active {
            opacity: 1;
            color: var(--color-primary);
          }
        }
      }
    }

    .comments-list {
      flex: 1;
      overflow-y: auto;
      padding-bottom: 16px;

      .expand-replies {
        font-size: 13px;
        font-weight: 600;
        color: var(--color-primary);
        margin-top: 6px;
        cursor: pointer;
        width: fit-content;
      }

      .replies {
        margin-top: 4px;
        padding-left: 12px;
        border-left: 2px solid var(--color-secondary-bg-for-transparent);
      }

      .more-replies {
        display: inline-block;
        font-size: 13px;
        font-weight: 600;
        opacity: 0.58;
        margin: 8px 0 4px 0;
        cursor: pointer;

        &:hover {
          opacity: 0.88;
        }
      }

      .load-more {
        margin: 16px 18px 0 18px;
        background: var(--color-secondary-bg-for-transparent);
        color: var(--color-text);
        border: none;
        border-radius: 8px;
        padding: 8px 16px;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;

        &:hover {
          opacity: 0.88;
        }
      }

      .list-hint {
        margin: 16px 18px 0 18px;
        font-size: 14px;
        opacity: 0.48;
      }
    }

    .comment-input-bar {
      padding: 12px 18px 4vh 18px;

      .replying-tip {
        font-size: 13px;
        opacity: 0.68;
        margin-bottom: 6px;

        a {
          color: var(--color-primary);
          cursor: pointer;
          margin-left: 8px;
        }
      }

      .row {
        display: flex;

        input {
          flex: 1;
          border: none;
          background: var(--color-secondary-bg-for-transparent);
          border-radius: 8px;
          padding: 9px 12px;
          color: var(--color-text);
          font-size: 14px;
          font-weight: 500;
          outline: none;

          &::placeholder {
            color: var(--color-text);
            opacity: 0.38;
          }
        }

        button {
          margin-left: 8px;
          border: none;
          border-radius: 8px;
          padding: 0 16px;
          background: var(--color-primary-bg-for-transparent);
          color: var(--color-primary);
          font-size: 14px;
          font-weight: 600;
          cursor: pointer;

          &:disabled {
            opacity: 0.38;
            cursor: default;
          }
        }
      }
    }
  }
}

.lyric-toolbar {
  position: absolute;
  inset: 0 0 auto;
  z-index: 2;
  padding: 12px 16px;
  display: flex;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
  color: var(--color-text);
  .window-buttons {
    border-radius: 18px;
    overflow: hidden;
    background: color-mix(in srgb, var(--color-text) 8%, transparent);
  }
  > button {
    display: flex;
    align-items: center;
    gap: 8px;
    border-radius: 18px;
    padding: 7px 12px;
    color: var(--color-text);
    font-size: 12px;
    background: color-mix(in srgb, var(--color-text) 8%, transparent);
    &:hover,
    &:focus-visible {
      background: color-mix(in srgb, var(--color-text) 18%, transparent);
    }
    &:first-child {
      background: transparent;
    }
    &.fullscreen-button {
      margin-left: auto;
    }
  }
}

.lyric-toolbar,
.transport {
  transition: opacity 240ms ease;
}
.is-idle {
  .lyric-toolbar:not(:focus-within):not(:hover),
  .controls:not(:focus-within):not(:hover) .transport {
    opacity: 0;
    pointer-events: none;
  }
  .left-side:not(:focus-within):not(:hover) {
    transform: translateY(5vh);
  }
}

.cover-focus .left-side {
  --art-size: min(51vh, 54vw, 560px, 100vh - 328px);
  margin: 0;
  .controls {
    width: 86%;
    margin: 12px auto 0;
  }
}

@media (max-height: 660px) {
  .lyrics-page {
    --art-size: min(40vh, 29vw);
  }
  .cover-focus .left-side {
    --art-size: min(45vh, 50vw, max(180px, 100vh - 300px));
  }
  .left-side .controls {
    margin-top: 14px;
  }
}
.lyrics-page.no-layout-transition {
  .left-side,
  .right-side .lyrics-container,
  .right-side .comments-container {
    transition: none !important;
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

.slide-fade-enter-active {
  transition:
    transform 0.32s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.28s ease;
}

.slide-fade-leave-active {
  transition:
    transform 0.28s cubic-bezier(0.2, 0.2, 0, 1),
    opacity 0.24s ease;
}

.slide-fade-enter-from,
.slide-fade-leave-to {
  transform: translateX(27vh);
  opacity: 0;
}

.back-pill-fade-enter-active,
.back-pill-fade-leave-active {
  transition:
    opacity 0.2s ease,
    transform 0.2s ease;
}

.back-pill-fade-enter-from,
.back-pill-fade-leave-to {
  opacity: 0;
  transform: translateY(8px);
}
@keyframes lyrics-cover-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
