<template>
  <div class="home">
    <header class="welcome">
      <div>{{ dateText }}</div>
      <h1>{{ greeting }}，{{ data.user?.nickname || '音乐探索者' }}</h1>
    </header>
    <div class="home-featured" :class="{ 'has-continue': continueTrack }">
      <DailyHero
        :date-text="dateText"
        :date="today"
        :tracks="heroTracks"
        :playlist-id="account ? null : hotChartId"
        :loading="loading"
        @retry="loadData"
      />
      <ContinueListening
        v-if="continueTrack"
        :track="continueTrack"
        :playing="continuePlaying"
        :progress="continueProgress"
        :duration="continueDuration"
        :queue-size="continueQueueSize"
        @resume="resumeContinue"
        @queue="openContinueQueue"
      />
    </div>
    <CoverRail
      v-if="recommendations.length"
      title="今日为你推荐"
      to="/explore?category=推荐歌单"
      :items="recommendations"
      show-count
    />
    <CoverRail
      v-if="featured.length"
      :key="featuredOffset"
      title="精选好歌单"
      to="/explore?category=全部"
      :items="featured"
      :refreshing="refreshing"
      show-count
      @refresh="refreshFeatured"
    />
    <CoverRail
      v-if="charts.length"
      title="官方排行榜"
      to="/explore?category=排行榜"
      :items="charts"
      sub-text="updateFrequency"
    />
    <CoverRail
      v-if="albums.length"
      type="album"
      :title="$t('home.newAlbum')"
      to="/new-album"
      :items="albums"
      sub-text="artist"
    />
    <CoverRail
      v-if="artists.length"
      type="artist"
      :title="$t('home.recommendArtist')"
      :items="artists"
    />
    <FMCard v-if="player.personalFMTrack?.id" class="fm-card" />
    <CoverRail
      v-if="settings.showPlaylistsByAppleMusic !== false && hasMusic"
      title="Apple Music"
      :items="byAppleMusic"
    />
  </div>
</template>

<script>
import { mapState } from 'vuex';
import {
  dailyRecommendTracks,
  getPlaylistDetail,
  topPlaylist,
  toplists,
} from '@/api/playlist';
import { toplistOfArtists } from '@/api/artist';
import { newAlbums } from '@/api/album';
import { byAppleMusic } from '@/utils/staticData';
import { isAccountLoggedIn } from '@/utils/auth';
import { getRecommendPlayList } from '@/utils/playList';
import FMCard from '@/components/FMCard.vue';
import DailyHero from '@/components/cirrus/DailyHero.vue';
import CoverRail from '@/components/cirrus/CoverRail.vue';
import ContinueListening from '@/components/cirrus/ContinueListening.vue';

const hotChartId = 3778678;
const pageSize = 12;
const artistArea = { zh: 1, ea: 2, kr: 3, jp: 4 };

