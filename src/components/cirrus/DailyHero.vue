<template>
  <section class="daily-hero">
    <span class="watermark" aria-hidden="true"
      >{{ date.getMonth() + 1 }}/{{ date.getDate() }}</span
    >
    <div class="intro">
      <span class="date"
        >{{ dateText }} · {{ playlistId ? '热门歌曲' : '每天 6:00 更新' }}</span
      >
      <h2><router-link :to="sourceLink">每日推荐</router-link></h2>
      <p v-if="tracks.length">{{ summary }}</p>
      <p v-else role="status">{{
        loading ? '正在获取歌曲…' : '暂时无法获取推荐，请检查网络连接'
      }}</p>
      <button v-if="tracks.length" class="play" @click="play(tracks[0].id)">
        <svg-icon icon-class="play" />{{ $t('common.play') }}
      </button>
      <button v-else class="play" :disabled="loading" @click="$emit('retry')">
        {{ loading ? '加载中' : '重试' }}
      </button>
    </div>
    <div class="preview">
      <button
        v-for="(song, index) in preview"
        :key="song.id"
        :title="song.label"
        @click="play(song.id)"
      >
        <span>0{{ index + 1 }}</span
        >{{ song.label }}
      </button>
    </div>
    <div v-if="covers.length" class="art" aria-hidden="true">
      <img
        v-if="covers[1]"
        :key="covers[1]"
        v-cached-image:medium="covers[1]"
        alt=""
        class="back"
        @error="$event.target.hidden = true"
      />
      <img
        :key="covers[0]"
        v-cached-image:medium="covers[0]"
        alt=""
        class="front"
        @error="$event.target.hidden = true"
      />
    </div>
  </section>
</template>

<script setup>
import { computed } from 'vue';
import { useStore } from 'vuex';
import { resizeImage } from '@/utils/filters';
import { vCachedImage } from '@/utils/imageCache';

const props = defineProps({
  dateText: { type: String, required: true },
  date: { type: Date, required: true },
  tracks: { type: Array, required: true },
  playlistId: { type: Number, default: null },
  loading: Boolean,
});
defineEmits(['retry']);
const store = useStore();
const sourceLink = computed(() =>
  props.playlistId ? `/playlist/${props.playlistId}` : '/daily/songs'
);
const preview = computed(() =>
  props.tracks.slice(0, 3).map(track => {
    const artistList = track.ar || track.artists || [];
    const artists = Array.isArray(artistList)
      ? artistList.map(a => a.name).join(' / ')
      : artistList.name;
    return {
      id: track.id,
      artists,
      label: [track.name, artists].filter(Boolean).join(' - '),
      cover: track.al?.picUrl || track.album?.picUrl,
    };
  })
);
const covers = computed(() => {
  const urls = new Set(preview.value.map(track => track.cover).filter(Boolean));
  return Array.from(urls, url => resizeImage(url, 256));
});
const summary = computed(() => {
  const names = new Set(
    preview.value.map(track => track.artists).filter(Boolean)
  );
  return `${names.size ? [...names].join('、') + ' 等 ' : '共 '}${props.tracks.length} 首`;
});
function play(trackId) {
  store.state.player.replacePlaylist(
    props.tracks.map(track => track.id),
    props.playlistId || sourceLink.value,
    props.playlistId ? 'playlist' : 'url',
    trackId
  );
}
</script>

<style scoped>
.daily-hero {
  position: relative;
  isolation: isolate;
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1.15fr) 148px;
  align-items: center;
  height: 174px;
  padding: 20px 26px;
  margin-bottom: 26px;
  box-sizing: border-box;
  border: 1px solid var(--pt-edge);
  border-radius: 20px;
  background:
    radial-gradient(
      circle 180px at calc(100% - 100px) 20px,
      color-mix(in srgb, var(--color-primary) 6%, transparent),
      transparent
    ),
    var(--pt-card);
  overflow: hidden;
  container-type: inline-size;
}
.watermark {
  position: absolute;
  z-index: -1;
  left: calc(50% - 28px);
  top: 50%;
  transform: translate(-50%, -52%);
  font-size: 128px;
  font-weight: 800;
  line-height: 1.2;
  opacity: 0.065;
  mask-image: linear-gradient(black, transparent 125%);
  user-select: none;
  pointer-events: none;
}
.date {
  display: inline-block;
  padding: 3px 9px;
  max-width: 100%;
  box-sizing: border-box;
  border-radius: 10px;
  color: var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 8%, transparent);
  font-size: 11px;
  font-weight: 600;
  line-height: 14px;
  vertical-align: top;
}
h2 {
  margin: 7px 0 4px;
  font-size: 26px;
  line-height: 33px;
}
a:hover {
  text-decoration: none;
}
a::after {
  content: '';
  position: absolute;
  inset: 0;
}
p,
.date,
.preview button {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
p {
  margin: 0;
  font-size: 12px;
  line-height: 17px;
  color: var(--pt-muted);
}
button {
  position: relative;
  font-size: 12.5px;
}
button:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}
.play {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 13px;
  height: 31px;
  padding: 0 18px;
  border-radius: 16px;
  color: white;
  background: var(--color-primary);
  font-weight: 600;
}
.play .svg-icon {
  height: 10px;
  width: 10px;
}
.play:hover {
  opacity: 0.88;
}
.preview {
  margin: 0 18px;
  min-width: 0;
}
.preview button {
  width: 100%;
  display: block;
  padding: 0;
  text-align: left;
  line-height: 25px;
  color: var(--pt-muted);
}
.preview span {
  display: inline-block;
  width: 26px;
  font-variant-numeric: tabular-nums;
}
.preview button:first-child {
  color: var(--color-text);
  font-weight: 600;
}
.preview button:hover {
  color: var(--color-primary);
}
.art {
  position: relative;
  grid-column: 3;
  width: 148px;
  height: 126px;
  pointer-events: none;
}
.art img {
  position: absolute;
  box-sizing: border-box;
  object-fit: cover;
  border: 1px solid #ffffff42;
}
.back {
  left: 4px;
  top: 17px;
  width: 96px;
  height: 96px;
  border-radius: 14px;
  transform: rotate(-8deg);
  opacity: 0.82;
}
.front {
  right: 0;
  top: 6px;
  width: 114px;
  height: 114px;
  border-radius: 16px;
  box-shadow: 0 5px 14px #0003;
}
@container (max-width: 615px) {
  .preview {
    display: none;
  }
  .intro {
    grid-column: 1 / 3;
    padding-right: 12px;
  }
  .watermark {
    font-size: 100px;
  }
}
@container (max-width: 340px) {
  .intro {
    grid-column: 1 / -1;
  }
  .art {
    display: none;
  }
}
</style>
