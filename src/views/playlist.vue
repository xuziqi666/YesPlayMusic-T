<template>
  <div v-show="show" class="playlist pt-tracks">
    <TrackHeader
      v-if="playlist.id"
      ref="trackHeader"
      :title="isLikeSongsPage ? $t('library.likedSongs') : playlistDownloadName"
      :image="playlist.coverImgUrl || tracks[0]?.al?.picUrl"
      :locked="playlist.privacy === 10"
      :can-play="tracks.length > 0"
      :selecting="selectionMode"
      :query="inputSearchKeyWords"
      :sort-key="sortKey"
      :sort-order="sortOrder"
      @play="playAll"
      @menu="openMenu"
      @select="toggleSelectionMode"
      @sort="toggleSort"
      @update:query="inputDebounce"
    >
      <template v-if="isLikeSongsPage">{{ data.user?.nickname }} · </template>
      <template v-else-if="isApplePlaylist">Apple Music · </template>
      <template v-else-if="playlist.creator?.nickname">
        <a
          :href="
            'https://music.163.com/#/user/home?id=' + playlist.creator.userId
          "
          target="_blank"
          rel="noopener"
          >{{ playlist.creator.nickname }}</a
        >
        ·
      </template>
      <template v-if="playlist.updateTime"
        >{{ $t('playlist.updatedAt') }}
        {{ $filters.formatDate(playlist.updateTime) }} ·
      </template>
      {{ playlist.trackCount ?? tracks.length }} {{ $t('common.songs') }}
      <template v-if="canReorderTracks"> · 可拖拽排序</template>
      <template v-if="searchKeyWords">
        · 匹配 {{ filteredTracks.length }} 首</template
      >
      <template #description>
        <button
          v-if="playlist.description"
          class="description"
          @click="toggleFullDescription"
          >{{ playlist.description }}</button
        >
      </template>
      <template v-if="!isLikeSongsPage" #controls>
        <button
          v-if="playlist.creator?.userId !== data.user?.userId"
          class="icon"
          :class="{ active: playlist.subscribed }"
          :title="playlist.subscribed ? '取消收藏' : '收藏歌单'"
          @click="likePlaylist()"
          ><svg-icon
            :icon-class="playlist.subscribed ? 'heart-solid' : 'heart'"
        /></button>
        <button class="icon" title="更多操作" @click="openMenu"
          ><svg-icon icon-class="more"
        /></button>
      </template>
    </TrackHeader>
    <p v-if="!playlist.id" class="empty" role="status">
      <button v-if="loadFailed" @click="loadData(id)">重新加载歌单</button>
      <template v-else>正在加载歌单…</template>
    </p>
    <p v-else-if="!tracks.length" class="empty" role="status">
      {{ loadingMore ? '正在加载歌曲…' : '歌单里还没有歌曲' }}
    </p>
    <p
      v-else-if="searchKeyWords && !filteredTracks.length"
      class="empty"
      role="status"
      >未找到匹配的歌曲</p
    >

    <TrackList
      v-show="filteredTracks.length > 0"
      :id="playlist.id"
      ref="trackList"
      :tracks="filteredTracks"
      type="playlist"
      :list-name="playlistDownloadName"
      :sortable="canReorderTracks && !selectionMode"
      :selection-mode="selectionMode"
      :selected-ids="selectedTrackIds"
      :allow-quick-select="true"
      :extra-context-menu-item="
        isUserOwnPlaylist ? ['removeTrackFromPlaylist'] : []
      "
      @update:selected-ids="selectedTrackIds = $event"
      @enter-selection="selectionMode = true"
      @reorder="onReorderTrack"
    />

    <MultiSelectBar
      :show="selectionMode"
      :selected-count="selectedTrackObjects.length"
      :total-count="downloadableFilteredTracks.length"
      :all-selected="allFilteredSelected"
      :can-download="isTauri"
      :can-add-to-playlist="true"
      :can-remove-from-playlist="canRemoveFromCurrentPlaylist"
      :removing="removingSelected"
      @select-all="selectAllFiltered"
      @clear="clearSelection"
      @add-to-playlist="addSelectedToPlaylist"
      @remove-from-playlist="removeSelectedFromPlaylist"
      @download="downloadSelectedTracks"
      @cancel="exitSelectionMode"
    />

    <div v-show="hasMore" class="load-more">
      <ButtonTwoTone
        color="grey"
        :loading="loadingMore"
        @click="loadMore(100)"
        >{{ $t('explore.loadMore') }}</ButtonTwoTone
      >
    </div>

    <Modal
      :show="showFullDescription"
      :close="toggleFullDescription"
      :show-footer="false"
      :click-outside-hide="true"
      title="歌单介绍"
      >{{ playlist.description }}</Modal
    >

    <Modal
      :show="showEditModal"
      :close="closeEditPlaylist"
      :click-outside-hide="true"
      title="编辑歌单信息"
    >
      <div class="edit-playlist-form">
        <label class="form-label">歌单名称</label>
        <input
          v-model.trim="editForm.name"
          type="text"
          maxlength="40"
          class="form-input"
          placeholder="输入歌单名称"
        />
        <label class="form-label">歌单简介</label>
        <textarea
          v-model="editForm.description"
          rows="4"
          maxlength="1000"
          class="form-textarea"
          placeholder="输入歌单介绍（选填）"
        ></textarea>
      </div>
      <template #footer>
        <button
          class="modal-save-btn"
          :disabled="!editForm.name || editSaving"
          @click="saveEditPlaylist"
        >
          {{ editSaving ? '保存中…' : '保存' }}
        </button>
      </template>
    </Modal>

    <ContextMenu ref="playlistMenu">
      <!-- <div class="item">{{ $t('contextMenu.addToQueue') }}</div> -->
      <div class="item" @click="likePlaylist(true)">{{
        playlist.subscribed
          ? $t('contextMenu.removeFromLibrary')
          : $t('contextMenu.saveToLibrary')
      }}</div>
      <div v-if="tracks.length" class="item" @click="searchInPlaylist()">{{
        $t('contextMenu.searchInPlaylist')
      }}</div>
      <div v-if="isUserOwnPlaylist" class="item" @click="editPlaylist"
        >编辑歌单信息</div
      >
      <div v-if="isUserOwnPlaylist" class="item" @click="deletePlaylist"
        >删除歌单</div
      >
    </ContextMenu>
  </div>
