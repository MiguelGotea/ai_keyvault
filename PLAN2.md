# PLAN2.md — Segunda Etapa: App de Escritorio Tauri 2

**Versión del documento:** 2.1.0 — actualizado 2026-11-30
**Fecha de inicio:** 2026-11-25
**Estado real:** ✅ App v0.3.25 estable. Fases 18–29 completadas y verificadas en uso real.
**Referencia de entrada:** `docs/desktop-app-insumos.md` — spec completo del frontend

---

## Cómo leer este documento

- **Nomenclatura de etapas:** etapa 1 = backend (`PLAN.md`, congelado) · **etapa 2 = esta app de escritorio** · etapa 3 (futura) = proveedores adicionales (Fase 9).
- **Leyenda:** ✅ terminado y verificado en uso real · 🟡 código escrito, sin verificar · ⬜ pendiente · ⏸ pospuesto · ⚠ desviación o contradicción abierta.
- **Etiquetas de decisión:** `[DECIDIDO]` no se reabre sin bloqueo técnico documentado · `[PROPUESTA]` requiere aprobación del autor antes de implementarse · `[VERIFICADO]` / `[SUPUESTO]` según evidencia.
- Las secciones de las Fases 10–16 se conservan como **registro histórico**. Donde una decisión fue superada por la Fase 17 está marcada **[SUPERADO]**.
- La fuente de verdad de lo decidido es la sección «Decisiones» de abajo.

### Estado real por fase

| Fase | Contenido | Estado |
|------|-----------|--------|
| 10 | Scaffold, toolchain MSVC, CI | ✅ |
| 11 | Comunicación Rust ↔ VPS ↔ React | ✅ |
| 12 | Bóveda local, desbloqueo, bandeja | ✅ |
| 13 | Dashboard y gestión de cuentas | ✅ |
| 14 | Autobloqueo y sync de bóveda | ✅ |
| 15 | Ping, alertas, chats, ajustes | ✅ |
| 16 | Estadísticas e instalador | ✅ |
| 17 | Alineación con el diseño original | ✅ |
| **18** | **Reconexión del flujo de datos** | **✅ Completada (2026-11-25)** |
| **19** | **Sesión de usuario y primer arranque** | **✅ Completada (2026-11-26)** |
| **20** | **Credenciales de cuenta y portapapeles** | **✅ Completada (2026-11-26)** |
| **21** | **Alertas con alternativa y botón de cambio** | **✅ Completada (2026-11-28)** |
| **22** | **Silenciar alertas, suscripción, consulta fallando** | **✅ Completada (2026-11-28)** |
| **23** | **Paleta de comandos Ctrl+K** | **✅ Completada (2026-11-28)** |
| **24** | **Detalle de cuenta con 6 pestañas** | **✅ Completada (2026-11-28)** |
| **25** | **Tema claro/oscuro y Mis dispositivos** | **✅ Completada (2026-11-28)** |
| **26** | **Cierre del switch con Deshacer** | **✅ Completada (2026-11-28)** |
| **27** | **Estadísticas ampliadas y Experimento de cooldown** | **✅ Completada (2026-11-28)** |
| **28** | **Versión portable y firma Authenticode** | **✅ Completada (2026-11-28)** |
| **29** | **Ping v2: modelo por pool, modal bloqueante, cuota post-ping, fechas unificadas** | **✅ Completada (2026-11-30)** |
## Resumen ejecutivo

La primera etapa dejó el backend 100% operativo (VPS `198.211.97.243:3010`, API axum, SQLite, CI/CD). Esta segunda etapa construye la **app de escritorio Tauri 2** (Rust + React + TypeScript) que consume ese backend como cliente.

**Principio de arquitectura clave:** todo el tráfico HTTP al VPS se realiza desde **comandos Rust en Tauri** (`#[tauri::command]`), no desde `fetch()` en React. Esto evita problemas de CORS, CSP y contenido mixto, y mantiene la seguridad.

**Fuera de alcance en esta etapa:**
- Fase 9 (proveedores adicionales: Claude, Gemini, Grok, OpenCode) — se pospone
- Chats web de ChatGPT.com / Gemini.com — sin API pública de historial
- Subdominio + TLS en VPS — se agrega cuando se consiga el subdominio (Caddy ya instalado)

---

## Estado al inicio — Backend verificado ✅

| Elemento | Estado |
|----------|--------|
| Servidor activo `198.211.97.243:3010` | ✅ Operativo |
| `crates/core` (bóveda, Argon2id, XChaCha20) | ✅ Listo para reusar |
| `crates/poller` (binario `ai-keyvault-poller`) | ✅ Listo para empaquetar como sidecar |
| `crates/alerter` (detector + toast + ntfy) | ✅ Integrado en el poller |
| `providers/agy` (Credential Manager, switch, chats) | ✅ Listo |
| `providers/codex` (auth.json, switch, chats SQLite) | ✅ Listo |
| Backup diario → `ai_keyvault_data` (GitHub) | ✅ Workflow activo |
| CI/CD deploy-server en verde | ✅ |
| `apps/desktop/` | *(histórico: scaffold al inicio de la etapa; el estado actual está en la tabla «Estado real por fase»)* |

---

## Decisiones de arquitectura (confirmadas antes de arrancar)

> Estas decisiones están cerradas. No se reabren salvo bloqueo técnico documentado.

| Tema | Decisión |
|------|----------|
| Framework desktop | **Tauri 2** (Rust + React 18 + TypeScript + Vite) |
| Toolchain Windows | **MSVC** para Tauri (`x86_64-pc-windows-msvc`). GNU se mantiene para cross-compile al VPS. Ambos coexisten; `apps/desktop/src-tauri/rust-toolchain.toml` fuerza MSVC solo en ese directorio. |
| Comunicación UI → VPS | **Todo por comandos Rust** (`#[tauri::command]` con `reqwest`). Sin `fetch()` externo en React. CSP configurada para bloquearlo. |
| Poller | Sidecar Tauri. Proceso hijo que corre mientras la app está abierta. Se detiene al Salir. No depende de la bóveda (lee del SO directamente). *(Ajustado por D-01, D-02 y D-03, ya decididas.)* |
| Nombre del sidecar | `ai-keyvault-poller-x86_64-pc-windows-msvc.exe` en disco. Referenciado como `"binaries/ai-keyvault-poller"` en `tauri.conf.json`. |
| Autobloqueo | Bloquea solo la UI. `vault.lock()` hace `zeroize` de `VaultKey`. El poller **sigue corriendo**. |
| IPC poller ↔ Tauri | Solo expone: `poller_status`, `poller_pause`, `poller_resume`. **Nunca descifrado ni credenciales**. |
| DPAPI | Opt-in, **desactivado por defecto**. Con advertencia clara. |
| Cierre de ventana | Minimizar a System Tray (bandeja). Menú: Abrir, Pausar poller, Salir. |
| Distribución | Solo instalador `.msi`/`.exe` generado por GitHub Actions (`windows-latest`). |
| VPS TLS | Sin subdominio por ahora. IP directa `198.211.97.243:3010`. Caddy instalado, pendiente de configurar cuando se obtenga subdominio. |
| Proveedores en UI | Solo agy + Codex (los únicos con backend implementado). |
| Workspace Cargo desktop | `apps/desktop/src-tauri/Cargo.toml` declara `[workspace]` vacío. Tiene su propio `Cargo.lock` y `target/`. Usa `crates/core` como path dependency. |
| ai_keyvault_data | Backup automático ya funciona (workflow `backup.yml`). La UI muestra estado del último backup en Configuración *(🟡 no implementado)*. Ver D-04 (dump cifrado + restauración probada). |

---

### Decisiones tomadas durante la implementación (Fases 14–17) — `[DECIDIDO]`

| Tema | Decisión | Origen |
|------|----------|--------|
| Autobloqueo | **Opt-in: 0 = desactivado por defecto** (el prompt original pedía 15 min). Desvío consciente. | F14 |
| Fuente de verdad de *qué cuentas existen* | **La bóveda.** El VPS guarda lecturas y registros (cuota, alertas, pings, switches, chats), no la lista de cuentas. | F17 |
| Concepto «Activar cuenta» | **No existe.** Solo «Usar en esta PC» (switch). | F17 |
| Agregar cuenta | **Captura desde el login del SO**, nunca formulario manual de tokens. agy: flujo OAuth guiado (limpia credencial, abre `agy`, espera hasta 120 s, captura). Codex: importar el `auth.json` actual. | F17 |
| Switch de cuenta | Escribe el **blob completo descifrado** de la bóveda (agy: Credential Manager `gemini:antigravity`; Codex: `auth.json`). **Nunca JSON sintético.** | F17 |
| Booleanos del VPS | SQLite los devuelve como 0/1; el cliente usa el deserializador `de_bool_or_int`. | F17 |

### Decisiones cerradas el 2026-11-25 (respuestas del autor) — `[DECIDIDO]`

