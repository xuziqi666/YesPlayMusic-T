//! 仅在申请 WASAPI 独占前检查目标播放设备和同一设备上的活动会话。

use windows::{
    core::{Interface, HSTRING},
    Win32::{
        Foundation::{RPC_E_CHANGED_MODE, S_OK},
        Media::Audio::{
            eMultimedia, eRender, AudioSessionStateActive, IAudioSessionControl2,
            IAudioSessionManager2, IMMDeviceEnumerator, IMMEndpoint, MMDeviceEnumerator,
            DEVICE_STATE_ACTIVE,
        },
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
            COINIT_MULTITHREADED,
        },
    },
};

const CHECK_FAILED: &str = "无法确认音频设备是否空闲";
const NO_DEVICE: &str = "找不到所选音频输出设备";
const BUSY: &str = "其他应用正在使用此音频设备";

struct ComScope;

impl Drop for ComScope {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

pub(super) fn available_endpoint(endpoint: Option<&str>) -> Result<String, String> {
    // S_OK 和 S_FALSE 都要配对释放。已有 STA 时沿用调用线程的 COM 环境。
    let initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let _com = if initialized.is_ok() {
        Some(ComScope)
    } else if initialized == RPC_E_CHANGED_MODE {
        None
    } else {
        return Err(CHECK_FAILED.into());
    };

    // 所有接口均在本线程内使用并先于 _com 释放。返回设备 ID，避免索引随热插拔变化。
    unsafe {
        let devices: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|_| CHECK_FAILED)?;
        let endpoint = match endpoint {
            Some(id) if id.trim().is_empty() || id.contains('\0') => return Err(NO_DEVICE.into()),
            Some(id) => devices.GetDevice(&HSTRING::from(id)),
            None => devices.GetDefaultAudioEndpoint(eRender, eMultimedia),
        }
        .map_err(|_| NO_DEVICE)?;
        let target: IMMEndpoint = endpoint.cast().map_err(|_| CHECK_FAILED)?;
        if target.GetDataFlow().map_err(|_| CHECK_FAILED)? != eRender {
            return Err(NO_DEVICE.into());
        }
        if endpoint.GetState().map_err(|_| CHECK_FAILED)? != DEVICE_STATE_ACTIVE {
            return Err(NO_DEVICE.into());
        }
        let manager: IAudioSessionManager2 = endpoint
            .Activate(CLSCTX_ALL, None)
            .map_err(|_| CHECK_FAILED)?;
        let sessions = manager.GetSessionEnumerator().map_err(|_| CHECK_FAILED)?;
        let count = sessions.GetCount().map_err(|_| CHECK_FAILED)?;
        for index in 0..count {
            let session = sessions.GetSession(index).map_err(|_| CHECK_FAILED)?;
            if session.GetState().map_err(|_| CHECK_FAILED)? != AudioSessionStateActive {
                continue;
            }
            let control: IAudioSessionControl2 = session.cast().map_err(|_| CHECK_FAILED)?;
            // windows 0.58 的 GetProcessId 包装会吞掉多进程会话的非零成功码。
            // 仅 S_OK 且 PID 精确匹配时，才可以认定该活动会话由本进程独享。
            let mut pid = 0;
            let status = (control.vtable().GetProcessId)(control.as_raw(), &mut pid);
            if status.is_err() {
                return Err(CHECK_FAILED.into());
            }
            if status != S_OK || pid != std::process::id() {
                return Err(BUSY.into());
            }
        }

        let raw_id = endpoint.GetId().map_err(|_| CHECK_FAILED)?;
        if raw_id.is_null() {
            return Err(NO_DEVICE.into());
        }
        let id = raw_id.to_string();
        CoTaskMemFree(Some(raw_id.as_ptr().cast()));
        let id = id.map_err(|_| CHECK_FAILED)?;
        if id.trim().is_empty() {
            return Err(NO_DEVICE.into());
        }
        Ok(id)
    }
}