</template>

<script>
import { mapActions, mapState } from 'vuex';
import NProgress from 'nprogress';
import {
  getPlaylistDetail,
  getPlaylistMutationRev,
  subscribePlaylist,
  deletePlaylist,
  updatePlaylistName,
  updatePlaylistDesc,
  updatePlaylistTrackOrder,
  addOrRemoveTrackFromPlaylist,
} from '@/api/playlist';
import { getTrackDetail } from '@/api/track';
import { freezeTracks, trackCollator } from '@/utils/common';
import { byAppleMusic } from '@/utils/staticData';
import { filterTracks } from '@/utils/filterTracks';
import { isAccountLoggedIn } from '@/utils/auth';
import nativeAlert from '@/utils/nativeAlert';
import locale from '@/locale';

import ButtonTwoTone from '@/components/ButtonTwoTone.vue';
import ContextMenu from '@/components/ContextMenu.vue';
import MultiSelectBar from '@/components/MultiSelectBar.vue';
import {
  isDownloadableTrack,
  openAddTracksToPlaylistModal,
  openBatchDownloadModal,
} from '@/utils/downloadClient';
import TrackList from '@/components/TrackList.vue';
import TrackHeader from '@/components/cirrus/TrackHeader.vue';
import Modal from '@/components/Modal.vue';

const specialPlaylist = {
  2829816518: '欧美私人订制',
  2890490211: '助眠鸟鸣声',
  5089855855: '夜的胡思乱想',
  2888212971: '全球百大DJ',
  2829733864: '睡眠伴侣',
  2829844572: '洗澡时听的歌',
  2920647537: '还是会想你',
  2890501416: '助眠白噪声',
  5217150082: '摇滚唱片行',
  2829961453: '古风音乐大赏',
  4923261701: 'Trance',
  5212729721: '欧美点唱机',
  3103434282: '甜蜜少女心',
  2829896389: '日系私人订制',
  2829779628: '运动随身听',
  2860654884: '独立女声精选',
  898150: '浪漫婚礼专用',
  2638104052: '牛奶泡泡浴',
  5317236517: '后朋克精选',
  2821115454: '一周原创发现',
  2829883282: '华语私人雷达',
  3136952023: '私人雷达',
};