| ID | Tema | Decisión |
|----|------|----------|
| D-01 | Alcance del poller | Lee **solo la cuenta activa** de cada PC. Las demás cuentas muestran su **última lectura conocida con su antigüedad** y el reinicio guardado en esa lectura. No se rotan cuentas para leer. Probar Codex por cuenta con `CODEX_HOME` queda como mejora futura, no se hace ahora. |
| D-02 | Identidad de cuenta | **UUID opaco de la bóveda** en toda la cadena (VPS, poller, app). El poller usa un mapa local cifrado correo→UUID. El VPS deja de ver correos. Prohibido cruzar por alias. |
| D-03 | Arranque del poller | Sigue siendo sidecar. Se agrega la opción **«Iniciar con Windows»** en Ajustes (opt-in, app en bandeja). |
| D-04 | Respaldo `ai_keyvault_data` | El dump se **cifra antes de subirlo** y se prueba una **restauración real**. La fecha del último backup se muestra en Ajustes. |
| D-05 | Transporte | Se mantiene IP directa por HTTP. TLS con subdominio queda como tarea futura (no hay subdominio). |
| D-06 | Frecuencia | 10 min para la cuenta activa. *Con D-01 los 60 min para «las demás» no tienen qué leer; aplicarán solo si en el futuro se leen cuentas no activas.* |
| D-07 | Correo y contraseña | Se guardan **cifrados** por cuenta, junto con alias, notas y detalles, con botón de copiar y **limpieza del portapapeles a 30 s** (Fase 20). |
| D-08 | Autobloqueo | **0 = desactivado por defecto** (opt-in). Desvío aprobado respecto al prompt original (15 min). |
| D-09 | Ping automático | Solo sobre la **cuenta activa**. Para las demás, la app avisa «esta cuenta necesita ping» y el usuario la activa con «Usar en esta PC» y hace el ping manual. |
| D-10 | Proveedores adicionales | Claude, Gemini, OpenCode y Grok (etapa 3) quedan **fuera** hasta que la etapa 2 esté verificada de punta a punta. |
| D-11 | Orden después de la Fase 18 | Fase 19 sesión → Fase 20 credenciales → alternativa en alertas → silenciar/suscripción → `Ctrl+K` → pestañas de detalle → tema claro y dispositivos → resto (ver Fases 19–28). Nada de eso entra en la Fase 18. |
| D-12 | Sesión y primer arranque | Estilo Bitwarden. Ver Fase 19. El cierre de sesión global **no** afecta los logins de agy/Codex. |
| D-13 | Arranque desde cero | Las bases de datos (VPS y locales) fueron **limpiadas** el 2026-11-25. No hay nada en producción: **sin código de migración ni compatibilidad hacia atrás**. Entorno de verificación: **2 PCs** (PC-A y PC-B). |

**Limitación aceptada:** una cuenta que no está activa en ninguna PC no tiene lectura en vivo, solo la última conocida. La consulta desde el VPS 24/7 sigue ⏸.

---

## Fases de la segunda etapa

Cada fase termina con: **tests pasando, CI en verde, escaneo de secretos limpio, documentación actualizada, y esta sección actualizada con el estado real.**

---

### Fase 10 — Scaffolding, entorno, CI temprano y build de prueba

**Estado:** ✅ Completada (código) — 2026-11-25 — pendiente de primer `cargo tauri build` por el usuario
**Fecha de inicio:** 2026-11-25

**Objetivo:** Que `cargo tauri build` genere un `.msi` funcional (aunque la app esté vacía) con el sidecar del poller correctamente empaquetado. Detectar errores de CI temprano.

#### Hallazgos durante el desarrollo

| Hallazgo | Impacto | Solución aplicada |
|----------|---------|------------------|
| `cmake` no instalado en la PC de desarrollo | `rusqlite bundled` (en `providers/codex`) fallaría al compilar el desktop | **Decisión:** `crates/core`, `providers/agy`, `providers/codex` NO se incluyen como dependencias del desktop en Fase 10. Se agregarán en Fase 12 cuando se necesiten. El desktop se comunica con el backend VPS via `reqwest`. **[SUPERADO en F17: `providers/agy` no requiere cmake; solo `providers/codex` (`rusqlite bundled`) sí.]** |
| `thiserror v2` en desktop vs `v1` en crates backend | Cargo puede coexistir ambas versiones sin conflicto, pero para consistencia | Unificado en `thiserror = "1"` en el desktop |
| `rust-toolchain.toml` necesita especificar el triple completo | Con solo `channel = "stable"` y dos toolchains instalados (gnu/msvc), no garantiza MSVC | Cambiado a `channel = "stable-x86_64-pc-windows-msvc"` |
| `webviewInstallMode: offlineInstaller` requiere un MSI de WebView2 | Innecesario para testing local — WebView2 ya está instalado | Cambiado a `downloadBootstrapper` para el primer build de prueba |
| `pnpm approve-builds` para esbuild | pnpm bloquea scripts de build por seguridad | Se registra en `setup-entorno.md` como paso obligatorio |
| GNU es el toolchain default activo | Correcto — el backend compila para Linux con GNU | `rust-toolchain.toml` en `src-tauri/` fuerza MSVC solo para Tauri |

#### Contenido

**Entorno (prerequisitos):**
- [x] Visual Studio Build Tools 2022 con carga "Desarrollo de escritorio con C++" — `cl.exe` encontrado en `C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\MSVC\14.44.35207\bin\Hostx64\x64\`
- [x] `rustup target add x86_64-pc-windows-msvc` verificado — toolchain MSVC instalado
- [x] pnpm instalado (v12.23.0)
- [x] Tauri CLI v2 instalado (v2.12.6)

**Scaffold (completado 2026-11-25):**
- [x] `apps/desktop/src-tauri/rust-toolchain.toml` → `channel = "stable-x86_64-pc-windows-msvc"`, `targets = ["x86_64-pc-windows-msvc"]`
- [x] `apps/desktop/src-tauri/Cargo.toml` con `[workspace]` vacío — sin deps problemáticas en Fase 10
- [x] `apps/desktop/src-tauri/tauri.conf.json` — CSP configurada, sidecar registrado, WebView2 downloadBootstrapper
- [x] `apps/desktop/src-tauri/src/main.rs` — Tauri builder con tray y comandos registrados
- [x] `apps/desktop/src-tauri/src/tray.rs` — System Tray con menú (Abrir / Salir)
- [x] `apps/desktop/src-tauri/src/commands/health.rs` — `ping_server` via reqwest
- [x] `apps/desktop/src-tauri/src/commands/vault.rs` — `get_vault_status` stub
- [x] `apps/desktop/src/styles/tokens.css` — colores `#064E3B` / `#D6A84F` tema oscuro
- [x] `apps/desktop/src/styles/global.css`
- [x] `apps/desktop/src/i18n/es.json` — claves de UI en español
- [x] `apps/desktop/src/types/api.ts` — tipos TypeScript
- [x] `apps/desktop/src/pages/UnlockPage.tsx` — placeholder con `invoke("ping_server")`
- [x] `apps/desktop/src/pages/DashboardPage.tsx` — placeholder
- [x] `apps/desktop/src/App.tsx` — rutas React Router (`/unlock`, `/dashboard`)
- [x] `apps/desktop/src/main.tsx` — punto de entrada React con BrowserRouter
- [x] `apps/desktop/vite.config.ts` — puerto 1420 para Tauri dev
- [x] `apps/desktop/package.json`, `tsconfig.json`, `eslint.config.js`, `.gitignore`
- [x] `apps/desktop/node_modules/` — pnpm install completado
- [x] `apps/desktop/src-tauri/icons/` — íconos generados desde `assets/branding/` (32x32, 128x128, 128x128@2x, icon.ico, tray-icon.png)
- [x] `.scripts/gen-icons.ps1` — script para regenerar íconos desde branding
- [x] `.scripts/copy-sidecar.ps1` — script para copiar el poller compilado
- [x] `.scripts/build-fase10.ps1` — script guía del proceso completo de build

**Sidecar (pendiente — requiere acción del usuario):**
- [ ] Compilar poller para MSVC: `cargo +stable-x86_64-pc-windows-msvc build --release --package ai-keyvault-poller --target x86_64-pc-windows-msvc`
- [x] Script de copia preparado: `.scripts/copy-sidecar.ps1`
- [x] Registrado en `tauri.conf.json`: `"externalBin": ["binaries/ai-keyvault-poller"]`
- [ ] `cargo tauri build` → genera `.msi` funcional
- [ ] Verificar que el sidecar aparece en el instalador y arranca desde la app vacía

**CI en Fase 10 (pendiente de verificar en Actions):**
- [x] Job `tauri-build` agregado en `.github/workflows/ci.yml` con `runs-on: windows-latest`
- [x] `frontend-ci` corregido: usa pnpm
- [ ] Push y verificar que `tauri-build` pasa en verde en GitHub Actions

#### Documentación obligatoria al cerrar esta fase
- [ ] `docs/setup-entorno.md` §9: MSVC Build Tools, WebView2, pnpm, Tauri CLI v2, dual toolchain MSVC/GNU, naming convention del sidecar, workspace aislado de `apps/desktop`
- [ ] `docs/adr/ADR-001-stack.md`: sección nueva "Decisión dual toolchain" y "Workspace aislado"
- [ ] `CLAUDE.md` §8: regla "*apps/desktop usa su propio workspace Cargo — compilar con `cargo tauri dev/build` desde `apps/desktop/`, nunca desde la raíz*"
- [ ] `PLAN2.md` esta sección: marcar como ✅ con fecha y hallazgos

#### Criterios de aceptación
- [ ] `cargo tauri build` en verde localmente → genera `.msi`
- [ ] CI `tauri-build` en verde en GitHub Actions
- [ ] Sidecar `ai-keyvault-poller` aparece empaquetado y arranca sin errores
- [ ] Ningún secreto detectado por `gitleaks`
- [ ] `docs/setup-entorno.md` actualizado y suficiente para configurar una PC nueva

---

### Fase 11 — Capa de comunicación Rust ↔ VPS ↔ React

**Estado:** ✅ Completada — 2026-11-25

**Objetivo:** Toda llamada al VPS se hace desde Rust. React solo llama `invoke()`. CSP bloquea `fetch()` externo.

#### Hallazgos durante el desarrollo

