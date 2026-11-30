// Cambia la clave de acceso de TODOS los vecinos (y con --todos, tambien del personal) por una de 3 letras + 3 numeros al azar (pedido del
// usuario el 2026-11-30: "volver mas seguro el codigo de acceso de los residentes"; eligio cambio inmediato y todos los condominios; primero 7
// al azar y el mismo dia "mejor tres letras al azar y luego tres numeros al azar, esto tambien para guardias, operadores, etc.", tambien
// administradores). La clave de antes (inicial del condominio + inicial del nombre + 3 numeros) se adivinaba en minutos.
//
// Que hace con cada persona (vecinos; con --todos tambien guardias, operadores, supervisores, auditores y administradores; la clave master
// del programador no esta en codigos y nunca se toca):
//   - crea su clave nueva en codigos/{nueva} (condominio, usuario, rol, createdAt = ahora, rotatedAt) y quita la de antes: la vieja deja de
//     servir al instante (cambio inmediato);
//   - deja la huella de la vieja en _privado/codigos_retirados/items/{sha256}: quien entre con ella lee "Su clave cambio por seguridad el ...;
//     pida la nueva a la administracion" en vez de "codigo no valido" (functions/src/auth.js). Nunca se guarda la clave vieja en la base;
//   - los telefonos vinculados al QR de panico SIGUEN vinculados (su huella pasa a la de la clave nueva): nadie se queda sin boton de panico;
//   - la entrega de la clave con el QR vuelve a ofrecerse (una entrega cuenta solo si fue despues de la clave vigente: panico-qr.js).
//
// Uso (lo corre una persona; en la nube con GOOGLE_CLOUD_QUOTA_PROJECT=sisdel-datacenter):
//   node rotar-claves-vecinos.mjs --target=prod                         SIMULACRO: cuantos vecinos por condominio, sin cambiar nada ni mostrar claves
//   node rotar-claves-vecinos.mjs --target=prod --condo=id1,id2         solo esos condominios
//   node rotar-claves-vecinos.mjs --target=prod --todos                 tambien el personal (guardias, operadores, supervisores, auditores, administradores)
//   node rotar-claves-vecinos.mjs --target=prod --aplicar --confirmo="CAMBIAR LAS CLAVES DE LOS VECINOS"
//        (con --todos la frase es "CAMBIAR LAS CLAVES DE TODOS")
//        cambia las claves. Antes guarda, FUERA del repositorio (~/Desktop/CLAVES NUEVAS <fecha>, permisos 600), la lista para entregarlas
//        (CSV: condominio, lote, nombre, telefono y clave nueva) y el respaldo para deshacer (JSON con la clave vieja y la nueva).
//   --forzar   vuelve a cambiar tambien las que ya se cambiaron en una corrida anterior (sin el, una segunda corrida solo hace lo que falto)
//   --carpeta=<ruta>  otra carpeta para la lista y el respaldo (nunca dentro de un repositorio)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FieldValue } from 'firebase-admin/firestore';
import { connect, parseArgs } from './admin.mjs';
import { planRotation, summarize, deliveryCsv, sha256, isNewFormat, RESIDENT_ROLES, ALL_ROLES, ROLE_LABEL } from './lib-claves.mjs';

const args = parseArgs();
const target = args.target === 'prod' ? 'prod' : 'emulator';
// Con --todos (tambien el personal, administradores incluidos) la frase es otra: que nadie lo haga sin querer
const CONFIRM = args.todos ? 'CAMBIAR LAS CLAVES DE TODOS' : 'CAMBIAR LAS CLAVES DE LOS VECINOS';
const apply = !!args.aplicar;
if (apply && target === 'prod' && args.confirmo !== CONFIRM) {
    console.error(`Para cambiar las claves en la nube agregue --confirmo="${CONFIRM}"`);
    process.exit(1);
}
const db = connect(target);
const scope = new Set(String(args.condo || '').split(',').map((s) => s.trim()).filter(Boolean));
const roles = args.todos ? ALL_ROLES : RESIDENT_ROLES;
const now = new Date().toISOString();
const runId = `rotacion-${now.replace(/[:.]/g, '-')}`;

function insideGit(folder) {
    let dir = path.resolve(folder);
    for (;;) {
        if (fs.existsSync(path.join(dir, '.git'))) return true;
        const parent = path.dirname(dir);
        if (parent === dir) return false;
        dir = parent;
    }
}

