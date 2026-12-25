<template>
  <div v-show="show" class="search-page">
    <header class="search-header">
      <div class="eyebrow">{{ $t('search.searchFor') }}</div>
      <h1>“{{ keywords }}”</h1>
      <p v-if="qqTerm !== null">QQ 音乐 · 单曲</p>
    </header>

    <div v-show="artists.length > 0 || albums.length > 0" class="row">
      <div v-show="artists.length > 0" class="artists">
        <div v-show="artists.length > 0" class="section-title"
          >{{ $t('search.artist')
          }}<router-link :to="moreLink('artists')">{{
            $t('home.seeMore')
          }}</router-link></div
        >
        <CoverRow
          type="artist"
          :column-number="3"
          :items="artists.slice(0, 3)"
          gap="34px 24px"
        />
      </div>

      <div class="albums">
        <div v-show="albums.length > 0" class="section-title"
          >{{ $t('search.album')
          }}<router-link :to="moreLink('albums')">{{
            $t('home.seeMore')
          }}</router-link></div
        >
        <CoverRow
          type="album"
          :items="albums.slice(0, 3)"
          sub-text="artist"
          :column-number="3"
          sub-text-font-size="14px"
          gap="34px 24px"
          :play-button-size="26"
        />
      </div>
    </div>

    <div v-show="tracks.length > 0" class="tracks">
      <div class="section-title">
        {{ qqTerm === null ? $t('search.song') : 'QQ 音乐 · 单曲' }}
        <router-link v-if="qqTerm === null" :to="moreLink('tracks')">{{
          $t('home.seeMore')
        }}</router-link>
      </div>
      <TrackList :tracks="tracks" type="tracklist" />
    </div>

    <div v-show="musicVideos.length > 0" class="music-videos">
      <div class="section-title"
        >{{ $t('search.mv')
        }}<router-link :to="moreLink('music-videos')">{{
          $t('home.seeMore')
        }}</router-link></div
      >
      <MvRow :mvs="musicVideos.slice(0, 5)" />
    </div>

    <div v-show="playlists.length > 0" class="playlists">
      <div class="section-title"
        >{{ $t('search.playlist')
        }}<router-link :to="moreLink('playlists')">{{
          $t('home.seeMore')
        }}</router-link></div
      >
      <CoverRow
        type="playlist"
        :items="playlists.slice(0, 12)"
        sub-text="title"
        :column-number="6"
        sub-text-font-size="14px"
        gap="34px 24px"
        :play-button-size="26"
      />
    </div>

    <div v-show="!haveResult" class="no-results">
      <div
        ><svg-icon icon-class="search" />
        {{
          errorMessage ||
          (!keywords || qqTerm === ''
            ? '输入关键字搜索'
            : $t('search.noResult'))
        }}</div
      >
    </div>
  </div>
</template>

<script>
import { mapActions } from 'vuex';
import { getTrackDetail } from '@/api/track';
import { search } from '@/api/others';
import { qqSearchTerm, searchQQTracks } from '@/utils/qqMusic';
import NProgress from 'nprogress';

import TrackList from '@/components/TrackList.vue';
import MvRow from '@/components/MvRow.vue';
import CoverRow from '@/components/CoverRow.vue';

