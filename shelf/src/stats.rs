//! One line of JSON per file that goes through, appended to stats/transfers.jsonl.

use serde_json::json;
use std::fs::{create_dir_all, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// What is noted about each file that goes through, whether or not it arrived.
pub struct Transfer<'a> {
    pub direction: &'a str,
    pub ok: bool,
    pub file_kind: String,
    pub file_bytes: u64,
    /// Bytes that actually moved: fewer than file_bytes if it broke off.
    pub moved_bytes: u64,
    pub seconds: f64,
    /// False for another device, true for this computer.
    pub local: bool,
    pub device: String,
}

/// The time as JavaScript writes it: 2026-12-17T08:37:35.123Z.
pub fn iso(milliseconds: u128) -> String {
    let (seconds, millis) = ((milliseconds / 1000) as i64, (milliseconds % 1000) as u32);
    let (days, rest) = (seconds.div_euclid(86_400), seconds.rem_euclid(86_400));
    // Days since 1970 to a date, by the civil-calendar rule.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_part = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_part + 2) / 5 + 1;
    let month = if month_part < 10 { month_part + 3 } else { month_part - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z", rest / 3600, rest % 3600 / 60, rest % 60)
}

pub fn record(folder: &Path, transfer: &Transfer) {
    if folder.as_os_str().is_empty() {
        return;
    }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let line = json!({
        "savedAt": iso(now),
        "route": "wifi",
        "direction": transfer.direction,
        "ok": transfer.ok,
        "fileKind": transfer.file_kind,
        "fileBytes": transfer.file_bytes,
        "movedBytes": transfer.moved_bytes,
        "seconds": transfer.seconds,
        "bytesPerSecond": transfer.moved_bytes as f64 / transfer.seconds.max(0.001),
        "local": transfer.local,
        "device": transfer.device,
    });
    // The figures are an extra: failing to save them must not fail the transfer.
    let _ = create_dir_all(folder).and_then(|()| {
        let mut file = OpenOptions::new().create(true).append(true).open(folder.join("transfers.jsonl"))?;
        file.write_all(format!("{line}\n").as_bytes())
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_the_time_the_way_the_other_records_have_it() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_781_685_455_123), "2026-06-17T08:37:35.123Z");
        assert_eq!(iso(951_782_400_000), "2000-02-29T00:00:00.000Z");
    }
}
