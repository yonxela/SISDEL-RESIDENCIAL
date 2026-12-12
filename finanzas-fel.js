/* ═══════════════════════════════════════════════════════════════
   SISDEL - Documento de la SAT (FEL con Digifact) desde un pago del Sistema Financiero
   ───────────────────────────────────────────────────────────────
   finanzas.html lo arranca SOLO si el usuario puede emitir (privilegio "Emitir facturas y recibos") y OIKOS lo usa desde su
   iframe (window.parent.sisdelFel) para extender el recibo de un pago sin salir del Sistema Financiero.
   Aqui no hay credenciales ni se arma el documento: certificar lo hace el servidor (functions/src/fel, felIssue), con sus
   mismas validaciones y su mismo contador. Este puente solo:
   - escucha la configuracion publica del emisor (condominios/{c}/fel_config/emisor): si hay conexion, ambiente y tipos,
   - lee un documento ya emitido (condominios/{c}/facturas/{id}; reglas: facturas.ver) y los receptores de los documentos
     anteriores de un residente (para ofrecer el NIT o el DPI con que ya se le emitio),
   - llama a felIssue y felLookupNit, y a felCancel (anular ante la SAT, 2026-12-11: solo con "Anular facturas y recibos"; lo
     vuelve a pedir el servidor),
   - arma el PDF con el formato propio (factura-pdf.js) y, si no se puede, usa el que devolvio Digifact.
   Que lineas lleva el recibo de cada pago lo calcula finanzas/sisdel-recibo.js.
   Requiere firebase-client.js y factura-pdf.js.
   ═══════════════════════════════════════════════════════════════ */

