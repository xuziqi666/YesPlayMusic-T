<template>
  <div v-show="show" class="pt-tracks">
    <TrackHeader
      v-model:query="query"
      title="每日歌曲推荐"
      category="每日推荐"
      :image="dailyTracks[0]?.al?.picUrl"
      :can-play="dailyTracks.length > 0"
      :selecting="selectionMode"
      @play="playAll"
      @select="toggleSelectionMode"
    >
      今日为你推荐 {{ dailyTracks.length }} 首歌曲 · 每天 6:00 更新
    </TrackHeader>
    <div v-if="!dailyTracks.length" class="empty" role="status">
      暂时无法获取今日推荐
      <button @click="loadDailyTracks">重试</button>
    </div>
    <p v-else-if="!filteredTracks.length" class="empty" role="status"
      >未找到匹配的歌曲</p
    >

    <TrackList
      :tracks="filteredTracks"
      type="playlist"
      list-name="每日歌曲推荐"
      dbclick-track-func="dailyTracks"
      :selection-mode="selectionMode"
      :selected-ids="selectedTrackIds"
      :allow-quick-select="true"
      @update:selected-ids="selectedTrackIds = $event"
      @enter-selection="selectionMode = true"
    />

    <MultiSelectBar
      :show="selectionMode"
      :selected-count="selectedTrackObjects.length"
      :total-count="downloadableTracks.length"
      :all-selected="allTracksSelected"
      :can-download="isTauri"
      :can-add-to-playlist="true"
      :can-remove-from-playlist="false"
      @select-all="selectAllTracks"
      @clear="clearSelection"
      @add-to-playlist="addSelectedToPlaylist"
      @download="downloadSelectedTracks"
      @cancel="exitSelectionMode"
    />
  </div>
</template>

<script>
import { mapMutations, mapState } from 'vuex';
import NProgress from 'nprogress';
import { dailyRecommendTracks } from '@/api/playlist';
import { isAccountLoggedIn } from '@/utils/auth';
import locale from '@/locale';

import TrackList from '@/components/TrackList.vue';
import TrackHeader from '@/components/cirrus/TrackHeader.vue';
import { filterTracks } from '@/utils/filterTracks';
import MultiSelectBar from '@/components/MultiSelectBar.vue';
import {
  isDownloadableTrack,
  openAddTracksToPlaylistModal,
  openBatchDownloadModal,
} from '@/utils/downloadClient';

export default {
  name: 'DailyTracks',
  components: {
    TrackList,
    TrackHeader,
    MultiSelectBar,
  },
  data() {
    return {
      show: false,
      query: '',
      selectionMode: false,
      selectedTrackIds: [],
    };
  },
  computed: {
    ...mapState(['player', 'data', 'dailyTracks']),
    isTauri() {
      return process.env.IS_TAURI === true;
    },
    filteredTracks() {
      return filterTracks(this.dailyTracks, this.query);
    },
    downloadableTracks() {
      return this.filteredTracks.filter(isDownloadableTrack);
    },
    selectedTrackObjects() {
      const set = new Set((this.selectedTrackIds || []).map(String));
      if (!set.size) return [];
      return this.downloadableTracks.filter(t => set.has(String(t.id)));
    },
    allTracksSelected() {
      if (!this.downloadableTracks.length) return false;
      const set = new Set((this.selectedTrackIds || []).map(String));
      return this.downloadableTracks.every(t => set.has(String(t.id)));
    },
  },
  beforeUnmount() {
    if (this._progressTimer) {
      clearTimeout(this._progressTimer);
      this._progressTimer = null;
    }
    this.exitSelectionMode();
  },
  activated() {
    this.$nextTick(() => {
      this.$root?.$refs?.scrollbar?.restorePosition();
    });
  },
  deactivated() {
    if (this._progressTimer) {
      clearTimeout(this._progressTimer);
      this._progressTimer = null;
    }
    this.exitSelectionMode();
  },
  created() {
    if (this.dailyTracks.length === 0) {
      this._progressTimer = setTimeout(() => {
        this._progressTimer = null;
        if (!this.show) NProgress.start();
      }, 1000);
      this.loadDailyTracks();
    } else {
      this.show = true;
    }
    this.$root?.getActiveScroller?.()?.scrollTo(0, 0);
  },
  methods: {
    ...mapMutations(['updateDailyTracks']),
    async loadDailyTracks() {
      this.show = false;
      const accountId = this.data.user?.userId;
      try {
        const result = await dailyRecommendTracks();
        if (isAccountLoggedIn() && this.data.user?.userId === accountId) {
          this.updateDailyTracks(
            result.data.dailySongs.filter(track => track?.id)
          );
        }
      } catch {
        this.$store.dispatch('showToast', '每日推荐加载失败，请稍后重试');
      } finally {
        clearTimeout(this._progressTimer);
        NProgress.done();
        this.show = true;
      }
    },
    playAll(shuffle) {
      const ids = this.filteredTracks.map(track => track.id);
      if (!ids.length) return;
      this.player.shuffle = shuffle;
      this.player.replacePlaylist(
        ids,
        '/daily/songs',
        'url',
        shuffle ? 'first' : ids[0]
      );
    },
    toggleSelectionMode() {
      if (this.selectionMode) this.exitSelectionMode();
      else this.selectionMode = true;
    },
    exitSelectionMode() {
      this.selectionMode = false;
      this.selectedTrackIds = [];
    },
    selectAllTracks() {
      this.selectedTrackIds = this.downloadableTracks.map(t => String(t.id));
    },
    clearSelection() {
      this.selectedTrackIds = [];
    },
    addSelectedToPlaylist() {
      if (!isAccountLoggedIn()) {
        this.$store.dispatch('showToast', locale.t('toast.needToLogin'));
        return;
      }
      if (!this.selectedTrackObjects.length) {
        this.$store.dispatch('showToast', '请先勾选至少一首歌曲');
        return;
      }
      openAddTracksToPlaylistModal(
        this.selectedTrackObjects.map(t => t.id),
        { onSuccess: () => this.exitSelectionMode() }
      );
    },
    downloadSelectedTracks() {
      if (!this.selectedTrackObjects.length) {
        this.$store.dispatch('showToast', '请先勾选至少一首歌曲');
        return;
      }
      openBatchDownloadModal(this.selectedTrackObjects, '每日歌曲推荐', {
        onSuccess: () => this.exitSelectionMode(),
      });
    },
  },
};
</script>

<style lang="scss" scoped>
@use '@/components/cirrus/trackTable';
.empty button {
  color: var(--color-primary);
}
</style>
