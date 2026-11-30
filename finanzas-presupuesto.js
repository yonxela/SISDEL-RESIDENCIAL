/* ══════════════════════════════════════════════════════════════
   SISDEL - Presupuesto del Sistema Financiero: datos en Firestore
   ──────────────────────────────────────────────────────────────
   finanzas.html lo arranca (si el usuario puede ver el presupuesto) y OIKOS lo usa desde su iframe
   (window.parent.sisdelPresupuesto). Escucha en tiempo real las lineas del presupuesto (finanzas_presupuestos: una por
   categoria y ano, con sus 12 meses) y escribe lo que las reglas permiten (solo con finanzas.presupuesto_editar):
   - guardar el presupuesto de un ano: crea las lineas nuevas, cambia el nombre y los 12 meses de las que ya existen y
     deja sin uso (active: false) las que se quitan. NADA se borra: la bitacora (auditBudgets) anota cada cambio con lo
     que valia antes.
   - copiar el ano anterior (con un aumento o rebaja en %), que es guardar un ano con esos numeros.
   Los calculos (el semaforo, el mes, el ano) estan en finanzas/sisdel-presupuesto.js.
   ══════════════════════════════════════════════════════════════ */

const SisdelFinanzasPresupuesto = (() => {
    const BATCH_MAX = 400;   // Firestore admite 500 operaciones por lote

    function start(condoId, opts = {}) {
        const fb = window.sisdelFirebase;
        const P = (typeof SisdelPresupuesto !== 'undefined') ? SisdelPresupuesto : null;
        const col = fb.db.collection('condominios').doc(condoId).collection('finanzas_presupuestos');
        const who = { uid: opts.userId || '', name: opts.userName || '' };
        const state = { lines: [], ready: false, error: null };
        const listeners = new Set();
        const emit = () => {
            listeners.forEach((cb) => { try { cb(state); } catch (error) { console.error('presupuesto: aviso a la pantalla', error); } });
        };
        const stop = col.onSnapshot((snap) => {
            state.lines = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
            state.ready = true;
            state.error = null;
            emit();
        }, (error) => {
            console.error('presupuesto: no se pudo leer', error);
            state.error = 'No se pudo leer el presupuesto. Revise su conexión.';
            state.ready = true;
            emit();
        });

        // Guarda el presupuesto de UN ano. `wanted` = [{ name, months[12] }] con TODAS las lineas que deben quedar activas;
        // las lineas del ano que no estan en `wanted` quedan sin uso. Solo se escribe lo que cambio.
        async function saveYear(year, wanted) {
            if (!P) throw new Error('Falta el módulo de cálculos del presupuesto.');
            const y = Number(year);
            if (!(y >= 2000 && y <= 2100)) throw new Error('El año no es válido.');
            const now = new Date().toISOString();
            const existing = new Map(P.allYearLines(state.lines, y).map((l) => [l.key, l]));
            const seen = new Set();
            const writes = [];
            (wanted || []).forEach((item) => {
                const doc = P.lineDoc(y, item.name, item.months, who, now);
                if (!doc.key) throw new Error(`"${item.name}" no es un nombre válido para una línea.`);
                if (seen.has(doc.key)) throw new Error(`La línea "${doc.name}" está repetida.`);
                seen.add(doc.key);
                const old = existing.get(doc.key);
                if (!old) { writes.push({ type: 'set', id: doc.id, data: doc }); return; }
                const sameMonths = P.cleanMonths(old.months).every((v, i) => v === doc.months[i]);
                const patch = {};
                if (!sameMonths) patch.months = doc.months;
                if (old.name !== doc.name) patch.name = doc.name;
                if (old.active === false) patch.active = true;
                if (Object.keys(patch).length) writes.push({ type: 'update', id: old.id, data: { ...patch, updated_at: now, updated_by: who.uid, updated_by_name: doc.updated_by_name } });
            });
            existing.forEach((old, key) => {
                if (seen.has(key) || old.active === false) return;
                writes.push({ type: 'update', id: old.id, data: { active: false, updated_at: now, updated_by: who.uid, updated_by_name: String(who.name || '').slice(0, 80) } });
            });
            for (let i = 0; i < writes.length; i += BATCH_MAX) {
                const batch = fb.db.batch();
                writes.slice(i, i + BATCH_MAX).forEach((w) => { if (w.type === 'set') batch.set(col.doc(w.id), w.data); else batch.update(col.doc(w.id), w.data); });
                await batch.commit();
            }
            return { changed: writes.length };
        }

        // Empezar un ano con lo del anterior (con un aumento o una rebaja en %): no pisa lo que ya tiene el ano nuevo
        async function copyFrom(fromYear, toYear, pct) {
            if (!P) throw new Error('Falta el módulo de cálculos del presupuesto.');
            const copied = P.copyYear(state.lines, fromYear, pct);
            if (!copied.length) throw new Error(`El ${fromYear} no tiene presupuesto para copiar.`);
            const current = P.yearLines(state.lines, toYear).map((l) => ({ name: l.name, months: l.months }));
            const have = new Set(current.map((l) => P.categoryKey(l.name)));
            const merged = current.concat(copied.filter((l) => !have.has(P.categoryKey(l.name))));
            const result = await saveYear(toYear, merged);
            return { added: merged.length - current.length, ...result };
        }

        return {
            available: true,
            state,
            canEdit: opts.canEdit === true,
            subscribe(cb) { listeners.add(cb); cb(state); return () => listeners.delete(cb); },
            saveYear, copyFrom,
            stop() { try { stop(); } catch (e) { /* ya detenido */ } listeners.clear(); }
        };
    }

    return { start };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = SisdelFinanzasPresupuesto;