| Hallazgo | Impacto | Solución aplicada |
|----------|---------|------------------|
| `crates/core` no tiene dependencia sqlite — solo argon2, chacha20poly1305, zeroize | Seguro incluirlo como path dep en desktop sin cmake | Incluido directamente como path dep |
| `get_active_account()` necesita `rusqlite bundled` (providers/agy/codex) → cmake requerido | cmake no instalado → stub retorna cuenta vacía | Stub implementado; se reemplaza cuando se instale cmake |
| VPS `GET /api/stats/summary/:account_id?days=N` retorna `Vec<PoolSummary>` | Tipos Rust/TS alineados | `api_client.rs` y `types/api.ts` actualizados |

#### Contenido (completado)
- [x] `apps/desktop/src-tauri/src/api_client.rs`: cliente `reqwest` singleton con todos los tipos del VPS
- [x] Todos los comandos Tauri en `commands/api.rs`: get_quota, get_stats_summary, get_stats_heatmap, get_stats_compare, get_stats_weekly, get_chats, get_alerts, get_switch_history, post_switch, get_pings_needs, get_pings, post_ping, register_device, check_server_health
- [x] `hooks/useCommand.ts` — hook React con loading/error/refetch
- [x] `hooks/useServerHealth.ts` — polling cada 30s
- [x] `components/ServerStatusBadge.tsx`
- [x] `tauri.conf.json` CSP configurada — bloquea fetch() externo desde JS
- [x] Tipos compartidos en `src/types/api.ts`

#### Documentación obligatoria al cerrar
- [ ] `docs/operaciones.md` §18: "Toda llamada al VPS va por comandos Rust — no hay fetch() externo en React"
- [ ] `PLAN2.md`: actualizar estado

#### Criterios de aceptación
- [ ] Un componente React puede mostrar datos de cuota del VPS via `invoke("get_quota", ...)`
- [ ] `fetch("http://198.211.97.243:3010/health")` desde React es bloqueado por CSP
- [ ] Tests de comandos Rust pasan sin servidor real

---

### Fase 12 — Desbloqueo, bóveda local y System Tray

**Estado:** ✅ Completada — 2026-11-25

**Objetivo:** La app arranca con pantalla de clave maestra. Al desbloquear, el poller inicia como proceso hijo. Al cerrar la ventana, se va a la bandeja.

#### Hallazgos durante el desarrollo

| Hallazgo | Impacto | Solución aplicada |
|----------|---------|------------------|
| `RecoveryKey::to_formatted_string()` (no `to_string()`), `from_formatted_string()` (no `from_str()`) | Error de compilación si se usa el nombre incorrecto | Nombres correctos usados en `vault.rs` |
| `Vault::recover_with_key()` retorna `Result<()>` — no devuelve nueva clave | La UI no puede mostrar nueva clave de recuperación post-recover | Flujo de recover solo re-encripta con nueva clave maestra; no muestra nueva clave de respaldo |
| `vault_path()` debe ser `pub` para usarse desde `security.rs` | Error de visibilidad | Cambiado a `pub fn vault_path` |

#### Contenido (completado)
- [x] `commands/vault.rs` — ciclo completo: get_vault_status, create_vault, unlock_vault, lock_vault, recover_vault, list_vault_accounts
- [x] `commands/poller.rs` — PollerManager: start_poller, pause_poller, resume_poller, stop_poller, get_poller_status
- [x] `commands/switch_cmd.rs` — switch_account (log a VPS), get_active_account (stub cmake)
- [x] `tray.rs` — System Tray con menú (Abrir / Salir), minimizar a bandeja al cerrar ventana
- [x] `components/PollerStatusBadge.tsx` — polling cada 15s
- [x] `pages/UnlockPage.tsx` — flujo completo: crear bóveda, desbloquear, recuperación, mostrar clave de respaldo una sola vez

#### Documentación obligatoria al cerrar
- [ ] `CLAUDE.md` §12 (nuevo): "Separación poller/bóveda: qué puede hacer el poller cuando la UI está bloqueada"
- [ ] `docs/operaciones.md` §19: flujo de autobloqueo y qué servicios siguen activos
- [ ] `PLAN2.md`: actualizar estado

#### Criterios de aceptación
- [ ] Clave maestra incorrecta → error claro, sin acceso
- [ ] Clave de respaldo desbloquea y permite cambiar clave maestra
- [ ] Autobloqueo (opt-in; 0 = desactivado por defecto, ver Decisiones) → pantalla de desbloqueo aparece, el poller sigue corriendo
- [ ] Cerrar ventana → app en bandeja, `GET /health` del VPS sigue llegando (poller activo)
- [ ] Salir desde bandeja → proceso poller termina
- [ ] Ningún token ni email visible en logs al bloquear/desbloquear

---

### Fase 13 — Dashboard y gestión de cuentas

**Estado:** ✅ Completada — 2026-11-25

**Objetivo:** Panel principal con tarjetas de cuota por cuenta y switch de cuenta.

#### Hallazgos durante el desarrollo

| Hallazgo | Impacto | Solución aplicada |
|----------|---------|------------------|
| `NavLink` de react-router-dom con `style` como función requiere cast `as React.CSSProperties` | Error TypeScript en AppLayout | Cast aplicado — TS pasa |
| `get_stats_compare` retorna `Vec<PoolSummary>` agrupados por proveedor:cuenta | UI necesita reducir el array | `byAccount` reduce en DashboardPage |
| Poller sidecar falla si no está compilado — DashboardPage lo captura silenciosamente | No bloquea el resto de la UI | Error capturado, `pollerError` state mostrado como aviso |

#### Contenido (completado)
- [x] `components/AppLayout.tsx` — sidebar con NavLink, botón bloquear, badges server+poller
- [x] `components/QuotaCard.tsx` — tarjeta con burn rate, ETA, barra de progreso, colores semafóricos
- [x] `pages/DashboardPage.tsx` — quota por cuenta, switch button, switch history table, lanzador de poller
- [x] `pages/AlertsPage.tsx` — log de alertas del VPS
- [x] `pages/PingPage.tsx` — lista ping needs + ping manual
- [x] `pages/ChatsPage.tsx` — chats por cuenta
- [x] `pages/StatsPage.tsx` — comparativa + heatmap 24h×7d
- [x] `pages/SettingsPage.tsx` — formulario completo con DPAPI toggle + modal de advertencia

#### Documentación obligatoria al cerrar
- [ ] `PLAN2.md`: actualizar estado, registrar cualquier hallazgo sobre Credential Manager / auth.json en la UI

#### Criterios de aceptación
- [ ] Tarjeta muestra % actualizado con datos reales del VPS
- [ ] Agregar cuenta agy detecta el email del Credential Manager sin que el usuario lo escriba
- [ ] Copiar contraseña → portapapeles se limpia automáticamente a los 30 s
- [ ] `Ctrl+K` abre paleta de comandos funcional

---

### Fase 14 — Autobloqueo y seguridad IPC

**Estado:** ✅ Completada — 2026-11-25

**Objetivo:** Timer de autobloqueo con emisión de evento Tauri al frontend, vault sync con VPS (conocimiento cero), seguridad del poller cuando UI está bloqueada.

#### Hallazgos durante el desarrollo

| Hallazgo | Impacto | Solución aplicada |
|----------|---------|------------------|
| `AUTOLOCK_RUNNING: AtomicBool` global — cancelar el timer anterior antes de iniciar uno nuevo | Si se llama `start_autolock_timer` dos veces, el primero puede dispararse igualmente | Flip a `false` + 100ms sleep antes de iniciar el nuevo |
| `listen()` de `@tauri-apps/api/event` retorna un unlisten function — hay que limpiarla al desmontar | Fuga de listener si App se remonta | `useRef` + cleanup en `useEffect` return |
| `reset_autolock_timer` llama a `start_autolock_timer` internamente — throttle de 30s en frontend | Rust recibiría llamadas en cada pixel de mouse sin throttle | Throttle manual con `Date.now()` en `handleActivity` |
| Autobloqueo 0 minutos = desactivado (opt-in) — valor por defecto cambiado de 15 a 0 en `DEFAULT_SETTINGS` | El usuario debe activarlo explícitamente | `autolockMinutes: 0` en DEFAULT_SETTINGS; `localStorage.getItem("autolock_minutes") ?? "0"` |
| `download_vault_sync` se llama silenciosamente tras unlock — no bloquea la navegación | Mejor UX: la app ya está en /dashboard mientras baja en background | `.catch(() => {})` tras `invoke("download_vault_sync")` |

#### Contenido (completado)
- [x] `commands/security.rs` — start_autolock_timer, reset_autolock_timer, cancel_autolock_timer, upload_vault_sync, download_vault_sync
- [x] `commands/mod.rs` — `pub mod security;` agregado
- [x] `main.rs` — 5 comandos de security registrados en invoke_handler
- [x] `App.tsx` — listener del evento `autolock` → lock_vault → navigate("/unlock")
- [x] `UnlockPage.tsx` — tras desbloqueo exitoso: start_autolock_timer (si activo) + download_vault_sync (silencioso)
- [x] `DashboardPage.tsx` — reset_autolock_timer en mousemove/keydown con throttle 30s
- [x] `SettingsPage.tsx` — VaultSyncButtons (upload/download manual), persistencia en localStorage, aplicar timer al guardar

#### Documentación obligatoria al cerrar
- [ ] `PLAN2.md`: actualizar estado, registrar comportamiento real del switch con cuentas reales

#### Criterios de aceptación
- [ ] Las 6 pestañas muestran datos reales del VPS
- [ ] Switch ejecutado por la herramienta, el usuario no corre scripts
- [ ] Fallo en switch → revertir automático demostrable
- [ ] Procesos en ejecución detectados correctamente sin ser cerrados
- [ ] Botón "Deshacer" funciona dentro del período

