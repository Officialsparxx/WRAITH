//! The file-only windows share one fixed, read-only IPC response.
//! No IPC argument can select a file. Read one explicit argument at startup.
//! PID 00 and Mode 03 are limited to 512 bytes. A snapshot allows 4096.
use serde::Serialize;
use std::{
    ffi::OsString,
    fs,
    io::Read,
    path::{Component, Path},
};

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Payload {
    Probe {
        text: String,
    },
    Fixture {
        text: String,
    },
    Snapshot {
        text: String,
        synthetic: bool,
    },
    Codes {
        text: String,
        synthetic: bool,
    },
    Invalid,
    #[serde(rename = "invalidCodes")]
    InvalidCodes,
    #[serde(rename = "invalidSnapshot")]
    InvalidSnapshot,
}
pub struct Startup(pub Option<Payload>);

#[derive(Clone, Copy, PartialEq)]
enum Review {
    Pid00,
    Snapshot,
    Codes,
}

#[tauri::command]
pub fn pid00_startup(state: tauri::State<'_, Startup>) -> Option<Payload> {
    state.inner().0.clone()
}

impl Startup {
    pub fn read(mut args: impl Iterator<Item = OsString>) -> Self {
        let mode = match args.next().as_deref().and_then(std::ffi::OsStr::to_str) {
            Some("--review-snapshot") => Review::Snapshot,
            Some("--review-codes") => Review::Codes,
            Some("--review-pid00") => Review::Pid00,
            _ => return Self(None),
        };
        let payload = match (args.next(), args.next()) {
            (Some(path), None) => load(Path::new(&path), mode),
            _ => None,
        };
        // Even invalid input stays in the isolated viewer.
        Self(Some(payload.unwrap_or(match mode {
            Review::Snapshot => Payload::InvalidSnapshot,
            Review::Codes => Payload::InvalidCodes,
            Review::Pid00 => Payload::Invalid,
        })))
    }
}

fn allowed_name(name: &str) -> bool {
    let base = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    let device_number = base
        .strip_prefix("COM")
        .or_else(|| base.strip_prefix("LPT"));
    !name.contains([':', '\\', '/'])
        && !name.ends_with([' ', '.'])
        && !name.chars().any(char::is_control)
        && !matches!(
            base.as_str(),
            "NUL" | "AUX" | "PRN" | "CON" | "CONIN$" | "CONOUT$" | "CLOCK$"
        )
        && !device_number.is_some_and(|n| !n.is_empty() && n.chars().all(char::is_numeric))
}

fn local(path: &Path) -> bool {
    if !path.is_absolute() {
        return false;
    }
    #[cfg(windows)]
    if !matches!(path.components().next(), Some(Component::Prefix(prefix))
        if matches!(prefix.kind(),std::path::Prefix::Disk(_)))
    {
        return false;
    }
    path.components().all(|component| match component {
        Component::Normal(name) => name.to_str().is_some_and(allowed_name),
        Component::RootDir | Component::Prefix(_) => true,
        _ => false,
    })
}

