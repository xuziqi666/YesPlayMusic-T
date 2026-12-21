use super::eq::Equalizer;
use libloading::os::windows::{
    Library as WindowsLibrary, LOAD_LIBRARY_SEARCH_DEFAULT_DIRS, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR,
};
use libloading::Library;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::ffi::{c_void, CString};
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::ptr::null;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{LazyLock, Mutex, OnceLock};

pub(super) mod background;
mod output;
mod session;
use output::{Output, Target};

#[cfg(test)]
mod tests;

const FLOAT: u32 = 0x100;
const DECODE: u32 = 0x200000;
const UNICODE: u32 = 0x80000000;
const MIXER_QUEUE: u32 = 0x8000;
const MIXER_RESUME: u32 = 0x1000;
const MIXER_POSEX: u32 = 0x2000;
const SOURCE_PAUSE: u32 = 0x20000;
const SOURCE_NO_RAMP_IN: u32 = 0x800000;
const SOURCE_DOWNMIX: u32 = 0x400000;
const POSITION_RESET_MIXER: u32 = 0x10000;
const VOLUME: u32 = 2;
const STOPPED: u32 = 0;
const PLAYING: u32 = 1;
const STALLED: u32 = 2;
const PAUSED: u32 = 3;
const WAITING: u32 = 5;
const QUEUED: u32 = 6;
const DETACHED: u32 = u32::MAX;
const RATE: u32 = 48_000;

type DspProc = unsafe extern "system" fn(u32, u32, *mut c_void, u32, *mut c_void);
type SyncProc = unsafe extern "system" fn(u32, u32, u32, usize);

// 签名对应 BASS、BASSmix 和 BASSWASAPI 的 Win32 C 头文件。库的生存期覆盖所有函数指针。
macro_rules! api {
    ($bass:ident, $mix:ident, $wasapi:ident; $($field:ident: $lib:ident.$name:ident($($arg:ty),*) -> $result:ty),+ $(,)?) => {
        struct Api {
            $($field: unsafe extern "system" fn($($arg),*) -> $result,)+
            _wasapi: Library,
            _mix: Library,
            _bass: Library,
        }

        impl Api {
            unsafe fn load(dir: &Path) -> Result<Self, String> {
                let flags = LOAD_LIBRARY_SEARCH_DEFAULT_DIRS | LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR;
                let $bass = WindowsLibrary::load_with_flags(dir.join("bass.dll"), flags)
                    .map_err(|error| format!("bass.dll: {error}"))?;
                let $mix = WindowsLibrary::load_with_flags(dir.join("bassmix.dll"), flags)
                    .map_err(|error| format!("bassmix.dll: {error}"))?;
                let $wasapi = WindowsLibrary::load_with_flags(dir.join("basswasapi.dll"), flags)
                    .map_err(|error| format!("basswasapi.dll: {error}"))?;
                Ok(Self {
                    $($field: *$lib
                        .get(stringify!($name).as_bytes())
                        .map_err(|error| error.to_string())?,)+
                    _wasapi: $wasapi.into(),
                    _mix: $mix.into(),
                    _bass: $bass.into(),
                })
            }
        }
    };
}