---

### Fase 15 — Ping, Alertas, Chats multi-PC, Dispositivos y Configuración

**Estado:** ✅ Completada (UI base) — 2026-11-25

**Objetivo:** Completar todas las pantallas secundarias y la configuración completa incluyendo estado del backup de `ai_keyvault_data`.

#### Hallazgos durante el desarrollo

| Hallazgo | Impacto | Solución aplicada |
|----------|---------|------------------|
| `SettingsPage.tsx` usaba `console.log` para guardar ajustes (TODO) | Ajustes no persistían entre sesiones | Implementado `localStorage.setItem("akv_settings", JSON.stringify(settings))` |
| `VaultSyncButtons` necesita `invoke` y `useState` — componente local en SettingsPage | No es una página separada, es parte de la sección Respaldo | Componente `VaultSyncButtons` local dentro de `SettingsPage.tsx` |
| `autolockMinutes: 0` como default hace más claro el opt-in | 15 min por defecto podría confundir a usuarios que no saben que el timer está activo | Cambiado a 0 = desactivado. Leer con `?? "0"` en UnlockPage y DashboardPage |

#### Contenido (completado en UI base)
- [x] `pages/AlertsPage.tsx` — log de alertas con tipos y colores
- [x] `pages/PingPage.tsx` — ping needs + ping manual + aviso de riesgo ToS
- [x] `pages/ChatsPage.tsx` — chats por cuenta y dispositivo
- [x] `pages/StatsPage.tsx` — comparativa + heatmap 24h×7d
- [x] `pages/SettingsPage.tsx` — ajustes completos persistidos en localStorage, VaultSyncButtons, DPAPI con modal, autobloqueo opt-in
- [x] `i18n/es.json` — todas las claves de UI incluyendo sección vault y ajustes

#### Pendiente (segunda vuelta — Fase 16 o posterior)
- [ ] Silenciar alertas por X horas (UI implementada, lógica backend pendiente)
- [ ] `Ctrl+K` paleta de comandos
- [ ] Alertas de fin de suscripción y login vencido
- [ ] Integración real con `ai_keyvault_data` backup fecha

#### Documentación obligatoria al cerrar
- [ ] `docs/operaciones.md` §19: flujo de restauración asistido desde la UI
- [ ] `PLAN2.md`: actualizar estado

#### Criterios de aceptación
- [ ] Ping manual funciona y aparece en historial del VPS
- [ ] Alerta silenciada no se repite en el período configurado
- [ ] Chat creado en otra PC aparece en esta pantalla
- [ ] "PC sin agente" aparece para dispositivos sin sincronización reciente
- [ ] Configuración persiste entre reinicios de la app
- [ ] Estado del respaldo `ai_keyvault_data` visible en Configuración

---

### Fase 16 — Estadísticas globales e instalador final

**Estado:** ✅ Completada — 2026-11-25

**Objetivo:** App instalable funcionando con CI en verde y versión bump correcta.

#### Hallazgos durante el desarrollo

| Hallazgo | Impacto | Solución aplicada |
|----------|---------|------------------|
| `PoolSummary` en desktop tenía nombres de campos distintos a los del VPS (`current_percent` vs `current_percent_used`, `burn_rate_per_hour` vs `burn_rate_pct_per_hour`) | "Error HTTP: error decoding response body" en dashboard | Struct Rust y tipo TS sincronizados exactamente con `server/src/stats.rs` |
| Vitest fallaba con exit code 1 porque no había ningún archivo `*.test.ts` | CI frontend-ci en rojo; tauri-build skipped | Creado `src/types/api.test.ts` con tests de i18n y contrato PoolSummary |
| `pnpm install --frozen-lockfile` bloqueaba esbuild en CI | Frontend CI en rojo | `pnpm approve-builds --all` actualiza el lock; `.npmrc` con `onlyBuiltDependencies[]=esbuild` |
| `rust-toolchain.toml` solo estaba en `src-tauri/` — Tauri CLI buscaba sidecar `-gnu.exe` | Build local fallaba con "resource path doesn't exist" | Copiado `rust-toolchain.toml` a `apps/desktop/` para que el toolchain MSVC aplique desde el cwd de pnpm tauri build |
| `.ps1` scripts con emojis se rompían en PowerShell 5.1 (codificación Windows-1252) | `copy-sidecar.ps1` no ejecutaba | Reemplazados emojis por prefijos ASCII (`[INFO]`, `[ERROR]`, `[OK]`) |
| Versión `0.1.0` sin bump — no refleja el estado real de la app | El instalador siempre muestra v0.1.0 | Bump a v0.2.0 en `Cargo.toml`, `tauri.conf.json` y `package.json` |

#### Contenido (completado)
- [x] CI `frontend-ci` en verde: typecheck ✅ + vitest ✅ + pnpm frozen-lockfile ✅
- [x] CI `rust-ci` en verde
- [x] Build local `pnpm tauri build` → `.exe` instalado y verificado en Windows
- [x] Todas las pestañas del dashboard funcionan sin errores
- [x] Datos de cuota del VPS se muestran correctamente (cuentas del poller, no de la bóveda local) **[SUPERADO en F17: la fuente de verdad es la bóveda; el cruce VPS↔bóveda no está verificado]**
- [x] Versión bumpeada a v0.2.0 en Cargo.toml, tauri.conf.json, package.json
- [x] CLAUDE.md §7 actualizado: Desktop ✅

#### Completado en esta vuelta
- [x] `tauri-build` CI — se activa automáticamente en push con cambios en `apps/desktop/` (ya configurado en ci.yml)
- [x] Comparativa de cuentas `StatsPage` — llama `get_stats_compare` via IPC
- [x] Burn rate y heatmap — `StatsPage` consume `get_stats_summary` y `get_stats_heatmap`
- [x] Versión `tauri.conf.json` + `Cargo.toml` + `package.json` sincronizadas (v0.2.0)
- [x] SmartScreen warning documentado en `README.md`
- [x] `README.md` actualizado con instrucciones de instalación reales
- [x] `docs/setup-entorno.md` actualizado con toolchain verificado (§9.2–§9.9)
- [x] `CLAUDE.md` §7 actualizado: Desktop ✅
- [x] `docs/operaciones.md` §18–§21: hallazgos desktop, autobloqueo, vault sync, flujo cuentas
- [x] `PLAN2.md` actualizado al cierre

#### Pendiente (tercera vuelta — opcional)
- [ ] `webviewInstallMode: OfflineInstaller` — solo necesario si se distribuye a PCs sin internet/WebView2
- [ ] Instalar cmake → habilitar providers/agy + providers/codex → switch real de credenciales desde UI
- [ ] Firma de código (EV certificate) para eliminar SmartScreen warning
- [ ] Silenciar alertas por X horas (UI implementada, lógica backend pendiente)
- [ ] `Ctrl+K` paleta de comandos
- [ ] `.exe` como artifact en GitHub Releases (actualmente solo se genera en build local)

---

## Riesgos y mitigaciones (segunda etapa)

| Riesgo | Probabilidad | Impacto | Mitigación |
|--------|-------------|---------|------------|
| Conflicto MSVC/GNU en el workspace Cargo | Media | Alta | `rust-toolchain.toml` en `apps/desktop/src-tauri/` fuerza MSVC. Probado en Fase 10. |
| Sidecar con nombre incorrecto | Alta | Alta | Probado en Fase 10 antes de cualquier UI. Nombre exacto documentado. |
| CORS/CSP bloqueando llamadas al VPS | Media | Alta | Toda llamada va por comandos Rust. CSP configurada en Fase 11. |
| WebView2 no instalado en PC destino | Media | Media | Modo `OfflineInstaller` en el bundle de Tauri incluye WebView2. |
| Poller expone credenciales cuando UI bloqueada | Baja | Crítica | Poller solo lee del SO (Credential Manager / auth.json), no de la bóveda. IPC del poller solo expone estado. |
| SmartScreen bloquea el instalador | Alta | Baja | Documentado en `README.md`. Solución manual documentada. |
| `ai_keyvault_data` backup falla silenciosamente | Baja | Media | Indicador de fecha de último backup en la UI (Fase 15). |
| `agy models` tarda o falla en la validación del switch | Media | Media | Timeout configurable. Si falla → revertir automático. |

---

## Criterios de calidad transversales (mismos que primera etapa)

- Código tipado. Rust: `rustfmt` + `clippy -D warnings`. TypeScript: ESLint + Prettier + strict mode.
- Commits convencionales en español: `feat(desktop): descripción`
- Sin telemetría hacia terceros.
- Manejo de errores en español en la UI.
- Ningún secreto en el repositorio. `gitleaks` bloquea el CI.
- Tests en cada fase: unitarios (Rust y Vitest), integración con mocks, e2e básico (Playwright + WebView2).
- `PLAN2.md` actualizado al terminar cada fase con estado real, hallazgos y fecha.
- Cualquier cambio a decisiones de arquitectura → actualizar el ADR correspondiente.

---

## Hallazgos y cambios de plan (registro vivo)

> Esta sección se completa durante el desarrollo. Cada hallazgo que modifique el plan se registra aquí con fecha.