export default {
  name: 'Playlist',
  components: {
    TrackHeader,
    ButtonTwoTone,
    TrackList,
    Modal,
    ContextMenu,
    MultiSelectBar,
  },
  data() {
    return {
      show: false,
      loadFailed: false,
      playlist: {
        id: 0,
        coverImgUrl: '',
        creator: {
          userId: '',
        },
        trackIds: [],
      },
      showFullDescription: false,
      showEditModal: false,
      editSaving: false,
      editForm: {
        name: '',
        description: '',
      },
      tracks: [],
      loadingMore: false,
      hasMore: false,
      lastLoadedTrackIndex: 9,
      searchKeyWords: '', // 搜索使用的关键字
      inputSearchKeyWords: '', // 搜索框中正在输入的关键字
      debounceTimeout: null,
      sortKey: 'default', // default | name | artist | duration
      sortOrder: 'asc',
      selectionMode: false,
      selectedTrackIds: [],
      removingSelected: false,
      hasActivatedOnce: false,
      loadedMutationRev: 0,
      loadedLikedSongsRef: null,
      progressTimer: null,
    };
  },
  computed: {
    ...mapState(['player', 'data']),
    isTauri() {
      return process.env.IS_TAURI === true;
    },
    playlistDownloadName() {
      if (this.isLikeSongsPage) return '我喜欢的音乐';
      return (
        specialPlaylist[this.playlist.id] || this.playlist?.name || '歌单下载'
      );
    },
    isLikeSongsPage() {
      return this.$route.name === 'likedSongs';
    },
    isApplePlaylist() {
      return byAppleMusic.some(list => list.id === this.playlist.id);
    },
    isUserOwnPlaylist() {
      const uid = this.data?.user?.userId;
      return (
        Boolean(uid) &&
        this.playlist?.creator?.userId === uid &&
        this.playlist.id !== this.data?.likedSongPlaylistID
      );
    },
    canRemoveFromCurrentPlaylist() {
      const uid = this.data?.user?.userId;
      return (
        isAccountLoggedIn() &&
        Boolean(uid) &&
        Boolean(this.playlist?.id) &&
        this.playlist?.creator?.userId === uid
      );
    },
    canReorderTracks() {
      return (
        this.isUserOwnPlaylist &&
        !this.isLikeSongsPage &&
        !this.searchKeyWords &&
        this.sortKey === 'default' &&
        this.tracks.length > 1
      );
    },
    filteredTracks() {
      let list = filterTracks(this.tracks, this.searchKeyWords);
      if (this.sortKey !== 'default') {
        const dir = this.sortOrder === 'asc' ? 1 : -1;
        list = list.slice().sort((a, b) => {
          if (this.sortKey === 'name') {
            return trackCollator.compare(a?.name || '', b?.name || '') * dir;
          }
          if (this.sortKey === 'artist') {
            const aa = a?.ar?.[0]?.name || '';
            const ba = b?.ar?.[0]?.name || '';
            return trackCollator.compare(aa, ba) * dir;
          }
          if (this.sortKey === 'duration') {
            return ((a?.dt || 0) - (b?.dt || 0)) * dir;
          }
          return 0;
        });
      }
      return list;
    },
    downloadableFilteredTracks() {
      return this.filteredTracks.filter(isDownloadableTrack);
    },
    selectedTrackObjects() {
      const set = new Set((this.selectedTrackIds || []).map(String));
      if (!set.size) return [];
      return this.tracks.filter(
        t => isDownloadableTrack(t) && set.has(String(t.id))
      );
    },
    allFilteredSelected() {
      if (!this.downloadableFilteredTracks.length) return false;
      const set = new Set((this.selectedTrackIds || []).map(String));
      return this.downloadableFilteredTracks.every(t => set.has(String(t.id)));
    },
  },
  watch: {
    '$route.fullPath'() {
      this.exitSelectionMode();
    },
  },
  beforeUnmount() {
    clearTimeout(this.debounceTimeout);
    clearTimeout(this.progressTimer);
    this.exitSelectionMode();
  },
  activated() {
    const firstActivate = !this.hasActivatedOnce;
    this.hasActivatedOnce = true;
    const targetId = this.isLikeSongsPage
      ? this.data.likedSongPlaylistID
      : this.$route.params.id;
    const mutatedWhileAway =
      !firstActivate &&
      ((targetId != null &&
        getPlaylistMutationRev(targetId) !== this.loadedMutationRev) ||
        (this.isLikeSongsPage &&
          this.$store.state.liked.songs !== this.loadedLikedSongsRef));
    if (mutatedWhileAway) {
      this.loadData(targetId);
    }
    this.$nextTick(() => {
      this.$root?.$refs?.scrollbar?.restorePosition();
      this.$refs.trackList?.syncVirtualWindow?.(true);
    });
  },
  deactivated() {
    clearTimeout(this.debounceTimeout);
    clearTimeout(this.progressTimer);
    this.exitSelectionMode();
  },
  created() {
    if (this.$route.name === 'likedSongs') {
      this.loadData(this.data.likedSongPlaylistID);
    } else {
      this.loadData(this.$route.params.id);
    }
    this.progressTimer = setTimeout(() => {
      if (!this.show) NProgress.start();
    }, 1000);
  },
  methods: {
    ...mapActions(['showToast']),
    playAll(shuffle) {
      const songs =
        this.searchKeyWords || this.sortKey !== 'default'
          ? this.filteredTracks
          : this.playlist.trackIds;
      const ids = songs.map(track => track.id);
      if (!ids.length) return;
      this.player.shuffle = shuffle;
      this.player.replacePlaylist(
        ids,
        this.playlist.id,
        'playlist',
        shuffle ? 'first' : ids[0]
      );
    },
    toggleSort(key) {
      if (this.sortKey === key && key !== 'default') {
        this.sortOrder = this.sortOrder === 'asc' ? 'desc' : 'asc';
      } else {
        this.sortKey = key;
        this.sortOrder = 'asc';
      }
    },
    likePlaylist(toast = false) {
      if (!isAccountLoggedIn()) {
        this.showToast(locale.t('toast.needToLogin'));
        return;
      }
      subscribePlaylist({
        id: this.playlist.id,
        t: this.playlist.subscribed ? 2 : 1,
      }).then(data => {
        if (data.code === 200) {
          this.playlist.subscribed = !this.playlist.subscribed;
          if (toast === true)
            this.showToast(
              this.playlist.subscribed ? '已保存到音乐库' : '已从音乐库删除'
            );
        }
        getPlaylistDetail(this.id, true).then(data => {
          this.playlist = data.playlist;
        });
      });
    },
    loadData(id, next = undefined) {
      this.exitSelectionMode();
      this.loadFailed = false;
      this.id = id;
      this.loadedMutationRev = getPlaylistMutationRev(id);
      if (this.isLikeSongsPage) {
        this.loadedLikedSongsRef = this.$store.state.liked.songs;
      }
      // 先显示骨架，避免失败时整页 v-show=false 永久空白
      this.show = true;
      getPlaylistDetail(this.id, true)
        .then(data => {
          clearTimeout(this.progressTimer);
          if (!data?.playlist) {
            throw new Error(
              data?.msg || `歌单详情为空 (code=${data?.code ?? '?'})`
            );
          }
          this.playlist = data.playlist;
          // tracks 可能为 null / undefined（接口限流、登录态、无权限时）
          this.tracks = freezeTracks(data.playlist.tracks);
          NProgress.done();
          if (next !== undefined) next();
          this.lastLoadedTrackIndex = Math.max(this.tracks.length - 1, -1);
          console.debug(
            '[playlist] loaded',
            this.id,
            'tracks=',
            this.tracks.length,
            'trackIds=',
            this.playlist.trackIds?.length
          );
          return data;
        })
        .then(() => {
          // 详情只带前若干首时，用 trackIds 继续拉全量
          const trackIds = this.playlist?.trackIds || [];
          if (trackIds.length > this.tracks.length) {
            this.loadingMore = true;
            this.loadMore();
          } else if (
            this.tracks.length === 0 &&
            Array.isArray(this.playlist?.trackIds) &&
            this.playlist.trackIds.length > 0
          ) {
            // tracks 为空但有 trackIds：直接按 id 拉详情
            this.loadingMore = true;
            this.lastLoadedTrackIndex = -1;
            this.loadMore(Math.min(100, this.playlist.trackIds.length));
          }
        })
        .catch(err => {
          NProgress.done();
          this.show = true;
          this.loadFailed = true;
          console.error('[playlist] loadData failed', err);
          const msg =
            err?.response?.data?.msg ||
            err?.response?.data?.message ||
            err?.message ||
            '歌单加载失败，请检查网络或登录状态';
          this.showToast(msg);
        });
    },
    loadMore(loadNum = 100) {
      if (!this.playlist?.trackIds?.length) {
        this.loadingMore = false;
        this.hasMore = false;
        return;
      }
      let trackIDs = this.playlist.trackIds.filter((t, index) => {
        if (
          index > this.lastLoadedTrackIndex &&
          index <= this.lastLoadedTrackIndex + loadNum
        ) {
          return t;
        }
      });
      trackIDs = trackIDs.map(t => t.id);
      if (!trackIDs.length) {
        this.loadingMore = false;
        this.hasMore = false;
        return;
      }
      getTrackDetail(trackIDs.join(','))
        .then(data => {
          const songs = Array.isArray(data?.songs) ? data.songs : [];
          this.tracks = Object.freeze(this.tracks.concat(freezeTracks(songs)));
          this.lastLoadedTrackIndex += trackIDs.length;
          this.loadingMore = false;
          if (this.lastLoadedTrackIndex + 1 >= this.playlist.trackIds.length) {
            this.hasMore = false;
          } else {
            this.hasMore = true;
          }
        })
        .catch(err => {
          this.loadingMore = false;
          console.error('[playlist] loadMore failed', err);
          this.showToast(
            err?.response?.data?.msg || err?.message || '歌曲列表加载失败'
          );
        });
    },
    openMenu(e) {
      this.$refs.playlistMenu.openMenu(e);
    },
    toggleSelectionMode() {
      if (this.selectionMode) {
        this.exitSelectionMode();
      } else {
        this.selectionMode = true;
      }
    },
    exitSelectionMode() {
      this.selectionMode = false;
      this.selectedTrackIds = [];
    },
    selectAllFiltered() {
      const next = new Set((this.selectedTrackIds || []).map(String));
      for (const t of this.downloadableFilteredTracks) {
        next.add(String(t.id));
      }
      this.selectedTrackIds = Array.from(next);
    },
    clearSelection() {
      this.selectedTrackIds = [];
    },
    addSelectedToPlaylist() {
      if (!isAccountLoggedIn()) {
        this.showToast(locale.t('toast.needToLogin'));
        return;
      }
      if (!this.selectedTrackObjects.length) {
        this.showToast('请先勾选至少一首歌曲');
        return;
      }
      openAddTracksToPlaylistModal(
        this.selectedTrackObjects.map(t => t.id),
        {
          onSuccess: () => this.exitSelectionMode(),
        }
      );
    },
    async removeSelectedFromPlaylist() {
      if (this.removingSelected) return;
      if (!isAccountLoggedIn()) {
        this.showToast(locale.t('toast.needToLogin'));
        return;
      }
      if (!this.canRemoveFromCurrentPlaylist) {
        this.showToast('只能从自己创建的歌单移除歌曲');
        return;
      }
      const targets = this.selectedTrackObjects;
      if (!targets.length) {
        this.showToast('请先勾选至少一首歌曲');
        return;
      }
      if (!confirm(`确定要从当前歌单移除已选的 ${targets.length} 首歌曲？`)) {
        return;
      }
      const ids = targets.map(t => String(t.id));
      const idSet = new Set(ids);
      this.removingSelected = true;
      try {
        const res = await addOrRemoveTrackFromPlaylist({
          op: 'del',
          pid: this.playlist.id,
          tracks: ids.join(','),
        });
        const code = res?.body?.code ?? res?.code;
        if (code !== 200) {
          this.showToast(
            res?.body?.message || res?.message || '移出当前歌单失败'
          );
          return;
        }
        this.tracks = Object.freeze(
          this.tracks.filter(t => !idSet.has(String(t.id)))
        );
        this.loadedMutationRev = getPlaylistMutationRev(this.playlist.id);
        if (Array.isArray(this.playlist.trackIds)) {
          this.playlist.trackIds = this.playlist.trackIds.filter(
            x => !idSet.has(String(x.id))
          );
        }
        if (typeof this.playlist.trackCount === 'number') {
          this.playlist.trackCount = Math.max(
            0,
            this.playlist.trackCount - ids.length
          );
        }
        this.$store.dispatch('fetchLikedPlaylist');
        if (this.playlist.id === this.data?.likedSongPlaylistID) {
          this.$store.dispatch('fetchLikedSongs');
        }
        this.showToast(`已从当前歌单移除 ${ids.length} 首歌曲`);
        this.exitSelectionMode();
      } catch (err) {
        this.showToast(
          err?.response?.data?.message || err?.message || '移出当前歌单失败'
        );
      } finally {
        this.removingSelected = false;
      }
    },
    downloadSelectedTracks() {
      if (!this.selectedTrackObjects.length) {
        this.showToast('请先勾选至少一首歌曲');
        return;
      }
      openBatchDownloadModal(
        this.selectedTrackObjects,
        this.playlistDownloadName,
        {
          onSuccess: () => this.exitSelectionMode(),
        }
      );
    },
    deletePlaylist() {
      if (!isAccountLoggedIn()) {
        this.showToast(locale.t('toast.needToLogin'));
        return;
      }
      let confirmation = confirm(`确定要删除歌单 ${this.playlist.name}？`);
      if (confirmation === true) {
        deletePlaylist(this.playlist.id).then(data => {
          if (data.code === 200) {
            nativeAlert(`已删除歌单 ${this.playlist.name}`);
            this.$router.go(-1);
          } else {
            nativeAlert('发生错误');
          }
        });
      }
    },
    editPlaylist() {
      if (!isAccountLoggedIn()) {
        this.showToast(locale.t('toast.needToLogin'));
        return;
      }
      this.editForm = {
        name: this.playlist.name || '',
        description: this.playlist.description || '',
      };
      this.showEditModal = true;
      this.$store.commit('enableScrolling', false);
    },
    closeEditPlaylist() {
      this.showEditModal = false;
      this.$store.commit('enableScrolling', true);
    },
    async saveEditPlaylist() {
      const name = String(this.editForm.name || '').trim();
      const desc = String(this.editForm.description || '').trim();
      if (!name || this.editSaving) return;
      this.editSaving = true;
      try {
        const tasks = [];
        if (name !== (this.playlist.name || '')) {
          tasks.push(updatePlaylistName({ id: this.playlist.id, name }));
        }
        if (desc !== (this.playlist.description || '')) {
          tasks.push(updatePlaylistDesc({ id: this.playlist.id, desc }));
        }
        if (tasks.length) {
          const results = await Promise.all(tasks);
          const failed = results.find(r => r && r.code && r.code !== 200);
          if (failed) {
            this.showToast(failed.message || failed.msg || '更新歌单信息失败');
            return;
          }
          this.playlist.name = name;
          this.playlist.description = desc;
          this.loadedMutationRev = getPlaylistMutationRev(this.playlist.id);
          this.$store.dispatch('fetchLikedPlaylist');
          this.showToast('歌单信息已更新');
        }
        this.closeEditPlaylist();
      } catch (err) {
        this.showToast(
          err?.response?.data?.msg || err?.message || '更新歌单信息失败'
        );
      } finally {
        this.editSaving = false;
      }
    },
    async onReorderTrack({ fromIndex, toIndex }) {
      if (!this.canReorderTracks) return;
      if (!isAccountLoggedIn()) {
        this.showToast(locale.t('toast.needToLogin'));
        return;
      }
      const prevTracks = this.tracks.slice();
      const prevTrackIds = Array.isArray(this.playlist.trackIds)
        ? this.playlist.trackIds.slice()
        : [];
      const nextTracks = this.tracks.slice();
      const [moved] = nextTracks.splice(fromIndex, 1);
      if (!moved) return;
      nextTracks.splice(toIndex, 0, moved);
      this.tracks = Object.freeze(nextTracks);

      // 保留尚未翻页加载的尾部 ID，避免长歌单误截断
      const loadedIds = nextTracks.map(t => t.id);
      const loadedSet = new Set(loadedIds);
      const tailIds = prevTrackIds
        .map(x => x.id)
        .filter(id => !loadedSet.has(id));
      const fullIds = [...loadedIds, ...tailIds];
      this.playlist.trackIds = fullIds.map(id => ({ id }));

      try {
        const res = await updatePlaylistTrackOrder({
          pid: this.playlist.id,
          ids: fullIds,
        });
        if (res && res.code && res.code !== 200) {
          throw new Error(res.message || res.msg || '排序保存失败');
        }
        this.loadedMutationRev = getPlaylistMutationRev(this.playlist.id);
        this.showToast('歌单歌曲顺序已保存');
      } catch (err) {
        this.tracks = prevTracks;
        this.playlist.trackIds = prevTrackIds;
        this.showToast(
          err?.response?.data?.msg || err?.message || '保存歌曲顺序失败'
        );
      }
    },
    searchInPlaylist() {
      this.$refs.trackHeader?.focusSearch();
      if (this.hasMore && !this.loadingMore) this.loadMore(500);
    },
    removeTrack(trackID) {
      if (!isAccountLoggedIn()) {
        this.showToast(locale.t('toast.needToLogin'));
        return;
      }
      this.tracks = Object.freeze(this.tracks.filter(t => t.id !== trackID));
      this.loadedMutationRev = getPlaylistMutationRev(this.playlist.id);
    },
    inputDebounce(value) {
      this.inputSearchKeyWords = value;
      if (this.debounceTimeout) clearTimeout(this.debounceTimeout);
      this.debounceTimeout = setTimeout(() => {
        this.searchKeyWords = this.inputSearchKeyWords.trim();
      }, 160);
    },
    toggleFullDescription() {
      this.showFullDescription = !this.showFullDescription;
      if (this.showFullDescription) {
        this.$store.commit('enableScrolling', false);
      } else {
        this.$store.commit('enableScrolling', true);
      }
    },
  },
};
</script>

