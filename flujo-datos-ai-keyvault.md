# 🗺️ Mapa Completo de Flujo de Datos — AI KeyVault

> **Fecha:** 2026-11-28 | **Versión:** Post-refactor (multi-usuario estricto + sync inteligente con merge)

---

## 1. Arquitectura General

```
┌─────────────────────────────────────────────────────────────────────┐
│                        USUARIO FINAL                                │
│       (Desktop App — Tauri 2 + React + vault.json cifrado local)    │
└────────────────────────────┬────────────────────────────────────────┘
                             │ HTTP (reqwest desde Rust)
                             ▼
┌─────────────────────────────────────────────────────────────────────┐
│              VPS  198.211.97.243:3010  (Rust Axum)                  │
│   Un único servicio central para todos los usuarios                 │
│   Base de datos: SQLite en /opt/ai-keyvault/data/keyvault.db        │
└───────────────┬────────────────────────────┬────────────────────────┘
                │ GitHub Actions (cron 4 UTC) │
                ▼                            ▼
┌──────────────────────────┐   ┌────────────────────────────────────┐
│  keyvault.db (VPS)       │   │  Repo: ai_keyvault_data (GitHub)   │
│  (producción activa)     │   │  backups/keyvault_TIMESTAMP.db.enc  │
└──────────────────────────┘   │  (backups cifrados automáticos)     │
                               └────────────────────────────────────┘
```

> [!NOTE]
> **`ai_keyvault_data`** es un repositorio **solo de datos**. GitHub Actions descarga `keyvault.db` del VPS, lo cifra con AES-256-CBC (`BACKUP_ENCRYPTION_KEY`), y lo sube como commit. La app de escritorio **nunca** escribe ni lee bóvedas desde ese repositorio (solo consulta la fecha del último commit para mostrarla en Ajustes).

---

## 2. Tablas SQLite en el VPS (`keyvault.db`)

| Tabla | Clave / partición | Qué guarda |
|-------|-------------------|------------|
| `users` | `username` | Credenciales de app (`auth_key_hash`, parámetros KDF Argon2id, `failed_attempts`, `locked_until`) |
| `user_vaults` | `username` | Bóveda cifrada (`encrypted_payload`, `version`, `checksum_sha256`, `device_id`, `updated_at`) por usuario |
| `quota_readings` | `id` (particionado por `account_id` UUID) | Serie temporal de cuota (`provider`, `pool`, `tokens_used`, `tokens_limit`, `percent_used`, `reset_time`, `source`, `read_at`) |
| `quota_leases` | `account_id` | Leases anti-duplicados entre PCs (`locked_by_device`, `locked_until`, `last_read_at`) |
| `chat_sessions` | `(id, account_id)` | Metadatos de chats agy/Codex (`provider`, `title`, `created_at`, `updated_at`, `device_id`, `archived`) |
| `ping_log` | `id` (`account_id`) | Historial de pings de salud (`provider`, `device_id`, `success`, `error`, `duration_ms`, `is_manual`, `pinged_at`) |
| `switch_log` | `id` (`to_account_id`) | Historial de rotaciones de cuenta activa (`from_account_id`, `provider`, `device_id`, `success`, `reason`, `switched_at`) |
| `alert_log` | `id` (`account_id`) | Historial de alertas disparadas (`provider`, `pool`, `level`, `percent_used`, `notified_toast`, `notified_ntfy`, `detected_at`) |
| `devices` | `id` | Dispositivos asociados al iniciar sesión o consultar dispositivos |
| `vault_snapshots` | `version` (legacy) | ⚠️ Legado sin uso activo — sus endpoints fueron eliminados; se conserva la tabla vacía/histórica en el schema |

---

## 3. Almacenamiento Local en la PC (`%APPDATA%\com.miguelgotea.ai-keyvault\`)

No existe una base de datos SQLite local en la app; todo vive en archivos cifrados y estado en RAM:

```
%APPDATA%\com.miguelgotea.ai-keyvault\
├── vault.json              ← Bóveda cifrada (EncryptedVaultState en JSON)
├── session.json            ← Metadatos de sesión activa (username, display_name, device_id)
├── identity-map.enc/.key   ← Mapa cifrado "{provider}:{email}" → UUID para el poller
├── dpapi.cache             ← Caché DPAPI opcional (opt-in)
└── alerts-muted-until.txt  ← Silencio temporal de alertas (opcional)

AppState (RAM):
  - VaultState { vault: Option<Vault { state: EncryptedVaultState, unlocked_key: Option<VaultKey> }> }
  - SessionAuthState { auth: Option<SessionAuth { server_url, username, auth_key_hex }> }
  - PollerManager { proceso sidecar ai-keyvault-poller }
```