| Fecha | Fase | Hallazgo | Impacto | Acción |
|-------|------|----------|---------|--------|
| 2026-11-25 | Pre-arranque | Rust toolchain actual: GNU activo, MSVC instalado pero no default. `apps/desktop` necesita `rust-toolchain.toml`. | Alto | Fase 10 lo configura. Documentado en ADR-001 y setup-entorno.md. |
| 2026-11-25 | Pre-arranque | `ci.yml` frontend-ci usa `npm` y no `pnpm`. Hay que corregirlo en Fase 10. | Medio | Job actualizado en Fase 10. |
| 2026-11-25 | Pre-arranque | Llamadas HTTP desde React al VPS causarían CORS/CSP/contenido mixto. | Alto | Toda comunicación VPS va por comandos Rust. CSP configurada en Fase 11. |
| 2026-11-25 | Pre-arranque | DPAPI: si se activa, cualquiera con la sesión de Windows accede sin clave maestra. | Alto | Opt-in desactivado por defecto. Advertencia explícita en Ajustes. |
| 2026-11-25 | 10 | `cmake` no instalado — `rusqlite bundled` falla. | Alto | providers/agy y providers/codex excluidos del desktop Cargo.toml. `get_active_account` es stub. |
| 2026-11-25 | 10 | `thiserror v2` vs `v1` en diferentes crates. | Bajo | Unificado en `thiserror = "1"` en el desktop. |
| 2026-11-25 | 11 | `crates/core` no tiene sqlite — solo crypto pura. Seguro como path dep. | Alto | Incluido directamente, sin cmake. |
| 2026-11-25 | 12 | `RecoveryKey` usa `to_formatted_string()` / `from_formatted_string()` (no `Display`). | Compilación | Nombres correctos usados desde el inicio. |
| 2026-11-25 | 12 | `vault_path()` debe ser `pub` para usarse desde `security.rs`. | Compilación | Cambiado a `pub fn vault_path`. |
| 2026-11-25 | 13 | Sidecar falla si no compilado — DashboardPage lo captura silenciosamente. | UX | Error capturado, aviso visible sin bloquear la UI. |
| 2026-11-25 | 14 | `AUTOLOCK_RUNNING: AtomicBool` global — cancelar el timer anterior antes de iniciar uno nuevo. | Seguridad | Flip a `false` + 100ms sleep antes del nuevo timer. |
| 2026-11-25 | 14 | `listen()` de Tauri retorna unlisten — cleanup al desmontar. | Fuga de listener | `useRef` + return en `useEffect`. |
| 2026-11-25 | 14 | `reset_autolock_timer` sin throttle recibe llamadas en cada pixel. | Performance | Throttle manual 30s con `Date.now()` en frontend. |
| 2026-11-25 | 14 | Autobloqueo 0 = desactivado. Default cambiado de 15 a 0 (opt-in real). | UX / Seguridad | `autolockMinutes: 0` en DEFAULT_SETTINGS. `?? "0"` en lectores. |
| 2026-11-25 | 15 | `SettingsPage.tsx` usaba `console.log` como persistencia (TODO antiguo). | Crítico UX | Implementado `localStorage.setItem("akv_settings", ...)` + `invoke("start_autolock_timer")`. |
| 2026-11-25 | 14-15 | `security.rs` tenía bloque muerto `pub mod vault_path_reexport`. | Compilación | Eliminado. `mod.rs` y `main.rs` actualizados para registrar los 5 comandos. |
| 2026-11-25 | 16 | `pnpm tauri build` desde `apps/desktop/` resolvía el triple GNU porque `rust-toolchain.toml` solo estaba en `src-tauri/`. | Build falla buscando sidecar `-gnu.exe` | Copiado `rust-toolchain.toml` también a `apps/desktop/` para forzar MSVC desde el cwd de Tauri CLI. |
| 2026-11-25 | 16 | `PoolSummary` desktop no coincidía con la struct del VPS (campo `current_percent` vs `current_percent_used`, etc.). | "Error decoding response body" en dashboard | Sincronizado exactamente con `server/src/stats.rs`. |
| 2026-11-25 | 16 | Vitest sin archivos `*.test.ts` → exit code 1 → `tauri-build` skipped. | CI en rojo | Creado `api.test.ts` con tests de i18n y PoolSummary. |
| 2026-11-25 | 16 | `pnpm install --frozen-lockfile` bloqueaba scripts de esbuild en CI. | Frontend CI en rojo | `pnpm approve-builds --all` + `.npmrc` con `onlyBuiltDependencies[]=esbuild`. |
| 2026-11-25 | 16 | Scripts `.ps1` con emojis UTF-8 se rompían en PowerShell 5.1 (Windows-1252). | `copy-sidecar.ps1` no ejecutaba | Reemplazados emojis por prefijos ASCII. |
| 2026-11-25 | 16 | Versión fija en `0.1.0` sin estrategia de bump. | Instalador siempre v0.1.0 | Bump a v0.2.0 en Cargo.toml, tauri.conf.json y package.json. |
| 2026-11-25 | 17 | Dashboard mostraba cuentas del VPS, no de la bóveda. | Arquitectura incorrecta per prompt | Dashboard reescrito: fuente de verdad = vault, cruce por alias. |
| 2026-11-25 | 17 | "Agregar cuenta" era formulario manual. | UX incorrecta | Reemplazado por captura automática desde OS. |
| 2026-11-25 | 17 | switch_agy() escribía JSON falso. | Rompía sesión de agy | Reescrito para escribir blob completo descifrado de la bóveda. |
| 2026-11-25 | 17 | AlertRecord/ChatSession/SwitchRecord/PingRecord tenían campos incorrectos vs VPS. | "Error decoding response body" en Alertas | Corregidos campos y agregado deserializador de_bool_or_int (SQLite 0/1). |
| 2026-11-25 | 17 | import_current_codex_credential faltaba en Rust. | Botón Codex sin funcionar | Implementado en vault.rs, registrado en main.rs, codex_auth_path_pub() en switch_cmd.rs. |
| 2026-11-25 | 18.0 | Diagnóstico: backend etapa 1 intacto (solo aditivo en `vault.rs` y `ci.yml`); VPS activo y tablas consultadas vacías. | Base confirmada | Ver `docs/research/06-diagnostico-fase18.md`. |
| 2026-11-25 | 18.0 | Cruce roto por 3 llaves distintas: poller sube `email`, UI filtra por `alias`, switch envía `UUID` y `StatsPage` hardcodea `"test@agy"`. | Dashboard/Alertas/Pings/Chats vacíos | Reparar en `18.2` aplicando D-02 (UUID opaco + mapa local cifrado). |
| 2026-11-25 | 18.0 | Contratos rotos en `api_client.rs` (`QuotaReading`, `HeatmapCell`, `DeviceRegistration`), `level` `"critical"` vs `"crit"`, y falta `GET /api/stats/export/:account_id`. | Errores de deserialización al haber datos | Corregir y cubrir con tests de fixtures en `18.3`. |
| 2026-11-25 | 18.0 | Sidecar `start_poller` sin env vars, descarta `_rx` (`last_poll_at` siempre `None`), `pause/resume` solo en memoria, y `.catch(() => {})` en `DashboardPage`/`UnlockPage`. | Poller sin visibilidad de errores ni estado real | Reparar en `18.4`. |
| 2026-11-25 | 18.0 | `PingPage` registra `post_ping` con `success: true` sin ejecutar ping real; `deviceId` hardcodeado a `"desktop-dev"`; `switch_codex` conserva JSON sintético `_akv_switch`. | Desvíos funcionales respecto a F17 | Corregir en `18.2`/`18.4` (o listar para fase correspondiente). |

---

## 🟡 ESTADO DE LA SEGUNDA ETAPA — revisado 2026-11-25

> La app v0.2.4 compila, instala y tiene todas las pantallas, **pero el flujo de datos de extremo a extremo (poller → VPS → app) no funciona** según el autor, y varias decisiones se fueron modificando entre fases sin quedar cerradas.
> Los ✅ de las Fases 10–17 significan «código escrito y compilando». Los criterios de aceptación con `[ ]` **nunca se verificaron en uso real**.
> **Siguiente paso: Fase 18 (Reconexión)**, al final de este documento. No se agregan funciones nuevas hasta cerrarla.

---

## Fase 17 — Tercera vuelta: Alineación arquitectura + correcciones API

**Estado:** 🟡 Código completado — 2026-11-25 (v0.2.1 → v0.2.4). Sin verificación en uso real.

### Objetivo
Corregir las desviaciones del diseño original del prompt: la bóveda como fuente de verdad, flujo real de agregar cuentas (captura desde OS), switch real con blob completo, y corrección de todos los campos VPS reales.

### Hallazgos críticos

| Fecha | Hallazgo | Impacto | Solución |
|---|---|---|---|
| 2026-11-25 | Dashboard mostraba cuentas del VPS (polleadas), no de la bóveda | Arquitectura incorrecta | Dashboard reescrito: fuente de verdad = vault, datos VPS se cruzan por alias |
| 2026-11-25 | "Agregar cuenta" era formulario manual | UX incorrecta per prompt original | Reemplazado por captura automática desde OS (Credential Manager / auth.json) |
| 2026-11-25 | "Activar" = concepto incorrecto | No existe en el diseño original | Eliminado — solo existe "Usar en esta PC" en Dashboard |
| 2026-11-25 | switch_agy() escribía JSON falso {_akv_switch:true} | Rompía sesión de agy | Reescrito para escribir blob completo de la bóveda |
| 2026-11-25 | AlertRecord tenía campos incorrectos (alerted_at, message) | Error decoding response body | Corregido a detected_at, notified_toast, notified_ntfy |
| 2026-11-25 | notified_toast/notified_ntfy llegaban como 0/1 (SQLite) | Error deserialización Rust | Agregado deserializador flexible de_bool_or_int con serde |
| 2026-11-25 | SwitchRecord/PostSwitchPayload no coincidían con VPS | Switch history roto | Corregido: to_account_id, from_account_id, reason |
| 2026-11-25 | ChatSession.archived llegaba como 0/1 (SQLite) | Error deserialización | Corregido con de_bool_or_int + device_id cambiado a Option<String> |
| 2026-11-25 | ChatsPage usaba cuentas hardcodeadas/de VPS | No mostraba cuentas de la bóveda | Reescrito para usar list_vault_accounts |
| 2026-11-25 | providers/agy NO requiere cmake | Permite incluirlo como dep del desktop | Solo usa windows_sys — cmake bloqueaba innecesariamente |

