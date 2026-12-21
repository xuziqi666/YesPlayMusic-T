//! 单一 WASAPI 输出端点拉取 BASS 浮点解码混音器，共享与独占共用同一套源和队列。

use super::{session, Api, RATE};
use serde::Deserialize;
use serde_json::{json, Value};
use std::ffi::{c_char, CStr};
use std::ptr::null_mut;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

const ENABLED: u32 = 1;
const DEFAULT: u32 = 2;
const INPUT: u32 = 16;
const LOOPBACK: u32 = 8;
const EXCLUSIVE: u32 = 1;
const EVENT: u32 = 16;
const WASAPIPROC_BASS: usize = usize::MAX;
const DEFAULT_DEVICE: &str = "default";
const FALLBACK: &str = "音频设备不可用，已切换至系统默认设备";

#[repr(C)]
#[derive(Default)]
pub(super) struct DeviceInfo {
    name: *const c_char,
    id: *const c_char,
    kind: u32,
    flags: u32,
    min_period: f32,
    default_period: f32,
    mix_rate: u32,
    mix_channels: u32,
}

#[repr(C)]
#[derive(Default)]
pub(super) struct Info {
    flags: u32,
    rate: u32,
    channels: u32,
    format: u32,
    buffer_bytes: u32,
    max_volume: f32,
    min_volume: f32,
    volume_step: f32,
}

struct Device {
    index: u32,
    id: String,
    name: String,
    default: bool,
}

fn outputs(api: &Api) -> Vec<Device> {
    let mut result = Vec::new();
    for index in 0.. {
        let mut info = DeviceInfo::default();
        if unsafe { (api.device_info)(index, &mut info) } == 0 {
            break;
        }
        if info.flags & (ENABLED | INPUT | LOOPBACK) != ENABLED
            || info.id.is_null()
            || info.name.is_null()
        {
            continue;
        }
        // BASS_CONFIG_UNICODE 已启用，立即复制 DLL 持有的 UTF-8 字符串。
        let id = unsafe { CStr::from_ptr(info.id) }
            .to_string_lossy()
            .into_owned();
        let name = unsafe { CStr::from_ptr(info.name) }
            .to_string_lossy()
            .into_owned();
        if !id.is_empty() && !name.is_empty() {
            result.push(Device {
                index,
                id,
                name,
                default: info.flags & DEFAULT != 0,
            });
        }
    }
    result
}

pub(super) fn devices(api: &Api) -> Value {
    Value::Array(
        outputs(api)
            .into_iter()
            .map(|d| json!({ "deviceId": format!("wasapi:{}", d.id), "label": d.name }))
            .collect(),
    )
}

#[derive(Clone, Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(default)]
pub(crate) struct Target {
    device: String,
    exclusive: bool,
}

impl Default for Target {
    fn default() -> Self {
        Self {
            device: DEFAULT_DEVICE.to_owned(),
            exclusive: false,
        }
    }
}

impl Target {
    fn resolve<'a>(&self, devices: &'a [Device]) -> Option<&'a Device> {
        if self.device == DEFAULT_DEVICE {
            return devices.iter().find(|d| d.default);
        }
        let id = self.device.strip_prefix("wasapi:")?;
        devices.iter().find(|d| d.id.eq_ignore_ascii_case(id))
    }
}

// 回调可能来自驱动线程。通知控制线程重新检查端点，避免在回调内切换设备。
static DEVICE_CHANGES: AtomicU32 = AtomicU32::new(0);
pub(super) type Notify = unsafe extern "system" fn(u32, u32, usize);

unsafe extern "system" fn changed(event: u32, _: u32, _: usize) {
    if matches!(event, 0..=2 | 0x100) {
        DEVICE_CHANGES.fetch_add(1, Ordering::Release);
        super::background::wake();
    }
}

struct Active {
    index: u32,
    target: Target,
    drain_until: Option<Instant>,
}

pub(super) struct Output {
    active: Option<Active>,
    revision: u32,
    notifications: bool,
}

impl Output {
    pub(super) fn new(api: &Api) -> Self {
        Self {
            active: None,
            revision: DEVICE_CHANGES.load(Ordering::Acquire),
            notifications: unsafe { (api.notify)(Some(changed), 0) != 0 },
        }
    }

    pub(super) fn close(&mut self, api: &Api) -> Result<(), String> {
        let Some(active) = &self.active else {
            return Ok(());
        };
        // Tauri 的不同控制命令可能在不同线程上执行。WASAPI 设备选择是线程局部的。
        unsafe {
            if (api.set_device)(active.index) != 0 {
                (api.stop)(1);
                if (api.free_output)() == 0 && (api.error)() != 8 {
                    return Err(api.failure("无法释放音频设备"));
                }
            } else if !matches!((api.error)(), 8 | 23) {
                return Err(api.failure("无法切换音频设备"));
            }
        }
        self.active = None;
        Ok(())
    }