---

## 4. Flujos de Datos

### 4.1 🔐 Autenticación de Usuario (Primer arranque y Login)

```mermaid
flowchart TD
    A([Usuario abre app en /unlock]) --> B{¿Existe session.json\ny vault.json en esta PC?}
    B -- No --> C[Pantalla bitwarden-style:\nIniciar sesión / Crear usuario]
    C -- Crear usuario --> D[Derivar AuthKey + MDK con Argon2id\nCrear Vault nueva + RecoveryKey]
    D --> E[POST /api/auth/register\nguarda users + user_vaults]
    C -- Iniciar sesión --> F[POST /api/auth/params\nobtiene kdf_salt + params]
    F --> G[Derivar AuthKey en cliente\nPOST /api/auth/login]
    G --> H[VPS verifica auth_key_hash\nretorna encrypted_payload de user_vaults]
    H --> I[Descifrar con contraseña maestra\nGuardar vault.json + session.json + identity-map.enc]
    B -- Sí --> J[Pedir contraseña maestra]
    J --> K[Descifrar vault.json\nDerivar AuthKey → SessionAuthState en RAM]
    E --> L([App desbloqueada → inicia Poller + Auto-Sync])
    I --> L
    K --> L
```

---

### 4.2 ☁️ Sincronización Inteligente Unificada (`sync_vault_smart`)

Se ejecuta desde el **botón único `🔄 Sincronizar ahora`**, en el **timer automático** (cada 5–60 min, default 15 min), al **editar/crear/eliminar cuentas**, al **cerrar la app** (`RunEvent::Exit`) y antes de **cerrar sesión global** (`global_logout`).

```mermaid
flowchart TD
    S1([Trigger: botón 'Sincronizar ahora'\no auto-sync / cierre / cambio cuenta]) --> S2{¿SessionAuthState activa\ny bóveda desbloqueada?}
    S2 -- No --> S3[Error claro: sin sesión o bloqueada]
    S2 -- Sí --> S4[1. POST /api/auth/vault/download\ndescarga bóveda actual de user_vaults]
    S4 --> S5{¿Existe bóveda\nen el VPS?}
    S5 -- No 404/400 --> S6[need_upload = true]
    S5 -- Sí 200 OK --> S7[2. merge_remote_state en RAM\nDescifra correos con VaultKey]
    S7 --> S8{Resolución por clave única\nprovider + email}
    S8 --> S9[• Cuenta solo local → se conserva + need_upload\n• Cuenta solo remota → se agrega + local_changed\n• Ambos lados → gana updated_at más reciente\n• Tombstone más reciente → se elimina en ambos]
    S9 --> S10{¿local_changed?}
    S10 -- Sí --> S11[Guardar vault.json + identity-map.enc\nEmitir evento vault-reloaded → refetch UI]
    S10 -- No --> S12{¿need_upload?}
    S11 --> S12
    S6 --> S13[3. POST /api/auth/vault\nsube vault.json fusionado a user_vaults]
    S12 -- Sí --> S13
    S12 -- No --> S14([Fin: Ya está al día])
    S13 --> S14
```

> [!IMPORTANT]
> **Zero-Knowledge:** El servidor **nunca** descifra la bóveda ni hace merge. Toda la fusión por `(provider, email)` ocurre en la RAM del cliente donde vive `VaultKey`, y al VPS solo sube el blob ya cifrado.

---

### 4.3 📊 Poller de Cuota (Monitoreo automático de APIs de IA)

```mermaid
flowchart TD
    P1([App desbloqueada\n'Sin agente en esta PC' = false]) --> P2[Spawn sidecar ai-keyvault-poller\ncon AKYV_IDENTITY_MAP_PATH]
    P2 --> P3{Loop cada 10 min}
    P3 --> P4[Leer cuenta activa del SO\nCredential Manager agy / auth.json Codex]
    P4 --> P5[Resolver email → UUID\nen identity-map.enc]
    P5 --> P6[POST /api/quota/lease\nadquirir lease anti-duplicado]
    P6 --> P7[Consultar cuota real\nagy --print /usage / Codex]
    P7 --> P8[POST /api/quota/readings\nVPS: INSERT quota_readings]
    P8 --> P9[Alerter evalúa umbrales\nWindows Toast / ntfy + POST /api/alerts]
    P9 --> P3
```

---

### 4.4 💬 Historial de Chats, 🏥 Pings y 🔄 Switches

