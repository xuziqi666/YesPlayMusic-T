<template>
  <header class="track-header" @contextmenu.prevent="$emit('menu', $event)">
    <button
      v-if="image"
      class="artwork"
      :disabled="!canPlay"
      :title="title"
      @click="$emit('play', false)"
    >
      <span aria-hidden="true">♪</span>
      <img
        :key="image"
        v-cached-image:large="$filters.resizeImage(image, 512)"
        alt=""
        @error="retryCover"
      />
      <svg-icon v-if="canPlay" icon-class="play" />
    </button>
    <div class="details">
      <span class="category">{{ category }} · 网易云音乐</span>
      <div class="copy">
        <h1 :title="title"
          ><svg-icon v-if="locked" icon-class="lock" />{{ title }}</h1
        >
        <div class="meta"><slot /></div>
        <slot name="description" />
      </div>
      <div v-if="canPlay || $slots.controls" class="actions">
        <button v-if="canPlay" class="play-all" @click="$emit('play', false)"
          ><svg-icon icon-class="play" />播放全部</button
        >
        <button
          v-if="canPlay"
          class="shuffle"
          title="随机播放"
          @click="$emit('play', true)"
          ><svg-icon icon-class="shuffle" /><span>随机播放</span></button
        >
        <button
          v-if="canPlay"
          :class="{ active: selecting }"
          @click="$emit('select')"
          >{{ selecting ? '退出多选' : '多选' }}</button
        >
        <slot name="controls" />
        <div v-if="canPlay" class="filter" @contextmenu.stop>
          <svg-icon icon-class="search" />
          <input
            ref="search"
            :value="query"
            placeholder="在歌单内搜索…"
            aria-label="搜索歌曲、歌手或专辑"
            @input="$emit('update:query', $event.target.value)"
          />
          <button
            v-if="query"
            title="清除筛选"
            @click="$emit('update:query', '')"
            >×</button
          >
        </div>
      </div>
    </div>
  </header>
  <div v-if="canPlay" class="columns">
    <template v-for="column in columns" :key="column.key">
      <button
        v-if="sortKey && column.sortable"
        :class="[column.key, { active: sortKey === column.key }]"
        :title="column.key === 'default' ? '默认顺序' : `按${column.label}排序`"
        @click="$emit('sort', column.key)"
      >
        {{ column.label
        }}<span v-if="column.key !== 'default' && sortKey === column.key">{{
          sortOrder === 'asc' ? ' ↑' : ' ↓'
        }}</span>
      </button>
      <span v-else :class="column.key">{{ column.label }}</span>
    </template>
  </div>
</template>

<script setup>
import { ref } from 'vue';
import { resizeImage } from '@/utils/filters';
import { vCachedImage } from '@/utils/imageCache';

const props = defineProps({
  title: { type: String, required: true },
  image: { type: String, default: '' },
  category: { type: String, default: '歌单' },
  locked: Boolean,
  canPlay: Boolean,
  selecting: Boolean,
  query: { type: String, default: '' },
  sortKey: { type: String, default: '' },
  sortOrder: { type: String, default: '' },
});
defineEmits(['play', 'select', 'sort', 'menu', 'update:query']);
const columns = [
  { key: 'default', label: '#', sortable: true },
  { key: 'name', label: '标题', sortable: true },
  { key: 'artist', label: '歌手', sortable: true },
  { key: 'album', label: '专辑' },
  { key: 'like', label: '喜欢' },
  { key: 'duration', label: '时长', sortable: true },
];
const search = ref(null);
defineExpose({ focusSearch: () => search.value?.focus() });

function retryCover(event) {
  const cover = event.target;
  const fallback = resizeImage(props.image, 112);
  if (cover.getAttribute('src') === fallback) cover.hidden = true;
  else cover.src = fallback;
}
</script>

