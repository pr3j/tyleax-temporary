//! Best-effort debugger detection. Read this comment before using it.
//!
//! A competent reverse engineer defeats every technique here - debugger
//! hiding, ptrace-scope tricks, and hardware breakpoints (which some of
//! these checks don't even see) are well-documented countermeasures. This
//! is a speed bump, not a wall. Its actual job is to make the "attach a
//! debugger and single-step through it" approach annoying enough that it's
//! not the first thing someone reaches for - combined with the
//! protected-payload mechanism (protected.rs), which doesn't care whether
//! a debugger is attached because it's not a boolean check to begin with.
//!
//! Suggested use: call this occasionally in places that would be annoying
//! to hook (not just once at startup - see the "scatter checks" note in
//! client-rust/README.md), and on a positive detection, don't crash loudly
//! or print "DEBUGGER DETECTED" (that just tells the attacker where to look
//! next) - quietly behave as if the license were invalid instead.

/// Linux: reads /proc/self/status and checks TracerPid. This is std-only,
/// no unsafe code, and reliably correct against ptrace-based debuggers
/// (gdb, lldb-on-Linux) that don't specifically evade it - which most
/// casual attempts don't.
#[cfg(target_os = "linux")]
pub fn is_being_debugged() -> bool {
    let Ok(status) = std::fs::read_to_string("/proc/self/status") else {
        return false; // can't read it - fail open, don't break the app over this
    };
    for line in status.lines() {
        if let Some(value) = line.strip_prefix("TracerPid:") {
            if let Ok(pid) = value.trim().parse::<u32>() {
                return pid != 0;
            }
        }
    }
    false
}

/// Windows: IsDebuggerPresent() from kernel32.dll. This is a single,
/// well-known, zero-argument extern function - about as low-risk as FFI
/// gets, but still unverified since this crate couldn't be compiled in the
/// environment it was written in. Test this specifically on Windows before
/// relying on it.
#[cfg(target_os = "windows")]
pub fn is_being_debugged() -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn IsDebuggerPresent() -> i32;
    }
    unsafe { IsDebuggerPresent() != 0 }
}

/// macOS: not implemented here. The correct approach (sysctl with
/// CTL_KERN/KERN_PROC/KERN_PROC_PID, checking the P_TRACED flag in the
/// returned kinfo_proc) requires unsafe FFI with a struct layout that has
/// to match the OS exactly - the wrong layout doesn't just fail, it's
/// undefined behavior. Writing that blind, with no way to compile or test
/// it, is worse than not having the check: a working Linux/Windows check
/// plus an honest "not implemented" beats a maybe-broken macOS check that
/// could crash a real customer's app. Use the `libc` crate's `sysctl`
/// binding and test it for real if you want this on macOS.
#[cfg(target_os = "macos")]
pub fn is_being_debugged() -> bool {
    false
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
pub fn is_being_debugged() -> bool {
    false
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    #[test]
    fn does_not_false_positive_under_normal_test_run() {
// `cargo test` itself isn't a debugger, so this should be false -
// if it's ever true here, something's wrong with the TracerPid
// parsing, not with the test environment.
        assert!(!is_being_debugged());
    }
}
