use chrono::{DateTime, Duration, Utc};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, path::{Path, PathBuf}, time::Duration as StdDuration};
use uuid::Uuid;

const DEFAULT_LICENSE_API_URL: &str = "https://api.lemonsqueezy.com/v1/licenses";
const VALIDATION_INTERVAL_HOURS: i64 = 24;
const OFFLINE_GRACE_DAYS: i64 = 7;
const CLOCK_ROLLBACK_TOLERANCE_MINUTES: i64 = 10;

#[derive(Clone, Debug)]
pub struct LicenseConfig {
    pub api_url: String,
    pub allowed_product_id: Option<i64>,
    pub allowed_variant_id: Option<i64>,
    pub founder_build: bool,
}

impl Default for LicenseConfig {
    fn default() -> Self {
        Self {
            api_url: std::env::var("CONTINUITY_LICENSE_API_URL").unwrap_or_else(|_| DEFAULT_LICENSE_API_URL.to_string()),
            allowed_product_id: option_env!("CONTINUITY_LEMON_PRODUCT_ID").and_then(|value| value.parse().ok()),
            allowed_variant_id: option_env!("CONTINUITY_LEMON_VARIANT_ID").and_then(|value| value.parse().ok()),
            founder_build: cfg!(feature = "founder-build"),
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct EntitlementCache {
    pub license_key: String,
    pub instance_id: String,
    pub device_uuid: String,
    pub last_validated_at: Option<String>,
    pub last_seen_at: Option<String>,
    pub status: String,
    pub customer_email: Option<String>,
    pub product_id: Option<i64>,
    pub variant_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct LemonResponse {
    #[serde(default)]
    activated: bool,
    #[serde(default)]
    deactivated: bool,
    #[serde(default)]
    valid: bool,
    error: Option<String>,
    license_key: Option<LemonLicenseKey>,
    instance: Option<LemonInstance>,
    meta: Option<LemonMeta>,
}

#[derive(Debug, Deserialize)]
struct LemonLicenseKey {
    status: String,
}

#[derive(Debug, Deserialize)]
struct LemonInstance {
    id: String,
}

#[derive(Debug, Deserialize)]
struct LemonMeta {
    product_id: Option<i64>,
    variant_id: Option<i64>,
    customer_email: Option<String>,
}

pub struct LicenseManager {
    cache_path: PathBuf,
    cache: EntitlementCache,
    config: LicenseConfig,
    client: Client,
}

impl LicenseManager {
    pub fn new(app_data: &Path) -> Result<Self, String> {
        Self::new_with_config(app_data, LicenseConfig::default())
    }

    fn new_with_config(app_data: &Path, config: LicenseConfig) -> Result<Self, String> {
        fs::create_dir_all(app_data).map_err(app_error)?;
        let cache_path = app_data.join("subscription-entitlement.json");
        let cache = read_cache(&cache_path).unwrap_or_else(|| EntitlementCache {
            device_uuid: Uuid::new_v4().to_string(),
            ..EntitlementCache::default()
        });
        let client = Client::builder()
            .timeout(StdDuration::from_secs(12))
            .build()
            .map_err(app_error)?;
        let mut manager = Self { cache_path, cache, config, client };
        manager.record_last_seen(Utc::now())?;
        Ok(manager)
    }

    pub fn state(&mut self) -> Value {
        let now = Utc::now();
        let clock_rollback = self.clock_rollback_detected(now);
        let _ = self.record_last_seen(now);
        if self.config.founder_build {
            return json!({
                "mode": "founder",
                "premium_unlocked": true,
                "read_only": false,
                "message": "Founder build: local premium access is enabled."
            });
        }
        if self.cache.license_key.is_empty() || self.cache.instance_id.is_empty() {
            return self.state_value("activation-required", false, true, "Enter the license key from your Lemon Squeezy receipt to unlock Continuity Layer.", now);
        }
        if clock_rollback {
            return self.state_value("online-check-required", false, true, "Your system clock moved backward. Refresh the license online to restore premium access.", now);
        }
        if self.cache.status == "expired" || self.cache.status == "disabled" || self.cache.status == "invalid" {
            return self.state_value("expired", false, true, "Your subscription is not active. Renew and refresh the license to unlock premium actions.", now);
        }
        if self.grace_remaining(now).num_seconds() > 0 {
            let mode = if self.validation_due(now) { "offline-grace" } else { "active" };
            let message = if mode == "offline-grace" {
                "Premium access is using the offline grace period. Refresh the license when you are online."
            } else {
                "Subscription active. Project files and Continuity Layer memory remain local."
            };
            return self.state_value(mode, true, false, message, now);
        }
        self.state_value("online-check-required", false, true, "Connect to the internet and refresh your license to continue premium actions.", now)
    }

    pub fn activate(&mut self, license_key: &str) -> Result<Value, String> {
        let key = license_key.trim();
        if key.is_empty() {
            return Err("License key is required.".to_string());
        }
        let now = Utc::now();
        let instance_name = format!("Continuity Layer {}", &self.cache.device_uuid.chars().take(8).collect::<String>());
        let response = self.request("activate", &[("license_key", key), ("instance_name", &instance_name)])?;
        if !response.activated {
            return Err(response.error.unwrap_or_else(|| "Lemon Squeezy did not activate this license key.".to_string()));
        }
        self.ensure_allowed(&response)?;
        let instance_id = response.instance.as_ref().map(|item| item.id.clone()).ok_or_else(|| "License activation did not return a device instance.".to_string())?;
        self.cache.license_key = key.to_string();
        self.cache.instance_id = instance_id;
        self.apply_response(&response, now);
        self.persist()?;
        Ok(self.state())
    }

    pub fn refresh(&mut self) -> Result<Value, String> {
        if self.config.founder_build {
            return Ok(self.state());
        }
        if self.cache.license_key.is_empty() || self.cache.instance_id.is_empty() {
            return Err("Activate a license key before refreshing.".to_string());
        }
        let now = Utc::now();
        let key = self.cache.license_key.clone();
        let instance_id = self.cache.instance_id.clone();
        let response = self.request("validate", &[("license_key", &key), ("instance_id", &instance_id)])?;
        if !response.valid {
            self.cache.status = response.license_key.as_ref().map(|item| item.status.clone()).unwrap_or_else(|| "invalid".to_string());
            self.cache.last_seen_at = Some(now.to_rfc3339());
            self.persist()?;
            return Err(response.error.unwrap_or_else(|| "Your license is not active.".to_string()));
        }
        self.ensure_allowed(&response)?;
        self.apply_response(&response, now);
        self.persist()?;
        Ok(self.state())
    }

    pub fn refresh_if_due(&mut self) -> Value {
        let now = Utc::now();
        if self.config.founder_build || !self.validation_due(now) || self.cache.license_key.is_empty() || self.cache.instance_id.is_empty() {
            return self.state();
        }
        match self.refresh() {
            Ok(state) => state,
            Err(error) => {
                let mut state = self.state();
                state["refresh_error"] = json!(error);
                state
            }
        }
    }

    pub fn deactivate(&mut self) -> Result<Value, String> {
        if self.config.founder_build {
            return Ok(self.state());
        }
        if !self.cache.license_key.is_empty() && !self.cache.instance_id.is_empty() {
            let key = self.cache.license_key.clone();
            let instance_id = self.cache.instance_id.clone();
            let response = self.request("deactivate", &[("license_key", &key), ("instance_id", &instance_id)])?;
            if !response.deactivated {
                return Err(response.error.unwrap_or_else(|| "Lemon Squeezy did not deactivate this device.".to_string()));
            }
        }
        let device_uuid = self.cache.device_uuid.clone();
        self.cache = EntitlementCache { device_uuid, ..EntitlementCache::default() };
        self.persist()?;
        Ok(self.state())
    }

    pub fn require_premium(&mut self) -> Result<(), String> {
        let state = self.state();
        if state["premium_unlocked"].as_bool().unwrap_or(false) {
            Ok(())
        } else {
            Err("Premium action locked. Activate or refresh your $19/month Continuity Layer subscription. Your existing local memory remains readable and exportable.".to_string())
        }
    }

    fn request(&self, action: &str, form: &[(&str, &str)]) -> Result<LemonResponse, String> {
        self.client
            .post(format!("{}/{}", self.config.api_url.trim_end_matches('/'), action))
            .header("Accept", "application/json")
            .form(form)
            .send()
            .map_err(|error| format!("Could not reach Lemon Squeezy: {error}"))?
            .json::<LemonResponse>()
            .map_err(|error| format!("Could not read Lemon Squeezy response: {error}"))
    }

    fn ensure_allowed(&self, response: &LemonResponse) -> Result<(), String> {
        let meta = response.meta.as_ref().ok_or_else(|| "License response is missing product metadata.".to_string())?;
        if self.config.allowed_product_id.is_none() && self.config.allowed_variant_id.is_none() {
            return Err("This public build is missing its Continuity Layer Lemon Squeezy product allowlist. Contact support for an updated installer.".to_string());
        }
        if let Some(product_id) = self.config.allowed_product_id {
            if meta.product_id != Some(product_id) {
                return Err("This license key is not for Continuity Layer.".to_string());
            }
        }
        if let Some(variant_id) = self.config.allowed_variant_id {
            if meta.variant_id != Some(variant_id) {
                return Err("This license key is not for the supported Continuity Layer subscription variant.".to_string());
            }
        }
        Ok(())
    }

    fn apply_response(&mut self, response: &LemonResponse, now: DateTime<Utc>) {
        self.cache.status = response.license_key.as_ref().map(|item| item.status.clone()).unwrap_or_else(|| "active".to_string());
        self.cache.last_validated_at = Some(now.to_rfc3339());
        self.cache.last_seen_at = Some(now.to_rfc3339());
        if let Some(meta) = &response.meta {
            self.cache.customer_email = meta.customer_email.clone();
            self.cache.product_id = meta.product_id;
            self.cache.variant_id = meta.variant_id;
        }
    }

    fn state_value(&self, mode: &str, unlocked: bool, read_only: bool, message: &str, now: DateTime<Utc>) -> Value {
        let grace = self.grace_remaining(now);
        json!({
            "mode": mode,
            "premium_unlocked": unlocked,
            "read_only": read_only,
            "message": message,
            "customer_email": self.cache.customer_email,
            "last_validated_at": self.cache.last_validated_at,
            "grace_days_remaining": if grace.num_seconds() > 0 { (grace.num_hours() + 23) / 24 } else { 0 },
            "has_license_key": !self.cache.license_key.is_empty(),
            "buy_url": option_env!("CONTINUITY_CHECKOUT_URL").unwrap_or("https://linnuteeinnovations.lemonsqueezy.com")
        })
    }

    fn validation_due(&self, now: DateTime<Utc>) -> bool {
        parse_time(self.cache.last_validated_at.as_deref())
            .map(|last| now - last >= Duration::hours(VALIDATION_INTERVAL_HOURS))
            .unwrap_or(true)
    }

    fn grace_remaining(&self, now: DateTime<Utc>) -> Duration {
        parse_time(self.cache.last_validated_at.as_deref())
            .map(|last| last + Duration::days(OFFLINE_GRACE_DAYS) - now)
            .unwrap_or_else(Duration::zero)
    }

    fn clock_rollback_detected(&self, now: DateTime<Utc>) -> bool {
        parse_time(self.cache.last_seen_at.as_deref())
            .map(|last| now + Duration::minutes(CLOCK_ROLLBACK_TOLERANCE_MINUTES) < last)
            .unwrap_or(false)
    }

    fn record_last_seen(&mut self, now: DateTime<Utc>) -> Result<(), String> {
        if !self.clock_rollback_detected(now) {
            self.cache.last_seen_at = Some(now.to_rfc3339());
            self.persist()?;
        }
        Ok(())
    }

    fn persist(&self) -> Result<(), String> {
        fs::write(&self.cache_path, serde_json::to_vec_pretty(&self.cache).map_err(app_error)?).map_err(app_error)
    }
}

fn read_cache(path: &Path) -> Option<EntitlementCache> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn parse_time(value: Option<&str>) -> Option<DateTime<Utc>> {
    value?.parse().ok()
}

fn app_error<E: std::fmt::Display>(error: E) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::{Read, Write}, net::TcpListener, thread, time::{SystemTime, UNIX_EPOCH}};

    #[test]
    fn active_cache_unlocks_and_expired_cache_is_read_only() {
        let root = temp_dir("license-state");
        let mut manager = manager(&root, "http://127.0.0.1:1");
        manager.cache.license_key = "key".into();
        manager.cache.instance_id = "instance".into();
        manager.cache.status = "active".into();
        manager.cache.last_validated_at = Some(Utc::now().to_rfc3339());
        assert!(manager.state()["premium_unlocked"].as_bool().unwrap());
        manager.cache.status = "expired".into();
        assert!(!manager.state()["premium_unlocked"].as_bool().unwrap());
        assert!(manager.state()["read_only"].as_bool().unwrap());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn network_failure_uses_seven_day_grace_only() {
        let root = temp_dir("license-grace");
        let mut manager = manager(&root, "http://127.0.0.1:1");
        manager.cache.license_key = "key".into();
        manager.cache.instance_id = "instance".into();
        manager.cache.status = "active".into();
        manager.cache.last_validated_at = Some((Utc::now() - Duration::days(6)).to_rfc3339());
        assert!(manager.state()["premium_unlocked"].as_bool().unwrap());
        manager.cache.last_validated_at = Some((Utc::now() - Duration::days(8)).to_rfc3339());
        assert!(!manager.state()["premium_unlocked"].as_bool().unwrap());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn clock_rollback_requires_online_check() {
        let root = temp_dir("license-clock");
        let mut manager = manager(&root, "http://127.0.0.1:1");
        manager.cache.license_key = "key".into();
        manager.cache.instance_id = "instance".into();
        manager.cache.status = "active".into();
        manager.cache.last_validated_at = Some(Utc::now().to_rfc3339());
        manager.cache.last_seen_at = Some((Utc::now() + Duration::hours(1)).to_rfc3339());
        assert_eq!(manager.state()["mode"], "online-check-required");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn activation_and_refresh_store_allowed_subscription_instance() {
        let root = temp_dir("license-activate");
        let server = mock_server(vec![
            r#"{"activated":true,"license_key":{"status":"active"},"instance":{"id":"instance-1"},"meta":{"product_id":42,"variant_id":7,"customer_email":"buyer@example.com"}}"#,
            r#"{"valid":true,"license_key":{"status":"active"},"instance":{"id":"instance-1"},"meta":{"product_id":42,"variant_id":7,"customer_email":"buyer@example.com"}}"#,
        ]);
        let mut manager = manager_with_allowlist(&root, &server, Some(42), Some(7));
        assert!(manager.activate("license-1").unwrap()["premium_unlocked"].as_bool().unwrap());
        assert_eq!(manager.cache.instance_id, "instance-1");
        assert!(manager.refresh().unwrap()["premium_unlocked"].as_bool().unwrap());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn unrelated_product_is_rejected() {
        let root = temp_dir("license-product");
        let server = mock_server(vec![
            r#"{"activated":true,"license_key":{"status":"active"},"instance":{"id":"instance-1"},"meta":{"product_id":99,"variant_id":7}}"#,
        ]);
        let mut manager = manager_with_allowlist(&root, &server, Some(42), Some(7));
        assert!(manager.activate("license-1").unwrap_err().contains("not for Continuity Layer"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn public_activation_fails_closed_without_product_allowlist() {
        let root = temp_dir("license-allowlist");
        let server = mock_server(vec![
            r#"{"activated":true,"license_key":{"status":"active"},"instance":{"id":"instance-1"},"meta":{"product_id":42,"variant_id":7}}"#,
        ]);
        let mut manager = manager(&root, &server);
        assert!(manager.activate("license-1").unwrap_err().contains("missing its Continuity Layer Lemon Squeezy product allowlist"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn authoritative_invalid_refresh_blocks_immediately() {
        let root = temp_dir("license-invalid");
        let server = mock_server(vec![
            r#"{"valid":false,"error":"Subscription expired.","license_key":{"status":"expired"}}"#,
        ]);
        let mut manager = manager_with_allowlist(&root, &server, Some(42), Some(7));
        manager.cache.license_key = "license-1".into();
        manager.cache.instance_id = "instance-1".into();
        manager.cache.status = "active".into();
        manager.cache.last_validated_at = Some(Utc::now().to_rfc3339());
        assert!(manager.refresh().unwrap_err().contains("expired"));
        assert_eq!(manager.state()["mode"], "expired");
        assert!(!manager.state()["premium_unlocked"].as_bool().unwrap());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn founder_configuration_bypasses_subscription_checks() {
        let root = temp_dir("license-founder");
        let mut manager = LicenseManager::new_with_config(&root, LicenseConfig {
            api_url: "http://127.0.0.1:1".to_string(),
            allowed_product_id: None,
            allowed_variant_id: None,
            founder_build: true,
        }).unwrap();
        assert_eq!(manager.state()["mode"], "founder");
        assert!(manager.require_premium().is_ok());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn deactivation_clears_local_entitlement() {
        let root = temp_dir("license-deactivate");
        let server = mock_server(vec![
            r#"{"deactivated":true,"license_key":{"status":"inactive"},"meta":{"product_id":42,"variant_id":7}}"#,
        ]);
        let mut manager = manager_with_allowlist(&root, &server, Some(42), Some(7));
        manager.cache.license_key = "license-1".into();
        manager.cache.instance_id = "instance-1".into();
        assert_eq!(manager.deactivate().unwrap()["mode"], "activation-required");
        fs::remove_dir_all(root).unwrap();
    }

    fn manager(root: &Path, api_url: &str) -> LicenseManager {
        manager_with_allowlist(root, api_url, None, None)
    }

    fn manager_with_allowlist(root: &Path, api_url: &str, product: Option<i64>, variant: Option<i64>) -> LicenseManager {
        LicenseManager::new_with_config(root, LicenseConfig {
            api_url: api_url.to_string(),
            allowed_product_id: product,
            allowed_variant_id: variant,
            founder_build: false,
        }).unwrap()
    }

    fn temp_dir(prefix: &str) -> PathBuf {
        let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("{prefix}-{unique}"));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn mock_server(responses: Vec<&'static str>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        thread::spawn(move || {
            for response in responses {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buffer = [0; 4096];
                let _ = stream.read(&mut buffer);
                let body = response.as_bytes();
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).unwrap();
                stream.write_all(body).unwrap();
            }
        });
        format!("http://{address}")
    }
}