export default {
  name: 'Home',
  components: { DailyHero, CoverRail, ContinueListening, FMCard },
  props: {
    active: { type: Boolean, default: true },
  },
  data() {
    return {
      today: new Date(),
      hotChartId,
      byAppleMusic,
      hotTracks: [],
      recommendations: [],
      featured: [],
      featuredOffset: 0,
      charts: [],
      albums: [],
      artists: [],
      loading: false,
      refreshing: false,
      lastLoadedAt: 0,
    };
  },
  computed: {
    ...mapState(['settings', 'data', 'player', 'dailyTracks']),
    account() {
      return this.data.loginMode === 'account' && isAccountLoggedIn();
    },
    accountId() {
      return this.account ? (this.data.user?.userId ?? 'account') : null;
    },
    heroTracks() {
      return this.account ? this.dailyTracks : this.hotTracks;
    },
    hasMusic() {
      return Boolean(
        this.heroTracks.length ||
        this.recommendations.length ||
        this.featured.length
      );
    },
    continueTrack() {
      const track = this.player?.currentTrack;
      return track?.name ? track : null;
    },
    continuePlaying() {
      return Boolean(this.player?.playing);
    },
    continueProgress() {
      return Number(this.player?.progress) || 0;
    },
    continueDuration() {
      return Number(this.player?.currentTrackDuration) || 0;
    },
    continueQueueSize() {
      return Array.isArray(this.player?.list) ? this.player.list.length : 0;
    },
    dateText() {
      const day = this.today.toLocaleDateString('zh-CN', { weekday: 'long' });
      return `${this.today.getMonth() + 1}月${this.today.getDate()}日 ${day}`;
    },
    greeting() {
      const hour = this.today.getHours();
      if (hour < 6) return '夜深了';
      if (hour < 11) return '早上好';
      if (hour < 14) return '中午好';
      if (hour < 18) return '下午好';
      return '晚上好';
    },
  },
  watch: {
    active(val) {
      if (val) this.onActivate();
    },
    accountId() {
      this._request = null;
      this.loading = false;
      this.$store.commit('updateDailyTracks', []);
      this.recommendations = [];
      this.lastLoadedAt = 0;
      if (this.active) this.loadData();
    },
  },
  mounted() {
    if (this.active) this.onActivate();
    window.addEventListener('online', this.onReconnect);
    window.addEventListener('focus', this.onFocus);
  },
  beforeUnmount() {
    this._request = null;
    window.removeEventListener('online', this.onReconnect);
    window.removeEventListener('focus', this.onFocus);
  },
  methods: {
    onFocus() {
      if (this.active) this.today = new Date();
    },
    onReconnect() {
      if (this.active && !this.loading && !this.hasMusic) this.loadData();
    },
    onActivate() {
      this.onFocus();
      this.$nextTick(() => this.$root?.$refs?.scrollbar?.restorePosition());
      if (this.loading) return;
      if (this.hasMusic && Date.now() - this.lastLoadedAt < 180000) return;
      this.loadData();
    },
    async loadData() {
      const request = Symbol();
      this._request = request;
      this.loading = true;
      const language = this.settings.musicLanguage;
      const setItems = (key, items) => {
        if (request !== this._request || !Array.isArray(items)) return;
        const valid = items.filter(item => item?.id);
        if (!valid.length) return;
        if (key === 'dailyTracks') {
          this.$store.commit('updateDailyTracks', valid);
        } else {
          this[key] = valid;
        }
      };

      // 逐个显示已返回的歌单，单个接口超时仍可浏览其他栏目。
      await Promise.allSettled([
        this.account
          ? dailyRecommendTracks().then(res =>
              setItems('dailyTracks', res.data.dailySongs)
            )
          : getPlaylistDetail(hotChartId).then(res =>
              setItems('hotTracks', res.playlist?.tracks)
            ),
        getRecommendPlayList(pageSize, false).then(items =>
          setItems('recommendations', items)
        ),
        this.refreshFeatured(false),
        toplists().then(res =>
          setItems('charts', res.list?.slice(0, pageSize))
        ),
        newAlbums({ area: language || 'ALL', limit: pageSize }).then(res =>
          setItems('albums', res.albums)
        ),
        toplistOfArtists(artistArea[language]).then(res =>
          setItems('artists', res.list?.artists?.slice(0, pageSize))
        ),
      ]);
      if (request === this._request) {
        this.loading = false;
        this.lastLoadedAt = Date.now();
      }
    },
    async refreshFeatured(next = true) {
      if (this.refreshing) return;
      this.refreshing = true;
      const offset = next
        ? (this.featuredOffset + pageSize) % 180
        : this.featuredOffset;
      try {
        const { playlists } = await topPlaylist({ limit: pageSize, offset });
        const items = playlists?.filter(item => item?.id);
        if (!items?.length) throw new Error('暂无精选歌单');
        this.featured = items;
        this.featuredOffset = offset;
      } catch {
        if (next)
          this.$store.dispatch('showToast', '精选歌单刷新失败，请稍后重试');
      } finally {
        this.refreshing = false;
      }
    },
    resumeContinue() {
      if (!this.continueTrack || this.continuePlaying) return;
      this.player.playOrPause();
    },
    openContinueQueue() {
      this.$store.commit('setShowQueueDrawer', true);
    },
  },
};
</script>

<style scoped>
.home {
  color: var(--color-text);
  box-sizing: border-box;
  padding: 50px var(--pt-gap) 108px var(--pt-inset);
}
.welcome {
  color: var(--pt-muted);
  font-size: 12px;
  line-height: 17px;
}
h1 {
  margin: 2px 0 16px;
  font-size: 28px;
  line-height: 36px;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.home-featured.has-continue {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(300px, 0.85fr);
  gap: 18px;
}
.home-featured.has-continue :deep(.daily-hero) {
  height: 100%;
  margin-bottom: 0;
}
.fm-card {
  margin-bottom: 30px;
  max-width: 600px;
}

@media (max-width: 1100px) {
  .home-featured.has-continue {
    display: block;
  }
  .home-featured.has-continue :deep(.daily-hero) {
    height: 174px;
    margin-bottom: 18px;
  }
}
</style>
