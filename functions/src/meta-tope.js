// Tope del WhatsApp oficial de Meta (pedido del usuario el 2026-11-30: "mandar mas de 700 mensajes sin problemas").
// Meta deja que un portafolio escriba primero (con plantilla) a un numero limitado de PERSONAS DISTINTAS en 24 horas moviles:
// 250 sin verificar el negocio, 2,000 al verificarlo (ver TIER_LIMITS en rondas/meta-estado.js). Lo que pasa del limite Meta lo
// rechaza. Para que un envio grande no falle a la mitad, el servidor anota cada telefono al que le sale una plantilla y
// Recordatorios no pasa del limite menos una reserva (las alertas de panico, el chat y los envios a uno siempre tienen cupo);
// el resto sale solo cuando se libera el cupo (24 horas despues de los primeros).
// Sin firebase: la base entra por parametro (lo usan recordatorios-core.js y whatsapp-chat-core.js, y se prueba con el emulador).
const COL = 'whatsapp_meta_contactos';   // {telefono}: { lastAt, condominioId, source } (solo el servidor; las reglas no la abren)
const WINDOW_MS = 24 * 60 * 60 * 1000;
const RESERVE = 30;                      // cupo que Recordatorios deja libre para lo demas
const DEFAULT_LIMIT = 250;               // si Meta no dice su limite, el de un negocio sin verificar
const FREE_MARGIN_MS = 60 * 1000;        // al liberarse un lugar se espera un minuto mas (los relojes no son exactos)

const iso = (ms) => new Date(ms).toISOString();
const sinceIso = (nowMs) => iso(nowMs - WINDOW_MS);

// Cuantos puede mandar Recordatorios en 24 horas con el limite de Meta (null = no se sabe: el de un negocio sin verificar)
function capOf(limit) {
    if (limit === Infinity) return Infinity;
    const l = Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_LIMIT;
    return Math.max(1, l - RESERVE);
}

// Personas distintas a las que salio una plantilla en las ultimas 24 horas
async function recentCount(db, nowMs) {
    const snap = await db.collection(COL).where('lastAt', '>=', sinceIso(nowMs)).count().get();
    return snap.data().count || 0;
}

// Cuando se libera el siguiente lugar: 24 horas despues de la plantilla mas vieja que todavia cuenta
async function nextFreeAt(db, nowMs) {
    const snap = await db.collection(COL).where('lastAt', '>=', sinceIso(nowMs)).orderBy('lastAt').limit(1).get();
    if (snap.empty) return nowMs + FREE_MARGIN_MS;
    return Date.parse(snap.docs[0].data().lastAt) + WINDOW_MS + FREE_MARGIN_MS;
}

// Anota que a ese telefono le salio una plantilla. Devuelve true si es una persona NUEVA en las 24 horas (gasta un lugar)
async function note(db, phone, { condominioId = null, source = '', nowMs = Date.now() } = {}) {
    const id = String(phone || '').replace(/\D/g, '');
    if (!id) return false;
    const ref = db.collection(COL).doc(id);
    const prev = await ref.get();
    const counted = prev.exists && String(prev.data().lastAt || '') >= sinceIso(nowMs);
    // lastAt es siempre la ULTIMA plantilla: la persona sigue contando en las 24 horas moviles hasta 24 horas despues de ella
    await ref.set({ lastAt: iso(nowMs), condominioId, source: String(source).slice(0, 40) }, { merge: true });
    return !counted;
}

module.exports = { COL, WINDOW_MS, RESERVE, DEFAULT_LIMIT, FREE_MARGIN_MS, capOf, recentCount, nextFreeAt, note };
