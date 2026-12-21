import audioEngine from './audioEngine';

const defaultDevice = { deviceId: 'default', label: '系统默认设备' };
const exclusivePrefix = 'exclusive:';

// WebView2 的设备 ID 与 Windows 端点 ID 分属两个命名空间。
export function nativeOutput(deviceId) {
  const id = deviceId || 'default';
  if (typeof id !== 'string') return null;
  const exclusive = id.startsWith(exclusivePrefix);
  const device = exclusive ? id.slice(exclusivePrefix.length) : id;
  if (device !== 'default' && !/^wasapi:.+/.test(device)) return null;
  return { device, exclusive };
}

async function nativeDevices() {
  if (!process.env.IS_TAURI || !/Windows/i.test(navigator.userAgent)) return [];
  try {
    const devices = await window.__TAURI__?.core?.invoke('native_audio', {
      request: { op: 'devices' },
    });
    return Array.isArray(devices) ? devices : [];
  } catch {
    return [];
  }
}

async function browserDevices() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(
      device => device.kind === 'audiooutput' && device.deviceId && device.label
    );
  } catch {
    return [];
  }
}

export async function listOutputDevices(current) {
  const devices = await nativeDevices();
  if (!devices.length) {
    const browser = await browserDevices();
    if (!browser.some(d => d.deviceId === 'default')) {
      browser.unshift(defaultDevice);
    }
    return browser;
  }
  const shared = [defaultDevice, ...devices];
  const exclusive = shared.map(({ deviceId, label }) => ({
    deviceId: exclusivePrefix + deviceId,
    label: `独占 · ${label}`,
  }));
  const options = [...shared, ...exclusive];
  if (!nativeOutput(current)) {
    const previous = (await browserDevices()).find(d => d.deviceId === current);
    if (previous) options.push(previous);
  }
  return options;
}

async function browserSink(device) {
  if (device === 'default') return '';
  if (typeof device !== 'string' || device.startsWith(exclusivePrefix)) {
    return null;
  }
  if (!device.startsWith('wasapi:')) return device;
  const [native, browser] = await Promise.all([
    nativeDevices(),
    browserDevices(),
  ]);
  const label = native.find(d => d.deviceId === device)?.label;
  if (!label || native.filter(d => d.label === label).length !== 1) return null;
  const matches = browser.filter(
    d =>
      d.deviceId !== 'default' &&
      d.deviceId !== 'communications' &&
      d.label === label
  );
  return matches.length === 1 ? matches[0].deviceId : null;
}

async function switchSinks(targets, sink) {
  const results = await Promise.allSettled(
    targets.map(async target => {
      if ((target.sinkId || '') !== sink) await target.setSinkId(sink);
    })
  );
  return results.every(result => result.status === 'fulfilled');
}

// 每个媒体元素有独立的输出，启用音效的各路则共用一个 AudioContext。
// 允许并行查询设备，但按顺序切换，避免旧请求的结果或失败回滚覆盖新选择。
const latest = new WeakMap();
let switching = Promise.resolve();

export async function setBrowserOutput(node, deviceId) {
  if (!node) return null;
  const context = audioEngine.contextFor(node);
  const targets = context ? [node, context] : [node];
  const request = {};
  for (const target of targets) latest.set(target, request);
  const current = () => targets.every(target => latest.get(target) === request);
  const output = nativeOutput(deviceId);
  const sink = await browserSink(output?.device ?? deviceId);
  const change = switching.then(async () => {
    if (!current()) return null;
    const ok = await switchSinks(targets, sink ?? '');
    if (!current()) return null;
    if (!ok && (!sink || !(await switchSinks(targets, '')))) {
      return current() ? '切换音频设备失败，请检查系统声音设置' : null;
    }
    if (!current()) return null;
    if (!ok || sink === null) {
      return '所选设备不可用，本曲使用系统默认设备共享播放';
    }
    return output?.exclusive ? '本曲使用共享模式播放' : null;
  });
  switching = change.catch(() => {});
  return change;
}
