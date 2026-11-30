// Claves de acceso de los vecinos: la clave nueva de 7 caracteres al azar y el plan para cambiarlas todas (pedido del usuario el 2026-11-30:
// "volver mas seguro el codigo de acceso de los residentes"; eligio "clave al azar de 7", "cambio inmediato" y "todos los condominios").
// Logica pura (sin Firestore): la usa scripts/rotar-claves-vecinos.mjs y se prueba en scripts/test-claves.mjs.
import crypto from 'node:crypto';

// La MISMA regla que generateAccessCode de sisdel-core.js (una prueba exige que sean iguales): sin 0/O ni 1/I/L
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 7;
export const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

// Una clave nueva. randomInt(n) da un entero de 0 a n-1 (por defecto, el azar criptografico de Node)
export function newCode(randomInt = (n) => crypto.randomInt(n)) {
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    return code;
}
export const isNewFormat = (code) => new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`).test(String(code || ''));

// Que se cambia. codes: [{ id, condominioId, userId, role, rotatedAt? }] (la coleccion codigos); users: Map "condo/usuario" -> usuario;
// condos: Map id -> condominio; scope: Set de condominios (vacio = todos). Devuelve las claves a cambiar (una por vecino: si tenia dos, las
// dos se retiran y queda una) y lo que se deja y por que. Nunca devuelve una clave nueva igual a otra que ya existe.
export function planRotation({ codes, users, condos, scope = new Set(), randomInt, force = false }) {
    const taken = new Set(codes.map((c) => c.id));
    const byUser = new Map();
    const skipped = [];
    for (const c of codes) {
        if (c.role !== 'vecino') continue;
        if (scope.size && !scope.has(c.condominioId)) continue;
        if (!condos.has(c.condominioId)) { skipped.push({ ...c, reason: 'el condominio ya no existe' }); continue; }
        const user = users.get(`${c.condominioId}/${c.userId}`);
        if (!user) { skipped.push({ ...c, reason: 'el vecino ya no existe' }); continue; }
        if (user.role !== 'vecino') { skipped.push({ ...c, reason: `el usuario ya no es vecino (${user.role})` }); continue; }
        const key = `${c.condominioId}/${c.userId}`;
        if (!byUser.has(key)) byUser.set(key, { condominioId: c.condominioId, userId: c.userId, user, old: [] });
        byUser.get(key).old.push(c);
    }
    const changes = [];
    for (const item of byUser.values()) {
        // Ya cambiada en una corrida anterior (se puede volver a correr sin cambiar dos veces)
        if (!force && item.old.length === 1 && item.old[0].rotatedAt) { skipped.push({ ...item.old[0], reason: 'ya se cambio' }); continue; }
        let code;
        do { code = newCode(randomInt); } while (taken.has(code));
        taken.add(code);
        changes.push({ condominioId: item.condominioId, userId: item.userId, name: item.user.name || '', casa: item.user.casa || '', phone: item.user.phone || '', oldCodes: item.old.map((c) => c.id), newCode: code });
    }
    return { changes, skipped };
}

// Cuantos por condominio (para el simulacro: nunca se muestran las claves)
export function summarize(changes, skipped, condos) {
    const rows = new Map();
    const row = (id) => {
        if (!rows.has(id)) rows.set(id, { condominioId: id, name: (condos.get(id) || {}).name || id, change: 0, twoCodes: 0, skipped: 0, reasons: {} });
        return rows.get(id);
    };
    changes.forEach((c) => { const r = row(c.condominioId); r.change++; if (c.oldCodes.length > 1) r.twoCodes++; });
    skipped.forEach((s) => { const r = row(s.condominioId); r.skipped++; r.reasons[s.reason] = (r.reasons[s.reason] || 0) + 1; });
    return [...rows.values()].sort((a, b) => b.change - a.change);
}

// La lista para entregar las claves (CSV con lote, nombre, telefono y la clave nueva), por condominio y en orden de lote
export function deliveryCsv(changes, condos) {
    const esc = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const natural = (a, b) => String(a).localeCompare(String(b), 'es', { numeric: true, sensitivity: 'base' });
    const lines = ['Condominio,Lote / Casa,Nombre,Telefono,Clave nueva'];
    [...changes].sort((a, b) => natural((condos.get(a.condominioId) || {}).name || '', (condos.get(b.condominioId) || {}).name || '') || natural(a.casa, b.casa) || natural(a.name, b.name))
        .forEach((c) => lines.push([(condos.get(c.condominioId) || {}).name || c.condominioId, c.casa, c.name, c.phone, c.newCode].map(esc).join(',')));
    return lines.join('\n') + '\n';
}