export default {
  name: 'Search',
  components: {
    TrackList,
    MvRow,
    CoverRow,
  },
  beforeRouteUpdate(to, from) {
    if (to.fullPath === from.fullPath && this.errorMessage) this.getData();
  },
  data() {
    return {
      show: false,
      loaded: false,
      // App 按 fullPath 缓存各个搜索页，保留本页自己的搜索词。
      keywords: this.$route.params.keywords ?? '',
      searchSeq: 0,
      errorMessage: '',
      tracks: [],
      artists: [],
      albums: [],
      playlists: [],
      musicVideos: [],
    };
  },
  computed: {
    qqTerm() {
      return qqSearchTerm(this.keywords);
    },
    haveResult() {
      return (
        this.tracks.length +
          this.artists.length +
          this.albums.length +
          this.playlists.length +
          this.musicVideos.length >
        0
      );
    },
  },
  activated() {
    if (!this.loaded) this.getData();
    this.$nextTick(() => {
      this.$root?.$refs?.scrollbar?.restorePosition();
    });
  },
  deactivated() {
    this.searchSeq++;
    clearTimeout(this._progressTimer);
    if (!this.loaded) NProgress.done();
  },
  methods: {
    ...mapActions(['showToast']),
    moreLink(type) {
      if (!this.keywords) return { name: 'search' };
      return { name: 'searchType', params: { keywords: this.keywords, type } };
    },
    async getData() {
      const seq = ++this.searchSeq;
      this.loaded = false;
      if (this._progressTimer) clearTimeout(this._progressTimer);
      this._progressTimer = setTimeout(() => {
        this._progressTimer = null;
        if (!this.show) NProgress.start();
      }, 1000);
      this.show = false;
      this.errorMessage = '';
      this.artists = [];
      this.albums = [];
      this.playlists = [];
      this.musicVideos = [];
      this.tracks = [];
      try {
        if (!this.keywords || this.qqTerm === '') return;
        if (this.qqTerm !== null) {
          const tracks = await searchQQTracks(this.qqTerm);
          if (seq === this.searchSeq) this.tracks = tracks;
          return;
        }
        const types = [
          ['tracks', 1, 'songs'],
          ['artists', 100, 'artists'],
          ['albums', 10, 'albums'],
          ['musicVideos', 1004, 'mvs'],
          ['playlists', 1000, 'playlists'],
        ];
        const results = await Promise.allSettled(
          types.map(async ([section, type, key]) => {
            const { result } = await search({
              keywords: this.keywords,
              type,
              limit: 16,
            });
            if (seq !== this.searchSeq || !result?.[key]?.length) return;
            this[section] = result[key];
            this.show = true;
            if (section === 'tracks') {
              const ids = this.tracks.map(track => track.id);
              const details = await getTrackDetail(ids.join(','));
              if (seq === this.searchSeq && details?.songs?.length)
                this.tracks = details.songs;
            }
          })
        );
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
      } catch (error) {
        if (seq === this.searchSeq) {
          const data = error?.response?.data;
          this.errorMessage =
            data?.msg ||
            data?.message ||
            (this.qqTerm !== null && error?.message) ||
            '搜索失败，请稍后重试';
          this.showToast(this.errorMessage);
        }
      } finally {
        if (seq === this.searchSeq) {
          clearTimeout(this._progressTimer);
          this._progressTimer = null;
          NProgress.done();
          this.loaded = !this.errorMessage;
          this.show = true;
        }
      }
    },
  },
};
</script>

<style lang="scss">
html[data-mobile='false'] .search-page {
  padding-bottom: 110px;

  .search-header {
    padding: 4px 0 22px;
    border-bottom: 1px solid var(--pt-edge, rgb(128 128 128 / 14%));

    .eyebrow {
      color: var(--color-primary);
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    h1 {
      margin: 5px 0 4px;
      color: var(--color-text);
      font-size: 31px;
      line-height: 38px;
      letter-spacing: -0.03em;
    }

    p {
      margin: 0;
      color: var(--pt-muted, var(--color-secondary));
      font-size: 12px;
    }
  }

  .section-title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding-bottom: 10px;
    margin-bottom: 16px;
    border-bottom: 1px solid var(--pt-edge, rgb(128 128 128 / 12%));
    color: var(--color-text);
    font-size: 18px;
    font-weight: 700;
    letter-spacing: -0.02em;

    a {
      flex: none;
      color: var(--color-primary);
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0;
      opacity: 0.9;

      &:hover {
        opacity: 0.72;
      }
    }
  }

  .row {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 28px;
    margin-top: 28px;
  }

  .artists,
  .albums {
    min-width: 0;
  }

  .tracks,
  .music-videos,
  .playlists {
    margin-top: 38px;
  }

  .tracks :deep(.track-list) {
    padding: 8px;
    border: 1px solid var(--pt-edge, rgb(128 128 128 / 12%));
    border-radius: 18px;
    background: color-mix(
      in srgb,
      var(--pt-card, var(--color-body-bg)) 72%,
      transparent
    );
  }

  .tracks :deep(.track) {
    padding: 9px 10px;
  }

  .no-results {
    min-height: min(42vh, 360px);
    margin-top: 24px;
    border: 1px dashed var(--pt-edge, rgb(128 128 128 / 18%));
    border-radius: 20px;
    color: var(--pt-muted, var(--color-secondary));
    font-size: 15px;
    opacity: 1;
  }

  .no-results div {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .no-results .svg-icon {
    width: 20px;
    height: 20px;
    margin: 0;
    color: var(--color-primary);
  }

  @media (max-width: 900px) {
    .row {
      grid-template-columns: 1fr;
      gap: 34px;
    }
  }
}
</style>
