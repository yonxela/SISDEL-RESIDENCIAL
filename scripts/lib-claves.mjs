// Claves de acceso: la clave nueva (3 letras + 3 numeros al azar) y el plan para cambiarlas todas. Pedido del usuario el 2026-11-30:
// "volver mas seguro el codigo de acceso de los residentes"; primero eligio 7 al azar y, el mismo dia, "no me gusta la clave: mejor tres
// letras al azar y luego tres numeros al azar, esto tambien para guardias, operadores, etc." (y administradores).
// Logica pura (sin Firestore): la usa scripts/rotar-claves-vecinos.mjs y se prueba en scripts/test-claves.mjs.
import crypto from 'node:crypto';

// La MISMA regla que generateAccessCode de sisdel-core.js (una prueba exige que sean iguales): 3 letras sin I, L ni O (se confunden con 1 y 0)
// y 3 numeros. Unos 12 millones de claves (la de antes, RC123: 900 por cada par de iniciales)
export const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_DIGITS = '0123456789';
export const CODE_LENGTH = 6;
export const CODE_RE = new RegExp(`^[${CODE_LETTERS}]{3}[0-9]{3}$`);
export const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

// Una clave nueva. randomInt(n) da un entero de 0 a n-1 (por defecto, el azar criptografico de Node)
export function newCode(randomInt = (n) => crypto.randomInt(n)) {
    let code = '';
    for (let i = 0; i < 3; i++) code += CODE_LETTERS[randomInt(CODE_LETTERS.length)];
    for (let i = 0; i < 3; i++) code += CODE_DIGITS[randomInt(CODE_DIGITS.length)];
    return code;
}
export const isNewFormat = (code) => CODE_RE.test(String(code || ''));

// Roles: los vecinos (por defecto) o todos los de un condominio (--todos: tambien el personal). La clave master no esta en codigos
export const RESIDENT_ROLES = ['vecino'];
export const ALL_ROLES = ['vecino', 'policia', 'operador', 'supervisor', 'auditor', 'admin'];
export const ROLE_LABEL = { vecino: 'Vecino', policia: 'Guardia', operador: 'Operador', supervisor: 'Supervisor', auditor: 'Auditor', admin: 'Administrador' };

// Que se cambia. codes: [{ id, condominioId, userId, role, rotatedAt? }] (la coleccion codigos); users: Map "condo/usuario" -> usuario;
// condos: Map id -> condominio; scope: Set de condominios (vacio = todos); roles: los roles que se cambian. Devuelve las claves a cambiar (una
// por persona: si tenia dos, las dos se retiran y queda una) y lo que se deja y por que. Nunca devuelve una clave nueva igual a otra que ya existe.
export function planRotation({ codes, users, condos, scope = new Set(), roles = RESIDENT_ROLES, randomInt, force = false }) {
    const taken = new Set(codes.map((c) => c.id));
    const byUser = new Map();
    const skipped = [];
    for (const c of codes) {
        if (!roles.includes(c.role)) continue;
        if (scope.size && !scope.has(c.condominioId)) continue;
        if (!condos.has(c.condominioId)) { skipped.push({ ...c, reason: 'el condominio ya no existe' }); continue; }
        const user = users.get(`${c.condominioId}/${c.userId}`);
        if (!user) { skipped.push({ ...c, reason: 'el usuario ya no existe' }); continue; }
        if (!roles.includes(user.role)) { skipped.push({ ...c, reason: `su puesto ya no es de los que se cambian (${user.role})` }); continue; }
        const key = `${c.condominioId}/${c.userId}`;
        if (!byUser.has(key)) byUser.set(key, { condominioId: c.condominioId, userId: c.userId, user, old: [] });
        byUser.get(key).old.push(c);
    }
    const changes = [];
    for (const item of byUser.values()) {
        // Ya cambiada en una corrida anterior AL FORMATO DE HOY (se puede volver a correr sin cambiar dos veces; una de 7 de la primera corrida si se cambia)
        if (!force && item.old.length === 1 && item.old[0].rotatedAt && isNewFormat(item.old[0].id)) { skipped.push({ ...item.old[0], reason: 'ya se cambio' }); continue; }
        let code;
        do { code = newCode(randomInt); } while (taken.has(code));
        taken.add(code);
        changes.push({ condominioId: item.condominioId, userId: item.userId, role: item.user.role, name: item.user.name || '', casa: item.user.casa || '', phone: item.user.phone || '', oldCodes: item.old.map((c) => c.id), newCode: code });
    }
    return { changes, skipped };
}

// Cuantos por condominio (para el simulacro: nunca se muestran las claves)
export function summarize(changes, skipped, condos) {
    const rows = new Map();
    const row = (id) => {
        if (!rows.has(id)) rows.set(id, { condominioId: id, name: (condos.get(id) || {}).name || id, change: 0, twoCodes: 0, skipped: 0, reasons: {}, byRole: {} });
        return rows.get(id);
    };
    changes.forEach((c) => { const r = row(c.condominioId); r.change++; r.byRole[c.role || 'vecino'] = (r.byRole[c.role || 'vecino'] || 0) + 1; if (c.oldCodes.length > 1) r.twoCodes++; });
    skipped.forEach((s) => { const r = row(s.condominioId); r.skipped++; r.reasons[s.reason] = (r.reasons[s.reason] || 0) + 1; });
    return [...rows.values()].sort((a, b) => b.change - a.change);
}

// La lista para entregar las claves (CSV con puesto, lote, nombre, telefono y la clave nueva), por condominio, primero el personal y luego los
// vecinos en orden de lote
export function deliveryCsv(changes, condos) {
    const esc = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const natural = (a, b) => String(a).localeCompare(String(b), 'es', { numeric: true, sensitivity: 'base' });
    const staffFirst = (c) => ((c.role || 'vecino') === 'vecino' ? 1 : 0);
    const lines = ['Condominio,Puesto,Lote / Casa,Nombre,Telefono,Clave nueva'];
    [...changes].sort((a, b) => natural((condos.get(a.condominioId) || {}).name || '', (condos.get(b.condominioId) || {}).name || '') || staffFirst(a) - staffFirst(b) || natural(a.casa, b.casa) || natural(a.name, b.name))
        .forEach((c) => lines.push([(condos.get(c.condominioId) || {}).name || c.condominioId, ROLE_LABEL[c.role || 'vecino'] || c.role, c.casa, c.name, c.phone, c.newCode].map(esc).join(',')));
    return lines.join('\n') + '\n';
}