const SisdelFinanzasFel = (() => {
    const DOCS = { FACT: 'Factura', RECI: 'Recibo', RDON: 'Recibo por donación' };
    const ENV_LABEL = { test: 'Pruebas', prod: 'Producción', simulado: 'Simulado' };
    const PDF_LIBS = { jspdf: 'finanzas/vendor/jspdf.umd.min.js', qrcode: 'vendor/qrcode-generator-1.4.4.js' };

    function loadScript(src) {
        return new Promise((resolve, reject) => {
            const tag = document.createElement('script');
            tag.src = src;
            tag.onload = resolve;
            tag.onerror = () => reject(new Error('No se pudo cargar ' + src));
            document.head.appendChild(tag);
        });
    }
    // jsPDF y la libreria del QR se cargan la primera vez que se pide un PDF. Sin la del QR el PDF sale igual, sin codigo
    async function pdfLibs() {
        if (!(window.jspdf && window.jspdf.jsPDF)) await loadScript(PDF_LIBS.jspdf);
        if (typeof window.qrcode !== 'function') await loadScript(PDF_LIBS.qrcode).catch((error) => console.warn('fel: QR', error));
        return { jsPDF: window.jspdf.jsPDF, qrcode: typeof window.qrcode === 'function' ? window.qrcode : null };
    }

    function start(condoId, opts = {}) {
        const fb = window.sisdelFirebase;
        const isMaster = opts.isMaster === true;
        // Ver y reimprimir un documento ya certificado pide "Ver facturas y recibos" (las reglas); emitir, ademas "Emitir" (lo
        // vuelve a pedir el servidor). Sin opts.canIssue, se emite como antes (el puente solo se abria con el privilegio de emitir)
        const canIssue = opts.canIssue !== false;
        // Anular ante la SAT (2026-12-11: desde el pago, sin ir a Facturar) pide "Anular facturas y recibos"; el servidor lo exige
        const canCancel = opts.canCancel === true;
        const condoRef = fb.db.collection('condominios').doc(condoId);
        const state = { config: null, ready: false, error: null };
        const listeners = new Set();
        let logo = null;
        const emit = () => listeners.forEach((cb) => { try { cb(state); } catch (error) { console.error('fel: aviso a la pantalla', error); } });
        // El Master no tiene condominio en su sesion: el servidor lo pide en cada llamada
        const call = (name, data) => fb.functions.httpsCallable(name)({ ...data, ...(isMaster ? { condominioId: condoId } : {}) }).then((r) => r.data);

        const stop = condoRef.collection('fel_config').doc('emisor').onSnapshot((snap) => {
            state.config = snap.exists ? snap.data() : null;
            state.ready = true;
            state.error = null;
            emit();
        }, (error) => {
            console.warn('fel: no se pudo leer la conexion con Digifact', error && error.code);
            state.ready = true;
            state.error = error;
            emit();
        });

        // Los tipos de documento que el Master dejo activos para este emisor
        const enabledDocs = () => Object.keys(DOCS).filter((type) => state.config && state.config.docs && state.config.docs[type] && state.config.docs[type].enabled);
        // Hay con que emitir: conexion cargada, activa y con al menos un tipo de documento
        const usable = () => !!(state.config && state.config.configured && state.config.active !== false && enabledDocs().length);

        // Un documento ya pedido (null si no existe). id es el requestId con que se pidio
        async function get(id) {
            const snap = await condoRef.collection('facturas').doc(String(id)).get();
            return snap.exists ? { id: snap.id, ...snap.data() } : null;
        }

        // Los documentos anteriores de un residente, solo con su receptor (para recordar con que NIT o DPI se le emitio).
        // Sin orden en la consulta (pediria un indice): los ordena quien los usa
        async function docsOf(residentId) {
            if (residentId == null || residentId === '') return [];
            const snap = await condoRef.collection('facturas').where('residentId', '==', String(residentId)).limit(300).get();
            // Tambien lo necesario para reimprimir el ultimo (2026-12-09): tipo, numero, total, autorizacion y fechas
            return snap.docs.map((doc) => { const d = doc.data() || {}; return { id: doc.id, status: d.status || '', buyer: d.buyer || null, createdAt: d.createdAt || '', docType: d.docType || '', number: d.number || '', serial: d.serial || '', total: d.total, authNumber: d.authNumber || '', env: d.env || '', issuedAt: d.issuedAt || '', certifiedAt: d.certifiedAt || '' }; });
        }

        // El logo del emisor se lee una vez (null = no tiene)
        function loadLogo() {
            if (!logo) {
                logo = condoRef.collection('fel_config').doc('logo').get()
                    .then((snap) => { const d = snap.exists ? snap.data() : null; return d && d.data ? { data: d.data, width: d.width, height: d.height } : null; })
                    .catch((error) => { console.warn('fel: logo', error); logo = null; return null; });
            }
            return logo;
        }
        // El PDF con el formato propio. known: el documento completo si la pantalla ya lo tiene
        async function ownPdfBlob(id, known) {
            if (typeof SisdelFacturaPdf === 'undefined') throw new Error('Falta factura-pdf.js');
            const invoice = known && known.status && Array.isArray(known.items) ? known : await get(id);
            if (!invoice || !invoice.authNumber) throw new Error('El documento no está certificado.');
            const [libs, image] = await Promise.all([pdfLibs(), loadLogo()]);
            return SisdelFacturaPdf.build({ jsPDF: libs.jsPDF, qrcode: libs.qrcode, invoice, config: state.config, logo: image }).output('blob');
        }
        async function pdfBlob(id, base64, known) {
            try { return await ownPdfBlob(id, known); } catch (error) { console.warn('fel: PDF propio, se usa el de Digifact', error); }
            let data = base64;
            if (!data) {
                const snap = await condoRef.collection('facturas').doc(String(id)).collection('archivos').doc('pdf').get();
                data = snap.exists ? snap.data().data : null;
            }
            if (!data) throw new Error('Este documento no tiene PDF guardado.');
            const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
            return new Blob([bytes], { type: 'application/pdf' });
        }

        return {
            state,
            docs: DOCS,
            envLabel: () => (state.config ? ENV_LABEL[state.config.env] || state.config.env || '' : ''),
            live: () => !!(state.config && state.config.env === 'prod'),
            enabledDocs,
            usable,
            canIssue: () => canIssue,
            get,
            docsOf,
            issue: (input) => call('felIssue', input),
            canCancel: () => canCancel,
            // Anula ante la SAT un documento certificado (id = su requestId). Responde { ok } o { ok: false, message }
            cancel: (id, reason) => call('felCancel', { id: String(id), reason: String(reason || '') }),
            lookupNit: (nit) => call('felLookupNit', { nit }),
            pdfBlob,
            logo: loadLogo,   // el logo del emisor ({ data, width, height } o null), para la vista previa del documento
            onChange: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
            stop: () => { stop(); listeners.clear(); }
        };
    }

    return { start, DOCS, ENV_LABEL };
})();
