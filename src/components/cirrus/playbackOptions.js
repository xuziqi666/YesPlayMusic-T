import { isNeteaseTrack, isQQTrackId } from '@/utils/trackSource';
import { runForegroundCommand } from '@/utils/powerState';
import {
  QUALITY_TIERS,
  getTrackAvailableQualities,
  isAutoQualitySetting,
} from '@/utils/audioFormat';

export default {
  computed: {
    currentTrack() {
      return this.player.currentTrack;
    },
    hasTrack() {
      return this.player.enabled && Boolean(this.currentTrack?.name);
    },
    qualityOptions() {
      return getTrackAvailableQualities(
        this.currentTrack,
        this.player.audioSourceBadge
      );
    },
    activeTrackOverrideLevel() {
      const override = this.player.trackQualityOverride;
      if (
        override &&
        String(override.trackId) === String(this.currentTrack?.id)
      ) {
        return String(override.level || '').toLowerCase();
      }
      return '';
    },
    isAutoQualityActive() {
      return (
        isAutoQualitySetting(this.settings.musicQuality) &&
        !this.activeTrackOverrideLevel
      );
    },
    qualityBadgeLabel() {
      const label = this.player.audioSourceBadge?.label;
      if (label) return label;
      if (isQQTrackId(this.currentTrack?.id)) return 'QQ 音乐';
      const quality = String(this.settings.musicQuality);
      return (
        QUALITY_TIERS.find(tier => tier.value === quality)?.shortLabel || '自动'
      );
    },
    canUseNetease() {
      return (
        this.hasTrack &&
        isNeteaseTrack(this.currentTrack) &&
        this.player.audioSourceBadge?.source !== 'local'
      );
    },
    qualityBadgeTooltip() {
      const meta = this.player.audioSourceBadge;
      if (!this.canUseNetease) {
        return (
          meta?.detail ||
          (isQQTrackId(this.currentTrack?.id) ? 'QQ 音乐' : '本地音频文件')
        );
      }
      if (meta?.detail) {
        return `${meta.detail}（点击切换目标音质）`;
      }
      return `点击切换音质（目标音质：${this.qualityBadgeLabel}）`;
    },
  },
  watch: {
    'currentTrack.id'() {
      const menu = this.$refs.qualityMenu;
      if (menu?.showMenu) menu.closeMenu();
    },
  },
  methods: {
    playPrevTrack() {
      return runForegroundCommand(() => {
        if (this.hasTrack && !this.player.isPersonalFM) {
          return this.player.playPrevTrack();
        }
      });
    },
    playOrPause() {
      return runForegroundCommand(() => {
        if (this.hasTrack) return this.player.playOrPause();
      });
    },
    playNextTrack() {
      return runForegroundCommand(() => {
        if (!this.hasTrack) return;
        return this.player.isPersonalFM
          ? this.player.playNextFMTrack()
          : this.player.playNextTrack();
      });
    },
    isQualityOptionActive(opt) {
      if (this.isAutoQualityActive) return false;
      if (this.activeTrackOverrideLevel) {
        return this.activeTrackOverrideLevel === opt.level;
      }
      const actualLevel = String(
        this.player.audioSourceBadge?.level || ''
      ).toLowerCase();
      if (actualLevel) {
        if (
          opt.level === 'hires' &&
          ['hires', 'jymaster', 'sky', 'jyeffect'].includes(actualLevel)
        ) {
          return true;
        }
        return actualLevel === opt.level;
      }
      return String(this.settings.musicQuality) === opt.value;
    },
    selectQuality(value) {
      if (!this.canUseNetease) return;
      if (value === 'auto') {
        if (this.isAutoQualityActive) return;
        this.$store.commit('changeMusicQuality', 'auto');
        this.player.switchQuality(null);
        this.showToast('已切换为最高音质优先（自动匹配）');
        return;
      }
      const opt = this.qualityOptions.find(q => q.value === value);
      if (isAutoQualitySetting(this.settings.musicQuality)) {
        if (this.activeTrackOverrideLevel === opt?.level) return;
        this.player.switchQuality(value);
        this.showToast(
          `当前歌曲已切换至 ${opt?.label ?? value}（全局保持最高音质优先）`
        );
        return;
      }
      if (
        String(this.settings.musicQuality) === value &&
        !this.activeTrackOverrideLevel
      ) {
        return;
      }
      this.$store.commit('changeMusicQuality', value);
      this.player.switchQuality(null);
      this.showToast(`已切换至 ${opt?.label ?? value}`);
    },
    handleVolumeWheel(e) {
      if (!e.deltaY) return;
      const step = 0.02;
      const delta = e.deltaY < 0 ? step : -step;
      const next = Math.max(
        0,
        Math.min(1, Number((this.volume + delta).toFixed(2)))
      );
      this.volume = next;
    },
  },
};