### Nuevos comandos Rust

| Comando | Descripción |
|---|---|
| `import_current_agy_credential(alias)` | Captura blob de gemini:antigravity en Credential Manager → cifra → vault |
| `import_current_codex_credential(alias)` | Captura ~/.codex/auth.json → cifra como encrypted_tokens → vault |
| `decrypt_account_tokens(uuid)` | Descifra encrypted_tokens para switch real |
| `add_agy_account_oauth(alias)` | Flujo OAuth completo: limpia credencial, abre agy, polling 120s, captura |
| `cancel_agy_oauth()` | Cancela el flujo OAuth en curso |

### Correcciones de API client (api_client.rs)

- `AlertRecord`: campos correctos + deserializador `de_bool_or_int` para `notified_toast`/`notified_ntfy`
- `ChatSession`: `archived` con `de_bool_or_int`, `device_id` como `Option<String>`
- `SwitchRecord`: campos reales del VPS (`to_account_id`, `from_account_id`, `success` con de_bool_or_int)
- `PingRecord`: `success` y `is_manual` con `de_bool_or_int`

### Commits

| Hash | Versión | Descripción |
|---|---|---|
| d471030 | v0.2.1 | corregir alerts/pings/chats, switch real, gestión de cuentas en bóveda |
| f167a96 | — | fix(ci): ejecutar tauri-build en todo push |
| 815cd78 | — | fix(ci): crear directorio binaries antes de copiar sidecar |
| 2722398 | v0.2.2 | bóveda como fuente de verdad, agregar cuenta por captura agy, switch con blob real |
| d69b03d | v0.2.2b | flujo OAuth real (agy login → captura → boveda) |
| 72f0f26 | v0.2.3 | terminar poller al salir, sync real de boveda VPS al reinstalar |
| (nuevo) | v0.2.4 | Codex import, corrección bool SQLite alertas/pings/switch/chats |

**Versiones:** v0.2.1 → v0.2.2 → v0.2.2b → v0.2.3 → v0.2.4


---

## Fase 18 — Reconexión: restaurar el flujo de datos extremo a extremo

**Estado:** ✅ Completada — 2026-11-25. **Siguiente: Fase 19 (Sesión de usuario y primer arranque).**
**Naturaleza:** fase de **diagnóstico y reparación**. No se agregan funciones nuevas ni se reescribe lo que ya compila. Una sesión = un sub-paso; actualizar este documento al terminar cada uno.

**Objetivo:** que cada cuenta de la bóveda muestre en el dashboard su cuota, reinicio y antigüedad de lectura, con el poller subiendo datos al VPS y la app leyéndolos con la misma llave de cuenta.

### 18.0 Diagnóstico (solo lectura, sin tocar código) — ✅ Completado (2026-11-25)
Entregable creado: `docs/research/06-diagnostico-fase18.md` con tabla «esperado / real / causa» y evidencia `[VERIFICADO]` / `[SUPUESTO]`.
- Backend etapa 1 (`server/`, `providers/`): intacto; solo cambios aditivos en `crates/core/src/vault.rs` y `.github/workflows/ci.yml`.
- VPS activo (`198.211.97.243:3010`), `keyvault.db` 52K (`Nov 25 18:49`) y endpoints de lectura vacíos (`[]` / HTTP 400 en `/api/vault/sync`).
- Limpieza local y `ai_keyvault_data` confirmada por el autor: `AppData\Roaming\com.miguelgotea.ai-keyvault` vacío, `AppData\Local\com.miguelgotea.ai-keyvault` y `~/.ai-keyvault` eliminados, y `ai_keyvault_data` sin commits viejos en local ni remoto.
- Causa raíz principal confirmada: 3 llaves incompatibles (poller=`email`, UI=`alias`, switch=`UUID`), contratos desalineados en `api_client.rs` (`QuotaReading`, `HeatmapCell`, `DeviceRegistration`), sidecar sin env vars ni captura de salida `_rx`, y `.catch` silenciosos.

### 18.1 Decisiones — ✅ Cerrado (2026-11-25)
Ya cerradas en «Decisiones cerradas» (D-01 a D-13). El diagnóstico `18.0` no contradice ninguna decisión cerrada; por el contrario, confirma que aplicar D-01 y D-02 resuelve la desconexión principal. Siguiente paso: `18.2`.

### 18.2 Reparar identidad y cruce — 🟡 Código escrito (2026-11-25), pendiente de verificación
Aplicado D-01, D-02 y D-06:
- `crates/core/src/identity_map.rs`: mapa local cifrado `"{provider}:{email}" → UUID` con `XChaCha20-Poly1305` (sin correos en texto plano).
- `crates/poller/src/collector.rs`: resuelve el correo activo del SO contra `IdentityMap`; si no está registrado, omite la subida sin enviar correos al VPS.
- `apps/desktop/src-tauri/src/commands/vault.rs`: regenera `identity-map.enc` al crear/desbloquear/recuperar/modificar cuentas.
- `apps/desktop/src-tauri/src/commands/poller.rs`: pasa `AKYV_IDENTITY_MAP_PATH`, `AKYV_SERVER_URL` y `AKYV_POLL_INTERVAL=600` al sidecar.
- `apps/desktop/src-tauri/src/commands/switch_cmd.rs`: eliminado fallback sintético `_akv_switch` en `switch_codex`.
- Frontend (`DashboardPage`, `AlertsPage`, `PingPage`, `ChatsPage`, `StatsPage`): cruce y consulta por `account.id` (UUID), mostrando `account.alias`.
- **Estado de verificación:** `cargo test -p ai-keyvault-core -p ai-keyvault-poller`, `cargo check` (MSVC en `apps/desktop/src-tauri`), `tsc --noEmit` + `vitest` en verde; sidecar MSVC reconstruido y copiado. Queda 🟡 hasta la verificación en uso real (`18.6`). Siguiente sub-paso: `18.3`.

### 18.3 Contrato API con tests — ✅ Completado (2026-11-25)
- Creado `docs/contrato-api.md` con el contrato exacto VPS ↔ Rust ↔ TypeScript.
- Creados 8 fixtures JSON con datos falsos en `apps/desktop/src-tauri/tests/fixtures/` (incluyendo booleanos `0`/`1` y `true`/`false`).
- Corregidas desalineaciones en `api_client.rs`, `commands/api.rs`, `src/types/api.ts`, `StatsPage.tsx` (`hour`, `delta_percent`) y `AlertsPage.tsx` (`critical`/`crit`).
- Verificado: `cargo test` (`deserializa_fixtures_contrato_vps` ok), `tsc --noEmit` y `vitest` (`3 passed`). Siguiente sub-paso: `18.4`.

### 18.4 Errores visibles — ✅ Compilado y tests en verde (2026-11-25; verificación en uso real en `18.6`)
- `commands/poller.rs`: escucha el canal `rx` del sidecar para actualizar `last_poll_at` y capturar `Stderr`/`Error`/`Terminated` en `PollerStatus`.
- `DashboardPage.tsx`: barra de estado del poller (estado + último envío), errores de `start_poller` / `get_stats_compare` / `reset_autolock_timer` visibles, y etiqueta por cuenta «Última lectura: hace X» / «Sin lecturas».
- `UnlockPage.tsx` y `PollerStatusBadge.tsx`: eliminados `.catch(() => {})` en flujos críticos; errores visibles en español.
- Verificado: `cargo test` (`apps/desktop/src-tauri`, `1 passed`), `tsc --noEmit` y `vitest` (`3 passed`). Siguiente sub-paso: `18.5`.

### 18.5 Respaldo — ✅ Completado y verificado (2026-11-25)
- `.github/workflows/backup.yml`: cifra `keyvault.db` con AES-256-CBC (`BACKUP_ENCRYPTION_KEY`) antes de subir `*.db.enc` a `ai_keyvault_data` (vía SSH Deploy Key `BACKUP_WRITE_KEY`) y verifica la restauración real descifrando y abriendo las tablas en el mismo workflow. Verificado en verde en GitHub Actions.
- `commands/security.rs` + `main.rs` + `SettingsPage.tsx`: comando `get_last_backup_info` y componente `LastBackupStatus` para mostrar la fecha del último respaldo en Ajustes.
- `docs/operaciones.md` §22: documentado el procedimiento manual de restauración.

### 18.6 Criterios de aceptación (todos en uso real) — ✅ 9/9 verificados (2026-11-25)
- [x] Partiendo de cero (bóveda nueva, VPS vacío), con 2 cuentas en la bóveda, la cuenta activa muestra % y reinicio con antigüedad < 15 min *(verificado en PC-A: agy + Codex subiendo por UUID en `logs2.md`)*.
- [x] La misma bóveda vista desde PC-B muestra las lecturas que subió PC-A *(verificado en PC-B)*.
- [x] La cuenta no activa muestra su última lectura conocida con su antigüedad (no vacío ni error) *(verificado en PC-A)*.
- [x] Con el autobloqueo activo, bloquear la UI no detiene el poller *(verificado en uso real: bloquea al minuto y el poller sigue corriendo)*.
- [x] Estadísticas muestran burn rate de la cuenta activa tras ≥ 3 lecturas *(verificado en uso real)*.
- [x] Una alerta de prueba (umbral bajado) aparece en `/alerts` y como toast *(toast de Windows + `/alerts` verificados)*.
- [x] Ping manual de una cuenta que lo necesita queda en el historial de `/ping` *(verificado en VPS `ping_log`)*.
- [x] Switch real A→B→A verificado *(agy verificado en PC-A y PC-B; Codex funciona con la app cerrada — aviso/detección de procesos y «Deshacer» corresponden a Fase 26)*.
- [x] CI en verde, incluidos los tests de contrato; `gitleaks` limpio *(verificado 2026-11-25)*.

