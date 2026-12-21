/**
 * 离屏小尺寸预模糊封面纹理缓存（供桌面端歌词页背景与封面投影复用）。
 *
 * 将 224x224 封面在切歌/空闲期一次性绘制到 128x128 离屏画布完成高斯模糊，
 * 渲染阶段彻底免除全屏高 DPI 实时 CSS `filter: blur(...)` 多 Pass 着色器开销；
 * 支持全出血无缝底图（base）、径向透明羽化圆形光斑（orb）及透明外扩封面投影（shadow）。
 * 若外部 CDN 不支持 CORS 则返回 null 自动回退 CSS 模糊。
 */

import {
  loadCanvasImage,
  peekArtwork,
  requestArtwork,
} from '@/utils/imageCache';

function cacheKey(url, size, blur, extraFilter, mode) {
  return `blur|${url}|${size}|${blur}|${extraFilter || ''}|${mode}`;
}

export function peekBlurredImage(
  url,
  { size = 128, blur = 14, extraFilter = '', mode = 'base' } = {}
) {
  if (!url) return undefined;
  const key = cacheKey(url, size, blur, extraFilter, mode);
  return peekArtwork(key);
}

export function getBlurredImage(
  url,
  { size = 128, blur = 14, extraFilter = '', mode = 'base', signal } = {}
) {
  if (!url || typeof document === 'undefined') return Promise.resolve(null);
  const key = cacheKey(url, size, blur, extraFilter, mode);
  return requestArtwork(
    key,
    'large',
    async abort => {
      const img = await loadCanvasImage(url, abort);
      if (!img || abort.aborted) return null;
      const canvas = document.createElement('canvas');
      let tiny;
      try {
        const useAlpha = mode === 'orb' || mode === 'shadow';
        if (mode === 'wallpaper') {
          const nw = img.naturalWidth || size;
          const nh = img.naturalHeight || size;
          const ratio = Math.min(1, size / Math.max(nw, nh));
          canvas.width = Math.max(64, Math.round(nw * ratio));
          canvas.height = Math.max(64, Math.round(nh * ratio));
        } else {
          canvas.width = size;
          canvas.height = size;
        }
        const ctx = canvas.getContext('2d', { alpha: useAlpha });
        if (!ctx) return null;
        const cw = canvas.width;
        const ch = canvas.height;
        const filterStr = extraFilter
          ? `blur(${blur}px) ${extraFilter}`
          : `blur(${blur}px)`;

        if (mode === 'shadow') {
          // 封面投影：将图像内缩绘制在透明画布中央，并对四边外缘做平滑 alpha 归零，
          // 避免 blur 拖尾在 1/255 量化处出现预乘 PNG 浅色细框
          const inset = Math.round(size * 0.16);
          const inner = size - inset * 2;
          if ('filter' in ctx) {
            ctx.filter = filterStr;
            ctx.drawImage(img, inset, inset, inner, inner);
            ctx.filter = 'none';
          } else {
            ctx.drawImage(img, inset, inset, inner, inner);
          }
          const feather = Math.max(8, Math.round(size * 0.08));
          ctx.globalCompositeOperation = 'destination-out';
          const fadeEdges = [
            [0, 0, feather, 0, 0, 0, feather, ch],
            [cw, 0, cw - feather, 0, cw - feather, 0, feather, ch],
            [0, 0, 0, feather, 0, 0, cw, feather],
            [0, ch, 0, ch - feather, 0, ch - feather, cw, feather],
          ];
          for (const [x0, y0, x1, y1, rx, ry, rw, rh] of fadeEdges) {
            const g = ctx.createLinearGradient(x0, y0, x1, y1);
            g.addColorStop(0, 'rgba(0,0,0,1)');
            g.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = g;
            ctx.fillRect(rx, ry, rw, rh);
          }
          ctx.globalCompositeOperation = 'source-over';
        } else {
          // 背景底图、壁纸与光斑：外扩 bleed 绘制后烘焙模糊与明暗对比，消除画布暗边
          const pad = Math.ceil(blur * 1.6);
          if ('filter' in ctx) {
            ctx.filter = filterStr;
            ctx.drawImage(img, -pad, -pad, cw + pad * 2, ch + pad * 2);
            ctx.filter = 'none';
          } else {
            tiny = document.createElement('canvas');
            const tinyW = Math.max(8, Math.round(cw / 8));
            const tinyH = Math.max(8, Math.round(ch / 8));
            tiny.width = tinyW;
            tiny.height = tinyH;
            const tctx = tiny.getContext('2d', { alpha: false });
            if (tctx) {
              tctx.drawImage(img, 0, 0, tinyW, tinyH);
              ctx.imageSmoothingEnabled = true;
              ctx.imageSmoothingQuality = 'high';
              ctx.drawImage(tiny, 0, 0, cw, ch);
            } else {
              ctx.drawImage(img, 0, 0, cw, ch);
            }
          }
          // 圆形柔光光斑：叠加平滑径向透明遮罩，确保任意旋转角度下绝对无方形接缝
          if (mode === 'orb') {
            ctx.globalCompositeOperation = 'destination-in';
            const half = size / 2;
            const grad = ctx.createRadialGradient(
              half,
              half,
              size * 0.08,
              half,
              half,
              half
            );
            grad.addColorStop(0, 'rgba(0,0,0,1)');
            grad.addColorStop(0.45, 'rgba(0,0,0,0.75)');
            grad.addColorStop(0.78, 'rgba(0,0,0,0.22)');
            grad.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = grad;
            ctx.fillRect(0, 0, cw, ch);
            ctx.globalCompositeOperation = 'source-over';
          }
        }

        const dataUrl = useAlpha
          ? canvas.toDataURL('image/png')
          : canvas.toDataURL('image/jpeg', 0.86);
        return { value: dataUrl, bytes: cw * ch * 4 + dataUrl.length * 2 };
      } finally {
        canvas.width = canvas.height = 0;
        if (tiny) tiny.width = tiny.height = 0;
      }
    },
    signal
  );
}
