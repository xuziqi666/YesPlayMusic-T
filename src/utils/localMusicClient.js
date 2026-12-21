function getIpc() {
  try {
    return window.require && window.require('electron')?.ipcRenderer;
  } catch {
    return null;
  }
}

// 启动恢复、曲库页和设置页共享读取。重扫开始后，旧读取结果不能覆盖新索引。
let pendingRequest = null;

function requestLibrary(store, invoke) {
  const request = Promise.resolve()
    .then(invoke)
    .then(res => {
      if (pendingRequest !== request) return pendingRequest;
      if (!res) return null;
      const payload = {
        dirs: res.dirs || [],
        tracks: res.tracks || [],
        loaded: true,
        loading: false,
      };
      store.commit('updateLocalMusic', payload);
      return payload;
    })
    .finally(() => {
      if (pendingRequest !== request) return;
      pendingRequest = null;
      if (store.state.localMusic.loading) {
        store.commit('updateLocalMusic', { loading: false });
      }
    });
  pendingRequest = request;
  return request;
}

export async function loadLocalMusicState(store, { setLoading = false } = {}) {
  const ipc = getIpc();
  if (!ipc?.invoke) return null;
  if (setLoading && !store.state.localMusic.loading) {
    store.commit('updateLocalMusic', { loading: true });
  }
  const request =
    pendingRequest ||
    requestLibrary(store, () => ipc.invoke('get_local_music'));
  return request.catch(() => null);
}

export async function pickLocalMusicDir() {
  const ipc = getIpc();
  if (!ipc?.invoke) return null;
  return ipc.invoke('pick_local_music_dir').catch(() => null);
}

export async function scanLocalMusicDirs(store, dirs) {
  const ipc = getIpc();
  if (!ipc?.invoke) return null;
  store.commit('updateLocalMusic', { loading: true });
  return requestLibrary(store, () => ipc.invoke('scan_local_music', dirs));
}
