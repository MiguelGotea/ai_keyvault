/**
 * AccountsPage — Bóveda de cuentas AI.
 *
 * Separada por pestañas de proveedor (Antigravity / Codex).
 * Cada cuenta se muestra en una sola línea ordenada alfabéticamente por nombre.
 */
import { useState, useCallback, useEffect, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useCommand } from "../hooks/useCommand";
import { useTheme } from "../hooks/useTheme";
import agyLight from "../assets/agy-light.png";
import agyDark from "../assets/agy-dark.png";
import codexLight from "../assets/codex-light.png";
import codexDark from "../assets/codex-dark.png";
import type { AccountInfo } from "../types/api";

type ProviderType = "agy" | "codex";

interface AccountCredentials {
  id: string;
  alias: string;
  email: string;
  password: string | null;
  notes: string | null;
  details: string | null;
  subscription_ends_at: string | null;
}

export default function AccountsPage() {
  const theme = useTheme();
  const [activeTab, setActiveTab] = useState<ProviderType>("agy");
  const [showModal, setShowModal] = useState(false);
  const [selectedProvider, setSelectedProvider] = useState<ProviderType>("agy");
  const [importAlias, setImportAlias] = useState("");
  const [importing, setImporting] = useState(false);
  const [importLoadingAccounts, setImportLoadingAccounts] = useState(false); // spinner post-OAuth hasta que cuentas carguen
  const [importError, setImportError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  // Edición de credenciales y notas (Fase 20)
  const [editingAccount, setEditingAccount] = useState<AccountCredentials | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [clipboardCountdown, setClipboardCountdown] = useState<number | null>(null);

  const accounts = useCommand<AccountInfo[]>("list_vault_accounts", {});

  // Recargar cuentas automáticamente cuando Rust hace hot-reload tras descargar bóveda del VPS
  useEffect(() => {
    const handler = () => accounts.refetch();
    window.addEventListener("akv:vault-reloaded", handler);
    return () => window.removeEventListener("akv:vault-reloaded", handler);
  }, [accounts.refetch]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (clipboardCountdown === null) return;
    if (clipboardCountdown <= 0) {
      setClipboardCountdown(null);
      setActionMsg("🧹 Portapapeles limpiado automáticamente.");
      return;
    }
    const t = setTimeout(() => setClipboardCountdown(c => (c !== null ? c - 1 : null)), 1000);
    return () => clearTimeout(t);
  }, [clipboardCountdown]);

  const openModal = () => {
    setShowModal(true);
    setSelectedProvider(activeTab);
    setImportAlias("");
    setImportError(null);
  };

  // Importar la cuenta activa según el proveedor
  const handleImport = useCallback(async () => {
    if (!importAlias.trim()) {
      setImportError("Escribe un alias para identificar esta cuenta (ej: trabajo, personal).");
      return;
    }
    setImporting(true);
    setImportError(null);
    const aliasSnap = importAlias.trim();
    const providerSnap = selectedProvider;

    try {
      let result: { success: boolean; id: string | null; error: string | null };

      if (providerSnap === "agy") {
        // Flujo OAuth guiado: limpia credencial, abre agy en consola y captura al completar (hasta 120 s)
        result = await invoke("add_agy_account_oauth", {
          alias: aliasSnap,
        });
      } else {
        // Lee de ~/.codex/auth.json
        result = await invoke("import_current_codex_credential", {
          alias: aliasSnap,
        });
      }

      if (result.success) {
        // OAuth completado → mantener modal con spinner de carga hasta que las cuentas se recarguen
        setImporting(false);
        setImportLoadingAccounts(true);
        setImportAlias("");
        await accounts.refetch();
        setShowModal(false);
        setActiveTab(providerSnap);
        const pName = providerSnap === "agy" ? "Antigravity" : "Codex";
        setActionMsg(`✅ Cuenta ${pName} '${aliasSnap}' guardada en la bóveda.`);
      } else {
        setImportError(result.error ?? "Error desconocido al importar.");
      }
    } catch (e) {
      setImportError(String(e));
    } finally {
      setImporting(false);
      setImportLoadingAccounts(false);
    }
  }, [importAlias, selectedProvider, accounts]);

  const handleDelete = useCallback(async (account: AccountInfo) => {
    if (!confirm(`¿Eliminar '${account.alias}' de la bóveda? No se puede deshacer.`)) return;
    setDeleting(account.id);
    try {
      await invoke("delete_vault_account", { accountUuid: account.id });
      accounts.refetch();
      setActionMsg(`🗑️ Cuenta '${account.alias}' eliminada de la bóveda.`);
    } catch (e) {
      setActionMsg(`❌ Error al eliminar: ${String(e)}`);
    } finally {
      setDeleting(null);
    }
  }, [accounts]);

  const handleCopyField = useCallback(async (account: AccountInfo, field: "email" | "password") => {
    try {
      const creds = await invoke<AccountCredentials>("get_account_credentials", {
        accountUuid: account.id,
      });
      const value = field === "email" ? creds.email : creds.password;
      if (!value) {
        setActionMsg(`⚠️ '${account.alias}' no tiene contraseña guardada. Usa "Editar" para agregarla.`);
        return;
      }
      await navigator.clipboard.writeText(value);
      await invoke("schedule_clipboard_clear", { seconds: 30 });
      setClipboardCountdown(30);
      setActionMsg(
        `📋 ${field === "email" ? "Correo" : "Contraseña"} de '${account.alias}' copiado (se limpiará en 30 s).`
      );
    } catch (e) {
      setActionMsg(`❌ Error al copiar: ${String(e)}`);
    }
  }, []);

  const openEditModal = useCallback(async (account: AccountInfo) => {
    setEditError(null);
    setShowPassword(false);
    try {
      const creds = await invoke<AccountCredentials>("get_account_credentials", {
        accountUuid: account.id,
      });
      setEditingAccount(creds);
    } catch (e) {
      setActionMsg(`❌ No se pudieron leer las credenciales: ${String(e)}`);
    }
  }, []);

  const handleSaveEdit = useCallback(async () => {
    if (!editingAccount) return;
    setSavingEdit(true);
    setEditError(null);
    try {
      await invoke("update_vault_account", {
        accountUuid: editingAccount.id,
        alias: editingAccount.alias,
        email: editingAccount.email,
        password: editingAccount.password || null,
        notes: editingAccount.notes || null,
        details: editingAccount.details || null,
        subscriptionEndsAt: editingAccount.subscription_ends_at || null,
      });
      setEditingAccount(null);
      accounts.refetch();
      setActionMsg(`✅ Cuenta '${editingAccount.alias}' actualizada y sincronizada.`);
    } catch (e) {
      setEditError(String(e));
    } finally {
      setSavingEdit(false);
    }
  }, [editingAccount, accounts]);

  const handleCancelModal = useCallback(async () => {
    if (importing && selectedProvider === "agy") {
      try {
        await invoke("cancel_agy_oauth");
      } catch (e) {
        setImportError(`No se pudo cancelar el flujo OAuth: ${String(e)}`);
      }
    }
    setShowModal(false);
    setImporting(false);
    setImportLoadingAccounts(false);
    setImportError(null);
  }, [importing, selectedProvider]);

  const providerInstructions = {
    agy: (
      <>
        <strong>Login guiado (OAuth):</strong> al confirmar, la app abrirá <code>agy</code> para que
        inicies sesión en el navegador con la cuenta que quieres guardar (espera hasta 120 s).
        <br />
        Al terminar, captura automáticamente el token de <code>gemini:antigravity</code> y lo cifra en tu bóveda.
      </>
    ),
    codex: (
      <>
        <strong>Requisito:</strong> tener Codex instalado y logueado en esta PC
        con la cuenta que quieres guardar.
        <br />
        La app captura el token de <code>~/.codex/auth.json</code>.
      </>
    ),
  };

  const allAccounts = accounts.data ?? [];
  const agyAccounts = useMemo(
    () =>
      allAccounts
        .filter(a => a.provider === "agy")
        .sort((a, b) => a.alias.localeCompare(b.alias, "es", { sensitivity: "base" })),
    [allAccounts]
  );
  const codexAccounts = useMemo(
    () =>
      allAccounts
        .filter(a => a.provider === "codex")
        .sort((a, b) => a.alias.localeCompare(b.alias, "es", { sensitivity: "base" })),
    [allAccounts]
  );
  const visibleAccounts = activeTab === "agy" ? agyAccounts : codexAccounts;

  const agyIcon = theme === "dark" ? agyDark : agyLight;
  const codexIcon = theme === "dark" ? codexDark : codexLight;

  return (
    <div style={styles.page}>
      {/* Cabecera */}
      <div style={styles.header}>
        <div>
          <h2 style={styles.title}>🗝️ Mi Bóveda</h2>
          <p style={styles.subtitle}>
            Cuentas guardadas cifradas. Cada cuenta se importa desde una sesión activa.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button style={styles.refreshBtn} onClick={accounts.refetch} disabled={accounts.loading}>
            {accounts.loading ? "⏳" : "↻"} Actualizar
          </button>
          <button style={styles.addBtn} onClick={openModal}>
            + Agregar cuenta
          </button>
        </div>
      </div>

      {/* Pestañas por proveedor */}
      <div style={styles.tabsRow}>
        <button
          style={{
            ...styles.tabBtn,
            ...(activeTab === "agy" ? styles.tabBtnActive : {}),
          }}
          onClick={() => setActiveTab("agy")}
        >
          <img src={agyIcon} alt="Antigravity" style={styles.tabIcon} />
          <span>Antigravity ({agyAccounts.length})</span>
        </button>
        <button
          style={{
            ...styles.tabBtn,
            ...(activeTab === "codex" ? styles.tabBtnActive : {}),
          }}
          onClick={() => setActiveTab("codex")}
        >
          <img src={codexIcon} alt="Codex" style={styles.tabIcon} />
          <span>Codex ({codexAccounts.length})</span>
        </button>
      </div>

      {/* Mensaje de acción */}
      {actionMsg && (
        <div style={{
          ...styles.actionBar,
          borderColor: actionMsg.startsWith("✅") ? "var(--color-success)" : actionMsg.startsWith("🗑️") ? "var(--color-border)" : "var(--color-danger)",
          color: actionMsg.startsWith("✅") ? "var(--color-success)" : actionMsg.startsWith("🗑️") ? "var(--color-text-secondary)" : "var(--color-danger)",
        }}>
          {actionMsg}
          <button style={styles.closeBtn} onClick={() => setActionMsg(null)}>✕</button>
        </div>
      )}

      {/* Error de carga */}
      {accounts.error && (
        <div style={styles.error}>
          {accounts.error.includes("bloqueada") || accounts.error.includes("cargada")
            ? "⚠️ La bóveda está bloqueada. Desbloquea primero desde el inicio."
            : accounts.error}
        </div>
      )}

      {/* Sin cuentas en este proveedor */}
      {!accounts.loading && !accounts.error && visibleAccounts.length === 0 && (
        <div style={styles.empty}>
          <img
            src={activeTab === "agy" ? agyIcon : codexIcon}
            alt={activeTab}
            style={{ width: 48, height: 48, objectFit: "contain" }}
          />
          <p style={{ fontWeight: 600 }}>
            No hay cuentas de {activeTab === "agy" ? "Antigravity" : "Codex"} en tu bóveda
          </p>
          <p style={{ fontSize: 12, color: "var(--color-text-disabled)", maxWidth: 320, textAlign: "center" }}>
            Agrega tus cuentas de {activeTab === "agy" ? "Antigravity" : "Codex"} para tenerlas disponibles en cualquier PC y cambiar rápidamente entre ellas.
          </p>
          <button style={styles.addBtn} onClick={openModal}>
            + Agregar cuenta de {activeTab === "agy" ? "Antigravity" : "Codex"}
          </button>
        </div>
      )}

      {/* Lista de cuentas en una sola línea */}
      {visibleAccounts.length > 0 && (
        <div style={styles.list}>
          {visibleAccounts.map(account => (
            <div key={account.id} style={styles.card}>
              <div style={styles.cardLeft}>
                <span style={styles.cardAlias}>{account.alias}</span>
                <span style={styles.cardMeta}>
                  Guardada: {new Date(account.created_at).toLocaleDateString("es-MX")}
                </span>
              </div>
              <div style={styles.cardActions}>
                <button
                  style={styles.copyBtn}
                  onClick={() => handleCopyField(account, "email")}
                  title="Copiar correo (limpia portapapeles en 30 s)"
                >
                  📋 Correo
                </button>
                <button
                  style={styles.copyBtn}
                  onClick={() => handleCopyField(account, "password")}
                  title="Copiar contraseña (limpia portapapeles en 30 s)"
                >
                  🔑 Clave
                </button>
                <button
                  style={styles.copyBtn}
                  onClick={() => openEditModal(account)}
                  title="Editar correo, contraseña, notas y detalles"
                >
                  ✏️ Editar
                </button>
                <button
                  style={styles.deleteBtn}
                  onClick={() => handleDelete(account)}
                  disabled={deleting === account.id}
                  title="Eliminar esta cuenta de la bóveda"
                >
                  {deleting === account.id ? "…" : "🗑️ Eliminar"}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Modal: Editar credenciales y detalles (Fase 20) */}
      {editingAccount && (
        <div
          style={styles.overlay}
          onClick={e => { if (e.target === e.currentTarget) setEditingAccount(null); }}
        >
          <div style={styles.modal}>
            <div style={styles.modalHeader}>
              <h3 style={styles.modalTitle}>Editar cuenta y credenciales</h3>
              <button style={styles.closeBtn} onClick={() => setEditingAccount(null)}>✕</button>
            </div>
            <div style={styles.modalBody}>
              <div style={styles.formRow}>
                <label style={styles.label}>Alias</label>
                <input
                  style={styles.input}
                  value={editingAccount.alias}
                  onChange={e => setEditingAccount({ ...editingAccount, alias: e.target.value })}
                />
              </div>
              <div style={styles.formRow}>
                <label style={styles.label}>Correo</label>
                <input
                  style={styles.input}
                  value={editingAccount.email}
                  onChange={e => setEditingAccount({ ...editingAccount, email: e.target.value })}
                />
              </div>
              <div style={styles.formRow}>
                <label style={styles.label}>Contraseña (cifrada)</label>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    style={{ ...styles.input, flex: 1 }}
                    type={showPassword ? "text" : "password"}
                    placeholder="Opcional"
                    value={editingAccount.password ?? ""}
                    onChange={e => setEditingAccount({ ...editingAccount, password: e.target.value })}
                  />
                  <button
                    type="button"
                    style={styles.cancelBtn}
                    onClick={() => setShowPassword(s => !s)}
                  >
                    {showPassword ? "🙈" : "👁️"}
                  </button>
                </div>
              </div>
              <div style={styles.formRow}>
                <label style={styles.label}>Detalles (plan, teléfono recuperación, etc.)</label>
                <input
                  style={styles.input}
                  placeholder="Opcional"
                  value={editingAccount.details ?? ""}
                  onChange={e => setEditingAccount({ ...editingAccount, details: e.target.value })}
                />
              </div>
              <div style={styles.formRow}>
                <label style={styles.label}>Fin de suscripción (YYYY-MM-DD)</label>
                <input
                  style={styles.input}
                  type="date"
                  value={editingAccount.subscription_ends_at ?? ""}
                  onChange={e => setEditingAccount({ ...editingAccount, subscription_ends_at: e.target.value || null })}
                />
              </div>
              <div style={styles.formRow}>
                <label style={styles.label}>Notas</label>
                <textarea
                  style={{ ...styles.input, minHeight: 70, resize: "vertical" }}
                  placeholder="Notas adicionales"
                  value={editingAccount.notes ?? ""}
                  onChange={e => setEditingAccount({ ...editingAccount, notes: e.target.value })}
                />
              </div>
              {editError && <div style={styles.error}>{editError}</div>}
            </div>
            <div style={styles.modalFooter}>
              <button style={styles.cancelBtn} onClick={() => setEditingAccount(null)}>Cancelar</button>
              <button style={styles.saveBtn} onClick={handleSaveEdit} disabled={savingEdit}>
                {savingEdit ? "Guardando…" : "💾 Guardar cambios"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Importar cuenta */}
      {showModal && (
        <div
          style={styles.overlay}
          onClick={e => { if (e.target === e.currentTarget && !importing && !importLoadingAccounts) setShowModal(false); }}
        >
          <div style={styles.modal}>
            <div style={styles.modalHeader}>
              <h3 style={styles.modalTitle}>Agregar cuenta a la bóveda</h3>
              <button style={styles.closeBtn} onClick={handleCancelModal}>✕</button>
            </div>

            {/* Spinner overlay dentro del modal cuando está procesando */}
            {(importing || importLoadingAccounts) && (
              <div style={styles.spinnerOverlay}>
                <div style={styles.spinnerBox}>
                  <div style={styles.spinner} />
                  <p style={styles.spinnerText}>
                    {importing
                      ? selectedProvider === "agy"
                        ? "Esperando login en el navegador…"
                        : "Importando credencial…"
                      : "Cargando datos de la cuenta…"}
                  </p>
                  <p style={styles.spinnerSub}>
                    {importing && selectedProvider === "agy"
                      ? "Completa el login OAuth en el navegador. No cierres esta ventana."
                      : "Leyendo cuentas actualizadas…"}
                  </p>
                  {/* Botón cancelar — solo visible durante OAuth, pequeño y sutil */}
                  {importing && selectedProvider === "agy" && (
                    <button style={styles.cancelSubtleBtn} onClick={handleCancelModal}>
                      Cancelar proceso
                    </button>
                  )}
                </div>
              </div>
            )}

            <div style={styles.modalBody}>
              {/* Selector de proveedor */}
              <div style={styles.formRow}>
                <label style={styles.label}>Proveedor</label>
                <div style={styles.providerTabs}>
                  <button
                    style={{
                      ...styles.providerTab,
                      ...(selectedProvider === "agy" ? styles.providerTabActive : {}),
                    }}
                    onClick={() => setSelectedProvider("agy")}
                    disabled={importing || importLoadingAccounts}
                  >
                    <img src={agyIcon} alt="Antigravity" style={styles.tabIcon} />
                    <span>Antigravity (agy)</span>
                  </button>
                  <button
                    style={{
                      ...styles.providerTab,
                      ...(selectedProvider === "codex" ? styles.providerTabActive : {}),
                    }}
                    onClick={() => setSelectedProvider("codex")}
                    disabled={importing || importLoadingAccounts}
                  >
                    <img src={codexIcon} alt="Codex" style={styles.tabIcon} />
                    <span>Codex</span>
                  </button>
                </div>
              </div>

              {/* Instrucciones del proveedor seleccionado */}
              <div style={styles.infoBox}>
                <span style={{ fontSize: 11, color: "var(--color-text-secondary)", lineHeight: 1.6 }}>
                  {providerInstructions[selectedProvider]}
                </span>
              </div>

              {/* Alias */}
              <div style={styles.formRow}>
                <label style={styles.label}>Alias para identificar esta cuenta</label>
                <input
                  style={styles.input}
                  type="text"
                  placeholder='Ej: "trabajo", "personal", "miguel35"'
                  value={importAlias}
                  onChange={e => setImportAlias(e.target.value)}
                  onKeyDown={e => e.key === "Enter" && handleImport()}
                  autoFocus
                  disabled={importing || importLoadingAccounts}
                />
                <span style={styles.fieldHint}>
                  El alias es solo para identificarla. Puede ser cualquier nombre corto.
                </span>
              </div>

              {importError && <div style={styles.error}>{importError}</div>}
            </div>

            <div style={styles.modalFooter}>
              <button
                style={styles.cancelBtn}
                onClick={handleCancelModal}
                disabled={importLoadingAccounts}
              >
                Cancelar
              </button>
              <button style={styles.saveBtn} onClick={handleImport} disabled={importing || importLoadingAccounts}>
                {importing
                  ? selectedProvider === "agy"
                    ? "⏳ Esperando login…"
                    : "Importando…"
                  : importLoadingAccounts
                  ? "⏳ Cargando datos…"
                  : selectedProvider === "agy"
                  ? "🌐 Iniciar login OAuth"
                  : "✅ Importar y guardar"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  page: { padding: 24, display: "flex", flexDirection: "column", gap: 16 },
  header: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16 },
  title: { fontSize: 20, fontWeight: 700, color: "var(--color-text)", margin: 0 },
  subtitle: { fontSize: 12, color: "var(--color-text-disabled)", margin: "4px 0 0 0" },
  tabsRow: { display: "flex", gap: 8, borderBottom: "1px solid var(--color-border)", paddingBottom: 10 },
  tabBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: 8,
    padding: "8px 16px",
    border: "1px solid var(--color-btn-border)",
    borderRadius: "var(--radius-md)",
    background: "var(--color-btn-bg)",
    color: "var(--color-btn-text)",
    fontSize: 13,
    fontWeight: 500,
    cursor: "pointer",
  },
  tabBtnActive: {
    background: "var(--color-primary)",
    color: "var(--color-on-primary)",
    borderColor: "var(--color-primary)",
    fontWeight: 700,
  },
  tabIcon: { width: 18, height: 18, objectFit: "contain" },
  refreshBtn: { padding: "7px 12px", border: "1px solid var(--color-btn-border)", borderRadius: "var(--radius-md)", background: "var(--color-btn-bg)", color: "var(--color-btn-text)", fontSize: 13, cursor: "pointer" },
  addBtn: { padding: "7px 14px", border: "1px solid var(--color-primary)", borderRadius: "var(--radius-md)", background: "var(--color-primary)", color: "var(--color-on-primary)", fontSize: 13, cursor: "pointer", fontWeight: 600, whiteSpace: "nowrap" as const },
  actionBar: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 14px", border: "1px solid", borderRadius: "var(--radius-md)", fontSize: 13 },
  error: { padding: "10px 14px", background: "#FEF2F2", border: "1px solid #FECACA", borderRadius: "var(--radius-md)", fontSize: 12, color: "#991B1B" },
  empty: { display: "flex", flexDirection: "column" as const, alignItems: "center", gap: 12, padding: 48, color: "var(--color-text-secondary)", textAlign: "center" },
  list: { display: "flex", flexDirection: "column" as const, gap: 6 },
  card: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 14px", background: "var(--color-bg)", border: "1px solid var(--color-border)", borderRadius: "var(--radius-md)", gap: 12 },
  cardLeft: { display: "flex", alignItems: "baseline", gap: 12, minWidth: 0, flexWrap: "wrap" as const },
  cardAlias: { fontSize: 14, fontWeight: 600, color: "var(--color-text)" },
  cardMeta: { fontSize: 11, color: "var(--color-text-disabled)", whiteSpace: "nowrap" as const },
  cardActions: { display: "flex", gap: 6, flexShrink: 0, flexWrap: "wrap" as const },
  copyBtn: { padding: "6px 10px", border: "1px solid var(--color-btn-border)", borderRadius: "var(--radius-md)", background: "var(--color-btn-bg)", color: "var(--color-btn-text)", fontSize: 12, cursor: "pointer" },
  deleteBtn: { padding: "6px 10px", border: "1px solid var(--color-danger-border)", borderRadius: "var(--radius-md)", background: "var(--color-danger-bg)", color: "var(--color-danger-text)", fontSize: 12, cursor: "pointer", fontWeight: 600 },
  // Modal
  overlay: { position: "fixed" as const, inset: 0, background: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000 },
  modal: { background: "var(--color-bg)", border: "1px solid var(--color-border)", borderRadius: "var(--radius-lg)", padding: 24, width: "min(480px, 90vw)", display: "flex", flexDirection: "column" as const, gap: 16, maxHeight: "90vh", overflowY: "auto" as const, position: "relative" as const },
  modalHeader: { display: "flex", justifyContent: "space-between", alignItems: "center" },
  modalTitle: { fontSize: 16, fontWeight: 700, color: "var(--color-text)", margin: 0 },
  modalBody: { display: "flex", flexDirection: "column" as const, gap: 12 },
  closeBtn: { background: "none", border: "none", fontSize: 16, cursor: "pointer", color: "var(--color-text-secondary)", padding: "2px 6px" },
  formRow: { display: "flex", flexDirection: "column" as const, gap: 4 },
  label: { fontSize: 12, fontWeight: 600, color: "var(--color-text-secondary)" },
  fieldHint: { fontSize: 10, color: "var(--color-text-disabled)", lineHeight: 1.4 },
  input: { padding: "9px 12px", border: "1px solid var(--color-border)", borderRadius: "var(--radius-md)", fontSize: 14, background: "var(--color-bg-secondary)", color: "var(--color-text)", outline: "none", fontFamily: "inherit" },
  infoBox: { padding: "10px 12px", background: "var(--color-bg-secondary)", border: "1px solid var(--color-border)", borderRadius: "var(--radius-md)" },
  providerTabs: { display: "flex", gap: 8 },
  providerTab: { flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8, padding: "8px 12px", border: "1px solid var(--color-btn-border)", borderRadius: "var(--radius-md)", background: "var(--color-btn-bg)", color: "var(--color-btn-text)", fontSize: 13, cursor: "pointer", fontWeight: 500, textAlign: "center" as const },
  providerTabActive: { borderColor: "var(--color-primary)", background: "var(--color-primary)", color: "var(--color-on-primary)", fontWeight: 700 },
  modalFooter: { display: "flex", gap: 10, justifyContent: "flex-end" },
  cancelBtn: { padding: "8px 16px", border: "1px solid var(--color-btn-border)", borderRadius: "var(--radius-md)", background: "var(--color-btn-bg)", color: "var(--color-btn-text)", fontSize: 13, cursor: "pointer" },
  saveBtn: { padding: "8px 18px", border: "1px solid var(--color-primary)", borderRadius: "var(--radius-md)", background: "var(--color-primary)", color: "var(--color-on-primary)", fontSize: 13, cursor: "pointer", fontWeight: 600 },
  // Spinner overlay dentro del modal
  spinnerOverlay: { position: "absolute" as const, inset: 0, background: "rgba(0,0,0,0.04)", borderRadius: "var(--radius-lg)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10, backdropFilter: "blur(3px)" },
  spinnerBox: { display: "flex", flexDirection: "column" as const, alignItems: "center", gap: 14, padding: "32px 24px", textAlign: "center" as const, maxWidth: 320, background: "var(--color-bg)", border: "1px solid var(--color-border)", borderRadius: "var(--radius-lg)", boxShadow: "0 4px 24px rgba(0,0,0,0.12)" },
  spinner: { width: 36, height: 36, border: "3px solid var(--color-border)", borderTopColor: "var(--color-primary)", borderRadius: "50%", animation: "spin 0.8s linear infinite", flexShrink: 0 },
  spinnerText: { fontSize: 15, fontWeight: 600, color: "var(--color-text)", margin: 0 },
  spinnerSub: { fontSize: 12, color: "var(--color-text-secondary)", margin: 0, lineHeight: 1.5 },
  cancelSubtleBtn: { marginTop: 4, padding: "4px 10px", border: "1px solid var(--color-border)", borderRadius: "var(--radius-md)", background: "transparent", color: "var(--color-text-disabled)", fontSize: 11, cursor: "pointer", letterSpacing: "0.01em" },
};