```mermaid
flowchart LR
    subgraph POLLER_APP ["Cliente (Poller / App Desktop)"]
        C[Chat Collector\nagy brain / Codex state_5.sqlite]
        P[Ping Engine\nexecute_real_ping]
        SW[Account Switcher\nswitch_account / undo]
    end

    subgraph VPS_DB ["VPS (198.211.97.243:3010)"]
        T1[(chat_sessions)]
        T2[(ping_log)]
        T3[(switch_log)]
        T4[(alert_log)]
    end

    C -->|POST /api/chats| T1
    P -->|POST /api/pings| T2
    SW -->|POST /api/switch| T3
    T1 -->|GET /api/chats/:account_id| POLLER_APP
    T2 -->|GET /api/pings| POLLER_APP
    T3 -->|GET /api/switch/history| POLLER_APP
    T4 -->|GET /api/alerts| POLLER_APP
```

---

### 4.5 🔑 Estructura Interna de la Bóveda (`EncryptedVaultState`)

```
EncryptedVaultState (serializado en vault.json y en user_vaults.encrypted_payload)
├── version, salt, kdf_params
├── wrapped_vault_key_master, wrapped_vault_key_recovery
├── accounts[]  (unicidad estricta por provider + email)
│   ├── id (Uuid)
│   ├── provider ("agy" | "codex")
│   ├── alias (editable / repetible libremente)
│   ├── encrypted_email, encrypted_password, encrypted_tokens
│   ├── encrypted_notes, encrypted_details, subscription_ends_at
│   └── created_at, updated_at (controla Last-Write-Wins en merge)
├── tombstones[]  (evita resurrección de cuentas eliminadas)
│   ├── provider
│   ├── encrypted_email
│   └── deleted_at
└── updated_at
```

---

### 4.6 🚪 Cierre de Sesión Global en esta PC (`global_logout`)

```mermaid
flowchart TD
    L1([Usuario confirma\n'Cerrar sesión global en esta PC']) --> L2[Cancelar auto-sync]
    L2 --> L3[Ejecutar sync_vault_smart\ndescarga → merge → sube al VPS]
    L3 --> L4[Detener poller + cancelar autolock]
    L4 --> L5[Limpiar VaultState y SessionAuthState en RAM]
    L5 --> L6[Eliminar archivos locales:\nvault.json, session.json,\nidentity-map.enc/.key, dpapi.cache]
    L6 --> L7[Limpiar localStorage y navegar a /unlock]
    L7 --> L8([PC limpia; si vuelve a iniciar sesión,\ndescarga todo de user_vaults])
```

---

### 4.7 💾 Backup Automático (`GitHub Actions → ai_keyvault_data`)

```mermaid
flowchart TD
    B1([Cron diario 04:00 UTC\n.github/workflows/backup.yml]) --> B2[SSH al VPS]
    B2 --> B3[Copiar keyvault.db completa]
    B3 --> B4[Cifrar con AES-256-CBC\nkeyvault_TIMESTAMP.db.enc]
    B4 --> B5[Commit + push a MiguelGotea/ai_keyvault_data]
    B5 --> B6([Respaldo cifrado histórico en GitHub])
```

---

## 5. Aislamiento de Datos por Usuario

| Dato | Partición | Visible para otros usuarios de la app |
|------|-----------|--------------------------------------|
| Contraseña y parámetros KDF | `username` (`users`) | ❌ Nunca |
| Bóveda cifrada | `username` (`user_vaults`) | ❌ Nunca (cifrado de conocimiento cero) |
| Cuentas de IA (correos, claves, tokens) | Dentro de `user_vaults` | ❌ Nunca |
| Cuota, chats, pings, switches, alertas | `account_id` (UUID opaco) | ⚠️ Solo si dos usuarios registraran la misma cuenta de IA y compartieran UUID (cada bóveda genera su propio UUID salvo cuentas clonadas) |
| Backup `.db.enc` | Toda la BD del VPS | Solo acceso admin en repo privado `ai_keyvault_data` |

---

## 6. Endpoints de Bóveda y Auth Activos vs Eliminados

| Método | Ruta | Estado | Función |
|--------|------|--------|---------|
| POST | `/api/auth/register` | ✅ Activo | Crear usuario nuevo + bóveda inicial |
| POST | `/api/auth/params` | ✅ Activo | Obtener parámetros KDF (sin enumerar usuarios) |
| POST | `/api/auth/login` | ✅ Activo | Autenticar `AuthKey` y descargar bóveda |
| POST | `/api/auth/vault` | ✅ Activo | Subir bóveda cifrada a `user_vaults` |
| POST | `/api/auth/vault/download` | ✅ Activo | Descargar bóveda cifrada desde `user_vaults` |
| POST | `/api/devices/register` | ❌ Eliminado | Legado usuario-global sin sesión |
| GET / POST | `/api/vault/sync` | ❌ Eliminado | Legado usuario-global sobre `vault_snapshots` |