// 1. Lo que hay
const [codeSnap, condoSnap] = await Promise.all([db.collection('codigos').get(), db.collection('condominios').get()]);
const condos = new Map(condoSnap.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));
const codes = codeSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
const condoIds = [...new Set(codes.filter((c) => roles.includes(c.role) && (!scope.size || scope.has(c.condominioId))).map((c) => c.condominioId))];
const users = new Map();
for (const id of condoIds) {
    if (!condos.has(id)) continue;
    const snap = await db.collection(`condominios/${id}/usuarios`).get();
    snap.docs.forEach((d) => users.set(`${id}/${d.id}`, d.data()));
}
const { changes, skipped } = planRotation({ codes, users, condos, scope, roles, force: !!args.forzar });
const summary = summarize(changes, skipped, condos);

// Telefonos del QR de panico que siguen vinculados con la clave de antes (pasan a la nueva)
const devicesByCondo = new Map();
for (const id of new Set(changes.map((c) => c.condominioId))) {
    const snap = await db.collection(`condominios/${id}/panico_dispositivos`).get();
    devicesByCondo.set(id, snap.docs.filter((d) => !d.data().revokedAt));
}
const devicesOf = (c) => {
    const hashes = new Set(c.oldCodes.map(sha256));
    return (devicesByCondo.get(c.condominioId) || []).filter((d) => d.data().userId === c.userId && hashes.has(d.data().codeHash));
};

console.log(`\nCambio de claves de ${args.todos ? 'vecinos y personal' : 'los vecinos'} (${target}) ${apply ? '' : '- SIMULACRO, no se cambia nada'}`);
console.log('Las claves nuevas son de 3 letras (sin I, L ni O) + 3 numeros al azar. Aqui nunca se muestran claves.\n');
let totalDevices = 0;
for (const r of summary) {
    const devices = changes.filter((c) => c.condominioId === r.condominioId).reduce((n, c) => n + devicesOf(c).length, 0);
    totalDevices += devices;
    const who = Object.entries(r.byRole).map(([role, n]) => `${n} ${(ROLE_LABEL[role] || role).toLowerCase()}${n === 1 ? '' : (role === 'admin' || role === 'operador' || role === 'supervisor' || role === 'auditor' ? 'es' : 's')}`).join(', ');
    console.log(`${r.name} (${r.condominioId}): ${r.change} cambian de clave${who ? ` (${who})` : ''}${r.twoCodes ? `; ${r.twoCodes} tenian dos claves: queda una` : ''}; ${devices} telefonos del QR de panico siguen vinculados${r.skipped ? `; ${r.skipped} se dejan: ${Object.entries(r.reasons).map(([k, v]) => `${v} ${k}`).join(', ')}` : ''}`);
}
const staffCount = changes.filter((c) => c.role !== 'vecino').length;
console.log(`\nTotal: ${changes.length} claves (${changes.length - staffCount} de vecinos, ${staffCount} del personal), ${totalDevices} telefonos del QR de panico (siguen vinculados), ${skipped.length} claves que no se tocan.`);
console.log(args.todos ? 'Tambien el personal: guardias, operadores, supervisores, auditores y administradores. La clave master del programador no se toca.' : 'El personal (administradores, guardias, operadores, supervisores, auditores) NO se toca (para incluirlo: --todos).');
if (!apply) {
    console.log(`\nPara cambiarlas: --aplicar${args.todos ? ' --todos' : ''}${target === 'prod' ? ` --confirmo="${CONFIRM}"` : ''}. Al instante las claves de antes dejan de servir.`);
    process.exit(0);
}
if (!changes.length) { console.log('\nNada que cambiar.'); process.exit(0); }

