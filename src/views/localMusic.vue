<template>
  <section class="local-music">
    <header v-if="standalone" class="local-heading">
      <h1>本地音乐</h1>
      <p>{{ localMusic.tracks.length }} 首歌曲</p>
    </header>

    <div class="local-toolbar">
      <div class="local-dirs" aria-label="已扫描的音乐文件夹">
        <span
          v-for="dir in localMusic.dirs"
          :key="dir"
          class="local-dir"
          :title="dir"
        >
          <span>{{ dir }}</span>
          <button
            type="button"
            :disabled="localMusic.loading"
            :aria-label="`移除文件夹 ${dir}`"
            @click="removeLocalMusicDir(dir)"
            >×</button
          >
        </span>
      </div>

      <div class="local-actions">
        <button
          type="button"
          class="local-action"
          :disabled="localMusic.loading"
          @click="addLocalMusicDir"
        >
          <svg-icon icon-class="plus" />添加文件夹
        </button>
        <button
          v-if="localMusic.dirs.length"
          type="button"
          class="local-action"
          :disabled="localMusic.loading"
          @click="scanDirs(localMusic.dirs)"
        >
          {{ localMusic.loading ? '扫描中…' : '重新扫描' }}
        </button>
        <button
          v-if="localMusic.tracks.length"
          type="button"
          class="local-action"
          @click="playAllLocalMusic"
        >
          <svg-icon icon-class="play" />播放全部
        </button>
      </div>
    </div>

    <div v-if="!localMusic.tracks.length" class="local-empty" role="status">
      <p>{{ emptyMessage }}</p>
    </div>
    <TrackList
      v-else
      :tracks="localMusic.tracks"
      type="playlist"
      dbclick-track-func="playLocalMusic"
    />
  </section>
</template>

<script>
import { mapActions, mapState } from 'vuex';
import {
  loadLocalMusicState,
  pickLocalMusicDir,
  scanLocalMusicDirs,
} from '@/utils/localMusicClient';
import TrackList from '@/components/TrackList.vue';
import SvgIcon from '@/components/SvgIcon.vue';

export default {
  name: 'LocalMusic',
  components: { SvgIcon, TrackList },
  props: {
    standalone: { type: Boolean, default: false },
  },
  computed: {
    ...mapState(['localMusic']),
    emptyMessage() {
      if (this.localMusic.loading) return '正在扫描本地音乐…';
      if (this.localMusic.dirs.length)
        return '这些文件夹中没有找到可播放的音乐。';
      return '添加音乐文件夹以扫描本地歌曲。';
    },
  },
  mounted() {
    if (!this.localMusic.loading && !this.localMusic.tracks.length) {
      loadLocalMusicState(this.$store, { setLoading: true });
    }
  },
  methods: {
    ...mapActions(['showToast']),
    async addLocalMusicDir() {
      const dir = await pickLocalMusicDir();
      if (!dir || this.localMusic.loading) return;
      const dirs = Array.from(new Set([...this.localMusic.dirs, dir]));
      await this.scanDirs(dirs);
    },
    async removeLocalMusicDir(target) {
      const dirs = this.localMusic.dirs.filter(dir => dir !== target);
      await this.scanDirs(dirs);
    },
    async scanDirs(dirs) {
      try {
        const result = await scanLocalMusicDirs(this.$store, dirs);
        if (result) {
          this.showToast(`扫描完成，共发现 ${result.tracks.length} 首本地曲目`);
        }
      } catch (error) {
        this.showToast(`扫描失败：${error}`);
      }
    },
    playAllLocalMusic() {
      const ids = this.localMusic.tracks.map(track => track.id);
      if (!ids.length) return;
      this.$store.state.player.replacePlaylist(ids, 'local', 'local', 'first');
    },
  },
};
</script>

<style lang="scss" scoped>
.local-music {
  color: var(--color-text);
}

.local-heading {
  margin-bottom: 24px;

  h1 {
    margin: 0;
    color: var(--color-text);
    font-size: 32px;
    font-weight: 700;
  }

  p {
    margin: 8px 0 0;
    color: var(--pt-muted, var(--color-secondary));
  }
}

.local-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 20px;
}

.local-dirs,
.local-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.local-dir {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(100%, 360px);
  box-sizing: border-box;
  padding: 5px 10px;
  border: 1px solid var(--pt-edge, transparent);
  border-radius: 8px;
  background: var(--pt-card, var(--color-secondary-bg));
  color: var(--color-text);
  font-size: 12px;

  span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  button {
    padding: 0;
    background: transparent;
    color: var(--pt-muted, var(--color-secondary));
    cursor: pointer;

    &:hover {
      color: var(--color-primary);
    }
  }
}

.local-action {
  display: inline-flex;
  min-height: 34px;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 0 12px;
  border: 1px solid var(--pt-edge, transparent);
  border-radius: 8px;
  background: var(--pt-card, var(--color-secondary-bg));
  color: var(--color-text);
  cursor: pointer;

  .svg-icon {
    width: 14px;
    height: 14px;
    color: var(--color-primary);
  }

  &:hover:not(:disabled) {
    color: var(--color-primary);
  }

  &:disabled {
    cursor: wait;
    opacity: 0.6;
  }
}

.local-empty {
  padding: 40px 16px;
  border: 1px solid var(--pt-edge, transparent);
  border-radius: 8px;
  background: var(--pt-card, var(--color-secondary-bg));
  color: var(--pt-muted, var(--color-secondary));
  text-align: center;
}
</style>