    fn start(
        &mut self,
        api: &Api,
        mixer: u32,
        device: &Device,
        target: &Target,
    ) -> Result<(), String> {
        if target.exclusive {
            let endpoint = session::available_endpoint(Some(&device.id))?;
            if !endpoint.eq_ignore_ascii_case(&device.id) {
                return Err("音频设备已变更".into());
            }
            if unsafe { (api.check_format)(device.index, RATE, 2, EXCLUSIVE) } == u32::MAX {
                return Err("设备不支持 48 kHz 双声道独占".into());
            }
        }
        if let Some(active) = &mut self.active {
            if active.index == device.index
                && active.target.exclusive == target.exclusive
                && unsafe { (api.set_device)(active.index) != 0 && (api.started)() != 0 }
            {
                active.target = target.clone();
                active.drain_until = None;
                return Ok(());
            }
        }
        self.close(api)?;
        let flags = if target.exclusive { EXCLUSIVE } else { 0 };
        // WASAPIPROC_BASS 以 user 参数传入解码句柄，采样率和声道数由混音器决定。
        let init = |mode, buffer| unsafe {
            (api.init_output)(
                device.index as i32,
                0,
                0,
                mode,
                buffer,
                0.,
                WASAPIPROC_BASS,
                mixer as usize,
            ) != 0
        };
        if !init(flags | EVENT, 0.03) && !init(flags, 0.06) {
            return Err(api.failure("无法初始化 WASAPI 音频设备"));
        }
        self.active = Some(Active {
            index: device.index,
            target: target.clone(),
            drain_until: None,
        });
        let mut info = Info::default();
        if unsafe { (api.output_info)(&mut info) } == 0
            || info.flags & EXCLUSIVE != flags
            || info.rate != RATE
            || info.channels != 2
            || unsafe { (api.start)() } == 0
        {
            self.close(api)?;
            return Err("无法启动所选音频输出".into());
        }
        Ok(())
    }

    pub(super) fn route(
        &mut self,
        api: &Api,
        mixer: u32,
        mut target: Target,
    ) -> Result<Value, String> {
        let revision = DEVICE_CHANGES.load(Ordering::Acquire);
        if let Some(active) = &mut self.active {
            if target == active.target
                && revision == self.revision
                && self.notifications
                && unsafe { (api.set_device)(active.index) != 0 && (api.started)() != 0 }
            {
                active.drain_until = None;
                return Ok(self.summary(None));
            }
        }
        self.revision = revision;
        let devices = outputs(api);
        let mut warning = None;
        if target.resolve(&devices).is_none() {
            target = Target::default();
            warning = Some(FALLBACK.to_owned());
        }
        let device = target.resolve(&devices).ok_or("找不到可用的音频输出设备")?;
        if target.exclusive {
            match self.start(api, mixer, device, &target) {
                Ok(()) => return Ok(self.summary(None)),
                Err(reason) => {
                    warning = Some(format!("{reason}，已切换到共享播放"));
                    target.exclusive = false;
                }
            }
        }
        if let Err(reason) = self.start(api, mixer, device, &target) {
            if target.device == DEFAULT_DEVICE {
                return Err(reason);
            }
            let fallback = Target::default();
            let default = fallback.resolve(&devices).ok_or(reason)?;
            self.start(api, mixer, default, &fallback)?;
            warning = Some(FALLBACK.to_owned());
        }
        Ok(self.summary(warning))
    }

    fn summary(&self, warning: Option<String>) -> Value {
        let mut result = if let Some(active) = &self.active {
            json!({"device": active.target.device, "exclusive": active.target.exclusive})
        } else {
            json!({"device": DEFAULT_DEVICE, "exclusive": false})
        };
        if let Some(text) = warning {
            result["warning"] = Value::String(text);
        }
        result
    }

    fn delay_bytes(&self, api: &Api) -> u32 {
        let Some(active) = &self.active else { return 0 };
        unsafe {
            if (api.set_device)(active.index) == 0 {
                return 0;
            }
            match (api.buffered)(null_mut(), 0) {
                u32::MAX => 0,
                bytes => bytes,
            }
        }
    }

    pub(super) fn position(&self, api: &Api, handle: u32) -> u64 {
        let delay = self.delay_bytes(api);
        unsafe {
            if delay != 0 {
                let pos = (api.delayed_position)(handle, 0, delay);
                if pos != u64::MAX {
                    return pos;
                }
            }
            (api.position)(handle, 0)
        }
    }

    pub(super) fn status(
        &mut self,
        api: &Api,
        mixer: u32,
        idle: bool,
        status: &mut Value,
    ) -> Result<(), String> {
        let mut summary = self.summary(None);
        if let Some(active) = &mut self.active {
            if idle {
                // 混音器在交给设备最后一帧时就报告结束，等已提交的 PCM 播完再释放独占。
                let now = Instant::now();
                let until = active.drain_until.unwrap_or_else(|| {
                    let seconds = self.delay_bytes(api) as f64 / (RATE * 2 * 4) as f64;
                    now + Duration::from_secs_f64(seconds.min(0.5))
                });
                if until > now {
                    self.active.as_mut().unwrap().drain_until = Some(until);
                    status["ended"] = json!(false);
                    status["drainMs"] = json!((until - now).as_millis() + 1);
                } else {
                    self.close(api)?;
                    summary = self.summary(None);
                }
            } else {
                // 后续音轨接续输出时，前一首的缓冲排空截止时间已经失效。
                active.drain_until = None;
                let revision = DEVICE_CHANGES.load(Ordering::Acquire);
                let running =
                    unsafe { (api.set_device)(active.index) != 0 && (api.started)() != 0 };
                if !running || revision != self.revision || !self.notifications {
                    let target = active.target.clone();
                    let unchanged = running
                        && target
                            .resolve(&outputs(api))
                            .is_some_and(|d| d.index == active.index);
                    self.revision = revision;
                    if !unchanged {
                        self.close(api)?;
                        summary = self.route(api, mixer, Target::default())?;
                        summary["warning"] = json!("音频设备已变更，已恢复默认设备共享输出");
                    }
                }
            }
        }
        if let (Some(data), Value::Object(fields)) = (status.as_object_mut(), summary) {
            data.extend(fields);
        }
        Ok(())
    }
}