// 2. La lista para entregarlas y el respaldo, ANTES de tocar la base (fuera del repositorio: traen claves y datos personales)
// El nombre de la carpeta con la hora de Guatemala (la primera corrida, el 2026-11-30, salio con la hora UTC: "1650" eran las 10:50)
const gt = new Date(Date.now() - 6 * 3600 * 1000).toISOString();
const folder = path.resolve(args.carpeta || path.join(os.homedir(), 'Desktop', `CLAVES NUEVAS ${gt.slice(0, 10)} ${gt.slice(11, 16).replace(':', '')}${target === 'prod' ? '' : ' (emulador)'}`));
if (insideGit(folder)) { console.error(`\nNo se guarda la lista en ${folder}: esta dentro de un repositorio (es publico y trae claves). Use --carpeta=...`); process.exit(1); }
fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
fs.writeFileSync(path.join(folder, 'claves-nuevas.csv'), '﻿' + deliveryCsv(changes, condos), { mode: 0o600 });
fs.writeFileSync(path.join(folder, 'respaldo-para-deshacer.json'), JSON.stringify({ target, runId, at: now, changes: changes.map((c) => ({ condominioId: c.condominioId, userId: c.userId, oldCodes: c.oldCodes, newCode: c.newCode })) }, null, 2), { mode: 0o600 });
fs.writeFileSync(path.join(folder, 'LEEME.txt'), `Claves nuevas (${target}), ${now}\nclaves-nuevas.csv: la lista para entregarlas (condominio, puesto, lote, nombre, telefono y clave nueva).\nrespaldo-para-deshacer.json: la clave vieja y la nueva de cada vecino (solo para deshacer el cambio si algo sale mal).\nTraen claves de acceso y datos personales: guardelos en un lugar privado, NO los suba al repositorio y borre el respaldo cuando ya no haga falta.\n`, { mode: 0o600 });
console.log(`\nLista y respaldo guardados en: ${folder}`);

// 3. El cambio, vecino por vecino (cada uno en un solo lote: o queda todo o nada)
let done = 0;
let failed = 0;
const applied = [];
for (const c of changes) {
    const condo = condos.get(c.condominioId) || {};
    const batch = db.batch();
    batch.create(db.doc(`codigos/${c.newCode}`), { condominioId: c.condominioId, userId: c.userId, role: c.role || 'vecino', createdAt: now, rotatedAt: now, rotation: runId });
    for (const old of c.oldCodes) {
        batch.delete(db.doc(`codigos/${old}`));
        batch.set(db.doc(`_privado/codigos_retirados/items/${sha256(old)}`), { condominioId: c.condominioId, condoName: condo.name || '', userId: c.userId, role: c.role || 'vecino', retiredAt: now, reason: 'rotacion', rotation: runId });
    }
    const newHash = sha256(c.newCode);
    devicesOf(c).forEach((d) => batch.update(d.ref, { codeHash: newHash, codeRotatedAt: now }));
    try {
        await batch.commit();
        done++;
        applied.push(c);
    } catch (e) {
        failed++;
        console.error(`No se pudo cambiar la clave de ${c.condominioId}/${c.userId}: ${e.message}`);
    }
    if ((done + failed) % 100 === 0) console.log(`  ${done + failed} de ${changes.length}...`);
}
// La lista y el respaldo quedan solo con las que de verdad cambiaron (si una fallo, su clave nueva no existe: no se entrega)
if (failed) {
    fs.writeFileSync(path.join(folder, 'claves-nuevas.csv'), '\ufeff' + deliveryCsv(applied, condos), { mode: 0o600 });
    fs.writeFileSync(path.join(folder, 'respaldo-para-deshacer.json'), JSON.stringify({ target, runId, at: now, changes: applied.map((c) => ({ condominioId: c.condominioId, userId: c.userId, oldCodes: c.oldCodes, newCode: c.newCode })) }, null, 2), { mode: 0o600 });
}
await db.doc(`_privado/rotaciones_claves/items/${runId}`).set({ at: now, target, scope: [...scope], changed: done, failed, skipped: skipped.length, condos: summary.map((r) => ({ id: r.condominioId, name: r.name, changed: r.change })), createdAt: FieldValue.serverTimestamp() });

// 4. Comprobar: cada vecino cambiado tiene una sola clave, nueva, y ninguna de las viejas existe
let problems = 0;
const after = await db.collection('codigos').get();
const byUser = new Map();
after.docs.forEach((d) => { const x = d.data(); if (roles.includes(x.role)) { const k = `${x.condominioId}/${x.userId}`; if (!byUser.has(k)) byUser.set(k, []); byUser.get(k).push(d.id); } });
const oldIds = new Set(changes.flatMap((c) => c.oldCodes));
for (const c of changes) {
    const list = byUser.get(`${c.condominioId}/${c.userId}`) || [];
    if (list.length !== 1 || list[0] !== c.newCode || !isNewFormat(list[0])) problems++;
}
after.docs.forEach((d) => { if (oldIds.has(d.id)) problems++; });
console.log(`\nListo: ${done} claves cambiadas, ${failed} con error, ${problems} problemas al comprobar.`);
if (failed || problems) {
    console.log('Vuelva a correr el mismo comando: solo hace lo que falto (las ya cambiadas se dejan).');
    process.exit(1);
}
