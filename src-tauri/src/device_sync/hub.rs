use super::{
    protocol::{Devices, INVALID, TOO_LARGE},
    Profile,
};
use reqwest::{
    blocking::{Client, RequestBuilder},
    Url,
};
use serde::{de::DeserializeOwned, Deserialize};
use std::{net::IpAddr, time::Duration};

const NETWORK: &str = "连接同步服务失败，请检查地址和网络";
const INVALID_URL: &str = "请填写有效的 Hub 地址，不要包含账号、参数或密钥";
const AUTH: &str = "同步密钥无效";

pub(super) fn address(raw: &str, allow_http: bool) -> Result<String, &'static str> {
    let url = Url::parse(raw.trim()).map_err(|_| INVALID_URL)?;
    if raw.len() > 512
        || url.host().is_none()
        || url.port() == Some(0)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.query().is_some()
        || url.path() != "/"
        || !matches!(url.scheme(), "http" | "https")
    {
        return Err(INVALID_URL);
    }
    if url.scheme() == "http" {
        let host = url.host_str().ok_or(INVALID_URL)?;
        let ip = host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .ok()
            .map(|v| v.to_canonical());
        let local = host == "localhost" || ip.is_some_and(|v| v.is_loopback());
        let private = match ip {
            Some(IpAddr::V4(v)) => {
                v.is_private()
                    || v.is_link_local()
                    || (v.octets()[0] == 100 && (64..=127).contains(&v.octets()[1]))
            }
            Some(IpAddr::V6(v)) => v.is_unique_local() || v.is_unicast_link_local(),
            _ => false,
        };
        if !(local || allow_http && private) {
            return Err("请用 HTTPS，或确认在可信局域网中使用内网 IP");
        }
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

pub(super) fn secret_ok(secret: &str) -> bool {
    (1..=512).contains(&secret.len()) && secret.bytes().all(|c| c.is_ascii_graphic())
}

pub(super) struct Hub {
    client: Client,
    address: String,
    secret: String,
}

fn request<T: DeserializeOwned>(builder: RequestBuilder, limit: u64) -> Result<T, &'static str> {
    let response = builder.send().map_err(|_| NETWORK)?;
    match response.status().as_u16() {
        200 => crate::http::limited_json(response, limit).map_err(|code| {
            if code == "INVALID_RESPONSE" {
                INVALID
            } else {
                NETWORK
            }
        }),
        401 | 403 => Err(AUTH),
        413 => Err(TOO_LARGE),
        301..=308 => Err("同步地址发生重定向，请填写最终 HTTPS 地址"),
        _ => Err(NETWORK),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ack {
    ok: bool,
    device_id: String,
}

impl Hub {
    pub(super) fn new(profile: &Profile, secret: String) -> Result<Self, &'static str> {
        let address = address(&profile.address, profile.allow_http)?;
        if !secret_ok(&secret) {
            return Err(AUTH);
        }
        // 授权头与用户确认的服务绑定。内网明文通信不经过系统代理，也不跟随重定向。
        let mut builder = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(15));
        if address.starts_with("http://") {
            builder = builder.no_proxy();
        }
        Ok(Self {
            client: builder.build().map_err(|_| NETWORK)?,
            address,
            secret,
        })
    }

    pub(super) fn check(&self) -> Result<(), &'static str> {
        let r: serde_json::Value = request(
            self.client.get(format!("{}/api/health", self.address)),
            64 * 1024,
        )?;
        if r["ok"] != true || r["role"] != "hub" {
            return Err(INVALID);
        }
        if r["secretRequired"] != true {
            return Err("请先在 Hub 开启密钥认证");
        }
        Ok(())
    }

    pub(super) fn read(&self) -> Result<Devices, &'static str> {
        let req = self
            .client
            .get(format!("{}/api/devices?sessions=0", self.address))
            .bearer_auth(&self.secret);
        request(req, 16 * 1024 * 1024)
    }

    pub(super) fn upload(&self, id: &str, body: Vec<u8>) -> Result<(), &'static str> {
        let req = self
            .client
            .post(format!("{}/api/ingest", self.address))
            .bearer_auth(&self.secret)
            .header("x-token-monitor-response", "minimal")
            .header("content-type", "application/json")
            .body(body);
        let ack: Ack = request(req, 16 * 1024 * 1024)?;
        if ack.ok && ack.device_id == id {
            Ok(())
        } else {
            Err(INVALID)
        }
    }

    #[cfg(test)]
    pub(super) fn remove(&self, id: &str) -> Result<(), &'static str> {
        let req = self
            .client
            .delete(format!("{}/api/devices/{id}", self.address))
            .bearer_auth(&self.secret);
        let ack: Ack = request(req, 64 * 1024)?;
        if ack.ok && ack.device_id == id {
            Ok(())
        } else {
            Err(INVALID)
        }
    }
}
