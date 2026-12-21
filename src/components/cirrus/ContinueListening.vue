<template>
  <section class="continue-card" aria-label="继续播放">
    <header class="card-header">
      <div>
        <span class="eyebrow">继续播放</span>
        <h2>从上次听到的位置继续</h2>
      </div>
      <button class="queue-link" type="button" @click="$emit('queue')">
        打开队列
      </button>
    </header>

    <div class="track-content">
      <button
        class="cover"
        type="button"
        :title="playing ? '正在播放' : '继续播放'"
        @click="$emit('resume')"
      >
        <img
          v-if="cover"
          :key="cover"
          v-cached-image:small="cover"
          loading="lazy"
          decoding="async"
          alt=""
        />
        <span v-else aria-hidden="true">♪</span>
        <span class="cover-state" :class="{ playing }">
          <svg-icon :icon-class="playing ? 'pause' : 'play'" />
        </span>
      </button>

      <div class="track-meta">
        <button class="track-name" type="button" @click="$emit('resume')">
          {{ track.name }}
        </button>
        <div class="artist-name">{{ artistText }}</div>
        <div class="track-status">
          <span>{{ queueLabel }}</span>
          <span>{{ progressLabel }} / {{ durationLabel }}</span>
        </div>
        <div class="progress" aria-hidden="true">
          <span :style="{ width: `${progressPercent}%` }"></span>
        </div>
      </div>

      <button
        class="resume-button"
        type="button"
        :title="playing ? '正在播放' : '继续播放'"
        :disabled="playing"
        @click="$emit('resume')"
      >
        <svg-icon :icon-class="playing ? 'volume' : 'play'" />
      </button>
    </div>
  </section>
</template>

<script setup>
import { computed } from 'vue';
import { formatPlayerTime } from '@/utils/common';
import { getTrackCover } from '@/utils/trackSource';
import { vCachedImage } from '@/utils/imageCache';

const props = defineProps({
  track: { type: Object, required: true },
  playing: Boolean,
  progress: { type: Number, default: 0 },
  duration: { type: Number, default: 0 },
  queueSize: { type: Number, default: 0 },
});

defineEmits(['resume', 'queue']);

const cover = computed(() => getTrackCover(props.track, 224));
const artistText = computed(() => {
  const artists = props.track.ar || props.track.artists || [];
  return Array.isArray(artists)
    ? artists
        .map(artist => artist?.name)
        .filter(Boolean)
        .join(' / ')
    : artists?.name || '';
});
const progressPercent = computed(() => {
  if (!props.duration) return 0;
  return Math.max(0, Math.min(100, (props.progress / props.duration) * 100));
});
const progressLabel = computed(() => formatPlayerTime(props.progress));
const durationLabel = computed(() => formatPlayerTime(props.duration));
const queueLabel = computed(() => {
  if (props.queueSize > 1) return `播放队列 · ${props.queueSize} 首`;
  return '单曲播放';
});
</script>

<style scoped lang="scss">
.continue-card {
  min-width: 0;
  min-height: 174px;
  box-sizing: border-box;
  padding: 19px 20px 18px;
  border: 1px solid var(--pt-edge);
  border-radius: 20px;
  background: var(--pt-card);
  color: var(--color-text);
}

.card-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 15px;
}

.eyebrow {
  display: block;
  margin-bottom: 4px;
  color: var(--color-primary);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
}

h2 {
  margin: 0;
  font-size: 18px;
  line-height: 24px;
}

button {
  border: 0;
  background: transparent;
  color: inherit;
}

button:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 3px;
}

.queue-link {
  flex: none;
  padding: 3px 0;
  color: var(--pt-muted);
  font-size: 11px;
  cursor: pointer;
}

.queue-link:hover {
  color: var(--color-primary);
}

.track-content {
  display: grid;
  grid-template-columns: 62px minmax(0, 1fr) 32px;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.cover {
  position: relative;
  width: 62px;
  height: 62px;
  padding: 0;
  overflow: hidden;
  border-radius: 14px;
  background: var(--pt-hover);
  color: var(--pt-muted);
  cursor: pointer;
  box-shadow: 0 5px 14px rgb(0 0 0 / 12%);
}

.cover img,
.cover > span:first-child {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  object-fit: cover;
  font-size: 24px;
}

.cover-state {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: white;
  background: rgb(0 0 0 / 38%);
  opacity: 0;
  transition: opacity 160ms ease;
}

.cover:hover .cover-state,
.cover:focus-visible .cover-state,
.cover-state.playing {
  opacity: 1;
}

.cover-state .svg-icon {
  width: 17px;
  height: 17px;
}

.track-meta {
  min-width: 0;
}

.track-name {
  display: block;
  width: 100%;
  padding: 0;
  overflow: hidden;
  color: var(--color-text);
  font-size: 14px;
  font-weight: 700;
  line-height: 19px;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.track-name:hover {
  color: var(--color-primary);
}

.artist-name {
  margin-top: 2px;
  overflow: hidden;
  color: var(--pt-muted);
  font-size: 12px;
  line-height: 17px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.track-status {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
  color: var(--pt-muted);
  font-size: 10px;
  line-height: 14px;
  white-space: nowrap;
}

.track-status span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
}

.progress {
  height: 3px;
  margin-top: 4px;
  overflow: hidden;
  border-radius: 2px;
  background: rgb(128 128 128 / 20%);
}

.progress span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--color-primary);
  transition: width 180ms ease;
}

.resume-button {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border-radius: 50%;
  color: var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 10%, transparent);
  cursor: pointer;
}

.resume-button:hover:not(:disabled) {
  background: color-mix(in srgb, var(--color-primary) 18%, transparent);
}

.resume-button:disabled {
  color: var(--pt-muted);
  background: var(--pt-hover);
  cursor: default;
}

.resume-button .svg-icon {
  width: 14px;
  height: 14px;
}

@media (max-width: 1100px) {
  .continue-card {
    min-height: 0;
  }
}
</style>