api! {
    bass, mix, wasapi;
    init: bass.BASS_Init(i32, u32, u32, usize, *const c_void) -> i32,
    free: bass.BASS_Free() -> i32,
    error: bass.BASS_ErrorGetCode() -> i32,
    config: bass.BASS_SetConfig(u32, u32) -> i32,
    config_ptr: bass.BASS_SetConfigPtr(u32, *const c_void) -> i32,
    plugin: bass.BASS_PluginLoad(*const u16, u32) -> u32,
    open_file: bass.BASS_StreamCreateFile(u32, *const u16, u64, u64, u32) -> u32,
    open_url: bass.BASS_StreamCreateURL(*const i8, u32, u32, usize, usize) -> u32,
    close: bass.BASS_StreamFree(u32) -> i32,
    length: bass.BASS_ChannelGetLength(u32, u32) -> u64,
    seconds: bass.BASS_ChannelBytes2Seconds(u32, u64) -> f64,
    bytes: bass.BASS_ChannelSeconds2Bytes(u32, f64) -> u64,
    seek: bass.BASS_ChannelSetPosition(u32, u64, u32) -> i32,
    set: bass.BASS_ChannelSetAttribute(u32, u32, f32) -> i32,
    slide: bass.BASS_ChannelSlideAttribute(u32, u32, f32, u32) -> i32,
    flags: bass.BASS_ChannelFlags(u32, u32, u32) -> u32,
    dsp: bass.BASS_ChannelSetDSP(u32, DspProc, usize, i32) -> u32,
    sync: bass.BASS_ChannelSetSync(u32, u32, u64, SyncProc, usize) -> u32,
    mixer: mix.BASS_Mixer_StreamCreate(u32, u32, u32) -> u32,
    add: mix.BASS_Mixer_StreamAddChannel(u32, u32, u32) -> i32,
    remove: mix.BASS_Mixer_ChannelRemove(u32) -> i32,
    active: mix.BASS_Mixer_ChannelIsActive(u32) -> u32,
    source_flags: mix.BASS_Mixer_ChannelFlags(u32, u32, u32) -> u32,
    position: mix.BASS_Mixer_ChannelGetPosition(u32, u32) -> u64,
    delayed_position: mix.BASS_Mixer_ChannelGetPositionEx(u32, u32, u32) -> u64,
    source_seek: mix.BASS_Mixer_ChannelSetPosition(u32, u64, u32) -> i32,
    device_info: wasapi.BASS_WASAPI_GetDeviceInfo(u32, *mut output::DeviceInfo) -> i32,
    check_format: wasapi.BASS_WASAPI_CheckFormat(u32, u32, u32, u32) -> u32,
    init_output: wasapi.BASS_WASAPI_Init(i32, u32, u32, u32, f32, f32, usize, usize) -> i32,
    set_device: wasapi.BASS_WASAPI_SetDevice(u32) -> i32,
    output_info: wasapi.BASS_WASAPI_GetInfo(*mut output::Info) -> i32,
    start: wasapi.BASS_WASAPI_Start() -> i32,
    started: wasapi.BASS_WASAPI_IsStarted() -> i32,
    stop: wasapi.BASS_WASAPI_Stop(i32) -> i32,
    free_output: wasapi.BASS_WASAPI_Free() -> i32,
    buffered: wasapi.BASS_WASAPI_GetData(*mut c_void, u32) -> u32,
    notify: wasapi.BASS_WASAPI_SetNotify(Option<output::Notify>, usize) -> i32,
}

impl Api {
    fn failure(&self, operation: &str) -> String {
        format!("{operation} (BASS {})", unsafe { (self.error)() })
    }
}

static ENGINE: OnceLock<Result<Engine, String>> = OnceLock::new();
static GENERATION: AtomicU32 = AtomicU32::new(0);
static NEXT_ID: AtomicU32 = AtomicU32::new(1);
static GAINS: Mutex<[f32; 10]> = Mutex::new([0.; 10]);
static EQ: LazyLock<Mutex<Equalizer>> = LazyLock::new(Mutex::default);