---

## Fase 19 — Sesión de usuario y primer arranque (D-12)

**Estado:** ✅ Completada — 2026-11-26. **Siguiente: Fase 20 (Credenciales de cuenta y portapapeles — D-07).**

**Flujo:**
1. **Primer arranque sin sesión en la PC:** pantalla con dos opciones.
   - **Iniciar sesión (traer mi usuario y bóveda):** usuario y clave maestra (URL del servidor fija internamente en el binario; no se muestra ni edita en la UI). Baja la bóveda cifrada, la descifra en local y registra el dispositivo.
   - **Crear usuario nuevo:** nombre, usuario y clave maestra (mín. 12 caracteres, con confirmación). Crea el usuario y la bóveda, muestra la **clave de respaldo una sola vez** y registra el dispositivo.
2. **Arranques siguientes:** solo la clave maestra (pantalla de desbloqueo con el nombre del usuario). La recuperación con clave de respaldo sigue disponible.
3. **Ajustes → «Cerrar sesión global en esta PC»:** confirma, sube primero la bóveda pendiente (o avisa si no pudo) y borra la sesión local: bóveda local y caché, caché DPAPI, claves del dispositivo, mapa correo→UUID del poller y ajustes de sesión. Detiene el poller y vuelve a la pantalla de dos opciones. **No borra nada en el VPS.** **Nunca** toca el login de agy/Codex del SO: solo borra la sesión de la herramienta (decidido por el autor).
4. **Iniciar con Windows** (D-03): opción en Ajustes, apagada por defecto.

**Sub-pasos:**
- **19.0 Verificar el backend — ✅ Completado (2026-11-25):**
  - `crates/core/src/kdf.rs` ya implementa `derive_keys()` que separa `AuthKey` (servidor) de `MasterDerivationKey` (cifrado local).
  - `server/src/db.rs` y `server/src/routes.rs` **no** tienen tabla `users`, verificación de `AuthKey` ni bloqueo progresivo por intentos (`GET /api/vault/sync` devuelve el último snapshot global sin usuario).
  - **Cambios aditivos propuestos para `19.1`** (pendiente de aprobación del autor): tablas `users` y `user_vaults` en `server/src/db.rs`; endpoints `POST /api/auth/register`, `POST /api/auth/params`, `POST /api/auth/login` y `POST /api/auth/vault` en `server/src/routes.rs` + `main.rs` (sin modificar ni eliminar rutas existentes).
- **19.1 Servidor — ✅ Desplegado en VPS y tests en verde (2026-11-25):**
  - `server/src/db.rs`: tablas aditivas `users` y `user_vaults`.
  - `server/src/routes.rs` + `main.rs`: `POST /api/auth/register`, `POST /api/auth/params`, `POST /api/auth/login` (bloqueo progresivo tras 5 fallos, sin enumeración de usuario) y `POST /api/auth/vault`.
  - Verificado: `cargo fmt --all -- --check` y `cargo test -p ai-keyvault-server --offline` (`5 passed` unit + `3 passed` integration).
  - `docs/contrato-api.md`: documentados los 4 endpoints. Siguiente sub-paso: `19.2`.
- **19.2 App — ✅ Compilado y tests en verde (2026-11-25, pendiente de verificación en PC-A/PC-B):**
  - `vault.rs` + `security.rs` + `main.rs`: `session.json`, `SessionAuthState` (`Zeroize`), `get_session_info`, `register_user_and_vault`, `login_user_and_sync`, `global_logout`, y sync autenticado vía `/api/auth/vault`.
  - `UnlockPage.tsx`: primer arranque estilo Bitwarden (**Iniciar sesión** / **Crear usuario nuevo**) y arranques siguientes solo con clave maestra + nombre de usuario.
  - `SettingsPage.tsx`: botón **«Cerrar sesión global en esta PC»** con confirmación y subida previa. Siguiente sub-paso: `19.3` («Iniciar con Windows»).
- **19.3 «Iniciar con Windows» — 🟡 Código escrito (2026-11-25), pendiente de `cargo test` en MSVC y prueba en uso real:**
  - `security.rs` + `main.rs`: `get_autostart_enabled`, `set_autostart_enabled` (`HKCU\...\Run` con `--minimized`), y ocultar ventana al iniciar con `--minimized`.
  - `SettingsPage.tsx`: toggle «Iniciar con Windows (en bandeja)» (apagado por defecto). Siguiente: verificación en uso real de los criterios de Fase 19.

**Criterios de aceptación (en uso real):**
- [x] PC sin sesión muestra las dos opciones; con sesión pide solo la clave.
- [x] Crear usuario nuevo genera bóveda y clave de respaldo, mostrada una sola vez.
- [x] En la 2.ª PC, usuario + clave maestra muestra las mismas cuentas.
- [x] Cerrar sesión global deja la PC sin datos locales de la bóveda y el VPS conserva todo.
- [x] Clave incorrecta no revela si el usuario existe; hay bloqueo progresivo por intentos *(verificado en `auth_tests::registro_login_bloqueo_y_sync_usuario`)*.
- [x] Ningún secreto en logs; `gitleaks` limpio; contrato API actualizado con sus fixtures.

---

## Fase 20 — Credenciales de cuenta y portapapeles (D-07)

**Estado:** ✅ Completada — 2026-11-26. **Siguiente: Fase 21 (Alertas con sugerencia de cuenta alternativa).**

- `crates/core/src/vault.rs`: campo cifrado `encrypted_details`, `decrypt_account_notes`, `decrypt_account_details`, `update_account` y test `editar_y_descifrar_credenciales_con_datos_falsos`.
- `apps/desktop/src-tauri`: comandos `get_account_credentials`, `update_vault_account` y `schedule_clipboard_clear` (limpia portapapeles de Windows con `EmptyClipboard` a los 30 s).
- `AccountsPage.tsx`: botones **📋 Correo**, **🔑 Clave** (con contador de 30 s) y **✏️ Editar** (alias, correo, contraseña, detalles y notas cifrados).
- Verificado en uso real: edición cifrada, copia con limpieza a 30 s, y sincronización en otra PC.

- Por cuenta, cifrados en la bóveda: alias, notas, detalles, **correo y contraseña** (el 2FA queda en la app de autenticación del autor).
- Botón de copiar correo y contraseña con **limpieza automática del portapapeles a 30 s**.
- Editar y eliminar cuentas; la captura de login (agy/Codex) sigue siendo la forma de agregarlas.
- **Criterios:** correo y contraseña no aparecen en logs ni en disco sin cifrar; el portapapeles se limpia a los 30 s; todo sobrevive a bloquear, desbloquear y sincronizar.

---

## Fases 21–28 — Orden después de la Fase 20 (D-11)

Cada una se detalla en su propio momento, con una sesión por sub-paso. Orden fijado por el autor para 21–25; 26–28 es **orden propuesto** (el autor puede moverlas).

| Fase | Contenido |
|------|-----------|
| 21 | Alertas con **sugerencia de cuenta alternativa** y botón «Cambiar a esa cuenta» *(✅ Completada 2026-11-26)* |
| 22 | **Silenciar alertas** por X horas, alertas de **fin de suscripción** (7 y 1 día) y de **login vencido** o consulta fallando *(✅ Completada 2026-11-26)* |
| 23 | Paleta de comandos **`Ctrl+K`** *(✅ Completada 2026-11-26)* |
| 24 | **Detalle de cuenta con pestañas** (Resumen, Cuota y cooldown, Estadísticas, Chat, Credenciales, Historial) *(✅ Completada 2026-11-26)* |
| 25 | **Tema claro/oscuro** y pantalla **«Mis dispositivos»** (revocar acceso) *(✅ Completada 2026-11-26)* |
| 26 | Cierre del switch: botón «Deshacer», aviso de reinicio de herramientas, detección de procesos sin cerrarlos, «sin agente en esta PC» *(✅ Completada 2026-11-26)* |
| 27 | Estadísticas ampliadas (tokens por modelo, eficiencia, cuota desperdiciada) y pantalla «Experimento de cooldown» *(✅ Completada 2026-11-26)* |
| 28 | Instalador firmado y versión portable *(✅ Completada 2026-11-26)* |

---

## Matriz de cumplimiento del prompt original

> Única fuente de verdad de lo que falta. Sustituye la tabla de pendientes que antes vivía en `PLAN.md`. `AI-KeyVault-prompt-claude-code.md` es el **prompt histórico**: no se vuelve a ejecutar; si choca con este documento, gana este documento.

