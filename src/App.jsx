import { useState, useEffect, useMemo, useRef } from "react";
import { supabase } from "./supabaseClient";

const PRICE = 3000;
const PRIZE_PERCENT = 0.7;
const RESERVE_HOURS = 0.116; 

const cop = (n) =>
  new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(n);

const timeLeft = (expiresAt) => {
  if (!expiresAt) return null;
  const diff = new Date(expiresAt) - Date.now();
  if (diff <= 0) return null;
  const h = Math.floor(diff / 3600000);
  const m = Math.floor((diff % 3600000) / 60000);
  const s = Math.floor((diff % 60000) / 1000);
  return `${h}h ${m}m ${s}s`;
};

export default function App() {
  const [tables, setTables]           = useState([]);
  const [session, setSession]         = useState(null);
  const [loading, setLoading]         = useState(true);
  const [modal, setModal]             = useState(null);
  const [toast, setToast]             = useState(null);
  const [tick, setTick]               = useState(0);
  const [adminFilter, setAdminFilter] = useState("all");
  const [reservedTable, setReservedTable] = useState(null);
  const toastTimer                    = useRef(null);
  const isAdminRoute                  = window.location.pathname === "/admin";

  // ── Auth ──
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => setSession(session));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_, s) => setSession(s));
    return () => subscription.unsubscribe();
  }, []);

  // ── Cargar tablas ──
  useEffect(() => {
    supabase.from("bingo_tables").select("*").order("id")
      .then(({ data, error }) => {
        if (!error && data) setTables(data);
        setLoading(false);
      });
  }, []);

  // ── Realtime ──
  useEffect(() => {
    const ch = supabase
      .channel("bt")
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "bingo_tables" },
        ({ new: row }) => setTables(prev => prev.map(t => t.id === row.id ? row : t))
      ).subscribe();
    return () => supabase.removeChannel(ch);
  }, []);

  // ── Tick countdown ──
  useEffect(() => {
    const id = setInterval(() => setTick(x => x + 1), 1000);
    return () => clearInterval(id);
  }, []);

  // ── Auto-expirar reservas (frontend backup) ──
  useEffect(() => {
    const now = Date.now();
    tables.forEach(t => {
      if (t.status === "reserved" && t.expires_at && new Date(t.expires_at) < now) {
        supabase.from("bingo_tables").update({
          status: "available", buyer: null, whatsapp: null,
          reserved_at: null, expires_at: null, paid: false,
        }).eq("id", t.id);
      }
    });
  }, [tick]); // eslint-disable-line

  // ── Toast ──
  const showToast = (msg, type = "success") => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ msg, type });
    toastTimer.current = setTimeout(() => setToast(null), 3500);
  };

  // ── Stats ──
  const stats = useMemo(() => {
    const available = tables.filter(t => t.status === "available").length;
    const reserved  = tables.filter(t => t.status === "reserved").length;
    const paid      = tables.filter(t => t.paid === true).length;
    const revenue   = paid * PRICE;
    return {
      available, reserved, paid, revenue,
      prize:  Math.floor(revenue * PRIZE_PERCENT),
      profit: Math.floor(revenue * (1 - PRIZE_PERCENT)),
      total:  250 * PRICE,
    };
  }, [tables]);

  // ── Tablas filtradas admin ──
  const adminTables = useMemo(() => {
    if (adminFilter === "available") return tables.filter(t => t.status === "available");
    if (adminFilter === "reserved")  return tables.filter(t => t.status === "reserved");
    if (adminFilter === "paid")      return tables.filter(t => t.paid === true);
    return tables;
  }, [tables, adminFilter]);

  // ── Acciones DB ──
  const dbUpdate = async (id, fields) => {
    const { error } = await supabase.from("bingo_tables").update(fields).eq("id", id);
    return !error;
  };

  const reserveTable = async (tableId, name, whatsapp) => {
    const now     = new Date();
    const expires = new Date(now.getTime() + RESERVE_HOURS * 3600000);
    const ok = await dbUpdate(tableId, {
      status: "reserved", buyer: name, whatsapp,
      reserved_at: now.toISOString(), expires_at: expires.toISOString(), paid: false,
    });
    if (!ok) showToast("Error al reservar, intenta de nuevo", "error");
    return ok;
  };

  const confirmPayment = async (id) => {
    const ok = await dbUpdate(id, { paid: true, status: "paid" });
    if (ok) showToast(`✅ Tabla #${id} — pago confirmado`);
    else    showToast("Error al confirmar", "error");
  };

  const releaseTable = async (id) => {
    const ok = await dbUpdate(id, {
      status: "available", buyer: null, whatsapp: null,
      reserved_at: null, expires_at: null, paid: false,
    });
    if (ok) showToast(`Tabla #${id} liberada`, "info");
    else    showToast("Error al liberar", "error");
  };

  const resetAll = async () => {
    if (!confirm("¿Resetear TODAS las tablas? Se borrará todo el progreso.")) return;
    await Promise.all(tables.map(t => dbUpdate(t.id, {
      status: "available", buyer: null, whatsapp: null,
      reserved_at: null, expires_at: null, paid: false,
    })));
    showToast("Todas las tablas reseteadas", "info");
  };

  return (
    <>
      <style>{CSS}</style>

      {toast && <Toast msg={toast.msg} type={toast.type} />}

      {/* ── Ruta /admin sin sesión → login ── */}
      {!session && isAdminRoute && (
        <div className="login-page">
          <LoginForm onSuccess={() => {}} />
        </div>
      )}

      {/* ── Vista pública ── */}
      {!session && !isAdminRoute && (
        <PublicView
          tables={tables}
          loading={loading}
          reservedTable={reservedTable}
          onReserve={(table) => setModal({ type: "reserve", table })}
        />
      )}

      {/* ── Vista admin ── */}
      {session && (
        <AdminView
          tables={adminTables}
          allTables={tables}
          stats={stats}
          filter={adminFilter}
          setFilter={setAdminFilter}
          onConfirmPayment={confirmPayment}
          onRelease={releaseTable}
          onEdit={(table) => setModal({ type: "edit", table })}
          onResetAll={resetAll}
          onLogout={async () => {
            await supabase.auth.signOut();
            window.location.href = "/";
          }}
        />
      )}

      {/* ── Modales ── */}
      {modal?.type === "reserve" && (
        <ReserveModal
          table={modal.table}
          onClose={() => setModal(null)}
          onSubmit={async (name, whatsapp) => {
            const ok = await reserveTable(modal.table.id, name, whatsapp);
            if (ok) setReservedTable(modal.table.id);
            return ok;
          }}
        />
      )}

      {modal?.type === "edit" && (
        <EditModal
          table={modal.table}
          onClose={() => setModal(null)}
          onSave={async (fields) => {
            const ok = await dbUpdate(modal.table.id, fields);
            if (ok) { showToast("✅ Tabla actualizada"); setModal(null); }
            else      showToast("Error al guardar", "error");
          }}
        />
      )}
    </>
  );
}

