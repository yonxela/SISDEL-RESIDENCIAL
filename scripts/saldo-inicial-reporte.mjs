// El saldo inicial del periodo en el "Estado de cuenta general" de OIKOS (Reportes), por condominio. Pedido del usuario el
// 2026-12-13: "en Residenciales Delco II tambien elimina el saldo inicial del periodo" (la historia de caja de Delco II no esta
// completa en OIKOS: el saldo anterior a 2026 no se cargo, asi que el saldo inicial que calcula el reporte no es el real).
// Guarda finanzas_config/oikos_settings.statementOpeningBalance: false = el reporte no lleva la fila del saldo inicial y su
// columna dice "Saldo del periodo"; sin el campo (o true) = como siempre. La bitacora anota el cambio.
//
// Uso:
//   cd scripts && GOOGLE_CLOUD_QUOTA_PROJECT=sisdel-datacenter node saldo-inicial-reporte.mjs --target=prod --condo=<id>            (ver)
//   ... --quitar --aplicar    deja el reporte sin saldo inicial
//   ... --poner --aplicar     lo vuelve a mostrar
import { connect, parseArgs } from './admin.mjs';

const args = parseArgs();
const target = args.target === 'prod' ? 'prod' : 'emulator';
const condo = String(args.condo || '');
if (!condo) { console.error('Falta --condo=<id del condominio>'); process.exit(1); }
const db = connect(target);
const condoSnap = await db.doc(`condominios/${condo}`).get();
if (!condoSnap.exists) { console.error('No existe el condominio ' + condo); process.exit(1); }
const ref = db.doc(`condominios/${condo}/finanzas_config/oikos_settings`);
const snap = await ref.get();
const now = snap.exists ? snap.data().statementOpeningBalance : undefined;
console.log(`${condoSnap.data().name} (${condo}): saldo inicial en el Estado de cuenta general: ${now === false ? 'QUITADO' : 'se muestra'}`);
const want = args.quitar ? false : args.poner ? true : null;
if (want === null) process.exit(0);
if (want === (now !== false)) { console.log('Ya esta asi: no se cambia nada.'); process.exit(0); }
if (!args.aplicar) { console.log(`Simulacro: con --aplicar ${want ? 'se vuelve a mostrar' : 'se quita'}.`); process.exit(0); }
await ref.set({ statementOpeningBalance: want, updated_at: new Date().toISOString() }, { merge: true });
const after = (await ref.get()).data().statementOpeningBalance;
console.log(`Listo: ${after === false ? 'QUITADO' : 'se muestra'}. Los equipos con OIKOS abierto lo ven al recargar.`);
