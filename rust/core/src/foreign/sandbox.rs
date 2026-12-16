// What keeps the archive reader (reader.rs) apart from the rest of the computer.
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::process::{Child, Command};

use windows::core::{w, Result};
use windows::Win32::Foundation::{CloseHandle, LocalFree, HANDLE, HLOCAL};
use windows::Win32::Security::Authorization::ConvertStringSidToSidW;
use windows::Win32::Security::{
    GetLengthSid, SetTokenInformation, TokenIntegrityLevel, PSID, SID_AND_ATTRIBUTES, TOKEN_ADJUST_DEFAULT,
    TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicUIRestrictions, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECTINFOCLASS, JOBOBJECT_BASIC_UI_RESTRICTIONS,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
    JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
    JOB_OBJECT_UILIMIT,
};
use windows::Win32::System::SystemServices::SE_GROUP_INTEGRITY;
use windows::Win32::System::Threading::{
    GetCurrentProcess, OpenProcessToken, ProcessDynamicCodePolicy, SetProcessMitigationPolicy, CREATE_NO_WINDOW,
};

// The archive (up to 512 MiB), one page and the decoder's window.
const MAX_MEMORY: usize = 2 * 1024 * 1024 * 1024;

pub fn without_window(command: &mut Command) {
    command.creation_flags(CREATE_NO_WINDOW.0);
}

/// The process may not start others, use more than MAX_MEMORY, reach other windows or the clipboard, or outlive this
/// program.
pub struct Job(HANDLE);

unsafe impl Send for Job {}
unsafe impl Sync for Job {}

impl Job {
    pub fn around(process: &Child) -> Result<Self> {
        unsafe {
            let job = Job(CreateJobObjectW(None, None)?);
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
                | JOB_OBJECT_LIMIT_PROCESS_MEMORY
                | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
            limits.BasicLimitInformation.ActiveProcessLimit = 1;
            limits.ProcessMemoryLimit = MAX_MEMORY;
            job.set(JobObjectExtendedLimitInformation, &limits)?;
            // Every restriction winnt.h names (JOB_OBJECT_UILIMIT_ALL).
            let windows = JOBOBJECT_BASIC_UI_RESTRICTIONS { UIRestrictionsClass: JOB_OBJECT_UILIMIT(0xff) };
            job.set(JobObjectBasicUIRestrictions, &windows)?;
            AssignProcessToJobObject(job.0, HANDLE(process.as_raw_handle()))?;
            Ok(job)
        }
    }

    unsafe fn set<T>(&self, kind: JOBOBJECTINFOCLASS, value: &T) -> Result<()> {
        SetInformationJobObject(self.0, kind, (value as *const T).cast(), std::mem::size_of::<T>() as u32)
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

/// Lowers this process to Windows' lowest integrity level, for good: it can no longer change files, the registry or
/// other programs of the user. New machine code is refused too.
pub fn drop_rights() -> Result<()> {
    unsafe {
        let no_new_code = 1u32;
        SetProcessMitigationPolicy(ProcessDynamicCodePolicy, (&raw const no_new_code).cast(), 4)?;
        let mut untrusted = PSID::default();
        ConvertStringSidToSidW(w!("S-1-16-0"), &mut untrusted)?;
        let mut token = HANDLE::default();
        let opened = OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_DEFAULT | TOKEN_QUERY, &mut token);
        let result = opened.and_then(|()| {
            let label = TOKEN_MANDATORY_LABEL {
                Label: SID_AND_ATTRIBUTES { Sid: untrusted, Attributes: SE_GROUP_INTEGRITY as u32 },
            };
            let size = std::mem::size_of_val(&label) as u32 + GetLengthSid(untrusted);
            let result = SetTokenInformation(token, TokenIntegrityLevel, (&raw const label).cast(), size);
            let _ = CloseHandle(token);
            result
        });
        let _ = LocalFree(Some(HLOCAL(untrusted.0)));
        result
    }
}

#[cfg(test)]
mod tests {
    // The only test in this program: it changes the whole process.
    #[test]
    fn a_process_without_rights_cannot_write() {
        // One name, because it cannot be deleted afterwards.
        let file = std::env::temp_dir().join("morph-core-rights");
        std::fs::write(&file, "before").unwrap();
        super::drop_rights().unwrap();
        assert!(std::fs::write(&file, "after").is_err());
        assert!(std::fs::write(file.with_extension("new"), "after").is_err());
        assert!(std::fs::remove_file(&file).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "before");
    }
}