<style lang="scss" scoped>
@use '@/components/cirrus/trackTable';

.empty button {
  color: var(--color-primary);
}

.description {
  display: block;
  max-width: 100%;
  padding: 0;
  margin-top: 6px;
  font-size: 12px;
  color: var(--pt-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: left;
  &:hover {
    color: var(--color-text);
  }
}

.load-more {
  display: flex;
  justify-content: center;
  margin-top: 32px;
}

.edit-playlist-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 360px;

  .form-label {
    font-size: 13px;
    font-weight: 600;
    color: var(--color-text);
    opacity: 0.78;
  }

  .form-input,
  .form-textarea {
    width: 100%;
    box-sizing: border-box;
    padding: 9px 12px;
    border-radius: 8px;
    border: 1px solid rgba(128, 128, 128, 0.24);
    background: var(--color-secondary-bg);
    color: var(--color-text);
    font-size: 14px;
    font-family: inherit;
    resize: vertical;
    &:focus {
      outline: none;
      border-color: var(--color-primary);
    }
  }
}

.modal-save-btn {
  padding: 7px 20px;
  border-radius: 8px;
  background: var(--color-primary);
  color: #fff;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
}

html[data-mobile='false'] .playlist.pt-tracks {
  --list-inset: clamp(6px, 1vw, 12px);
  --divider: color-mix(in srgb, var(--color-text) 8%, transparent);

  border: 1px solid var(--pt-edge);
  border-radius: 22px;
  background: color-mix(in srgb, var(--pt-card) 80%, transparent);

  :deep(.track-header) {
    padding: 22px calc(var(--list-inset) + 12px);
    margin-bottom: 0;
    border-radius: inherit;
    background: radial-gradient(
      ellipse 52% 130% at 0 0,
      color-mix(in srgb, var(--color-primary) 9%, transparent),
      transparent
    );

    .artwork {
      width: clamp(128px, 20cqi, 184px);
      box-shadow: 0 8px 24px rgb(0 0 0 / 16%);
    }

    .details {
      justify-content: center;
      gap: 10px;
    }

    .category {
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--color-primary);
      letter-spacing: 0.04em;
    }

    .actions {
      margin-top: 6px;
    }

    .filter {
      min-width: 0;
    }
  }

  .description {
    line-height: 18px;
  }

  :deep(.columns) {
    padding-inline: calc(var(--list-inset) + 12px);
    height: 38px;
    border-block: 1px solid var(--divider);
    font-weight: 600;

    .name {
      grid-column: 3;
    }
  }

  .track-list {
    padding: 4px var(--list-inset) 12px;
  }

  :deep(.track.playlist:not(.playing) .sub-title) {
    color: var(--pt-muted);
    opacity: 1;
  }

  .empty {
    margin: 0;
    padding: 54px 20px;
  }

  .empty button {
    padding: 8px 18px;
    border-radius: 18px;
    background: var(--color-primary-bg-for-transparent);
    font-weight: 600;
  }

  .load-more {
    margin: 0 0 20px;
  }
}
</style>
