import router from '../router';
import store from '@/store';
import {
  recommendPlaylist,
  dailyRecommendPlaylist,
  getPlaylistDetail,
} from '@/api/playlist';
import { isAccountLoggedIn } from '@/utils/auth';
import { getTrackDetail } from '@/api/track';
import { freezeTracks } from '@/utils/common';

// 首屏详情可能漏掉不可用歌曲，分页游标按原始 trackIds 中的位置推进。
export function initialTrackOffset(trackIds, tracks) {
  if (!tracks.length) return 0;
  const last = String(tracks[tracks.length - 1].id);
  const index = trackIds.findIndex(
    (item, i) => i >= tracks.length - 1 && String(item.id) === last
  );
  return index < 0 ? tracks.length : index + 1;
}

export async function fetchPlaylistPage(trackIds, offset, limit = 100) {
  const ids = trackIds.slice(offset, offset + limit).map(t => t.id);
  const { songs, error } = await getTrackDetail(ids.join(','));
  if (error) throw new Error(error);
  return { tracks: freezeTracks(songs), requestedCount: ids.length };
}

export function removePlaylistTracks(playlist, tracks, ids, offset) {
  const removed = new Set(ids.map(String));
  let removedBeforeOffset = 0;
  playlist.trackIds = playlist.trackIds.filter((item, index) => {
    if (!removed.has(String(item.id))) return true;
    if (index < offset) removedBeforeOffset++;
    return false;
  });
  if (typeof playlist.trackCount === 'number') {
    playlist.trackCount = Math.max(0, playlist.trackCount - removed.size);
  }
  return {
    tracks: Object.freeze(tracks.filter(t => !removed.has(String(t.id)))),
    loadedIdCount: offset - removedBeforeOffset,
  };
}

export function hasListSource() {
  const player = store.state.player;
  return !player.isPersonalFM && player.playlistSource.id !== 0;
}

export function goToListSource() {
  router.push(getListSourcePath());
}

export function getListSourcePath() {
  const player = store.state.player;
  if (player.playlistSource.id === store.state.data.likedSongPlaylistID) {
    return '/library/liked-songs';
  } else if (player.playlistSource.type === 'url') {
    return player.playlistSource.id;
  } else if (player.playlistSource.type === 'cloudDisk') {
    return '/library?tab=cloudDisk';
  } else if (player.playlistSource.type === 'local') {
    return router.hasRoute('local') ? '/local' : '/library';
  } else {
    return `/${player.playlistSource.type}/${player.playlistSource.id}`;
  }
}

export async function getRecommendPlayList(limit, removePrivateRecommand) {
  if (isAccountLoggedIn()) {
    const playlists = await Promise.all([
      dailyRecommendPlaylist(),
      recommendPlaylist({ limit }),
    ]);
    let recommend = playlists[0].recommend ?? [];
    if (recommend.length) {
      if (removePrivateRecommand) recommend = recommend.slice(1);
      await replaceRecommendResult(recommend);
    }
    return recommend.concat(playlists[1].result).slice(0, limit);
  } else {
    const response = await recommendPlaylist({ limit });
    return response.result;
  }
}

async function replaceRecommendResult(recommend) {
  const targets = recommend.filter(r => specialPlaylist.includes(r.id));
  if (!targets.length) return;
  await Promise.all(
    targets.map(async r => {
      try {
        const data = await getPlaylistDetail(r.id, true);
        const playlist = data?.playlist;
        if (playlist) {
          r.name = playlist.name;
          r.picUrl = playlist.coverImgUrl;
        }
      } catch {
        /* 单个精选歌单刷新失败不阻断首页 */
      }
    })
  );
}

const specialPlaylist = [3136952023, 2829883282, 2829816518, 2829896389];
