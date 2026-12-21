<template>
  <section class="rail" :class="{ counted: showCount }" :aria-label="title">
    <header>
      <h2>
        <router-link v-if="to" :to="to" :title="$t('home.seeMore')">{{
          title
        }}</router-link>
        <template v-else>{{ title }}</template>
      </h2>
      <button
        v-if="refreshing !== undefined"
        class="refresh"
        :disabled="refreshing"
        @click="$emit('refresh')"
      >
        <span aria-hidden="true">↻</span> 换一批
      </button>
      <template v-if="canScrollLeft || canScrollRight">
        <button
          :disabled="!canScrollLeft"
          aria-label="向左滚动"
          @click="scroll(-460)"
        >
          <svg-icon icon-class="arrow-left" />
        </button>
        <button
          :disabled="!canScrollRight"
          aria-label="向右滚动"
          @click="scroll(460)"
        >
          <svg-icon icon-class="arrow-right" />
        </button>
      </template>
    </header>
    <div
      ref="viewport"
      class="viewport"
      @scroll.passive="measure"
      @wheel.shift.prevent="onWheel"
      @error.capture="hideMissingCover"
      @load.capture="showCover"
    >
      <CoverRow
        :items="items"
        :type="type"
        :sub-text="subText"
        :show-play-count="showCount"
        sub-text-font-size="12.5px"
        gap="var(--pt-cover-gap)"
      />
    </div>
  </section>
</template>

<script setup>
import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
import CoverRow from '@/components/CoverRow.vue';

const props = defineProps({
  title: { type: String, required: true },
  to: { type: String, default: '' },
  items: { type: Array, required: true },
  type: { type: String, default: 'playlist' },
  subText: { type: String, default: 'none' },
  showCount: Boolean,
  refreshing: { type: Boolean, default: undefined },
});
defineEmits(['refresh']);
const viewport = ref(null);
const canScrollLeft = ref(false);
const canScrollRight = ref(false);
let resizeObserver;

function measure() {
  const element = viewport.value;
  if (!element) return;
  canScrollLeft.value = element.scrollLeft > 2;
  canScrollRight.value =
    element.scrollLeft + element.clientWidth < element.scrollWidth - 2;
}
function scroll(amount) {
  viewport.value?.scrollBy({ left: amount });
}
function onWheel(event) {
  scroll(event.deltaY || event.deltaX);
}
function hideMissingCover(event) {
  const image = event.target;
  if (image instanceof HTMLImageElement)
    image.classList.add('cover-unavailable');
}
function showCover(event) {
  const image = event.target;
  if (image instanceof HTMLImageElement)
    image.classList.remove('cover-unavailable');
}
onMounted(() => {
  resizeObserver = new ResizeObserver(measure);
  resizeObserver.observe(viewport.value);
});
onBeforeUnmount(() => resizeObserver?.disconnect());
watch(() => props.items.length, measure, { flush: 'post' });
</script>

<style lang="scss" scoped>
.rail {
  margin: 0 0 22px;
  min-width: 0;
  --cover-width: 156px;
  --pt-cover-gap: 18px;
}
.counted {
  --cover-width: 166px;
}
header {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 0 2px 10px;
  min-height: 30px;
  color: var(--pt-muted);
}
h2 {
  flex: 1;
  min-width: 0;
  margin: 0;
  color: var(--color-text);
  font-size: 18px;
  font-weight: 700;
  line-height: 28px;
}
a:hover {
  text-decoration: none;
}
button {
  display: grid;
  place-items: center;
  flex: 0 0 29px;
  width: 29px;
  height: 29px;
  padding: 0;
  border-radius: 50%;
  color: var(--pt-muted);
  transition:
    color 0.16s ease,
    background 0.16s ease;
}
button:hover:not(:disabled) {
  color: var(--color-text);
  background: var(--color-secondary-bg);
}
button:focus-visible {
  outline: 2px solid var(--color-primary);
}
button:disabled {
  opacity: 0.32;
  cursor: default;
}
button .svg-icon {
  width: 11px;
  height: 11px;
}
.refresh {
  display: flex;
  flex-basis: auto;
  width: auto;
  gap: 4px;
  padding: 0 8px;
  border-radius: 15px;
  white-space: nowrap;
  font-size: 11px;
}
.refresh span {
  font-size: 14px;
}
.refresh:disabled span {
  animation: spin 900ms linear infinite;
}
.viewport {
  overflow-x: auto;
  overflow-y: hidden;
  overscroll-behavior-inline: contain;
  scrollbar-width: none;
  scroll-behavior: smooth;
  scroll-padding-left: var(--pt-inset);
  box-sizing: border-box;
  padding: 10px var(--pt-gap) 10px var(--pt-inset);
  margin: 0 calc(-1 * var(--pt-gap)) 0 calc(-1 * var(--pt-inset));
}
.viewport::-webkit-scrollbar {
  display: none;
}
.viewport :deep(.cover-row) {
  display: flex;
  width: max-content;
}
.viewport :deep(.cover-row > .item) {
  position: relative;
  flex: 0 0 var(--cover-width);
  width: var(--cover-width);
  box-sizing: border-box;
}
.viewport :deep(.cover-container) {
  isolation: isolate;
  border-radius: 22px;
  background: var(--pt-card);
  transition: transform 180ms ease;
}
.viewport :deep(.cover-container:hover) {
  transform: scale(1.04);
}
.viewport :deep(.artist .cover-container) {
  border-radius: 50%;
}
.viewport :deep(.cover-container img) {
  display: block;
  box-sizing: border-box;
  border-radius: inherit;
  object-fit: cover;
  border-color: #fff3;
}
.counted :deep(.text > .info) {
  position: absolute;
  top: 8px;
  right: 12px;
  opacity: 1;
  pointer-events: none;
  text-shadow: 0 1px 4px #000b;
}
.counted :deep(.play-count) {
  color: white;
  font-size: 11px;
  opacity: 1;
}
.counted :deep(.play-count .svg-icon) {
  height: 9px;
  width: 9px;
  margin-right: 4px;
}
.viewport :deep(.cover-row .text) {
  margin: 10px 2px 0;
}
.viewport :deep(.cover-row .title) {
  line-height: 18px;
}
.viewport :deep(.cover-row .info) {
  font-size: 11px;
  line-height: 15px;
}
.viewport :deep(img.cover-unavailable) {
  opacity: 0;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@media (max-width: 980px) {
  .rail {
    --cover-width: 142px;
    --pt-cover-gap: 14px;
  }
  header {
    min-height: 28px;
  }
  h2 {
    font-size: 16px;
  }
  button:not(.refresh) {
    flex-basis: 26px;
    width: 26px;
    height: 26px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .viewport {
    scroll-behavior: auto;
  }
  .viewport :deep(.cover-container) {
    transition: none;
  }
}
</style>
