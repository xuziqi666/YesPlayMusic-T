import { nextTick, reactive, watch } from 'vue';

// 默认值也供浏览器和移动端使用。这些平台不会订阅 Windows 窗口事件。
export const powerState = reactive({
  level: 0,
  tray: false,
  trimPages: false,
  releaseImages: false,
  fps: 0,
  imageCachePolicy: 'balanced',
});

let runPlayerCommand = command => command();

// 全局快捷键可能在托盘会话交接过程中到达。按到达顺序交回控制权并执行。
export function runForegroundCommand(command) {
  return runPlayerCommand(command);
}

export function observeDesktopPower(store) {
  const ipc = window.require('electron').ipcRenderer;
  const { settings, player } = store.state;
  let revision = -1;
  let disposed = false;
  let nativeRequested = false;
  let pending = null;
  let takeoverTimer;
  const enqueue = action => {
    const task = (pending || Promise.resolve())
      .then(action)
      .catch(error => console.warn('[playback] 后台交接失败', error))
      .finally(() => {
        if (pending === task) pending = null;
      });
    pending = task;
    return task;
  };
  const requestTakeover = () => {
    clearTimeout(takeoverTimer);
    if (!nativeRequested || disposed) return;
    // 等待音量淡入结束，再移交当前的 BASS 槽位。
    takeoverTimer = setTimeout(() => {
      enqueue(() => {
        if (nativeRequested && !disposed && !player.nativeBackground) {
          return player.setNativeBackground(true);
        }
      });
    }, 350);
  };
  const stopPlayback = watch(
    () => [player.playing, player._loading, player.currentTrack?.id],
    requestTakeover
  );
  const nativeBusy = () =>
    player.nativeBackground || player.nativeBackgroundTransitioning;
  runPlayerCommand = command => {
    if (!nativeRequested && !nativeBusy() && !pending) return command();
    clearTimeout(takeoverTimer);
    return enqueue(async () => {
      if (nativeBusy()) await player.setNativeBackground(false);
      if (!player.nativeBackground) await command();
      requestTakeover();
    });
  };
  let lastActivity = -Infinity;
  const activity = () => {
    const now = performance.now();
    if (powerState.level >= 3) return;
    if (powerState.level === 0 && now - lastActivity < 2000) return;
    lastActivity = now;
    ipc.send('powerActivity');
  };

  const apply = async snapshot => {
    if (disposed || !snapshot || !(snapshot.revision > revision)) return;
    revision = snapshot.revision;
    powerState.level = snapshot.level;
    powerState.tray = snapshot.tray;
    powerState.trimPages = snapshot.trimPages;
    powerState.releaseImages = snapshot.releaseImages;
    const requested = snapshot.tray && snapshot.allowNative;
    if (requested !== nativeRequested) {
      nativeRequested = requested;
      if (requested) requestTakeover();
      else {
        clearTimeout(takeoverTimer);
        enqueue(() => player.setNativeBackground(false));
      }
    }
    if (!snapshot.tray || !snapshot.trimPages) return;
    // 先完成队列交接和组件卸载，再允许 Rust 挂起当前代次的 WebView。
    await pending;
    await nextTick();
    if (!disposed && revision === snapshot.revision) {
      ipc.send('powerPrepared', revision);
    }
  };
  const stopSettings = watch(
    () => [settings.animationFps, settings.imageCachePolicy],
    ([fps, policy]) => {
      powerState.fps = [30, 60, 120].includes(fps) ? fps : 0;
      powerState.imageCachePolicy = ['low', 'high'].includes(policy)
        ? policy
        : 'balanced';
    },
    { immediate: true }
  );
  const events = ['pointerdown', 'pointermove', 'wheel', 'keydown'];
  for (const event of events) {
    window.addEventListener(event, activity, { passive: true, capture: true });
  }
  const unlisten = ipc.on('powerState', (_, snapshot) => apply(snapshot));
  const readSnapshot = () =>
    ipc
      .invoke('getPowerState')
      .then(apply)
      .catch(() => {});
  // WebView 刚恢复时可能错过窗口事件，复核一次。过期的返回值由 revision 丢弃。
  const reconcile = () => {
    if (!document.hidden && powerState.level >= 2) readSnapshot();
  };
  window.addEventListener('focus', reconcile);
  document.addEventListener('visibilitychange', reconcile);
  readSnapshot();
  return () => {
    disposed = true;
    clearTimeout(takeoverTimer);
    runPlayerCommand = command => command();
    stopPlayback();
    stopSettings();
    unlisten();
    window.removeEventListener('focus', reconcile);
    document.removeEventListener('visibilitychange', reconcile);
    for (const event of events)
      window.removeEventListener(event, activity, true);
  };
}
