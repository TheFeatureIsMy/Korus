use std::collections::VecDeque;
use std::io::Write;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;
use std::slice;
use std::str;
use std::sync::{Arc, Condvar, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::{Command, Input, PROTOCOL_VERSION, parse_input_line, run_monitor};

const MAX_FRAME_BYTES: u64 = 64 * 1024 * 1024;

struct Shared {
    state: Mutex<SharedState>,
    condvar: Condvar,
}

struct SharedState {
    lines: VecDeque<String>,
    finished: bool,
    sender: Option<mpsc::Sender<Input>>,
}

struct QueueWriter {
    shared: Arc<Shared>,
    buffer: Vec<u8>,
}

impl Write for QueueWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let mut rest = buf;
        while let Some(pos) = rest.iter().position(|&byte| byte == b'\n') {
            self.buffer.extend_from_slice(&rest[..pos]);
            let line_bytes = std::mem::take(&mut self.buffer);
            if let Ok(line) = String::from_utf8(line_bytes) {
                let mut state = self
                    .shared
                    .state
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                state.lines.push_back(line);
                self.shared.condvar.notify_all();
            }
            rest = &rest[pos + 1..];
        }
        self.buffer.extend_from_slice(rest);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

struct Instance {
    shared: Arc<Shared>,
    handle: Option<JoinHandle<()>>,
}

static LIFECYCLE: Mutex<()> = Mutex::new(());
static INSTANCE: Mutex<Option<Instance>> = Mutex::new(None);

fn stop_instance(mut instance: Instance) {
    {
        let mut state = instance
            .shared
            .state
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(sender) = state.sender.take() {
            let _ = sender.send(Input::Command(Command::Shutdown {
                version: PROTOCOL_VERSION,
            }));
            drop(sender);
        }
        instance.shared.condvar.notify_all();
    }
    if let Some(handle) = instance.handle.take() {
        let _ = handle.join();
    }
}

// In-process transport for hosts that cannot spawn a standalone executable (e.g. endpoint
// security allowlisting). No C-to-JS callbacks: callers push NDJSON commands and poll lines.
#[unsafe(no_mangle)]
pub extern "C" fn korus_rm_start() -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        let _lifecycle = LIFECYCLE.lock().unwrap_or_else(|error| error.into_inner());
        let previous = {
            let mut slot = INSTANCE.lock().unwrap_or_else(|error| error.into_inner());
            slot.take()
        };
        if let Some(previous) = previous {
            stop_instance(previous);
        }

        let (sender, receiver) = mpsc::channel::<Input>();
        let shared = Arc::new(Shared {
            state: Mutex::new(SharedState {
                lines: VecDeque::new(),
                finished: false,
                sender: Some(sender),
            }),
            condvar: Condvar::new(),
        });
        let thread_shared = Arc::clone(&shared);
        let handle = thread::spawn(move || {
            let writer = QueueWriter {
                shared: Arc::clone(&thread_shared),
                buffer: Vec::new(),
            };
            let _ = run_monitor(writer, receiver);
            let mut state = thread_shared
                .state
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            state.finished = true;
            state.sender = None;
            thread_shared.condvar.notify_all();
        });
        let mut slot = INSTANCE.lock().unwrap_or_else(|error| error.into_inner());
        *slot = Some(Instance {
            shared,
            handle: Some(handle),
        });
        0
    }))
    .unwrap_or(-1)
}

#[unsafe(no_mangle)]
pub extern "C" fn korus_rm_send(ptr: *const u8, len: u64) -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        if ptr.is_null() || len == 0 || len > MAX_FRAME_BYTES {
            return -1;
        }
        // SAFETY: caller passes a valid buffer of `len` bytes for the duration of this call.
        let bytes = unsafe { slice::from_raw_parts(ptr, len as usize) };
        let Ok(text) = str::from_utf8(bytes) else {
            return -1;
        };
        let sender = {
            let slot = INSTANCE.lock().unwrap_or_else(|error| error.into_inner());
            slot.as_ref().and_then(|instance| {
                instance
                    .shared
                    .state
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .sender
                    .clone()
            })
        };
        match sender {
            Some(sender) => match parse_input_line(text) {
                Some(input) => sender.send(input).map(|()| 0).unwrap_or(-1),
                None => 0,
            },
            None => -1,
        }
    }))
    .unwrap_or(-1)
}