<style scoped lang="scss">
.track-header {
  display: flex;
  align-items: stretch;
  gap: 28px;
  padding: 4px 0;
  margin-bottom: 18px;
  color: var(--color-text);
}
.artwork {
  position: relative;
  align-self: center;
  flex: none;
  width: 188px;
  aspect-ratio: 1;
  overflow: hidden;
  padding: 0;
  border-radius: 18px;
  background: var(--pt-card);
  color: var(--pt-muted);
  font-size: 44px;
  box-shadow: 0 5px 22px rgb(0 0 0 / 10%);
  img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .svg-icon {
    position: absolute;
    inset: 0;
    height: 100%;
    width: 100%;
    padding: 41%;
    box-sizing: border-box;
    background: #0004;
    color: white;
    opacity: 0;
    transition: opacity 160ms;
  }
  &:hover .svg-icon,
  &:focus-visible .svg-icon {
    opacity: 1;
  }
}
.details {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
  padding: 2px 0;
}
.category {
  padding: 3px 9px;
  border: 1px solid var(--pt-edge);
  border-radius: 11px;
  font-size: 11px;
  font-weight: 600;
  background: var(--pt-glass);
  color: var(--pt-muted);
}
.copy {
  width: 100%;
}
h1,
.meta {
  margin: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
h1 {
  font-size: 32px;
  line-height: 1.32;
  .svg-icon {
    width: 20px;
    margin-right: 8px;
    vertical-align: middle;
  }
}
.meta {
  margin-top: 8px;
  color: var(--pt-muted);
  font-size: 13px;
}
.actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  width: 100%;
  gap: 8px;
  :deep(button) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    flex: none;
    height: 34px;
    min-width: 34px;
    padding: 0 14px;
    border-radius: 17px;
    border: 1px solid var(--pt-edge);
    background: var(--pt-glass);
    color: var(--color-text);
    font-size: 13px;
    font-weight: 600;
    .svg-icon {
      height: 13px;
      width: 13px;
    }
    &.icon {
      padding: 0;
    }
    &.active {
      color: var(--color-primary);
    }
    &:hover {
      background: var(--pt-hover);
    }
    &.play-all {
      padding: 0 20px;
      color: white;
      background: var(--color-primary);
      border: none;
      &:hover {
        opacity: 0.88;
      }
    }
  }
}
.filter {
  margin-left: auto;
  flex: 1 1 154px;
  max-width: 250px;
  display: flex;
  align-items: center;
  box-sizing: border-box;
  height: 34px;
  padding-left: 12px;
  border: 1px solid var(--pt-edge);
  border-radius: 17px;
  color: var(--pt-muted);
  background: var(--pt-glass);
  &:focus-within {
    border-color: var(--color-primary);
  }
  input {
    background: transparent;
    border: 0;
    padding: 0 8px;
    font-size: 12px;
    color: var(--color-text);
    min-width: 0;
    flex: 1;
    &::placeholder {
      color: var(--pt-muted);
    }
  }
  .svg-icon {
    height: 13px;
    width: 13px;
  }
  button {
    padding: 0;
    background: transparent;
    border: 0;
  }
}
.columns {
  display: grid;
  grid-template-columns: var(--track-columns);
  padding: 0 12px;
  height: 32px;
  align-items: center;
  color: var(--pt-muted);
  font-size: 12px;
  button {
    color: inherit;
    font-size: inherit;
    text-align: left;
    padding: 4px 0;
    &:hover,
    &.active:not(.default) {
      color: var(--color-primary);
    }
  }
  .default {
    text-align: center;
  }
  .name {
    grid-column: 2 / span 2;
  }
  .like {
    text-align: right;
    padding-right: 4px;
  }
  .duration {
    text-align: right;
  }
}
button:focus-visible {
  outline: 2px solid var(--color-primary);
}
@container (max-width: 840px) {
  .track-header {
    gap: 18px;
  }
  h1 {
    font-size: 26px;
  }
  .artwork {
    width: 152px;
  }
  .actions :deep(button) {
    padding: 0 10px;
  }
  .actions :deep(button.play-all) {
    padding: 0 14px;
  }
  .actions .shuffle span {
    display: none;
  }
  .filter {
    max-width: none;
  }
}
@container (max-width: 610px) {
  .artwork {
    width: 120px;
  }
  .track-header {
    gap: 14px;
  }
  h1 {
    font-size: 22px;
  }
  .columns .album {
    display: none;
  }
  .actions {
    gap: 5px;
  }
}
</style>
