// Read every ETF session and the older index history from the daily archive.
use crate::{market::is_index, model::Bar};
use anyhow::{ensure, Context, Result};
use chrono::NaiveDate;
use reqwest::{
    blocking::Client,
    header::{CONTENT_RANGE, ETAG, RANGE},
    StatusCode,
};
use std::{
    io::{self, Read, Seek, SeekFrom},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use zip::ZipArchive;
const URL: &str = "https://data.tdx.com.cn/vipdoc/hsjday.zip";

#[derive(Clone)]
struct ArchiveReader {
    http: Client,
    etag: String,
    len: u64,
    pos: u64,
    start: u64,
    block: Arc<[u8]>,
}

impl ArchiveReader {
    fn open(http: &Client) -> Result<Self> {
        let response = http
            .get(URL)
            .header(RANGE, "bytes=-1048576")
            .send()?
            .error_for_status()?;
        ensure!(
            response.status() == StatusCode::PARTIAL_CONTENT,
            "通达信不支持分段读取"
        );
        let etag = response
            .headers()
            .get(ETAG)
            .context("日线包缺少版本号")?
            .to_str()?
            .to_owned();
        let len = response
            .headers()
            .get(CONTENT_RANGE)
            .context("缺少日线包长度")?
            .to_str()?
            .split_once('/')
            .context("日线包长度异常")?
            .1
            .parse::<u64>()?;
        let block = response.bytes()?;
        let start = len
            .checked_sub(block.len() as u64)
            .context("日线包目录异常")?;
        Ok(Self {
            http: http.clone(),
            etag,
            len,
            pos: 0,
            start,
            block: Arc::from(block.as_ref()),
        })
    }
    fn refill(&mut self) -> Result<()> {
        let end = (self.pos + 262143).min(self.len - 1);
        let response = self
            .http
            .get(URL)
            .header(RANGE, format!("bytes={}-{}", self.pos, end))
            .send()?
            .error_for_status()?;
        let range = format!("bytes {}-{end}/{}", self.pos, self.len);
        let headers = response.headers();
        ensure!(
            response.status() == StatusCode::PARTIAL_CONTENT
                && headers.get(ETAG).is_some_and(|v| v == self.etag.as_str())
                && headers
                    .get(CONTENT_RANGE)
                    .is_some_and(|v| v == range.as_str()),
            "通达信日线包已更新或分段异常"
        );
        self.block = Arc::from(response.bytes()?.as_ref());
        ensure!(
            self.block.len() as u64 == end - self.pos + 1,
            "日线分段长度不符"
        );
        self.start = self.pos;
        Ok(())
    }
}
impl Seek for ArchiveReader {
    fn seek(&mut self, p: SeekFrom) -> io::Result<u64> {
        self.pos = match p {
            SeekFrom::Start(v) => Some(v),
            SeekFrom::End(v) => self.len.checked_add_signed(v),
            SeekFrom::Current(v) => self.pos.checked_add_signed(v),
        }
        .ok_or_else(|| io::Error::other("日线包偏移错误"))?;
        Ok(self.pos)
    }
}
impl Read for ArchiveReader {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.pos >= self.len || out.is_empty() {
            return Ok(0);
        }
        if self.pos < self.start || self.pos >= self.start + self.block.len() as u64 {
            self.refill().map_err(io::Error::other)?
        }
        let n = (&self.block[(self.pos - self.start) as usize..]).read(out)?;
        self.pos += n as u64;
        Ok(n)
    }
}

fn archive(http: &Client) -> Result<ZipArchive<ArchiveReader>> {
    static ARCHIVE: Mutex<Option<(Instant, ZipArchive<ArchiveReader>)>> = Mutex::new(None);
    let mut slot = ARCHIVE
        .lock()
        .map_err(|_| anyhow::anyhow!("日线目录锁异常"))?;
    if let Some((stamp, a)) = slot.as_ref() {
        if stamp.elapsed() < Duration::from_secs(600) {
            return Ok(a.clone());
        }
    }
    let a = ZipArchive::new(ArchiveReader::open(http)?)?;
    *slot = Some((Instant::now(), a.clone()));
    Ok(a)
}

pub(crate) fn history(c: &Client, s: &str, from: NaiveDate, end: NaiveDate) -> Result<Vec<Bar>> {
    let mut zip = archive(c)?;
    let name = format!(r"{}\lday\{s}.day", &s[..2]);
    if !is_index(s) && zip.index_for_name(&name).is_none() {
        return Ok(vec![]);
    }
    let mut bytes = Vec::new();
    zip.by_name(&name)?
        .take(2_000_000)
        .read_to_end(&mut bytes)?;
    ensure!(
        !bytes.is_empty() && bytes.len() % 32 == 0,
        "{s} 历史数据包格式异常"
    );
    let scale = if is_index(s) { 100. } else { 1000. };
    let mut rows = vec![];
    for r in bytes.chunks_exact(32) {
        let field = |i: usize| u32::from_le_bytes(r[i..i + 4].try_into().unwrap());
        let n = field(0);
        let d = NaiveDate::from_ymd_opt((n / 10000) as i32, n / 100 % 100, n % 100)
            .context("历史日期错误")?;
        if d < from || d > end {
            continue;
        }
        let flag = field(28);
        let mut volume = field(24) as f64;
        if !is_index(s) {
            if flag >> 16 == 0xc364 {
                volume = volume * 100. + (flag & 65535) as f64
            }
            volume /= 100.;
            if volume == 0. {
                continue;
            }
        }
        rows.push(Bar {
            date: d.to_string(),
            open: field(4) as f64 / scale,
            high: field(8) as f64 / scale,
            low: field(12) as f64 / scale,
            close: field(16) as f64 / scale,
            volume,
        });
    }
    Ok(rows)
}