// 仅混音器的 DSP 线程使用 EQ 历史状态，不持有播放控制或网络锁。
unsafe extern "system" fn equalize(_: u32, _: u32, buffer: *mut c_void, len: u32, _: *mut c_void) {
    if buffer.is_null() || len == 0 {
        return;
    }
    let samples = std::slice::from_raw_parts_mut(buffer.cast::<f32>(), len as usize / 4);
    let gains = *GAINS.lock().unwrap_or_else(|e| e.into_inner());
    EQ.lock()
        .unwrap_or_else(|e| e.into_inner())
        .process(samples, gains);
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

fn resource_dir() -> Result<PathBuf, String> {
    if cfg!(debug_assertions) {
        return Ok(Path::new(env!("CARGO_MANIFEST_DIR")).join("native/x64"));
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(exe.parent().ok_or("缺少程序目录")?.join("native/x64"))
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub(super) enum Request {
    Devices,
    Open {
        source: String,
    },
    Control {
        id: u32,
        #[serde(flatten)]
        action: Action,
    },
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub(super) enum Action {
    Play {
        #[serde(flatten)]
        target: Target,
    },
    Output {
        #[serde(flatten)]
        target: Target,
    },
    Pause,
    Queue {
        previous: u32,
    },
    CancelQueue,
    Seek {
        position: f64,
    },
    Gain {
        value: f32,
        ms: u32,
    },
    Eq {
        gains: [f32; 10],
    },
    Status,
    Unload,
}

struct Engine {
    api: Api,
    mixer: u32,
    playback: Mutex<Playback>,
}

struct Playback {
    streams: HashMap<u32, u32>,
    output: Option<Output>,
}

impl Playback {
    fn has_audio(&self, api: &Api) -> bool {
        // 曲尾回调可能早于下一次混音。此时上一首已停止，下一首仍在等待设备拉取。
        self.streams.values().any(|&handle| {
            matches!(
                unsafe { (api.active)(handle) },
                PLAYING | STALLED | WAITING | QUEUED
            )
        })
    }

    fn release_if_idle(&mut self, api: &Api) -> Result<(), String> {
        if !self.has_audio(api) {
            if let Some(output) = &mut self.output {
                output.close(api)?;
            }
        }
        Ok(())
    }
}

impl Engine {
    fn new(dir: &Path, decode_only: bool) -> Result<Self, String> {
        let api = unsafe { Api::load(dir) }.map_err(|e| e.to_string())?;
        unsafe {
            (api.config)(42, 1); // BASS_CONFIG_UNICODE，端点名称使用 UTF-8
            (api.config)(11, 7000); // NET_TIMEOUT
            (api.config)(37, 10000); // NET_READTIMEOUT
            (api.config)(21, 0); // 不解析网络播放列表
            (api.config_ptr)(17, null()); // 仅连接本机，代理由 /audio-proxy 处理

            // 所有音源都留在解码设备上。WASAPI 直接拉取混音器的输出，切换端点不重建歌曲。
            if (api.init)(0, RATE, 0, 0, null()) == 0 {
                return Err(api.failure("无法初始化音频解码器"));
            }
            (api.plugin)(wide(&dir.join("bassflac.dll")).as_ptr(), UNICODE);
            let flags = FLOAT | MIXER_RESUME | MIXER_POSEX | DECODE;
            let mixer = (api.mixer)(RATE, 2, flags);
            if mixer == 0 || (api.dsp)(mixer, equalize, 0, 0) == 0 {
                let error = api.failure("无法初始化音频混合器");
                (api.free)();
                return Err(error);
            }
            let output = (!decode_only).then(|| Output::new(&api));
            Ok(Self {
                api,
                mixer,
                playback: Mutex::new(Playback {
                    streams: HashMap::new(),
                    output,
                }),
            })
        }
    }

    fn file(&self, path: &Path) -> u32 {
        unsafe { (self.api.open_file)(0, wide(path).as_ptr(), 0, 0, DECODE | FLOAT | UNICODE) }
    }

    fn open(&self, source: &str, generation: u32) -> Result<Value, String> {
        // StreamCreateURL 可能等待网络。整个打开过程不持有槽位表的锁。
        let handle = if source.starts_with("local:") {
            let entry = crate::local_music::get_entry(source).ok_or("未找到本地歌曲")?;
            self.file(&entry.path)
        } else {
            let url = proxy_url(source)?;
            unsafe { (self.api.open_url)(url.as_ptr(), 0, DECODE | FLOAT, 0, 0) }
        };
        if handle == 0 {
            return Err(self.api.failure("无法解码音频"));
        }
        let length = unsafe { (self.api.length)(handle, 0) };
        let duration = if length == u64::MAX {
            0.0
        } else {
            unsafe { (self.api.seconds)(handle, length) }
        };
        let mut playback = self.playback.lock().unwrap_or_else(|e| e.into_inner());
        if generation != GENERATION.load(Ordering::Acquire) || playback.streams.len() >= 8 {
            unsafe { (self.api.close)(handle) };
            return Err("音频加载已取消或槽位已满".into());
        }
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        // 解码线程只发送唤醒信号。后台调度器再核对当前槽位、混音器和设备缓冲。
        const SYNC_END_MIXTIME: u32 = 2 | 0x40000000;
        unsafe { (self.api.sync)(handle, SYNC_END_MIXTIME, 0, background::ended, 0) };
        playback.streams.insert(id, handle);
        Ok(json!({ "id": id, "duration": duration.max(0.) }))
    }

    fn add(&self, handle: u32, queued: bool) -> Result<(), String> {
        let flags = if queued { MIXER_QUEUE } else { 0 };
        unsafe {
            if (self.api.flags)(self.mixer, flags, MIXER_QUEUE) == u32::MAX
                || (self.api.add)(self.mixer, handle, SOURCE_NO_RAMP_IN | SOURCE_DOWNMIX) == 0
            {
                return Err(self.api.failure("无法接入音频混合器"));
            }
        }
        Ok(())
    }

    fn control(&self, id: u32, action: Action) -> Result<Value, String> {
        let mut playback = self.playback.lock().unwrap_or_else(|e| e.into_inner());
        let &handle = playback.streams.get(&id).ok_or("音频槽位已释放")?;
        let api = &self.api;
        // 槽位由本模块独占，控制操作与释放互斥。BASS 队列会自动移除播完的源，句柄仍由本模块释放。
        unsafe {
            match action {
                Action::Play { target } => {
                    match (api.active)(handle) {
                        DETACHED => self.add(handle, false)?,
                        PAUSED => {
                            if (api.source_flags)(handle, 0, SOURCE_PAUSE) == u32::MAX {
                                return Err(api.failure("无法继续播放"));
                            }
                        }
                        _ => {} // 原生排队的下一首可能已经开始输出，保留位置和缓冲。
                    }
                    if let Some(output) = &mut playback.output {
                        return output.route(api, self.mixer, target);
                    }
                }
                Action::Output { target } => {
                    if playback.has_audio(api) {
                        if let Some(output) = &mut playback.output {
                            return output.route(api, self.mixer, target);
                        }
                    }
                }
                Action::Pause => {
                    if (api.active)(handle) != DETACHED {
                        (api.source_flags)(handle, SOURCE_PAUSE, SOURCE_PAUSE);
                    }
                    playback.release_if_idle(api)?;
                }
                Action::Queue { previous } => {
                    let &current = playback.streams.get(&previous).ok_or("当前歌曲已释放")?;
                    if (api.active)(current) != PLAYING || (api.active)(handle) != DETACHED {
                        return Err("当前歌曲已切换".into());
                    }
                    self.add(handle, true)?;
                }
                Action::CancelQueue => {
                    (api.remove)(handle);
                    (api.seek)(handle, 0, 0);
                    playback.release_if_idle(api)?;
                }
                Action::Seek { position } => {
                    let offset = (api.bytes)(handle, position.max(0.));
                    let ok = if (api.active)(handle) == DETACHED {
                        (api.seek)(handle, offset, 0)
                    } else {
                        (api.source_seek)(handle, offset, POSITION_RESET_MIXER)
                    };
                    if ok == 0 {
                        return Err(api.failure("无法跳转到指定位置"));
                    }
                }
                Action::Gain { value, ms } => {
                    let gain = value.clamp(0., 2.);
                    if ms == 0 {
                        (api.set)(handle, VOLUME, gain);
                    } else {
                        (api.slide)(handle, VOLUME, gain, ms.min(60_000));
                    }
                }
                Action::Eq { gains } => {
                    *GAINS.lock().unwrap_or_else(|e| e.into_inner()) =
                        gains.map(|g| g.clamp(-12., 12.));
                }
                Action::Status => {
                    let state = (api.active)(handle);
                    let ended = matches!(state, STOPPED | DETACHED);
                    let idle = ended && !playback.has_audio(api);
                    let mut status = json!({ "ended": ended, "stalled": state == STALLED });
                    let pos = if let Some(output) = &mut playback.output {
                        output.status(api, self.mixer, idle, &mut status)?;
                        output.position(api, handle)
                    } else {
                        (api.position)(handle, 0)
                    };
                    let seconds = (pos != u64::MAX).then(|| (api.seconds)(handle, pos));
                    status["position"] = json!(seconds);
                    return Ok(status);
                }
                Action::Unload => {
                    playback.streams.remove(&id);
                    (api.close)(handle);
                    playback.release_if_idle(api)?;
                }
            }
        }
        Ok(Value::Null)
    }
}

fn proxy_url(source: &str) -> Result<CString, String> {
    let query = source
        .strip_prefix("/audio-proxy?")
        .ok_or("无效的音频地址")?;
    if !query.bytes().all(|b| b.is_ascii_graphic()) || query.contains('#') {
        return Err("无效的音频参数".into());
    }
    CString::new(format!("http://127.0.0.1:27232/audio-proxy?{query}")).map_err(|e| e.to_string())
}

pub(super) fn execute(request: Request) -> Result<Value, String> {
    let generation = GENERATION.load(Ordering::Acquire);
    let engine = ENGINE
        .get_or_init(|| Engine::new(&resource_dir()?, false))
        .as_ref()
        .map_err(Clone::clone)?;
    match request {
        Request::Devices => Ok(output::devices(&engine.api)),
        Request::Open { source } => engine.open(&source, generation),
        Request::Control { id, action } => engine.control(id, action),
    }
}

pub fn reset() {
    GENERATION.fetch_add(1, Ordering::AcqRel);
    background::cancel();
    if let Some(Ok(engine)) = ENGINE.get() {
        let mut playback = engine.playback.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(output) = &mut playback.output {
            let _ = output.close(&engine.api);
        }
        for (_, handle) in playback.streams.drain() {
            unsafe { (engine.api.close)(handle) };
        }
    }
}

pub fn shutdown() {
    reset();
    if let Some(Ok(engine)) = ENGINE.get() {
        unsafe { (engine.api.notify)(None, 0) };
    }
}
