use super::*;
use rusqlite::{Connection, OpenFlags};
use sha2::{Digest, Sha256};
use std::time::Duration;

pub(super) fn read(provider: &str, path: &Path, source: &mut Source) -> Result<(), ()> {
    let mut url = tauri::Url::from_file_path(path)?;
    url.set_query(Some("mode=ro"));
    if provider == "antigravity" && !path.with_extension("db-shm").exists() {
        // 无共享内存时禁止 SQLite 创建旁文件，有未合并的 WAL 就等客户端提交。
        if fs::metadata(path.with_extension("db-wal")).is_ok_and(|m| m.len() > 0) {
            return Err(());
        }
        url.set_query(Some("mode=ro&immutable=1"));
    }
    let db = Connection::open_with_flags(
        url.as_str(),
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
    )
    .map_err(|_| ())?;
    db.busy_timeout(Duration::from_millis(250))
        .map_err(|_| ())?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;")
        .map_err(|_| ())?;
    if provider == "zcode" {
        zcode(&db, source)
    } else {
        antigravity(&db, source)
    }
    .map_err(|_| ())
}

fn zcode(db: &Connection, source: &mut Source) -> rusqlite::Result<()> {
    let mut query=db.prepare("SELECT CAST(m.id AS TEXT),s.directory,m.model_id,m.started_at,
        m.input_tokens,m.output_tokens,m.cache_read_input_tokens,m.cache_creation_input_tokens,m.computed_total_tokens,CAST(s.id AS TEXT)
        FROM model_usage m JOIN session s ON s.id=m.session_id
        WHERE m.status='completed' AND m.computed_total_tokens>0")?;
    let values = query.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            Row {
                provider: "zcode".into(),
                session_tag: session_tag(&r.get::<_, String>(9)?),
                project: project(&r.get::<_, Option<String>>(1)?.unwrap_or_default()),
                model: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                at: r.get(3)?,
                input: r.get(4)?,
                output: r.get(5)?,
                read: r.get(6)?,
                write: r.get(7)?,
                total: r.get(8)?,
                ..Default::default()
            },
        ))
    })?;
    for result in values {
        match result {
            Ok((id, row)) if DateTime::from_timestamp_millis(row.at).is_some() => {
                source.put(id, row)
            }
            _ => source.errors += 1,
        }
    }
    Ok(())
}

// 只定位时间和用量字段。借用原始切片，跳过工具及消息内容，不持久化 protobuf。
fn varint(bytes: &mut &[u8]) -> Option<u64> {
    let mut value = 0;
    for shift in (0..64).step_by(7) {
        let (&b, rest) = bytes.split_first()?;
        *bytes = rest;
        if shift == 63 && b > 1 {
            return None;
        }
        value |= u64::from(b & 127) << shift;
        if b < 128 {
            return Some(value);
        }
    }
    None
}
enum Field<'a> {
    Int(u64),
    Bytes(&'a [u8]),
}
fn field(mut bytes: &[u8], key: u64) -> Option<Field<'_>> {
    while !bytes.is_empty() {
        let tag = varint(&mut bytes)?;
        let value = match tag & 7 {
            0 => Field::Int(varint(&mut bytes)?),
            2 => {
                let len = usize::try_from(varint(&mut bytes)?).ok()?;
                let (value, rest) = bytes.split_at_checked(len)?;
                bytes = rest;
                Field::Bytes(value)
            }
            1 => {
                bytes = bytes.get(8..)?;
                continue;
            }
            5 => {
                bytes = bytes.get(4..)?;
                continue;
            }
            _ => return None,
        };
        if tag >> 3 == key {
            return Some(value);
        }
    }
    None
}
fn bytes(data: &[u8], key: u64) -> Option<&[u8]> {
    if let Field::Bytes(b) = field(data, key)? {
        Some(b)
    } else {
        None
    }
}
fn number(data: &[u8], key: u64) -> Option<u64> {
    if let Field::Int(v) = field(data, key)? {
        (v < 1 << 53).then_some(v)
    } else {
        None
    }
}
fn generation(data: &[u8], times: &HashMap<u64, u64>, fallback: String) -> Option<(String, Row)> {
    let chat = bytes(data, 1)?;
    let usage = bytes(chat, 4)?;
    let n = |k| number(usage, k).unwrap_or_default();
    let read = n(5);
    let write = n(4);
    let input = n(2) + read + write;
    let output = if n(3) == 0 { n(9) + n(10) } else { n(3) };
    let seconds = match field(data, 2) {
        Some(Field::Int(key)) => times.get(&key).copied(),
        Some(Field::Bytes(mut packed)) => {
            std::iter::from_fn(|| varint(&mut packed)).find_map(|k| times.get(&k).copied())
        }
        _ => None,
    }
    .or_else(|| number(bytes(bytes(chat, 9)?, 4)?, 1))?;
    let at = DateTime::from_timestamp(seconds as i64, 0)?.timestamp_millis();
    let model = bytes(chat, 19)
        .or_else(|| bytes(chat, 21))
        .and_then(|b| std::str::from_utf8(b).ok())
        .filter(|s| {
            s.len() <= 128
                && s.chars()
                    .all(|c| c.is_alphanumeric() || " .:/()+-_".contains(c))
        })
        .unwrap_or("unknown")
        .to_owned();
    let id = bytes(usage, 11)
        .filter(|s| !s.is_empty())
        .map(|s| format!("{:x}", Sha256::digest(s)))
        .unwrap_or(fallback);
    Some((
        id,
        Row {
            at,
            provider: "antigravity".into(),
            model,
            input,
            output,
            read,
            write,
            total: input + output,
            ..Default::default()
        },
    ))
}

fn antigravity(db: &Connection, source: &mut Source) -> rusqlite::Result<()> {
    let mut times = HashMap::new();
    let mut query = db.prepare("SELECT idx,metadata FROM steps WHERE length(metadata)<=1048576")?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let data: Vec<u8> = row.get(1)?;
        if let Some(seconds) = bytes(&data, 1).and_then(|b| number(b, 1)) {
            times.insert(row.get::<_, u64>(0)?, seconds);
        }
    }
    let mut query = db.prepare("SELECT idx,data FROM gen_metadata WHERE length(data)<=16777216")?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let data: Vec<u8> = row.get(1)?;
        let fallback = format!("{}:{}", source.session, row.get::<_, i64>(0)?);
        if let Some((event, usage)) = generation(&data, &times, fallback) {
            source.put(event, usage);
        } else {
            source.errors += 1
        }
    }
    Ok(())
}