#[unsafe(no_mangle)]
pub extern "C" fn korus_rm_next(timeout_ms: u64, out_buf: *mut u8, out_len: u64) -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        if out_buf.is_null() || out_len < 2 {
            return -2;
        }
        let shared = {
            let slot = INSTANCE.lock().unwrap_or_else(|error| error.into_inner());
            match slot.as_ref() {
                Some(instance) => Arc::clone(&instance.shared),
                None => return -1,
            }
        };
        let deadline = Instant::now() + Duration::from_millis(timeout_ms.min(60_000));
        let mut guard = shared
            .state
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        loop {
            if let Some(line) = guard.lines.front() {
                let bytes = line.as_bytes();
                let max_capacity = out_len.min(i32::MAX as u64);
                if bytes.len() as u64 >= max_capacity {
                    return -2;
                }
                // SAFETY: bounds checked against `out_len` above; `out_buf` is caller-owned.
                unsafe {
                    ptr::copy_nonoverlapping(bytes.as_ptr(), out_buf, bytes.len());
                    *out_buf.add(bytes.len()) = 0;
                }
                let written = bytes.len() as i32;
                let _ = guard.lines.pop_front();
                return written;
            }
            if guard.finished {
                return -1;
            }
            let now = Instant::now();
            if now >= deadline {
                return 0;
            }
            let remaining = deadline.saturating_duration_since(now);
            let (next_guard, wait) = shared
                .condvar
                .wait_timeout(guard, remaining)
                .unwrap_or_else(|error| error.into_inner());
            guard = next_guard;
            if wait.timed_out() && guard.lines.is_empty() {
                return 0;
            }
        }
    }))
    .unwrap_or(-1)
}

#[unsafe(no_mangle)]
pub extern "C" fn korus_rm_stop() -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        let _lifecycle = LIFECYCLE.lock().unwrap_or_else(|error| error.into_inner());
        let instance = {
            let mut slot = INSTANCE.lock().unwrap_or_else(|error| error.into_inner());
            slot.take()
        };
        if let Some(instance) = instance {
            stop_instance(instance);
        }
        0
    }))
    .unwrap_or(-1)
}

#[cfg(test)]
mod tests {
    use super::*;

    static TEST_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn start_replaces_running_instance_and_preserves_oversized_lines() {
        let _guard = TEST_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        assert_eq!(korus_rm_start(), 0);

        // Buffer too small must return -2 without dropping the hello event.
        let mut tiny = [0u8; 8];
        assert_eq!(korus_rm_next(2_000, tiny.as_mut_ptr(), tiny.len() as u64), -2);

        let mut large = vec![0u8; 64 * 1024];
        let count = korus_rm_next(2_000, large.as_mut_ptr(), large.len() as u64);
        assert!(count > 0);
        let hello = str::from_utf8(&large[..count as usize]).expect("valid utf8");
        assert!(hello.contains("\"type\":\"hello\""));

        // Calling start again cleanly restarts and emits a fresh hello.
        assert_eq!(korus_rm_start(), 0);
        let second = korus_rm_next(2_000, large.as_mut_ptr(), large.len() as u64);
        assert!(second > 0);
        let second_hello = str::from_utf8(&large[..second as usize]).expect("valid utf8");
        assert!(second_hello.contains("\"type\":\"hello\""));

        // Stopping wakes a blocked poller immediately.
        let poller = thread::spawn(|| {
            let mut buf = vec![0u8; 64 * 1024];
            korus_rm_next(10_000, buf.as_mut_ptr(), buf.len() as u64)
        });
        thread::sleep(Duration::from_millis(50));
        let started = Instant::now();
        assert_eq!(korus_rm_stop(), 0);
        assert_eq!(poller.join().expect("poller joined"), -1);
        assert!(started.elapsed() < Duration::from_secs(2));
    }
}
