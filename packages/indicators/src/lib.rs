use serde_json::{json, Value};

mod generated;
pub use generated::{default_lookback, dispatch, TOOL_COUNT};

#[no_mangle]
pub extern "C" fn indicators_alloc(len: usize) -> *mut u8 {
    let mut buf = vec![0_u8; len].into_boxed_slice();
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[no_mangle]
pub extern "C" fn indicators_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 {
        unsafe {
            let _ = Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len));
        }
    }
}

fn pack_str(s: String) -> u64 {
    let mut bytes = s.into_bytes().into_boxed_slice();
    let len = bytes.len();
    let ptr = bytes.as_mut_ptr();
    std::mem::forget(bytes);
    ((ptr as u64) << 32) | (len as u64)
}

unsafe fn read_str<'a>(ptr: *const u8, len: usize) -> Result<&'a str, String> {
    if len == 0 {
        return Ok("");
    }
    let slice = std::slice::from_raw_parts(ptr, len);
    std::str::from_utf8(slice).map_err(|e| format!("invalid UTF-8: {e}"))
}

pub fn call_json(tool: &str, input_json: &str) -> String {
    let parsed: Result<Value, _> = serde_json::from_str(input_json);
    match parsed {
        Ok(val) => match dispatch(tool, &val) {
            Ok(out) => json!({ "ok": out }).to_string(),
            Err(msg) => json!({ "error": { "kind": "refused", "message": msg } }).to_string(),
        },
        Err(e) => json!({ "error": { "kind": "refused", "message": format!("invalid input JSON: {e}") } }).to_string(),
    }
}

#[no_mangle]
pub extern "C" fn indicators_call(
    tool_ptr: *const u8,
    tool_len: usize,
    input_ptr: *const u8,
    input_len: usize,
) -> u64 {
    let out = match unsafe { (read_str(tool_ptr, tool_len), read_str(input_ptr, input_len)) } {
        (Ok(tool), Ok(input)) => call_json(tool, input),
        (Err(e), _) | (_, Err(e)) => json!({ "error": { "kind": "refused", "message": e } }).to_string(),
    };
    pack_str(out)
}