| § del prompt | Requisito | Estado | Nota |
|---|---|---|---|
| 5.1 | Bóveda: Argon2id, XChaCha20, clave de respaldo | ✅ | Tests de `crates/core` y uso real en verde |
| 5.2 / 7.15 | Entrar desde otra PC con usuario + clave maestra; primer arranque con dos opciones; cierre de sesión global | ✅ | **Fase 19** (D-12) completada |
| 7.3 | Guardar correo + contraseña para copiar y pegar | ✅ | **Fase 20** (D-07) verificada en uso real |
| 5.3 | Portapapeles con limpieza a 30 s | ✅ | **Fase 20** verificada en uso real |
| 5.3 | Autobloqueo | ✅ | Desvío aprobado por el autor (D-08), persistente |
| 5.3 | DPAPI opt-in | ✅ | Desbloqueo rápido opcional con advertencia |
| 8.3 | Login guiado de cuentas | ✅ | agy: OAuth guiado. Codex: importar `auth.json` actual |
| 8.3 | Switch con revertir | ✅ | Switch real + restauración si falla |
| 8.3 | «Deshacer», aviso de reinicio y detección de procesos | ✅ | **Fase 26**: `undo_last_switch` + `tasklist` sin cerrar procesos |
| 7.4 / 7.7 | Cuota y reinicios por cuenta, «actualizado hace X por PC» | ✅ | **Fase 18**: cruce por UUID (`IdentityMap`) + estado en dashboard |
| 4.2 | Agente al iniciar Windows | ✅ | **Fase 19** (D-03): opción «Iniciar con Windows» |
| Frecuencia | 10 min activas / 60 min inactivas | ✅ | D-06: 10 min para la cuenta activa |
| 8.1 | Alertas 80 % / 95 % (toast + ntfy) | ✅ | Operativo y verificado en uso real |
| 8.1 | Sugerencia de cuenta alternativa y botón «Cambiar» | ✅ | **Fase 21** completada |
| 8.1 | Silenciar por X horas | ✅ | **Fase 22** (`AKYV_ALERTS_MUTE_FILE`) completada |
| 7.10 / 8.1 | Fin de suscripción, login vencido, consulta fallando | ✅ | **Fase 22** completada |
| 8.2 | Ping manual y automático | ✅ | **Fase 18**: `execute_real_ping` |
| 10 | Chats (metadatos, solo activos) | ✅ | Operativo y cruzado por UUID |
| 10 | «Sin agente en esta PC» | ✅ | **Fase 26**: modo solo consulta |
| 11 | Estadísticas: burn rate, heatmap, comparativa, CSV | ✅ | Operativo y verificado |
| 11 | Tokens por modelo, eficiencia, cuota desperdiciada | ✅ | **Fase 27** completada |
| 9.3 | Detalle de cuenta con 6 pestañas | ✅ | **Fase 24** (`AccountDetailModal`) completada |
| 9 | Paleta `Ctrl+K` | ✅ | **Fase 23** verificada en uso real |
| 9 | Tema claro/oscuro | ✅ | **Fase 25** completada |
| 7.17 | Pantalla «Mis dispositivos» | ✅ | **Fase 25** (`GET /api/devices`, `POST /api/devices/revoke`) |
| 9 | Pantalla «Experimento de cooldown» | ✅ | **Fase 27** (`CooldownExperimentPage`) completada |
| 3 / 5.4 | Respaldo en `ai_keyvault_data` y restauración | ✅ | **Fase 18.5** (D-04): dump cifrado + estado en Ajustes |
| 5.2 | Consulta desde el VPS 24/7 (delegada) | ⏸ | Riesgo en ADR-003 (no requerido con D-01) |
| 6.5 | Chat de consumo | ⏸ | Sin API pública |
| 9 / Fase 9 | Claude, Gemini, OpenCode, Grok | ⏸ | Etapa 3 (D-10) |
| 13 | Instalador firmado y versión portable | ✅ | **Fase 28**: `.zip` portable + firma Authenticode opcional en CI |

---

## Actualización post-Fase 28 — Sync inteligente y eliminación de legado (2026-11-28)

- **Eliminación de flujo legado usuario-global:** retirados del servidor (`server/src/routes.rs`, `server/src/main.rs`) y del cliente desktop los endpoints `POST /api/devices/register` y `GET/POST /api/vault/sync` (`vault_snapshots`). Toda sincronización de bóveda exige sesión autenticada de usuario en `user_vaults`.
- **Descarga autenticada de bóveda:** agregado `POST /api/auth/vault/download` en el servidor para consultar `user_vaults` por `username` y `auth_key_hex`.
- **Unicidad estricta de cuentas por `(provider, email)`:** `crates/core/src/vault.rs` (`find_by_provider_email`, `add_account`, `update_account`) y `apps/desktop/src-tauri/src/commands/vault.rs` (`update_vault_account`, `add_agy_account_oauth`, `import_current_codex_credential`) impiden duplicados con el mismo proveedor y correo (case-insensitive); el `alias` (nombre) es libremente editable/repetible.
- **Sincronización bidireccional inteligente (`sync_vault_smart` / `merge_remote_state`):**
  1. Descarga el estado remoto de `user_vaults` (`POST /api/auth/vault/download`).
  2. Fusiona en RAM cuentas por clave única `(provider, email)` con *Last-Write-Wins* (`updated_at`) y `VaultTombstone` cifrados (`delete_account`) para que cuentas eliminadas no resuciten desde otra PC.
  3. Si hubo cambios locales, guarda `vault.json`, regenera `identity-map.enc` y emite `vault-reloaded` (hot-reload en `AccountsPage` sin pedir contraseña).
  4. Sube al VPS (`POST /api/auth/vault`) únicamente si el servidor necesita cambios locales.
- **Botón único y automatización:** `SettingsPage.tsx` muestra el indicador de auto-sync (configurable 5–60 min, default 15 min) y un único botón **`🔄 Sincronizar ahora`** (`sync_vault_now`). El mismo flujo inteligente corre en el timer automático (`start_vault_autosync`), al cerrar la app (`RunEvent::Exit`), al modificar cuentas y antes de `global_logout` (que luego elimina `vault.json`, `session.json`, `identity-map.enc/.key` y `dpapi.cache` locales).
- **Documentación:** mapa completo de flujo de datos y tablas en [`flujo-datos-ai-keyvault.md`](flujo-datos-ai-keyvault.md).


---

## Fase 29 — Ping v2: cambio de modelo, modal bloqueante y fechas unificadas (2026-11-30) ✅

### Contexto

La Fase 29 agrupa las mejoras de calidad y correcciones de comportamiento descubiertas al usar en producción el sistema de ping introducido en la Fase 18/15.

### Cambios implementados

#### 1. Cambio automático de modelo por pool (ping_cmd.rs)
- Función select_model_id_for_pool(pool: &str) -> Option<String>: invoca gy models (stdout formato id<TAB>Nombre), elige el primer ID que coincida con el pool: gemini-* para gemini-weekly, claude-*/gpt-* para claude-gpt-weekly.
- Fallbacks: gemini-3.8-flash-medium y claude-sonnet-4-6.
- Función un_agy_chat(message: &str, model_id: Option<&str>): pasa --model <id> antes de -p "k" en un único comando atómico.
- Resultado: el ping a gemini-weekly consume cuota Gemini (no Claude), y viceversa.

#### 2. Modal bloqueante durante ping (PingPage.tsx)
- Overlay full-screen z-index:9000 aparece al iniciar el invoke de execute_real_ping.
- Muestra spinner + alias de cuenta + pool + nota de no cambiar pestaña.
- Botón "Cancelar" (marca el resultado como ignorado pero no detiene el proceso Rust).
- Garantiza que el proceso de 10–30 s no se interrumpa por cambio de pestaña.
- Eliminada la card de espera post-ping (el ping_cmd ya sube la cuota al VPS al terminar).

#### 3. Modal bloqueante al cambiar de cuenta (DashboardPage.tsx)
- Mismo patrón de overlay al hacer "⚡ Usar" en cualquier cuenta.
- Muestra spinner + alias de cuenta. Botón "Cancelar" (solo oculta el modal localmente).

#### 4. Fix epoch en fechas de reinicio (ormatDateOnly, ormatResetTime)
- Regla 1: año ≤ 1970 (epoch devuelto por Claude sin historial) → "Sin fecha".
- Regla 2 (definitiva): current_percent_used === 0 → "Sin fecha" para **ambos** modelos. Gemini devuelve una fecha real 7 días a futuro incluso sin uso; Claude devuelve epoch. La regla del 0% cubre ambos casos uniformemente.
- Aplica en DashboardPage.tsx (QuotaCell) y QuotaCard.tsx (modal de detalle).
- Consistencia total: página de inicio y modal de detalle muestran lo mismo.

#### 5. Lectura de cuota post-ping (ead_quota_current_account)
- Nuevo comando Tauri: ead_quota_current_account(account_id, provider, device_id).
- Llama a ead_quota_post_ping y sube las lecturas al VPS inmediatamente.
- Incluye inclusión de cuentas nuevas con 0% consumido y eset_time futuro en get_pings_needs (fix en server/src/routes.rs).

### Commits principales
- abf490 — fix(ping): incluir cuentas nuevas con 0% consumido
- 2bcb50b — feat(ping): modal bloqueante, cambio de modelo por pool, fix epoch, cuota post-switch
- 7be168 — fix(ping): cambio de modelo correcto con --model flag + modal switch
- 866761f — fix(ui): fix epoch en QuotaCard + quitar card espera post-ping
- 8ee1e92 — fix(ui): ocultar fecha reinicio cuando cuota es 0% (Gemini sin uso)

### Criterios de aceptación verificados ✅
- [x] Ping a gemini-weekly consume cuota Gemini, no Claude
- [x] Ping a claude-gpt-weekly consume cuota Claude
- [x] Modal bloqueante aparece durante el ping, desaparece al terminar
- [x] Modal bloqueante aparece durante el switch de cuenta
- [x] Cuentas con 0% muestran "Sin fecha" en página de inicio y modal de detalle (Gemini y Claude)
- [x] Cuentas con >0% muestran fecha real de reinicio
- [x] La lista de ping detecta cuentas nuevas (0% consumido, reset_time futuro)
