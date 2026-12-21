<template>
  <div class="transport">
    <div class="progress-bar">
      <VueSlider
        :model-value="progress"
        :max="duration"
        :height="6"
        :tooltip-formatter="formatPlayerTime"
        lazy
        @update:model-value="$emit('update:progress', $event)"
      />
      <div class="time-row">
        <span>{{ formatPlayerTime(progress) }}</span>
        <button
          v-if="canUseNetease"
          class="quality-badge"
          :title="qualityBadgeTooltip"
          @click="$refs.qualityMenu.openMenu($event)"
          >{{ qualityBadgeLabel }}</button
        >
        <span>{{ formatPlayerTime(duration) }}</span>
      </div>
    </div>
    <div class="media-controls">
      <div v-if="!player.isPersonalFM" class="modes">
        <ButtonIcon
          :title="
            player.repeatMode === 'one'
              ? $t('player.repeatTrack')
              : $t('player.repeat')
          "
          :aria-pressed="player.repeatMode !== 'off'"
          @click="player.switchRepeatMode()"
        >
          <svg-icon
            :icon-class="player.repeatMode === 'one' ? 'repeat-1' : 'repeat'"
          />
        </ButtonIcon>
        <ButtonIcon
          :title="$t('player.shuffle')"
          :aria-pressed="player.shuffle"
          @click="player.switchShuffle()"
        >
          <svg-icon icon-class="shuffle" />
        </ButtonIcon>
      </div>
      <div class="middle">
        <ButtonIcon
          v-if="player.isPersonalFM"
          title="不喜欢"
          @click="player.moveToFMTrash()"
        >
          <svg-icon icon-class="thumbs-down" />
        </ButtonIcon>
        <ButtonIcon
          v-else
          :title="$t('player.previous')"
          @click="playPrevTrack"
        >
          <svg-icon icon-class="previous" />
        </ButtonIcon>
        <ButtonIcon
          id="play"
          :title="$t(player.playing ? 'player.pause' : 'player.play')"
          @click="playOrPause"
        >
          <svg-icon :icon-class="player.playing ? 'pause' : 'play'" />
        </ButtonIcon>
        <ButtonIcon :title="$t('player.next')" @click="playNextTrack">
          <svg-icon icon-class="next" />
        </ButtonIcon>
      </div>
      <div v-if="canUseNetease" class="buttons">
        <ButtonIcon
          :title="$t('contextMenu.addToPlaylist')"
          @click="$emit('add')"
        >
          <svg-icon icon-class="plus" />
        </ButtonIcon>
        <ButtonIcon
          class="lyrics-like-btn"
          :aria-pressed="player.isCurrentTrackLiked"
          :title="$t('player.like')"
          @click="likeATrack(currentTrack.id)"
        >
          <svg-icon
            :icon-class="player.isCurrentTrackLiked ? 'heart-solid' : 'heart'"
          />
        </ButtonIcon>
      </div>
    </div>
    <div class="volume-control" @wheel.prevent="handleVolumeWheel">
      <ButtonIcon
        :title="$t('player.mute')"
        :aria-pressed="volume === 0"
        @click="player.mute()"
      >
        <svg-icon icon-class="volume-mute" />
      </ButtonIcon>
      <VueSlider
        v-model="volume"
        :max="1"
        :interval="0.01"
        :height="5"
        tooltip="none"
      />
      <svg-icon icon-class="volume" aria-hidden="true" />
    </div>
    <ContextMenu ref="qualityMenu">
      <div class="item" @click="selectQuality('auto')">
        {{ isAutoQualityActive ? '✓ ' : '' }}最高音质优先（自动）
      </div>
      <hr />
      <div
        v-for="option in qualityOptions"
        :key="option.value"
        class="item"
        @click="selectQuality(option.value)"
      >
        {{ isQualityOptionActive(option) ? '✓ ' : '' }}{{ option.label }}
      </div>
    </ContextMenu>
  </div>
</template>

<script>
import { mapState, mapActions } from 'vuex';
import VueSlider from '@/components/VueSlider.vue';
import ButtonIcon from '@/components/ButtonIcon.vue';
import ContextMenu from '@/components/ContextMenu.vue';
import { formatPlayerTime } from '@/utils/common';
import playbackOptions from './playbackOptions';

export default {
  name: 'ImmersiveControls',
  components: { VueSlider, ButtonIcon, ContextMenu },
  mixins: [playbackOptions],
  props: {
    progress: { type: Number, required: true },
    duration: { type: Number, required: true },
  },
  emits: ['update:progress', 'add'],
  computed: {
    ...mapState(['player', 'settings']),
    volume: {
      get() {
        return this.player.volume;
      },
      set(value) {
        this.player.volume = value;
      },
    },
  },
  methods: {
    ...mapActions(['likeATrack', 'showToast']),
    formatPlayerTime,
  },
};
</script>

<style lang="scss" scoped>
.transport {
  container-type: inline-size;
  padding-top: 14px;
  color: var(--color-text);
}
.progress-bar :deep(.vue-slider-rail),
.volume-control :deep(.vue-slider-rail) {
  height: 100%;
  border-radius: 10px;
}
.time-row {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  height: 22px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  span {
    opacity: 0.64;
    &:last-child {
      grid-column: 3;
      text-align: right;
    }
  }
}
.quality-badge {
  padding: 2px 8px;
  border-radius: 10px;
  font-size: 10px;
  font-weight: 600;
  background: color-mix(in srgb, currentColor 12%, transparent);
  color: inherit;
  &:hover {
    background: color-mix(in srgb, currentColor 20%, transparent);
  }
}
.media-controls {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  margin: 8px 0;
  height: 48px;
  > div {
    display: flex;
    align-items: center;
  }
  .buttons {
    justify-content: flex-end;
  }
  button {
    padding: 8px;
    margin: 0;
    opacity: 0.62;
    &:hover,
    &[aria-pressed='true'] {
      opacity: 1;
    }
  }
  .lyrics-like-btn[aria-pressed='true'] .svg-icon {
    color: #ff4260;
    animation: heart-pop 220ms ease;
  }
  .middle {
    grid-column: 2;
    gap: clamp(0px, 10cqw - 24px, 24px);
    button {
      opacity: 1;
    }
    .svg-icon {
      width: 21px;
      height: 21px;
    }
    #play .svg-icon {
      width: 24px;
      height: 24px;
    }
  }
}
.volume-control {
  display: flex;
  align-items: center;
  gap: 7px;
  button {
    padding: 8px 4px;
    margin: 0;
  }
  .vue-slider {
    flex: 1;
  }
  .svg-icon {
    width: 14px;
    height: 14px;
    opacity: 0.68;
  }
  > .svg-icon {
    margin: 0 4px;
  }
}
@container (max-width: 260px) {
  .media-controls button {
    padding: 6px 3px;
  }
}
@media (max-height: 700px) {
  .transport {
    padding-top: 6px;
  }
  .media-controls {
    height: 38px;
    margin: 3px 0;
  }
}
@keyframes heart-pop {
  50% {
    transform: scale(1.2);
  }
}
</style>
