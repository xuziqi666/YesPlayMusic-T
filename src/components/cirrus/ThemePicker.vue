<template>
  <div class="theme-picker">
    <div class="heading">
      <span>主题配色</span>
      <button v-if="selected" class="reset" @click="$emit('select', 'auto')">
        恢复默认
      </button>
    </div>
    <div class="presets">
      <button
        v-for="preset in presets"
        :key="preset.id"
        class="preset"
        :aria-pressed="preset.id === selected"
        @click="$emit('select', preset.mode, preset.id)"
      >
        <span
          class="swatch"
          :style="{ background: preset.base, '--accent': preset.accent }"
          aria-hidden="true"
        ></span>
        <span
          >{{ preset.name }}<small>{{ preset.description }}</small></span
        >
      </button>
    </div>
  </div>
</template>

<script setup>
defineProps({ selected: { type: String, default: '' } });
defineEmits(['select']);

const presets = [
  {
    id: 'RosePaper',
    mode: 'light',
    name: '雅致红白',
    description: '纯白 · 绯红',
    base: '#fff',
    accent: '#fa2d48',
  },
  {
    id: 'Porcelain',
    mode: 'light',
    name: '极简纯白',
    description: '纯白 · 克制蓝',
    base: '#fff',
    accent: '#335eea',
  },
  {
    id: 'WarmSand',
    mode: 'light',
    name: '暖纸素白',
    description: '素白 · 琥珀',
    base: '#faf9f6',
    accent: '#b86b35',
  },
  {
    id: 'Carbon',
    mode: 'dark',
    name: '石墨深灰',
    description: '纯灰 · 亮蓝',
    base: '#1c1c1e',
    accent: '#4f75ff',
  },
  {
    id: 'PureBlack',
    mode: 'dark',
    name: '纯粹极黑',
    description: '纯黑 · 绯红',
    base: '#000',
    accent: '#fa2d48',
  },
  {
    id: 'Dynamic',
    mode: 'dark',
    name: '流光沉浸',
    description: '随封面取色',
    base: 'linear-gradient(135deg, #4f46e5, #ec4899 55%, #f59e0b)',
  },
];
</script>

<style scoped>
.heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--color-text);
  font-size: 15px;
  font-weight: 500;
  min-height: 24px;
  margin-bottom: 10px;
}
.reset {
  color: var(--color-primary);
  font-size: 12px;
}
.presets {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.preset {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 10px;
  text-align: left;
  color: var(--color-text);
  background: var(--color-solid-bg);
  border: 1px solid var(--pt-edge);
  border-radius: 12px;
  font-size: 13px;
  font-weight: 600;
}
.preset:hover,
.preset[aria-pressed='true'] {
  border-color: var(--color-primary);
}
.preset[aria-pressed='true'] {
  background: var(--color-primary-bg);
}
button:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}
small {
  display: block;
  margin-top: 1px;
  font-size: 11px;
  font-weight: 400;
  color: var(--pt-muted);
}
.swatch {
  flex: none;
  position: relative;
  width: 22px;
  height: 22px;
  box-shadow: inset 0 0 0 1px rgb(120 120 128 / 28%);
  border-radius: 50%;
}
.swatch::after {
  content: '';
  position: absolute;
  right: 0;
  bottom: 0;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--accent, transparent);
}
</style>