fn load(path: &Path, mode: Review) -> Option<Payload> {
    if !local(path) {
        return None;
    }
    let file = path.file_name()?.to_str()?.to_ascii_lowercase();
    let probe = file.ends_with(".probe.txt");
    let tsv = mode != Review::Pid00;
    let limit = match mode {
        Review::Snapshot if file.ends_with(".snapshot.tsv") => 4096,
        Review::Codes if file.ends_with(".codes.tsv") => 512,
        Review::Pid00 if probe || file.ends_with(".fixture.txt") => 512,
        _ => return None,
    };
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || !(1..=limit).contains(&metadata.len()) {
        return None;
    }
    let input = fs::File::open(path).ok()?;
    if !input.metadata().ok()?.is_file() {
        return None;
    }
    let mut text = String::new();
    input.take(limit + 1).read_to_string(&mut text).ok()?;
    if text.len() as u64 != metadata.len()
        || !text.is_ascii()
        || text
            .bytes()
            .any(|x| !matches!(x, b' '..=b'~' | b'\n') && x != if tsv { b'\t' } else { b'\r' })
    {
        return None;
    }
    // The same strict parser in the offline viewer verifies the prefix,
    // terminal record, tag, timings, checksum and source before display.
    Some(if tsv {
        let synthetic = [
            "synthetic",
            "example",
            "demo",
            "fixture",
            "rehearsal",
            "simulated",
            "mock",
            "practice",
        ]
        .iter()
        .any(|label| file.contains(label));
        if mode == Review::Snapshot {
            Payload::Snapshot { text, synthetic }
        } else {
            Payload::Codes { text, synthetic }
        }
    } else if probe {
        Payload::Probe { text }
    } else {
        Payload::Fixture { text }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn review(path: &Path) -> Option<Payload> {
        Startup::read(
            [
                OsString::from("--review-pid00"),
                path.as_os_str().to_owned(),
            ]
            .into_iter(),
        )
        .0
    }
    #[test]
    fn does_not_interpret_positional_files_as_commands() {
        assert!(Startup::read(std::iter::empty()).0.is_none());
        assert!(
            Startup::read([OsString::from("private.probe.txt")].into_iter())
                .0
                .is_none()
        );
        for args in [
            vec!["--review-pid00"],
            vec!["--review-pid00", "other", "extra"],
        ] {
            assert!(matches!(
                Startup::read(args.into_iter().map(OsString::from)).0,
                Some(Payload::Invalid)
            ));
        }
        assert!(!local(Path::new("relative.probe.txt")));
        for name in [
            "COM1.probe.txt",
            "com4 .probe.txt",
            "LPT².fixture.txt",
            "AUX.probe.txt",
            "input:hidden.probe.txt",
            "CONIN$.probe.txt",
        ] {
            assert!(!allowed_name(name));
        }
        #[cfg(windows)]
        for name in [
            r"\\server\share\file.probe.txt",
            r"\\.\COM1",
            r"\\?\C:\data.probe.txt",
            r"C:\..\file.probe.txt",
        ] {
            assert!(!local(Path::new(name)));
        }
    }

    #[test]
    fn snapshot_review_is_an_explicit_single_file_mode_with_its_own_limits() {
        let folder = std::env::temp_dir().join(format!("wraith snapshot {}", std::process::id()));
        fs::create_dir(&folder).unwrap();
        let flag = OsString::from("--review-snapshot");
        let snapshot = |path: &Path| {
            Startup::read([flag.clone(), path.as_os_str().to_owned()].into_iter())
                .0
                .unwrap()
        };
        let path = folder.join("private SYNTHETIC.snapshot.tsv");
        let mut data = vec![b'X'; 4094];
        data.extend(b"\t\n");
        fs::write(&path, data).unwrap();
        let result = snapshot(&path);
        assert!(matches!(
            result,
            Payload::Snapshot {
                synthetic: true,
                ..
            }
        ));
        assert!(!serde_json::to_string(&result).unwrap().contains("private"));
        assert!(matches!(review(&path), Some(Payload::Invalid)));
        for args in [
            vec![flag.clone()],
            vec![flag.clone(), path.clone().into_os_string(), flag.clone()],
            vec![flag.clone(), OsString::from("relative.snapshot.tsv")],
        ] {
            assert!(matches!(
                Startup::read(args.into_iter()).0,
                Some(Payload::InvalidSnapshot)
            ));
        }
        for data in [vec![], vec![b'A'; 4097], vec![0], vec![255], vec![b'\r']] {
            fs::write(&path, data).unwrap();
            assert!(matches!(snapshot(&path), Payload::InvalidSnapshot));
        }
        fs::remove_file(path).unwrap();
        for key in [
            "regular.SNAPSHOT.TSV",
            "capture.probe.txt",
            "synthetic.snapshot.log",
        ] {
            let path = folder.join(key);
            fs::write(&path, b"TEST\n").unwrap();
            if key.ends_with("TSV") {
                assert!(matches!(
                    snapshot(&path),
                    Payload::Snapshot {
                        synthetic: false,
                        ..
                    }
                ));
            } else {
                assert!(matches!(snapshot(&path), Payload::InvalidSnapshot));
            }
            fs::remove_file(path).unwrap();
        }
        fs::remove_dir(folder).unwrap();
    }

    #[test]
    fn codes_review_never_selects_another_file_type_or_full_application() {
        let folder = std::env::temp_dir().join(format!("wraith codes {}", std::process::id()));
        fs::create_dir(&folder).unwrap();
        let run = |path: &Path| {
            Startup::read(
                [
                    OsString::from("--review-codes"),
                    path.as_os_str().to_owned(),
                ]
                .into_iter(),
            )
            .0
            .unwrap()
        };
        for name in [
            "synthetic.codes.tsv",
            "private.snapshot.tsv",
            "private.probe.txt",
            "private.codes.log",
        ] {
            let path = folder.join(name);
            fs::write(&path, b"a\tb\n").unwrap();
            if name.ends_with(".codes.tsv") {
                assert!(matches!(
                    run(&path),
                    Payload::Codes {
                        synthetic: true,
                        ..
                    }
                ));
                assert!(matches!(review(&path), Some(Payload::Invalid)));
            } else {
                assert!(matches!(run(&path), Payload::InvalidCodes));
            }
            fs::write(&path, vec![b'A'; 513]).unwrap();
            assert!(matches!(run(&path), Payload::InvalidCodes));
            fs::remove_file(path).unwrap();
        }
        fs::remove_dir(folder).unwrap();
        assert!(matches!(
            Startup::read([OsString::from("--review-codes")].into_iter()).0,
            Some(Payload::InvalidCodes)
        ));
    }

    #[test]
    fn reads_only_the_small_explicit_result_without_disclosing_its_path() {
        let folder =
            std::env::temp_dir().join(format!("wraith pid00 viewer {}", std::process::id()));
        fs::create_dir(&folder).unwrap();
        for suffix in ["probe.txt", "fixture.txt", "bin"] {
            let path = folder.join(format!("private name.{suffix}"));
            fs::write(&path, b"TEST\n").unwrap();
            let result = review(&path).unwrap();
            match suffix {
                "probe.txt" => assert!(matches!(result, Payload::Probe { .. })),
                "fixture.txt" => assert!(matches!(result, Payload::Fixture { .. })),
                _ => assert!(matches!(result, Payload::Invalid)),
            }
            assert!(!serde_json::to_string(&result)
                .unwrap()
                .contains("private name"));
            for bytes in [vec![], vec![b'A'; 513], vec![0], vec![255]] {
                fs::write(&path, bytes).unwrap();
                assert!(matches!(review(&path), Some(Payload::Invalid)));
            }
            fs::remove_file(path).unwrap();
        }
        fs::remove_dir(&folder).unwrap();
    }
}
