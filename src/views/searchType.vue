<template>
  <div v-show="show" class="search">
    <header class="search-header">
      <div class="eyebrow">{{ $t('search.searchFor') }}</div>
      <h1>“{{ keywords }}”</h1>
      <div class="type-chip">{{ typeNameTable[type] }}</div>
    </header>

    <div v-if="type === 'artists'">
      <CoverRow type="artist" :items="result" :column-number="6" />
    </div>
    <div v-if="type === 'albums'">
      <CoverRow
        type="album"
        :items="result"
        sub-text="artist"
        sub-text-font-size="14px"
      />
    </div>
    <div v-if="type === 'tracks'">
      <TrackList
        :tracks="result"
        type="playlist"
        dbclick-track-func="playAList"
      />
    </div>
    <div v-if="type === 'musicVideos'">
      <MvRow :mvs="result" />
    </div>
    <div v-if="type === 'playlists'">
      <CoverRow type="playlist" :items="result" sub-text="title" />
    </div>

    <div class="load-more">
      <ButtonTwoTone
        v-show="hasMore"
        color="grey"
        :disabled="loading"
        @click="fetchData"
        >{{ $t('explore.loadMore') }}</ButtonTwoTone
      >
    </div>
  </div>
</template>

<script>
import { getTrackDetail } from '@/api/track';
import { search } from '@/api/others';
import locale from '@/locale';
import NProgress from 'nprogress';

const toCamelCase = str =>
  String(str || '').replace(/[-_\s]+([a-zA-Z0-9])/g, (_, c) => c.toUpperCase());

import TrackList from '@/components/TrackList.vue';
import MvRow from '@/components/MvRow.vue';
import CoverRow from '@/components/CoverRow.vue';
import ButtonTwoTone from '@/components/ButtonTwoTone.vue';

export default {
  name: 'SearchType',
  components: {
    TrackList,
    MvRow,
    CoverRow,
    ButtonTwoTone,
  },
  data() {
    return {
      show: false,
      result: [],
      hasMore: true,
      loading: false,
      searchSeq: 0,
    };
  },
  computed: {
    keywords() {
      return this.$route.params.keywords;
    },
    type() {
      return toCamelCase(this.$route.params.type || '');
    },
    searchKey() {
      return JSON.stringify([this.keywords, this.type]);
    },
    typeNameTable() {
      return {
        musicVideos: locale.t('search.mv'),
        tracks: locale.t('search.song'),
        albums: locale.t('search.album'),
        artists: locale.t('search.artist'),
        playlists: locale.t('search.playlist'),
      };
    },
  },
  watch: {
    searchKey: {
      immediate: true,
      handler() {
        this.searchSeq++;
        this.show = false;
        this.result = [];
        this.hasMore = true;
        this.loading = false;
        if (this.keywords && this.type) this.fetchData();
      },
    },
  },
  methods: {
    async fetchData() {
      if (this.loading || !this.hasMore) return;
      const searchSeq = this.searchSeq;
      const offset = this.result.length;
      const typeTable = {
        musicVideos: [1004, 'mvs', 'mvCount'],
        tracks: [1, 'songs', 'songCount'],
        albums: [10, 'albums', 'albumCount'],
        artists: [100, 'artists', 'artistCount'],
        playlists: [1000, 'playlists', 'playlistCount'],
      };
      if (!Array.isArray(typeTable[this.type])) return;
      const [type, itemsKey, countKey] = typeTable[this.type];
      this.loading = true;
      try {
        const data = await search({
          keywords: this.keywords,
          type,
          offset,
        });
        if (searchSeq !== this.searchSeq) return;
        if (!data?.result || (data.code != null && data.code !== 200)) {
          throw new Error(data?.msg || data?.message || '搜索失败');
        }
        const { result } = data;
        const items = result[itemsKey] || [];
        this.result.push(...items);
        this.hasMore =
          items.length > 0 &&
          (result.hasMore ?? true) &&
          (result[countKey] == null || this.result.length < result[countKey]);
        if (this.type === 'tracks') {
          this.getTracksDetail(items, offset, searchSeq);
        }
      } catch (err) {
        if (searchSeq === this.searchSeq) {
          this.$store.dispatch('showToast', err?.message || '搜索失败');
        }
      } finally {
        if (searchSeq === this.searchSeq) {
          this.loading = false;
          this.show = true;
          NProgress.done();
        }
      }
    },
    getTracksDetail(tracks, startIndex, searchSeq) {
      if (!tracks.length) return;
      getTrackDetail(tracks.map(track => track.id).join(','))
        .then(result => {
          if (searchSeq !== this.searchSeq) return;
          const details = new Map(result.songs.map(track => [track.id, track]));
          for (const [index, track] of tracks.entries()) {
            if (this.result[startIndex + index]?.id === track.id) {
              this.result[startIndex + index] = details.get(track.id) || track;
            }
          }
        })
        .catch(() => {});
    },
  },
};
</script>

<style lang="scss">
html[data-mobile='false'] .search {
  padding-bottom: 110px;

  .search-header {
    display: flex;
    align-items: flex-end;
    gap: 14px;
    padding: 4px 0 22px;
    margin-bottom: 28px;
    border-bottom: 1px solid var(--pt-edge, rgb(128 128 128 / 14%));

    .eyebrow {
      align-self: flex-start;
      color: var(--color-primary);
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    h1 {
      min-width: 0;
      margin: 0;
      color: var(--color-text);
      font-size: 31px;
      line-height: 38px;
      letter-spacing: -0.03em;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .type-chip {
      flex: none;
      padding: 5px 10px;
      border-radius: 999px;
      color: var(--color-primary);
      background: var(--color-primary-bg-for-transparent);
      font-size: 11px;
      font-weight: 700;
    }
  }

  .load-more {
    display: flex;
    justify-content: center;
    margin-top: 32px;

    :deep(.button.more) {
      min-width: 132px;
      border-radius: 999px;
    }
  }
}
</style>
