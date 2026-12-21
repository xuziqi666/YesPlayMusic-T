<template>
  <div class="cover-backdrop" aria-hidden="true">
    <Transition name="wash">
      <img v-if="surface" :key="surface" :src="surface" alt="" />
    </Transition>
  </div>
</template>

<script setup>
import { ref, watch } from 'vue';
import { getBlurredImage } from '@/utils/blurImage';
import { getTrackCover } from '@/utils/trackSource';
import { powerState } from '@/utils/powerState';

const props = defineProps({ track: { type: Object, default: null } });
const surface = ref('');

watch(
  [
    () => powerState.level >= 2,
    () => powerState.releaseImages,
    () => getTrackCover(props.track, 224),
  ],
  async ([paused, release, url], previous, onCleanup) => {
    if (release) surface.value = '';
    if (paused) return;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    const image = await getBlurredImage(url, {
      size: 96,
      blur: 16,
      signal: controller.signal,
    });
    if (!controller.signal.aborted) surface.value = image || '';
  },
  { immediate: true }
);
</script>

<style scoped>
.cover-backdrop {
  position: fixed;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  background: var(--pt-canvas);
}
img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: var(--pt-tint);
}
.wash-enter-active,
.wash-leave-active {
  transition: opacity 460ms ease;
}
.wash-enter-from,
.wash-leave-to {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  img {
    transition: none !important;
  }
}
</style>
