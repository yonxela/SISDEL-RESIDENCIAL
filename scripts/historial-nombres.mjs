// Llena el historial de nombres de los residentes (condominios/{c}/historial_nombres) con los cambios de nombre que ya
// estan en la bitacora (desde que existe, 2026-11-15): el nombre anterior de un vecino (usuarios.name) y el del
// propietario de su ficha de Finanzas (finanzas_residentes.propietario). Desde 2026-12-16 lo hace solo el servidor al
// cambiar un nombre (functions/src/bitacora/index.js); este programa es para lo de antes.
//
// Cada nombre anterior queda IGUAL que lo guarda el servidor ({ field, name, newName, until, byId, byName, entryId }, con
// arrayUnion): correrlo dos veces, o despues de que el servidor ya guardo un cambio, no repite nada. No muestra nombres.
//
// Uso:
//   cd scripts && node historial-nombres.mjs                                  simulacro en el emulador (cuantos por condominio)
//   GOOGLE_CLOUD_QUOTA_PROJECT=sisdel-datacenter node historial-nombres.mjs --target=prod            simulacro en la nube
//   ... --target=prod [--condo=<id>] --aplicar                                lo escribe
import { createRequire } from 'node:module';
import { FieldValue } from 'firebase-admin/firestore';
import { connect, parseArgs } from './admin.mjs';

const require = createRequire(import.meta.url);
const { nameChangeOf, userIdOf } = require('../functions/src/bitacora/entrada.js');

// De una anotacion de la bitacora, el nombre anterior (lo mismo que nameChangeOf con el documento de antes y el de despues)
export function itemFromEntry(entry, entryId) {
    if (!entry || entry.action !== 'cambiar') return null;
    const field = entry.collection === 'usuarios' ? 'name' : entry.collection === 'finanzas_residentes' ? 'propietario' : '';
    const change = field && entry.changes ? entry.changes[field] : null;
    if (!change) return null;
    const role = (entry.subject && entry.subject.role) || '';
    const before = { [field]: change.from, role };
    const after = { [field]: change.to, role };
    const found = nameChangeOf(entry.collection, before, after);
    if (!found) return null;
    const until = entry.eventTime ? String(entry.eventTime) : (entry.at && entry.at.toDate ? entry.at.toDate().toISOString() : '');
    return { ...found, until, byId: userIdOf(entry.actorType, entry.actorId) || '', byName: String(entry.actorName || ''), entryId: String(entryId) };
}

async function main() {
    const args = parseArgs();
    const target = args.target === 'prod' ? 'prod' : 'emulator';
    const db = connect(target);
    const apply = args.aplicar === true;
    const condos = args.condo ? [await db.doc(`condominios/${args.condo}`).get()] : (await db.collection('condominios').get()).docs;
    let total = 0;
    for (const c of condos) {
        if (!c.exists) { console.log(`${c.id}: no existe`); continue; }
        const byResident = new Map();
        for (const collection of ['usuarios', 'finanzas_residentes']) {
            const snap = await c.ref.collection('bitacora').where('collection', '==', collection).get();
            snap.docs.forEach((d) => {
                const item = itemFromEntry(d.data(), d.id);
                if (!item) return;
                const id = String(d.data().docId);
                if (!byResident.has(id)) byResident.set(id, []);
                byResident.get(id).push(item);
            });
        }
        const count = [...byResident.values()].reduce((a, l) => a + l.length, 0);
        total += count;
        if (!count) continue;
        console.log(`${c.id} (${String(c.data().name || '').slice(0, 40)}): ${count} nombres anteriores de ${byResident.size} residentes`);
        if (!apply) continue;
        let batch = db.batch();
        let n = 0;
        for (const [id, items] of byResident) {
            batch.set(c.ref.collection('historial_nombres').doc(id), { residentId: id, names: FieldValue.arrayUnion(...items), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
            if (++n % 400 === 0) { await batch.commit(); batch = db.batch(); }
        }
        await batch.commit();
        console.log('   escrito');
    }
    console.log(`\n${apply ? 'Escritos' : 'SIMULACRO (sin --aplicar no se escribe nada)'}: ${total} nombres anteriores en ${target === 'prod' ? 'la nube' : 'el emulador'}`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
    main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
}