// ─── VISTA PÚBLICA ────────────────────────────────────────────────────────────
function PublicView({ tables, loading, onReserve, reservedTable }) {
  const available = tables.filter(t => t.status === "available").length;

  return (
    <div className="page">
      <header className="header">
        <div className="header-brand">
          <span className="brand-icon">🎱</span>
          <span className="brand-name">BINGO VIRTUAL</span>
        </div>
      </header>

      <div className="info-bar">
        <div className="info-item">
          <span className="info-label">Precio</span>
          <span className="info-value yellow">{cop(PRICE)}</span>
        </div>
        <div className="info-divider" />
        <div className="info-item">
          <span className="info-label">Disponibles</span>
          <span className="info-value green">{available}</span>
        </div>
      </div>

      <div className="instructions">
        <span className="instructions-title">¿Cómo participar?</span>
        <span style={{ color: "#fff", fontSize: 14 }}>1. Elige una tabla verde</span>
        <span style={{ color: "#fff", fontSize: 14 }}>2. Registra tu nombre y WhatsApp</span>
        <span style={{ color: "#fff", fontSize: 14 }}>3. Paga y envía el comprobante al admin</span>
        <span style={{ color: "#fff", fontSize: 14 }}>4. ¡Espera el sorteo!</span>
      </div>

      <div className="legend">
        <div className="legend-item"><span className="dot green-bg" /> Disponible</div>
        <div className="legend-item"><span className="dot red-bg" /> No disponible</div>
      </div>

      {loading ? (
        <div className="loading">🎱 Cargando tablas...</div>
      ) : (
        <div className="public-grid" style={{ paddingBottom: reservedTable ? 80 : 16 }}>
          {tables.map(table => {
            const isAvailable = table.status === "available";
            return (
              <button
                key={table.id}
                className={`cell ${isAvailable ? "cell-available" : "cell-taken"}`}
                onClick={() => isAvailable && onReserve(table)}
                title={isAvailable ? `Tabla #${table.id} — Clic para reservar` : `Tabla #${table.id} — No disponible`}
              >
                {isAvailable ? table.id : "✕"}
              </button>
            );
          })}
        </div>
      )}

      {/* ── Banner recordatorio de pago ── */}
      {reservedTable && (
        <div style={{
          position: "fixed", bottom: 0, left: 0, right: 0, zIndex: 100,
          background: "linear-gradient(135deg, #0d1f35, #0a1628)",
          borderTop: "2px solid #1e3a5f",
          padding: "12px 20px",
          display: "flex", alignItems: "center", justifyContent: "space-between",
          flexWrap: "wrap", gap: 8,
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 20 }}>🎟</span>
            <div>
              <p style={{ fontSize: 11, color: "var(--muted)" }}>Tu tabla reservada</p>
              <p style={{ fontSize: 16, fontWeight: 800, color: "var(--yellow)" }}>#{reservedTable}</p>
            </div>
          </div>
          <div style={{ display: "flex", gap: 20, flexWrap: "wrap" }}>
            <div>
              <p style={{ fontSize: 10, color: "var(--muted)", textTransform: "uppercase", letterSpacing: 0.8 }}>Paga por Nequi</p>
              <p style={{ fontSize: 15, fontWeight: 800, color: "var(--yellow)" }}>324 5653745</p>
            </div>
            <div>
              <p style={{ fontSize: 10, color: "var(--muted)", textTransform: "uppercase", letterSpacing: 0.8 }}>Envía comprobante</p>
              <p style={{ fontSize: 15, fontWeight: 800, color: "var(--green)" }}>318 442 5898</p>
              <p style={{ fontSize: 15, fontWeight: 800, color: "var(--green)" }}>o al 3166048281</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── VISTA ADMIN ──────────────────────────────────────────────────────────────
function AdminView({ tables, allTables, stats, filter, setFilter, onConfirmPayment, onRelease, onEdit, onResetAll, onLogout }) {
  return (
    <div className="page">
      <header className="header">
        <div className="header-brand">
          <span className="brand-icon">🎱</span>
          <span className="brand-name">BINGO VIRTUAL</span>
        </div>
        <div className="header-actions">
          <span className="admin-badge">⚙️ Admin</span>
          <button className="btn-ghost btn-sm" onClick={onLogout}>Salir</button>
        </div>
      </header>

      <div className="stats-bar">
        <StatChip label="Disponibles" value={stats.available} color="green"  />
        <StatChip label="Encargadas"  value={stats.reserved}  color="yellow" />
        <StatChip label="Pagadas"     value={stats.paid}      color="red"    />
        <div className="stat-divider" />
        <StatChip label="Recaudado"   value={cop(stats.revenue)} color="purple" />
        <StatChip label="Premio"      value={cop(stats.prize)}   color="green"  />
        <StatChip label="Tu ganancia" value={cop(stats.profit)}  color="blue"   />
      </div>

      <div className="admin-body">
        <div className="admin-controls">
          <h2 className="admin-title">Panel de Administración</h2>
          <div className="admin-controls-right">
            <select className="select" value={filter} onChange={e => setFilter(e.target.value)}>
              <option value="all">Todas ({allTables.length})</option>
              <option value="available">Disponibles ({stats.available})</option>
              <option value="reserved">Encargadas ({stats.reserved})</option>
              <option value="paid">Pagadas ({stats.paid})</option>
            </select>
            <button className="btn-danger btn-sm" onClick={onResetAll}>🗑 Reset</button>
          </div>
        </div>

        <div className="table-list">
          {tables.length === 0 && <p className="empty">No hay tablas en este estado</p>}
          {tables.map(table => {
            const tl    = table.status === "reserved" ? timeLeft(table.expires_at) : null;
            const color = table.status === "available" ? "green" : table.status === "reserved" ? "yellow" : "red";
            return (
              <div key={table.id} className={`table-row border-${color}`}>
                <div className={`table-num bg-${color}`}>{table.id}</div>
                <div className="table-info">
                  <div className="table-status-line">
                    <span className={`status-dot dot-${color}`} />
                    <span className="table-status-text">
                      {table.status === "available" ? "Disponible" : table.status === "reserved" ? "Encargada" : "Pagada"}
                    </span>
                    {table.paid && <span className="paid-badge">✓ Pago confirmado</span>}
                  </div>
                  {table.buyer && (
                    <div className="table-buyer">
                      👤 {table.buyer} · 📱 {table.whatsapp}
                      {tl && <span className="countdown"> ⏱ {tl}</span>}
                    </div>
                  )}
                </div>
                <div className="table-actions">
                  <button className="btn-icon" title="Editar" onClick={() => onEdit(table)}>✏️</button>
                  {table.status === "reserved" && !table.paid && (
                    <button className="btn-success btn-sm" onClick={() => onConfirmPayment(table.id)}>
                      ✅ Confirmar pago
                    </button>
                  )}
                  {(table.status === "reserved" || table.status === "paid") && (
                    <button className="btn-ghost btn-sm" onClick={() => onRelease(table.id)}>
                      🔓 Liberar
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ─── LOGIN FORM ───────────────────────────────────────────────────────────────
function LoginForm({ onSuccess }) {
  const [email, setEmail]       = useState("");
  const [password, setPassword] = useState("");
  const [error, setError]       = useState("");
  const [loading, setLoading]   = useState(false);

  const handleLogin = async () => {
    if (!email || !password) { setError("Completa todos los campos"); return; }
    setLoading(true);
    const { error: err } = await supabase.auth.signInWithPassword({ email, password });
    setLoading(false);
    if (err) { setError("Correo o contraseña incorrectos"); return; }
    onSuccess();
  };

  return (
    <div className="login-box">
      <div style={{ textAlign: "center", marginBottom: 24 }}>
        <span style={{ fontSize: 48 }}>🔐</span>
        <h2 className="modal-title" style={{ marginTop: 8 }}>Panel Admin</h2>
        <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 4 }}>Acceso restringido</p>
      </div>
      <Field label="Email" type="email" value={email} onChange={setEmail} placeholder="tu@email.com" />
      <Field
        label="Contraseña" type="password" value={password}
        onChange={setPassword} placeholder="••••••••"
        onKeyDown={e => e.key === "Enter" && handleLogin()}
      />
      {error && <p className="field-error">{error}</p>}
      <button
        className="btn-primary btn-md"
        style={{ width: "100%", marginTop: 20 }}
        onClick={handleLogin}
        disabled={loading}
      >
        {loading ? "Entrando..." : "Entrar"}
      </button>
    </div>
  );
}

// ─── MODAL RESERVAR ───────────────────────────────────────────────────────────
function ReserveModal({ table, onClose, onSubmit }) {
  const [step, setStep]         = useState(1);
  const [name, setName]         = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [error, setError]       = useState("");
  const [loading, setLoading]   = useState(false);

  const handleReserve = async () => {
    if (!name.trim()) { setError("Ingresa tu nombre"); return; }
    const digits = whatsapp.replace(/\D/g, "");
    if (!digits || digits.length !== 10) { setError("Ingresa un número de WhatsApp válido de 10 dígitos"); return; }
    setLoading(true);
    const ok = await onSubmit(name.trim(), digits);
    setLoading(false);
    if (ok) setStep(2);
  };

  return (
    <Modal onClose={onClose} locked={step === 2}>
      {step === 1 && (
        <>
          <h2 className="modal-title">🎟 Tabla #{table.id}</h2>
          <p className="modal-desc">
            Precio: <strong className="yellow">{cop(PRICE)}</strong> · Tienes <strong>3 horas</strong> para pagar
          </p>
          <Field label="Tu nombre" value={name} onChange={setName} placeholder="Nombre completo" />
          <Field 
            label="Tu WhatsApp" 
            value={whatsapp} 
            onChange={(v) => {
              const digits = v.replace(/\D/g, "").slice(0, 10);
              setWhatsapp(digits);
            }} 
            placeholder="3000000000" 
            maxLength={10}
          />
          {error && <p className="field-error">{error}</p>}
          <div className="modal-actions">
            <button className="btn-ghost btn-md" onClick={onClose}>Cancelar</button>
            <button className="btn-primary btn-md" onClick={handleReserve} disabled={loading}>
              {loading ? "Reservando..." : "Reservar tabla"}
            </button>
          </div>
        </>
      )}

      {step === 2 && (
        <>
          <div style={{ textAlign: "center", marginBottom: 20 }}>
            <span style={{ fontSize: 36 }}>🎉</span>
            <h2 className="modal-title" style={{ marginTop: 8 }}>¡Tabla #{table.id} es tuya!</h2>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16 }}>
            <div style={{ display: "flex", gap: 10, alignItems: "flex-start", background: "#0a0a16", borderRadius: 10, padding: "12px 14px" }}>
              <span style={{ fontSize: 18, flexShrink: 0 }}>1️⃣</span>
              <div>
                <p style={{ fontSize: 13, color: "var(--text)", fontWeight: 700, marginBottom: 2 }}>Paga por Nequi</p>
                <p style={{ fontSize: 20, fontWeight: 800, color: "var(--yellow)", letterSpacing: 1 }}> 324 5653745</p>
                <p style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>Valor: <strong style={{ color: "var(--text)" }}>{cop(PRICE)}</strong></p>
              </div>
            </div>

            <div style={{ display: "flex", gap: 10, alignItems: "flex-start", background: "#0a0a16", borderRadius: 10, padding: "12px 14px" }}>
              <span style={{ fontSize: 18, flexShrink: 0 }}>2️⃣</span>
              <div>
                <p style={{ fontSize: 13, color: "var(--text)", fontWeight: 700, marginBottom: 2 }}>Envía el comprobante por WhatsApp</p>
                <p style={{ fontSize: 20, fontWeight: 800, color: "var(--green)", letterSpacing: 1 }}>318 4425898</p>
                <p style={{ fontSize: 20, fontWeight: 800, color: "var(--green)", letterSpacing: 1 }}>o al 3166048281</p>
                <p style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>Ahí te confirmamos tu tabla ✅</p>
              </div>
            </div>

            <div style={{ display: "flex", gap: 10, alignItems: "flex-start", background: "#0a0a16", borderRadius: 10, padding: "12px 14px" }}>
              <span style={{ fontSize: 18, flexShrink: 0 }}>3️⃣</span>
              <div>
                <p style={{ fontSize: 13, color: "var(--text)", fontWeight: 700, marginBottom: 2 }}>Te añadimos al grupo</p>
                <p style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>Ahí cantaremos el bingo en vivo 🎱</p>
              </div>
            </div>
          </div>

          <div style={{
            background: "#1a0a0a", border: "1px solid #7f1d1d",
            borderRadius: 10, padding: "10px 14px",
            fontSize: 12, color: "#fca5a5", marginBottom: 16,
          }}>
            ⏰ Tienes <strong>3 horas</strong> para pagar. Si no, tu tabla se libera automáticamente.
          </div>

          <button className="btn-ghost btn-md" style={{ width: "100%" }} onClick={onClose}>
            Entendido, ya sé qué hacer
          </button>
        </>
      )}
    </Modal>
  );
}

// ─── MODAL EDITAR ─────────────────────────────────────────────────────────────
function EditModal({ table, onClose, onSave }) {
  const [fields, setFields] = useState({
    buyer:    table.buyer    ?? "",
    whatsapp: table.whatsapp ?? "",
    status:   table.status,
    paid:     table.paid     ?? false,
  });
  const [loading, setLoading] = useState(false);
  const set = (key, val) => setFields(f => ({ ...f, [key]: val }));

  const handleSave = async () => {
    setLoading(true);
    await onSave(fields);
    setLoading(false);
  };

  return (
    <Modal onClose={onClose}>
      <h2 className="modal-title">✏️ Editar Tabla #{table.id}</h2>
      <Field label="Nombre del comprador" value={fields.buyer}    onChange={v => set("buyer", v)}    placeholder="Nombre" />
      <Field label="WhatsApp"             value={fields.whatsapp} onChange={v => set("whatsapp", v)} placeholder="+57 300 000 0000" />
      <label className="field-label">Estado</label>
      <select className="select full-width" value={fields.status} onChange={e => set("status", e.target.value)}>
        <option value="available">Disponible</option>
        <option value="reserved">Encargada</option>
        <option value="paid">Pagada</option>
      </select>
      <label className="field-label" style={{ marginTop: 14 }}>Pago confirmado</label>
      <div className="toggle-row">
        <button
          className={`toggle-btn ${fields.paid ? "toggle-on" : "toggle-off"}`}
          onClick={() => set("paid", !fields.paid)}
        >
          {fields.paid ? "✓ Pagado" : "✗ Sin pagar"}
        </button>
      </div>
      <div className="modal-actions">
        <button className="btn-ghost btn-md" onClick={onClose}>Cancelar</button>
        <button className="btn-primary btn-md" onClick={handleSave} disabled={loading}>
          {loading ? "Guardando..." : "Guardar cambios"}
        </button>
      </div>
    </Modal>
  );
}

// ─── COMPONENTES PEQUEÑOS ─────────────────────────────────────────────────────
function Modal({ children, onClose, locked = false }) {
  return (
    <div className="overlay" onClick={e => !locked && e.target === e.currentTarget && onClose()}>
      <div className="modal-box">{children}</div>
    </div>
  );
}

function Field({ label, value, onChange, placeholder, type = "text", onKeyDown, maxLength }) {
  return (
    <>
      <label className="field-label">{label}</label>
      <input
        className="field-input"
        type={type}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        onKeyDown={onKeyDown}
        maxLength={maxLength}
      />
    </>
  );
}

function StatChip({ label, value, color }) {
  return (
    <div className={`stat-chip stat-${color}`}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
    </div>
  );
}

function Toast({ msg, type }) {
  return <div className={`toast toast-${type}`}>{msg}</div>;
}

// ─── CSS ──────────────────────────────────────────────────────────────────────
const CSS = `
  @import url('https://fonts.googleapis.com/css2?family=Bebas+Neue&family=DM+Sans:ital,opsz,wght@0,9..40,400;0,9..40,600;0,9..40,700&display=swap');

  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

  :root {
    --bg:      #080810;
    --bg2:     #0d0d1a;
    --bg3:     #12122a;
    --border:  #1a1a30;
    --text:    #e2e8f0;
    --muted:   #64748b;
    --green:   #00e676;
    --yellow:  #ffab00;
    --red:     #ff1744;
    --blue:    #38bdf8;
    --purple:  #a78bfa;
    --font:    'DM Sans', sans-serif;
    --display: 'Bebas Neue', sans-serif;
  }

  body { background: var(--bg); color: var(--text); font-family: var(--font); }

  ::-webkit-scrollbar { width: 5px; }
  ::-webkit-scrollbar-track { background: var(--bg2); }
  ::-webkit-scrollbar-thumb { background: var(--bg3); border-radius: 3px; }

  .page { min-height: 100vh; display: flex; flex-direction: column; }

  /* ── HEADER ── */
  .header {
    position: sticky; top: 0; z-index: 50;
    display: flex; align-items: center; justify-content: space-between;
    padding: 0 20px; height: 56px;
    background: var(--bg2); border-bottom: 1px solid var(--border);
  }
  .header-brand  { display: flex; align-items: center; gap: 8px; }
  .brand-icon    { font-size: 24px; }
  .brand-name    { font-family: var(--display); font-size: 24px; letter-spacing: 3px; color: var(--yellow); }
  .header-actions { display: flex; align-items: center; gap: 8px; }
  .admin-badge   { font-size: 13px; color: var(--muted); }

  /* ── LOGIN PAGE ── */
  .login-page {
    min-height: 100vh; display: flex;
    align-items: center; justify-content: center;
    background: var(--bg); padding: 20px;
  }
  .login-box {
    background: var(--bg2); border: 1px solid var(--border);
    border-radius: 20px; padding: 32px;
    width: 100%; max-width: 400px;
  }

  /* ── INFO BAR ── */
  .info-bar {
    display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
    background: var(--bg2); border-bottom: 1px solid var(--border);
    padding: 10px 20px;
  }
  .info-item   { display: flex; flex-direction: column; gap: 2px; padding: 4px 12px; }
  .info-label  { font-size: 10px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.8px; }
  .info-value  { font-size: 18px; font-weight: 800; }
  .info-divider { width: 1px; height: 32px; background: var(--border); }

  /* ── INSTRUCCIONES ── */
  .instructions {
    display: flex; flex-wrap: wrap; gap: 6px 16px;
    padding: 10px 20px; background: #0a0a1a;
    border-bottom: 1px solid var(--border);
    font-size: 12px; color: var(--muted);
  }
  .instructions-title { color: var(--text); font-weight: 700; width: 100%; }

  /* ── LEYENDA ── */
  .legend { display: flex; gap: 16px; padding: 10px 20px; font-size: 12px; color: var(--muted); }
  .legend-item { display: flex; align-items: center; gap: 6px; }
  .dot      { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }
  .green-bg  { background: var(--green); }
  .red-bg    { background: var(--red); }

  /* ── GRID PÚBLICO ── */
  .public-grid {
    display: grid;
    grid-template-columns: repeat(17, 1fr);
    gap: 5px; padding: 16px 20px;
  }
  .cell {
    aspect-ratio: 1; border-radius: 6px;
    font-family: var(--font); font-weight: 700; font-size: 11px;
    display: flex; align-items: center; justify-content: center;
    transition: transform 0.1s, box-shadow 0.1s;
    border: none; cursor: default;
  }
  .cell-available {
    background: #00e67622; border: 1.5px solid var(--green);
    color: var(--green); cursor: pointer;
  }
  .cell-available:hover {
    transform: scale(1.12); box-shadow: 0 0 10px #00e67688;
    z-index: 1; position: relative;
  }
  .cell-taken { background: #ff174422; border: 1.5px solid var(--red); color: var(--red); }

  /* ── STATS BAR ── */
  .stats-bar {
    display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
    padding: 10px 20px; background: var(--bg2); border-bottom: 1px solid var(--border);
  }
  .stat-chip   { display: flex; flex-direction: column; gap: 1px; padding: 6px 12px; border-radius: 8px; min-width: 80px; }
  .stat-label  { font-size: 9px; text-transform: uppercase; letter-spacing: 0.8px; color: var(--muted); }
  .stat-value  { font-size: 14px; font-weight: 800; }
  .stat-divider { width: 1px; height: 28px; background: var(--border); margin: 0 4px; }

  .stat-green  { background: #00e67611; border: 1px solid #00e67633; }
  .stat-green  .stat-value { color: var(--green); }
  .stat-yellow { background: #ffab0011; border: 1px solid #ffab0033; }
  .stat-yellow .stat-value { color: var(--yellow); }
  .stat-red    { background: #ff174411; border: 1px solid #ff174433; }
  .stat-red    .stat-value { color: var(--red); }
  .stat-purple { background: #a78bfa11; border: 1px solid #a78bfa33; }
  .stat-purple .stat-value { color: var(--purple); }
  .stat-blue   { background: #38bdf811; border: 1px solid #38bdf833; }
  .stat-blue   .stat-value { color: var(--blue); }

  /* ── ADMIN BODY ── */
  .admin-body { padding: 20px; flex: 1; }
  .admin-controls {
    display: flex; align-items: center; justify-content: space-between;
    flex-wrap: wrap; gap: 10px; margin-bottom: 16px;
  }
  .admin-title { font-family: var(--display); font-size: 22px; letter-spacing: 2px; color: var(--yellow); }
  .admin-controls-right { display: flex; gap: 8px; align-items: center; }

  /* ── TABLE LIST ── */
  .table-list { display: flex; flex-direction: column; gap: 6px; }
  .table-row {
    display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
    background: #0a0a16; border-radius: 10px; padding: 10px 14px;
    border-left: 3px solid;
  }
  .border-green  { border-color: var(--green); }
  .border-yellow { border-color: var(--yellow); }
  .border-red    { border-color: var(--red); }

  .table-num {
    width: 38px; height: 38px; border-radius: 8px; flex-shrink: 0;
    display: flex; align-items: center; justify-content: center;
    font-weight: 800; font-size: 13px; color: #000;
  }
  .bg-green  { background: var(--green); }
  .bg-yellow { background: var(--yellow); }
  .bg-red    { background: var(--red); }

  .table-info        { flex: 1; min-width: 140px; }
  .table-status-line { display: flex; align-items: center; gap: 6px; margin-bottom: 3px; }
  .status-dot        { width: 8px; height: 8px; border-radius: 50%; }
  .dot-green         { background: var(--green); }
  .dot-yellow        { background: var(--yellow); }
  .dot-red           { background: var(--red); }
  .table-status-text { font-weight: 700; font-size: 13px; }
  .paid-badge        { font-size: 11px; color: var(--green); margin-left: 4px; }
  .table-buyer       { font-size: 12px; color: var(--muted); }
  .countdown         { color: var(--yellow); margin-left: 8px; }
  .table-actions     { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }

  /* ── BOTONES ── */
  button { cursor: pointer; font-family: var(--font); font-weight: 700; border: none; transition: opacity 0.15s, transform 0.1s; }
  button:hover:not(:disabled)  { opacity: 0.85; }
  button:active:not(:disabled) { transform: scale(0.97); }
  button:disabled { opacity: 0.4; cursor: default; }

  .btn-sm  { padding: 6px 12px; border-radius: 8px; font-size: 12px; }
  .btn-md  { padding: 11px 20px; border-radius: 10px; font-size: 14px; }
  .btn-icon { padding: 6px 8px; border-radius: 7px; font-size: 14px; background: var(--bg3); }

  .btn-primary { background: var(--yellow); color: #000; }
  .btn-ghost   { background: transparent; border: 1px solid var(--border); color: var(--muted); }
  .btn-success { background: #00e67622; border: 1px solid #00e67644; color: var(--green); }
  .btn-danger  { background: transparent; border: 1px solid #7f1d1d; color: var(--red); }

  /* ── OVERLAY / MODAL ── */
  .overlay {
    position: fixed; inset: 0; z-index: 200;
    background: rgba(0,0,0,0.75); backdrop-filter: blur(4px);
    display: flex; align-items: center; justify-content: center;
    padding: 16px; animation: fadeIn 0.2s ease;
  }
  .modal-box {
    background: var(--bg2); border: 1px solid var(--border);
    border-radius: 18px; padding: 28px;
    width: 100%; max-width: 420px;
    animation: slideUp 0.25s ease;
  }
  .modal-title   { font-family: var(--display); font-size: 24px; letter-spacing: 2px; color: var(--yellow); margin-bottom: 8px; }
  .modal-desc    { font-size: 13px; color: var(--muted); line-height: 1.7; margin-bottom: 20px; }
  .modal-actions { display: flex; gap: 10px; margin-top: 20px; }
  .modal-actions .btn-ghost   { flex: 1; }
  .modal-actions .btn-primary { flex: 2; }

  /* ── FIELDS ── */
  .field-label {
    display: block; font-size: 11px; color: var(--muted);
    text-transform: uppercase; letter-spacing: 0.8px;
    margin-top: 14px; margin-bottom: 5px;
  }
  .field-input {
    width: 100%; padding: 10px 13px;
    border-radius: 9px; border: 1px solid var(--border);
    background: var(--bg); color: var(--text);
    font-family: var(--font); font-size: 14px;
    transition: border-color 0.2s; outline: none;
  }
  .field-input:focus { border-color: var(--yellow); }
  .field-error { color: var(--red); font-size: 12px; margin-top: 6px; }
  .full-width  { width: 100%; }

  /* ── SELECT ── */
  .select {
    padding: 8px 12px; border-radius: 9px;
    background: var(--bg2); color: var(--text);
    border: 1px solid var(--border); font-family: var(--font); font-size: 13px;
    outline: none; cursor: pointer;
  }

  /* ── TOGGLE ── */
  .toggle-row { margin-top: 6px; }
  .toggle-btn { padding: 8px 16px; border-radius: 8px; font-size: 13px; border: 1px solid; }
  .toggle-on  { background: #00e67622; border-color: var(--green); color: var(--green); }
  .toggle-off { background: #ff174422; border-color: var(--red);   color: var(--red); }

  /* ── TOAST ── */
  .toast {
    position: fixed; top: 20px; right: 20px; z-index: 999;
    padding: 13px 18px; border-radius: 12px;
    font-size: 13px; font-weight: 600; max-width: 320px;
    box-shadow: 0 8px 24px rgba(0,0,0,0.4);
    animation: slideDown 0.3s ease; border-left: 4px solid;
  }
  .toast-success { background: #064e3b; color: #fff; border-color: var(--green); }
  .toast-error   { background: #7f1d1d; color: #fff; border-color: var(--red); }
  .toast-info    { background: #1e3a5f; color: #fff; border-color: var(--blue); }

  /* ── UTILS ── */
  .yellow  { color: var(--yellow); }
  .green   { color: var(--green); }
  .loading { text-align: center; padding: 60px; color: var(--muted); font-size: 16px; }
  .empty   { text-align: center; padding: 40px; color: var(--border); }

  /* ── ANIMACIONES ── */
  @keyframes fadeIn   { from { opacity: 0; }                              to { opacity: 1; } }
  @keyframes slideUp  { from { opacity: 0; transform: translateY(16px); } to { opacity: 1; transform: translateY(0); } }
  @keyframes slideDown{ from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: translateY(0); } }

  /* ── RESPONSIVE ── */
  @media (max-width: 768px) {
    .brand-name   { font-size: 20px; }
    .public-grid  { grid-template-columns: repeat(10, 1fr); gap: 4px; padding: 12px; }
    .cell         { font-size: 10px; border-radius: 5px; }
    .stats-bar    { gap: 6px; padding: 8px 12px; }
    .stat-chip    { padding: 5px 8px; min-width: 65px; }
    .stat-value   { font-size: 12px; }
    .admin-body   { padding: 12px; }
    .table-row    { padding: 8px 10px; }
    .info-bar     { padding: 8px 12px; }
    .info-item    { padding: 3px 8px; }
    .info-value   { font-size: 15px; }
    .modal-box    { padding: 20px; }
  }

  @media (max-width: 480px) {
    .public-grid  { grid-template-columns: repeat(8, 1fr); gap: 3px; padding: 10px; }
    .cell         { border-radius: 4px; font-size: 9px; }
    .instructions { display: none; }
    .stat-divider { display: none; }
    .table-actions { width: 100%; }
  }
`;