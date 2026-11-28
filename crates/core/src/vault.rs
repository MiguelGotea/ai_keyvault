use crate::crypto::{EncryptedField, VaultKey, WrappedKey};
use crate::error::{Result, VaultError};
use crate::kdf::{derive_keys, generate_salt, AuthKey, KdfParams};
use crate::recovery::RecoveryKey;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use uuid::Uuid;
use zeroize::Zeroize;

/// Registro de eliminación para evitar que cuentas borradas resuciten al sincronizar entre PCs.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultTombstone {
    pub provider: String,
    pub encrypted_email: EncryptedField,
    pub deleted_at: DateTime<Utc>,
}

/// Resultado de fusionar el estado local de la bóveda con el del VPS.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MergeOutcome {
    pub local_changed: bool,
    pub remote_needs_upload: bool,
    pub added_from_remote: usize,
    pub updated_from_remote: usize,
    pub removed_by_tombstone: usize,
}

fn account_key(provider: &str, email: &str) -> (String, String) {
    (provider.trim().to_lowercase(), email.trim().to_lowercase())
}

/// Cuenta y credenciales cifradas almacenadas en la bóveda
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultAccount {
    pub id: Uuid,
    pub provider: String,
    pub alias: String,
    pub encrypted_email: EncryptedField,
    pub encrypted_password: Option<EncryptedField>,
    pub encrypted_tokens: Option<EncryptedField>,
    pub encrypted_notes: Option<EncryptedField>,
    #[serde(default)]
    pub encrypted_details: Option<EncryptedField>,
    #[serde(default)]
    pub subscription_ends_at: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Estado persistible o sincronizable de la Bóveda Cifrada (Conocimiento Cero)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncryptedVaultState {
    pub version: u32,
    pub salt: Vec<u8>,
    pub kdf_params: KdfParams,
    pub wrapped_vault_key_master: WrappedKey,
    pub wrapped_vault_key_recovery: WrappedKey,
    pub accounts: Vec<VaultAccount>,
    #[serde(default)]
    pub tombstones: Vec<VaultTombstone>,
    pub updated_at: DateTime<Utc>,
}

/// Bóveda en memoria (desbloqueada o bloqueada)
pub struct Vault {
    state: EncryptedVaultState,
    unlocked_key: Option<VaultKey>,
}

impl Vault {
    /// Inicializa una nueva bóveda con contraseña maestra
    /// Devuelve la bóveda y la RecoveryKey (que se debe mostrar una única vez al usuario)
    pub fn create_new(
        password: &str,
        kdf_params: Option<KdfParams>,
    ) -> Result<(Self, RecoveryKey)> {
        let params = kdf_params.unwrap_or_default();
        let salt = generate_salt();

        let (_auth_key, mdk) = derive_keys(password, &salt, &params)?;
        let recovery_key = RecoveryKey::generate();
        let vault_key = VaultKey::generate();

        let wrapped_master = vault_key.wrap(&mdk.0)?;
        let wrapped_recovery = vault_key.wrap(&recovery_key.0)?;

        let state = EncryptedVaultState {
            version: 1,
            salt: salt.to_vec(),
            kdf_params: params,
            wrapped_vault_key_master: wrapped_master,
            wrapped_vault_key_recovery: wrapped_recovery,
            accounts: Vec::new(),
            tombstones: Vec::new(),
            updated_at: Utc::now(),
        };

        let vault = Self {
            state,
            unlocked_key: Some(vault_key),
        };

        Ok((vault, recovery_key))
    }

    /// Carga la bóveda desde su estado serializado (inicia bloqueada)
    pub fn load_locked(state: EncryptedVaultState) -> Self {
        Self {
            state,
            unlocked_key: None,
        }
    }

    /// Retorna una referencia al estado cifrado (listo para persistir o sincronizar)
    pub fn state(&self) -> &EncryptedVaultState {
        &self.state
    }

    /// Retorna una referencia mutable al estado cifrado (para modificaciones internas)
    pub fn state_mut(&mut self) -> &mut EncryptedVaultState {
        &mut self.state
    }

    /// Indica si la bóveda está desbloqueada en memoria
    pub fn is_unlocked(&self) -> bool {
        self.unlocked_key.is_some()
    }

    /// Bloquea la bóveda y borra de memoria la Vault Key con zeroize
    pub fn lock(&mut self) {
        if let Some(mut key) = self.unlocked_key.take() {
            key.0.zeroize();
        }
    }

    /// Desbloquea la bóveda con la contraseña maestra
    pub fn unlock_with_password(&mut self, password: &str) -> Result<AuthKey> {
        let (auth_key, mdk) = derive_keys(password, &self.state.salt, &self.state.kdf_params)?;
        let vk = VaultKey::unwrap(&self.state.wrapped_vault_key_master, &mdk.0)?;
        self.unlocked_key = Some(vk);
        Ok(auth_key)
    }

    /// Desbloquea la bóveda y permite re-establecer contraseña usando la clave de recuperación
    pub fn recover_with_key(
        &mut self,
        recovery_key: &RecoveryKey,
        new_password: &str,
    ) -> Result<()> {
        let vk = VaultKey::unwrap(&self.state.wrapped_vault_key_recovery, &recovery_key.0)?;

        // Re-derivar con nueva contraseña y nuevo salt
        let new_salt = generate_salt();
        let (_new_auth, new_mdk) = derive_keys(new_password, &new_salt, &self.state.kdf_params)?;

        let new_wrapped_master = vk.wrap(&new_mdk.0)?;
        let new_recovery = RecoveryKey::generate();
        let new_wrapped_recovery = vk.wrap(&new_recovery.0)?;

        self.state.salt = new_salt.to_vec();
        self.state.wrapped_vault_key_master = new_wrapped_master;
        self.state.wrapped_vault_key_recovery = new_wrapped_recovery;
        self.state.updated_at = Utc::now();

        self.unlocked_key = Some(vk);
        Ok(())
    }

    /// Busca una cuenta existente por clave única `(provider, email)` sin importar mayúsculas o espacios.
    pub fn find_by_provider_email(&self, provider: &str, email: &str) -> Result<Option<Uuid>> {
        let vk = self.unlocked_key.as_ref().ok_or(VaultError::VaultLocked)?;
        let target = account_key(provider, email);
        for acc in &self.state.accounts {
            if acc.provider.trim().eq_ignore_ascii_case(&target.0) {
                if let Ok(bytes) = vk.decrypt_field(&acc.encrypted_email) {
                    if let Ok(acc_email) = String::from_utf8(bytes) {
                        if acc_email.trim().to_lowercase() == target.1 {
                            return Ok(Some(acc.id));
                        }
                    }
                }
            }
        }
        Ok(None)
    }

    /// Agrega una cuenta nueva con sus campos cifrados individualmente.
    /// Rechaza duplicados con el mismo `(provider, email)`.
    pub fn add_account(
        &mut self,
        provider: &str,
        alias: &str,
        email: &str,
        password: Option<&str>,
        tokens_json: Option<&str>,
        notes: Option<&str>,
    ) -> Result<Uuid> {
        let target_key = account_key(provider, email);
        if self.find_by_provider_email(provider, email)?.is_some() {
            return Err(VaultError::DuplicateAccount {
                provider: provider.trim().to_string(),
                email: email.trim().to_string(),
            });
        }

        let vk = self.unlocked_key.as_ref().ok_or(VaultError::VaultLocked)?;
        let account_id = Uuid::new_v4();
        let now = Utc::now();

        let clean_email = email.trim();
        let aad_email = format!("{}:1:email", account_id);
        let enc_email = vk.encrypt_field(clean_email.as_bytes(), &aad_email)?;

        let enc_password = if let Some(p) = password {
            let aad_p = format!("{}:1:password", account_id);
            Some(vk.encrypt_field(p.as_bytes(), &aad_p)?)
        } else {
            None
        };

        let enc_tokens = if let Some(t) = tokens_json {
            let aad_t = format!("{}:1:tokens", account_id);
            Some(vk.encrypt_field(t.as_bytes(), &aad_t)?)
        } else {
            None
        };

        let enc_notes = if let Some(n) = notes {
            let aad_n = format!("{}:1:notes", account_id);
            Some(vk.encrypt_field(n.as_bytes(), &aad_n)?)
        } else {
            None
        };

        let account = VaultAccount {
            id: account_id,
            provider: provider.to_string(),
            alias: alias.to_string(),
            encrypted_email: enc_email,
            encrypted_password: enc_password,
            encrypted_tokens: enc_tokens,
            encrypted_notes: enc_notes,
            encrypted_details: None,
            subscription_ends_at: None,
            created_at: now,
            updated_at: now,
        };

        self.state.accounts.push(account);
        // Si había un tombstone previo para este (provider, email), eliminarlo porque se volvió a crear.
        self.state.tombstones.retain(|t| {
            if !t.provider.trim().eq_ignore_ascii_case(&target_key.0) {
                return true;
            }
            match vk.decrypt_field(&t.encrypted_email) {
                Ok(b) => match String::from_utf8(b) {
                    Ok(e) => e.trim().to_lowercase() != target_key.1,
                    Err(_) => true,
                },
                Err(_) => true,
            }
        });
        self.state.updated_at = now;
        Ok(account_id)
    }

    /// Descifra el correo de una cuenta
    pub fn decrypt_account_email(&self, account_id: Uuid) -> Result<String> {
        let vk = self.unlocked_key.as_ref().ok_or(VaultError::VaultLocked)?;
        let acc = self
            .state
            .accounts
            .iter()
            .find(|a| a.id == account_id)
            .ok_or(VaultError::DecryptionFailed)?;

        let bytes = vk.decrypt_field(&acc.encrypted_email)?;
        String::from_utf8(bytes).map_err(|_| VaultError::DecryptionFailed)
    }

    /// Descifra la contraseña de una cuenta si existe
    pub fn decrypt_account_password(&self, account_id: Uuid) -> Result<Option<String>> {
        let vk = self.unlocked_key.as_ref().ok_or(VaultError::VaultLocked)?;
        let acc = self
            .state
            .accounts
            .iter()
            .find(|a| a.id == account_id)
            .ok_or(VaultError::DecryptionFailed)?;

        if let Some(enc_p) = &acc.encrypted_password {
            let bytes = vk.decrypt_field(enc_p)?;
            let s = String::from_utf8(bytes).map_err(|_| VaultError::DecryptionFailed)?;
            Ok(Some(s))
        } else {
            Ok(None)
        }
    }

    /// Descifra el JSON de tokens de una cuenta (el blob completo del Credential Manager).
    /// Devuelve None si la cuenta no tiene tokens guardados.
    pub fn decrypt_account_tokens(&self, account_id: Uuid) -> Result<Option<String>> {
        let vk = self.unlocked_key.as_ref().ok_or(VaultError::VaultLocked)?;
        let acc = self
            .state
            .accounts
            .iter()
            .find(|a| a.id == account_id)
            .ok_or(VaultError::DecryptionFailed)?;

        if let Some(enc_t) = &acc.encrypted_tokens {
            let bytes = vk.decrypt_field(enc_t)?;
            let s = String::from_utf8(bytes).map_err(|_| VaultError::DecryptionFailed)?;
            Ok(Some(s))
        } else {
            Ok(None)
        }
    }

    /// Descifra las notas de una cuenta si existen.
    pub fn decrypt_account_notes(&self, account_id: Uuid) -> Result<Option<String>> {
        self.decrypt_optional_field(account_id, |a| &a.encrypted_notes)
    }

    /// Descifra los detalles adicionales de una cuenta si existen.
    pub fn decrypt_account_details(&self, account_id: Uuid) -> Result<Option<String>> {
        self.decrypt_optional_field(account_id, |a| &a.encrypted_details)
    }

    fn decrypt_optional_field<F>(&self, account_id: Uuid, selector: F) -> Result<Option<String>>
    where
        F: FnOnce(&VaultAccount) -> &Option<EncryptedField>,
    {
        let vk = self.unlocked_key.as_ref().ok_or(VaultError::VaultLocked)?;
        let acc = self
            .state
            .accounts
            .iter()
            .find(|a| a.id == account_id)
            .ok_or(VaultError::DecryptionFailed)?;

        if let Some(enc) = selector(acc) {
            let bytes = vk.decrypt_field(enc)?;
            let s = String::from_utf8(bytes).map_err(|_| VaultError::DecryptionFailed)?;
            Ok(Some(s))
        } else {
            Ok(None)
        }
    }

    /// Actualiza alias, correo, contraseña, notas, detalles y fin de suscripción de una cuenta existente.
    /// Conserva `encrypted_tokens` intacto y rechaza duplicados de `(provider, email)`.
    #[allow(clippy::too_many_arguments)]
    pub fn update_account(
        &mut self,
        account_id: Uuid,
        alias: &str,
        email: &str,
        password: Option<&str>,
        notes: Option<&str>,
        details: Option<&str>,
        subscription_ends_at: Option<&str>,
    ) -> Result<()> {
        let vk = self.unlocked_key.as_ref().ok_or(VaultError::VaultLocked)?;
        let now = Utc::now();
        let clean_email = email.trim();

        let target_provider = self
            .state
            .accounts
            .iter()
            .find(|a| a.id == account_id)
            .map(|a| a.provider.clone())
            .ok_or(VaultError::DecryptionFailed)?;

        if let Some(existing_id) = self.find_by_provider_email(&target_provider, clean_email)? {
            if existing_id != account_id {
                return Err(VaultError::DuplicateAccount {
                    provider: target_provider,
                    email: clean_email.to_string(),
                });
            }
        }

        let acc = self
            .state
            .accounts
            .iter_mut()
            .find(|a| a.id == account_id)
            .ok_or(VaultError::DecryptionFailed)?;

        let aad_email = format!("{}:1:email", account_id);
        acc.encrypted_email = vk.encrypt_field(clean_email.as_bytes(), &aad_email)?;

        acc.encrypted_password = match password.filter(|p| !p.is_empty()) {
            Some(p) => Some(vk.encrypt_field(p.as_bytes(), &format!("{}:1:password", account_id))?),
            None => None,
        };

        acc.encrypted_notes = match notes.filter(|n| !n.trim().is_empty()) {
            Some(n) => Some(vk.encrypt_field(n.as_bytes(), &format!("{}:1:notes", account_id))?),
            None => None,
        };

        acc.encrypted_details = match details.filter(|d| !d.trim().is_empty()) {
            Some(d) => Some(vk.encrypt_field(d.as_bytes(), &format!("{}:1:details", account_id))?),
            None => None,
        };

        acc.alias = alias.to_string();
        acc.subscription_ends_at = subscription_ends_at
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        acc.updated_at = now;
        self.state.updated_at = now;
        Ok(())
    }

    /// Elimina una cuenta por UUID y registra un tombstone para evitar que resucite al sincronizar.
    pub fn delete_account(&mut self, account_id: Uuid) -> Result<bool> {
        let vk = self.unlocked_key.as_ref().ok_or(VaultError::VaultLocked)?;
        let Some(pos) = self.state.accounts.iter().position(|a| a.id == account_id) else {
            return Ok(false);
        };
        let removed = self.state.accounts.remove(pos);
        let now = Utc::now();

        if let Ok(email_bytes) = vk.decrypt_field(&removed.encrypted_email) {
            if let Ok(email_str) = String::from_utf8(email_bytes) {
                let target_key = account_key(&removed.provider, &email_str);
                self.state.tombstones.retain(|t| {
                    if !t.provider.trim().eq_ignore_ascii_case(&target_key.0) {
                        return true;
                    }
                    match vk.decrypt_field(&t.encrypted_email) {
                        Ok(b) => match String::from_utf8(b) {
                            Ok(e) => e.trim().to_lowercase() != target_key.1,
                            Err(_) => true,
                        },
                        Err(_) => true,
                    }
                });
                self.state.tombstones.push(VaultTombstone {
                    provider: removed.provider,
                    encrypted_email: removed.encrypted_email,
                    deleted_at: now,
                });
            }
        }

        self.state.updated_at = now;
        Ok(true)
    }

    /// Fusiona el estado local con el estado remoto descargado del VPS.
    /// - Clave única de cuenta: `(provider, email)` (case-insensitive).
    /// - Cuentas nuevas en cualquiera de las dos PCs se conservan (ambas sobreviven).
    /// - Misma `(provider, email)` en ambos lados: gana el `updated_at` más reciente (Last-Write-Wins).
    /// - Eliminaciones (`tombstones`) más recientes que `account.updated_at` prevalecen.
    pub fn merge_remote_state(&mut self, remote: EncryptedVaultState) -> Result<MergeOutcome> {
        let vk = self.unlocked_key.as_ref().ok_or(VaultError::VaultLocked)?;
        let mut outcome = MergeOutcome::default();

        // 1. Fusionar tombstones por (provider, email), conservando el deleted_at más reciente
        let mut tomb_map: HashMap<(String, String), VaultTombstone> = HashMap::new();
        for t in &self.state.tombstones {
            if let Ok(b) = vk.decrypt_field(&t.encrypted_email) {
                if let Ok(email) = String::from_utf8(b) {
                    let key = account_key(&t.provider, &email);
                    tomb_map
                        .entry(key)
                        .and_modify(|cur| {
                            if t.deleted_at > cur.deleted_at {
                                *cur = t.clone();
                            }
                        })
                        .or_insert_with(|| t.clone());
                }
            }
        }
        for t in &remote.tombstones {
            if let Ok(b) = vk.decrypt_field(&t.encrypted_email) {
                if let Ok(email) = String::from_utf8(b) {
                    let key = account_key(&t.provider, &email);
                    match tomb_map.get_mut(&key) {
                        Some(cur) => {
                            if t.deleted_at > cur.deleted_at {
                                *cur = t.clone();
                                outcome.local_changed = true;
                            } else if cur.deleted_at > t.deleted_at {
                                outcome.remote_needs_upload = true;
                            }
                        }
                        None => {
                            tomb_map.insert(key, t.clone());
                            outcome.local_changed = true;
                        }
                    }
                }
            }
        }
        // Si local tenía tombstones que no estaban en remoto
        for k in tomb_map.keys() {
            let in_remote = remote.tombstones.iter().any(|t| {
                vk.decrypt_field(&t.encrypted_email)
                    .ok()
                    .and_then(|b| String::from_utf8(b).ok())
                    .map(|e| account_key(&t.provider, &e) == *k)
                    .unwrap_or(false)
            });
            if !in_remote {
                outcome.remote_needs_upload = true;
            }
        }

        // 2. Indexar cuentas locales y remotas por (provider, email)
        let mut local_map: HashMap<(String, String), VaultAccount> = HashMap::new();
        for acc in &self.state.accounts {
            if let Ok(b) = vk.decrypt_field(&acc.encrypted_email) {
                if let Ok(email) = String::from_utf8(b) {
                    let key = account_key(&acc.provider, &email);
                    local_map
                        .entry(key)
                        .and_modify(|cur| {
                            // Deduplicar si había duplicados locales previos
                            outcome.local_changed = true;
                            outcome.remote_needs_upload = true;
                            if acc.updated_at > cur.updated_at {
                                *cur = acc.clone();
                            }
                        })
                        .or_insert_with(|| acc.clone());
                }
            }
        }

        let mut remote_map: HashMap<(String, String), VaultAccount> = HashMap::new();
        for acc in &remote.accounts {
            if let Ok(b) = vk.decrypt_field(&acc.encrypted_email) {
                if let Ok(email) = String::from_utf8(b) {
                    let key = account_key(&acc.provider, &email);
                    remote_map
                        .entry(key)
                        .and_modify(|cur| {
                            outcome.remote_needs_upload = true;
                            if acc.updated_at > cur.updated_at {
                                *cur = acc.clone();
                            }
                        })
                        .or_insert_with(|| acc.clone());
                }
            }
        }

        // 3. Reunir todas las claves únicas y resolver conflictos
        let mut all_keys: Vec<(String, String)> = local_map.keys().cloned().collect();
        for k in remote_map.keys() {
            if !local_map.contains_key(k) {
                all_keys.push(k.clone());
            }
        }

        let mut merged_accounts: Vec<VaultAccount> = Vec::with_capacity(all_keys.len());
        for key in all_keys {
            let tomb_dt = tomb_map.get(&key).map(|t| t.deleted_at);
            let local_raw = local_map.remove(&key);
            let remote_raw = remote_map.remove(&key);

            let local_alive = match local_raw {
                Some(acc) => {
                    if tomb_dt.is_some_and(|dt| dt > acc.updated_at) {
                        outcome.local_changed = true;
                        outcome.removed_by_tombstone += 1;
                        None
                    } else {
                        Some(acc)
                    }
                }
                None => None,
            };

            let remote_alive = match remote_raw {
                Some(acc) => {
                    if tomb_dt.is_some_and(|dt| dt > acc.updated_at) {
                        outcome.remote_needs_upload = true;
                        None
                    } else {
                        Some(acc)
                    }
                }
                None => None,
            };

            match (local_alive, remote_alive) {
                (Some(l), None) => {
                    merged_accounts.push(l);
                    outcome.remote_needs_upload = true;
                }
                (None, Some(r)) => {
                    merged_accounts.push(r);
                    outcome.local_changed = true;
                    outcome.added_from_remote += 1;
                }
                (Some(l), Some(r)) => {
                    if r.updated_at > l.updated_at {
                        merged_accounts.push(r);
                        outcome.local_changed = true;
                        outcome.updated_from_remote += 1;
                    } else if l.updated_at > r.updated_at {
                        merged_accounts.push(l);
                        outcome.remote_needs_upload = true;
                    } else {
                        merged_accounts.push(l);
                    }
                }
                (None, None) => {}
            }
        }

        if outcome.local_changed {
            merged_accounts.sort_by(|a, b| a.created_at.cmp(&b.created_at).then(a.id.cmp(&b.id)));
            let mut merged_tombstones: Vec<VaultTombstone> = tomb_map.into_values().collect();
            merged_tombstones.sort_by(|a, b| a.deleted_at.cmp(&b.deleted_at));
            self.state.accounts = merged_accounts;
            self.state.tombstones = merged_tombstones;
            self.state.updated_at = Utc::now().max(self.state.updated_at).max(remote.updated_at);
        }

        Ok(outcome)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn editar_y_descifrar_credenciales_con_datos_falsos() {
        let (mut vault, _) = Vault::create_new("FakeMasterPass123!", None).expect("create");
        let id = vault
            .add_account(
                "agy",
                "cuenta-falsa",
                "test-fake-user@example.com",
                None,
                Some("{\"fake\":true}"),
                None,
            )
            .expect("add");

        vault
            .update_account(
                id,
                "cuenta-editada",
                "test-fake-user2@example.com",
                Some("FakePass123!"),
                Some("Nota falsa"),
                Some("Detalle falso"),
                Some("2026-12-31"),
            )
            .expect("update");

        // Bloquear y volver a desbloquear para confirmar persistencia en state cifrado
        let serialized = serde_json::to_string(vault.state()).expect("serialize");
        assert!(!serialized.contains("FakePass123!"));
        assert!(!serialized.contains("Nota falsa"));
        assert!(!serialized.contains("Detalle falso"));

        let loaded_state: EncryptedVaultState =
            serde_json::from_str(&serialized).expect("deserialize");
        let mut reopened = Vault::load_locked(loaded_state);
        reopened
            .unlock_with_password("FakeMasterPass123!")
            .expect("unlock");

        assert_eq!(
            reopened.decrypt_account_email(id).unwrap(),
            "test-fake-user2@example.com"
        );
        assert_eq!(
            reopened.decrypt_account_password(id).unwrap().as_deref(),
            Some("FakePass123!")
        );
        assert_eq!(
            reopened.decrypt_account_notes(id).unwrap().as_deref(),
            Some("Nota falsa")
        );
        assert_eq!(
            reopened.decrypt_account_details(id).unwrap().as_deref(),
            Some("Detalle falso")
        );
        assert_eq!(
            reopened.decrypt_account_tokens(id).unwrap().as_deref(),
            Some("{\"fake\":true}")
        );
    }

    #[test]
    fn unicidad_por_proveedor_y_correo_permite_mismo_alias() {
        let (mut vault, _) = Vault::create_new("FakeMasterPass123!", None).expect("create");
        let id1 = vault
            .add_account("agy", "Trabajo", "uno@example.com", None, None, None)
            .expect("add 1");
        // Mismo alias ("Trabajo") pero distinto correo -> permitido
        let id2 = vault
            .add_account("agy", "Trabajo", "dos@example.com", None, None, None)
            .expect("add 2");
        assert_ne!(id1, id2);

        // Mismo proveedor + correo (incluso con mayúsculas/espacios) -> rechazado
        let dup = vault.add_account("AGY", "Otro", " UNO@example.com ", None, None, None);
        assert!(matches!(dup, Err(VaultError::DuplicateAccount { .. })));

        // Mismo correo en distinto proveedor -> permitido
        vault
            .add_account("codex", "Trabajo", "uno@example.com", None, None, None)
            .expect("add codex");

        // Editar correo hacia otro ya existente en el mismo proveedor -> rechazado
        let upd_dup =
            vault.update_account(id2, "Trabajo", "uno@example.com", None, None, None, None);
        assert!(matches!(upd_dup, Err(VaultError::DuplicateAccount { .. })));
    }

    #[test]
    fn merge_cuentas_nuevas_conflictos_y_eliminaciones() {
        // Simula dos PCs que parten del mismo estado base
        let (mut pc_a, _) = Vault::create_new("FakeMasterPass123!", None).expect("create");
        let shared_id = pc_a
            .add_account("agy", "Base", "base@example.com", None, None, None)
            .expect("base");
        let base_state = pc_a.state().clone();

        let mut pc_b = Vault::load_locked(base_state);
        pc_b.unlock_with_password("FakeMasterPass123!")
            .expect("unlock b");

        // PC-A agrega cuenta_a y edita Base primero
        pc_a.add_account("agy", "Solo A", "solo-a@example.com", None, None, None)
            .expect("add a");
        pc_a.update_account(
            shared_id,
            "Edit A",
            "base@example.com",
            None,
            None,
            None,
            None,
        )
        .expect("edit a");

        // PC-B agrega cuenta_b y edita Base después (más reciente), y también agrega la misma cuenta que A con distinto alias
        std::thread::sleep(std::time::Duration::from_millis(15));
        pc_b.add_account("codex", "Solo B", "solo-b@example.com", None, None, None)
            .expect("add b");
        pc_b.update_account(
            shared_id,
            "Edit B",
            "base@example.com",
            None,
            None,
            None,
            None,
        )
        .expect("edit b");
        // Misma (agy, misma@example.com) creada en ambas PCs -> gana B por ser más reciente
        pc_a.add_account("agy", "Misma en A", "misma@example.com", None, None, None)
            .expect("misma a");
        std::thread::sleep(std::time::Duration::from_millis(15));
        pc_b.add_account("agy", "Misma en B", "misma@example.com", None, None, None)
            .expect("misma b");

        // Merge en PC-A con estado de PC-B
        let outcome = pc_a
            .merge_remote_state(pc_b.state().clone())
            .expect("merge");
        assert!(outcome.local_changed);
        assert!(outcome.remote_needs_upload);
        assert_eq!(outcome.added_from_remote, 1); // solo-b
        assert_eq!(outcome.updated_from_remote, 2); // base + misma

        // Deben existir 4 cuentas únicas: base, solo-a, solo-b, misma
        assert_eq!(pc_a.state().accounts.len(), 4);
        let base_acc = pc_a
            .state()
            .accounts
            .iter()
            .find(|a| pc_a.decrypt_account_email(a.id).unwrap() == "base@example.com")
            .unwrap();
        assert_eq!(base_acc.alias, "Edit B");
        let misma_acc = pc_a
            .state()
            .accounts
            .iter()
            .find(|a| pc_a.decrypt_account_email(a.id).unwrap() == "misma@example.com")
            .unwrap();
        assert_eq!(misma_acc.alias, "Misma en B");

        // Eliminación con tombstone: PC-A borra solo-b y PC-B hace merge -> no resucita
        std::thread::sleep(std::time::Duration::from_millis(15));
        let solo_b_id = pc_a
            .find_by_provider_email("codex", "solo-b@example.com")
            .unwrap()
            .unwrap();
        assert!(pc_a.delete_account(solo_b_id).unwrap());

        let outcome_b = pc_b
            .merge_remote_state(pc_a.state().clone())
            .expect("merge b");
        assert!(outcome_b.local_changed);
        assert_eq!(outcome_b.removed_by_tombstone, 1);
        assert!(pc_b
            .find_by_provider_email("codex", "solo-b@example.com")
            .unwrap()
            .is_none());
    }
}
