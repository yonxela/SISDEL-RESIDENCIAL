/* ═══════════════════════════════════════════════════════════════
   SISDEL - PDF propio de la factura electronica (FEL)
   ───────────────────────────────────────────────────────────────
   Dibuja la representacion grafica de un documento ya certificado (factura, recibo o recibo por donacion) con el
   formato de SISDEL: en grises, con el logo del emisor, sus datos, el receptor, el detalle, el total en letras, las
   frases de la SAT, el certificador y el QR del verificador de la SAT. Reemplaza la plantilla generica de Digifact.
   Lo que vale ante la SAT es el XML certificado: este PDF solo lo muestra. No inventa datos: todo sale del documento
   guardado en condominios/{c}/facturas/{id} y, si le falta algo (documentos viejos), de la configuracion del emisor.
   Logica pura (UMD: navegador y Node): `model` arma los datos y `draw` los pinta en un jsPDF que recibe por parametro.
   Prueba: scripts/test-factura-pdf.mjs.
   ═══════════════════════════════════════════════════════════════ */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.SisdelFacturaPdf = api;
})(typeof self !== 'undefined' ? self : this, function () {
    const DOC_TITLES = { FACT: 'FACTURA', RECI: 'RECIBO', RDON: 'RECIBO POR DONACIÓN' };
    // El certificador es Digifact para todos los emisores de SISDEL
    const CERTIFIER = { name: 'DIGIFACT SERVICIOS, SOCIEDAD ANÓNIMA', taxId: '77454820' };
    // Verificador publico de la SAT: el mismo enlace que trae el QR de los documentos emitidos en la Agencia Virtual
    const VERIFY_URL = 'https://felpub.c.sat.gob.gt/verificador-web/publico/vistas/verificacionDte.jsf';
    const IVA_RATE = 0.12;

    // Texto de cada frase (tipo-escenario del catalogo de la SAT). Solo las comprobadas; una que no este aqui se imprime
    // por su codigo. 8-4 y 4-4 se copiaron de un recibo por donacion emitido en la Agencia Virtual; 4-5, de las leyendas
    // de un recibo de la Agencia Virtual que mando la contadora (2026-12-04).
    const PHRASES = {
        '1-1': 'Sujeto a pagos trimestrales ISR',
        '1-2': 'Sujeto a retención definitiva ISR',
        '1-3': 'Sujeto a pago directo ISR',
        '2-1': 'Agente de Retención del IVA',
        '3-1': 'No genera derecho a crédito fiscal',
        '4-4': 'Aportes y donaciones. Exenta del IVA (art. 7 núm. 9 Ley del IVA)',
        '4-5': 'Cuotas periódicas a asociaciones o instituciones sociales. Exenta del IVA (art. 7 núm. 10 Ley del IVA)',
        '8-4': 'Exenciones Rentas de Actividades Lucrativas entes no lucrativos. Exenta del ISR (art. 11 núm. 1 Ley de Actualización Tributaria)'
    };
    const phraseText = (p) => PHRASES[`${p.tipo}-${p.escenario}`] || `Frase ${p.tipo}, escenario ${p.escenario} del catálogo de la SAT`;

    const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
    // La letra del PDF (Helvetica) solo trae Latin-1: lo demas se cambia por su equivalente
    function clean(value) {
        return String(value == null ? '' : value)
            .replace(/[‘’‚]/g, "'").replace(/[“”„]/g, '"')
            .replace(/[–—]/g, '-').replace(/…/g, '...').replace(/ /g, ' ')
            .replace(/[^\x09\x0A\x20-\x7E\xA1-\xFF]/gu, '?').replace(/[ \t]+/g, ' ').trim();
    }
    function money(n) {
        const [whole, cents] = round2(n).toFixed(2).split('.');
        return `Q ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${cents}`;
    }
    const qtyText = (n) => String(Math.round(Number(n) * 10000) / 10000);
    // "2026-12-03T19:48:57-06:00" -> "03/12/2026 19:48" (la hora ya viene en hora de Guatemala: no se convierte)
    function dateText(value) {
        const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(value || ''));
        return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : clean(value);
    }
    // La anulacion se guarda en UTC (ISO con Z): se pasa a hora de Guatemala (UTC-6, sin horario de verano)
    function localDateText(iso) {
        const ms = Date.parse(iso);
        if (!Number.isFinite(ms)) return '';
        return dateText(new Date(ms - 6 * 3600 * 1000).toISOString());
    }

    // ── Numero a letras: el mismo texto que el servidor manda a Digifact (functions/src/fel/digifact.js) ──
    const UNITS = ['', 'UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE',
        'QUINCE', 'DIECISEIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE', 'VEINTE', 'VEINTIUNO', 'VEINTIDOS', 'VEINTITRES', 'VEINTICUATRO',
        'VEINTICINCO', 'VEINTISEIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE'];
    const TENS = ['', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
    const HUNDREDS = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];
    function wordsBelowThousand(n) {
        if (n === 100) return 'CIEN';
        const parts = [];
        if (n >= 100) { parts.push(HUNDREDS[Math.floor(n / 100)]); n %= 100; }
        if (n >= 30) { parts.push(TENS[Math.floor(n / 10)] + (n % 10 ? ' Y ' + UNITS[n % 10] : '')); } else if (n > 0) parts.push(UNITS[n]);
        return parts.join(' ');
    }
    const short = (words) => words.replace(/VEINTIUNO$/, 'VEINTIUN').replace(/UNO$/, 'UN');
    function integerWords(n) {
        if (n === 0) return 'CERO';
        const millions = Math.floor(n / 1000000);
        const thousands = Math.floor((n % 1000000) / 1000);
        const rest = n % 1000;
        const parts = [];
        if (millions) parts.push(millions === 1 ? 'UN MILLON' : short(integerWords(millions)) + ' MILLONES');
        if (thousands) parts.push(thousands === 1 ? 'MIL' : short(wordsBelowThousand(thousands)) + ' MIL');
        if (rest) parts.push(wordsBelowThousand(rest));
        return parts.join(' ');
    }
    function amountInWords(amount) {
        const cents = Math.round(round2(amount) * 100);
        const whole = Math.floor(cents / 100);
        return `${short(integerWords(whole))} ${whole === 1 ? 'QUETZAL' : 'QUETZALES'} CON ${String(cents % 100).padStart(2, '0')}/100`;
    }

    const stripZeros = (nit) => String(nit || '').replace(/^0+(?=.)/, '');
    function verifyUrl(invoice) {
        const buyer = invoice.buyer || {};
        const params = [
            ['tipo', 'autorizacion'], ['numero', invoice.authNumber || ''], ['emisor', stripZeros(invoice.sellerTaxId)],
            ['receptor', buyer.kind === 'CF' || !buyer.taxId ? 'CF' : buyer.taxId], ['monto', (Number(invoice.total) || 0).toFixed(6)]
        ];
        return `${VERIFY_URL}?${params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
    }

    // ── Los datos del documento, ya listos para pintar ──
    // invoice: el documento de facturas/{id}. config: fel_config/emisor (para lo que el documento no guardo).
    function model(invoice, config) {
        const inv = invoice || {};
        const cfg = config || {};
        const branch = inv.branch || cfg.branch || {};
        const docType = DOC_TITLES[inv.docType] ? inv.docType : 'RECI';
        const phrases = Array.isArray(inv.frases) ? inv.frases : (((cfg.docs || {})[docType] || {}).frases || []);
        const buyer = inv.buyer || {};
        const kind = ['NIT', 'CUI', 'CF'].includes(buyer.kind) ? buyer.kind : 'CF';
        const items = (Array.isArray(inv.items) ? inv.items : []).map((item, index) => ({
            n: index + 1, qty: qtyText(item.qty), type: item.type === 'Bien' ? 'Bien' : 'Servicio', description: clean(item.description),
            price: money(item.price), total: money(round2(Number(item.qty) * Number(item.price)))
        }));
        const total = round2(inv.total);
        const tax = docType === 'FACT' ? round2(inv.tax != null ? inv.tax : total - total / (1 + IVA_RATE)) : 0;
        const notes = clean(inv.observaciones);
        const place = [branch.municipio, branch.departamento].map(clean).filter(Boolean).join(', ');
        return {
            docType, title: DOC_TITLES[docType], env: inv.env || 'prod', status: inv.status || 'certified',
            serial: clean(inv.serial), number: clean(inv.number), authNumber: clean(inv.authNumber), reference: clean(inv.reference),
            issuedAt: dateText(inv.issuedAt), certifiedAt: dateText(inv.certifiedAt || inv.issuedAt),
            canceledAt: inv.status === 'canceled' ? localDateText(inv.canceledAt) : '', cancelReason: clean(inv.cancelReason),
            seller: {
                name: clean(inv.sellerName || cfg.sellerName), taxId: stripZeros(inv.sellerTaxId || cfg.taxId), tradeName: clean(branch.name),
                address: clean(branch.address), place, branchCode: clean(inv.branchCode || branch.code || '1')
            },
            buyer: {
                name: clean(buyer.name) || 'CONSUMIDOR FINAL', idLabel: kind === 'NIT' ? 'NIT' : kind === 'CUI' ? 'DPI' : '',
                id: kind === 'CF' ? 'Consumidor final' : clean(buyer.taxId), address: clean(buyer.address)
            },
            items, total, tax, subtotal: round2(total - tax), totalText: money(total), words: amountInWords(total),
            phrases: phrases.map(phraseText), notes: notes && notes !== '-' ? notes : '',
            certifier: CERTIFIER, verifyUrl: inv.authNumber ? verifyUrl(inv) : ''
        };
    }

    // ── QR: matriz de modulos con la libreria qrcode-generator (vendor/) ──
    function qrMatrix(qrcodeLib, text) {
        const qr = qrcodeLib(0, 'M');
        qr.addData(text);
        qr.make();
        const size = qr.getModuleCount();
        return { size, dark: (r, c) => qr.isDark(r, c) };
    }
    // Tramos horizontales de modulos oscuros: menos rectangulos en el PDF
    function qrRuns(m) {
        const runs = [];
        for (let r = 0; r < m.size; r++) {
            let start = -1;
            for (let c = 0; c <= m.size; c++) {
                const d = c < m.size && m.dark(r, c);
                if (d && start < 0) start = c;
                if (!d && start >= 0) { runs.push({ x: start, y: r, w: c - start }); start = -1; }
            }
        }
        return runs;
    }

    // ── El dibujo. Hoja carta vertical, en milimetros ──
    const PAGE = { w: 215.9, h: 279.4, m: 16 };
    const INK = [26, 26, 26], MID = [88, 88, 88], SOFT = [140, 140, 140], RULE = [205, 205, 205];
    const BAND = [38, 38, 38], ZEBRA = [246, 246, 246], PANEL = [240, 240, 240], WHITE = [255, 255, 255];

    // assets: { logo: { data, width, height } | null, qr: matriz | null }
    function draw(doc, m, assets) {
        const a = assets || {};
        const { w: W, h: H, m: M } = PAGE;
        const R = W - M;
        const CW = W - 2 * M;
        const bottom = H - M - 6; // debajo va la linea de pie de cada pagina
        const font = (style, size, color) => { doc.setFont('helvetica', style); doc.setFontSize(size); doc.setTextColor(...(color || INK)); };
        const fill = (color) => doc.setFillColor(...color);
        const stroke = (color, width) => { doc.setDrawColor(...color); doc.setLineWidth(width); };
        const wrap = (text, width) => doc.splitTextToSize(String(text || ''), width);
        // Etiqueta pequena en mayusculas con las letras separadas (el ancho se calcula a mano para alinearla a la derecha)
        function label(text, x, y, align, color) {
            const t = clean(text).toUpperCase();
            const space = 0.3;
            font('bold', 6.3, color || SOFT);
            const width = doc.getTextWidth(t) + space * (t.length - 1);
            doc.text(t, align === 'right' ? x - width : x, y, { charSpace: space });
            // jsPDF se queda con la separacion: sin esto, lo que sigue mide mal su ancho y baja de linea antes de tiempo
            if (doc.setCharSpace) doc.setCharSpace(0);
        }

        // Encabezado de la primera pagina: logo a la izquierda y el documento a la derecha
        function header() {
            const top = M;
            if (a.logo && a.logo.data && a.logo.width > 0 && a.logo.height > 0) {
                const scale = Math.min(62 / a.logo.width, 25 / a.logo.height);
                doc.addImage(a.logo.data, 'PNG', M, top, a.logo.width * scale, a.logo.height * scale);
            } else {
                font('bold', 13);
                doc.text(wrap(m.seller.tradeName || m.seller.name, 92).slice(0, 3), M, top + 6);
            }
            label('Documento tributario electrónico', R, top + 2.6, 'right');
            font('bold', m.title.length > 10 ? 17 : 22);
            doc.text(m.title, R, top + 12.5, { align: 'right' });
            // "Serie X   No. Y" de derecha a izquierda: el dato en negrita y su nombre en gris
            let x = R;
            [[m.number, 'No. '], [m.serial, 'Serie ']].forEach(([value, name], index) => {
                if (!value) return;
                font('bold', 10); doc.text(value, x, top + 19.5, { align: 'right' }); x -= doc.getTextWidth(value);
                font('normal', 10, MID); doc.text(name, x, top + 19.5, { align: 'right' }); x -= doc.getTextWidth(name) + (index === 0 ? 5 : 0);
            });
            stroke(INK, 0.5);
            doc.line(M, top + 28, R, top + 28);
            return top + 28;
        }
        // Encabezado corto de las paginas siguientes
        function shortHeader() {
            font('bold', 10); doc.text(m.title, M, M + 3);
            font('normal', 8.5, MID);
            doc.text([m.serial && `Serie ${m.serial}`, m.number && `No. ${m.number}`].filter(Boolean).join('   '), R, M + 3, { align: 'right' });
            stroke(INK, 0.5);
            doc.line(M, M + 6, R, M + 6);
            return M + 6;
        }

        // Franja con la autorizacion, las fechas y la moneda
        function meta(y) {
            const cells = [
                ['Número de autorización', m.authNumber, 84, 'courier'], ['Fecha de emisión', m.issuedAt, 36],
                ['Fecha de certificación', m.certifiedAt, 40], ['Moneda', 'GTQ', CW - 160]
            ];
            fill(PANEL); doc.rect(M, y, CW, 13, 'F');
            let x = M;
            cells.forEach(([name, value, width, face], index) => {
                if (index) { stroke(WHITE, 0.6); doc.line(x, y, x, y + 13); }
                label(name, x + 3, y + 4.6, 'left', MID);
                doc.setFont(face || 'helvetica', 'bold'); doc.setFontSize(face ? 8.6 : 9); doc.setTextColor(...INK);
                doc.text(String(value || ''), x + 3, y + 10);
                x += width;
            });
            return y + 13;
        }

        // Aviso de documento anulado
        function canceled(y) {
            font('normal', 8.3, MID);
            const lines = wrap(`Anulado${m.canceledAt ? ' el ' + m.canceledAt : ''}.${m.cancelReason ? ' Motivo: ' + m.cancelReason : ''}`, CW - 52);
            const height = Math.max(9, 5 + lines.length * 3.8);
            stroke(INK, 0.5); doc.rect(M, y, CW, height);
            font('bold', 9.5); doc.text('DOCUMENTO ANULADO', M + 3, y + 5.9);
            font('normal', 8.3, MID); doc.text(lines, M + 49, y + 5.8);
            return y + height;
        }

        // Emisor y receptor, en dos columnas
        function parties(y) {
            const gap = 9;
            const width = (CW - gap) / 2;
            const column = (x, title, name, lines) => {
                label(title, x, y + 2.6);
                stroke(RULE, 0.25); doc.line(x, y + 4.4, x + width, y + 4.4);
                font('bold', 9.4);
                const nameLines = wrap(name, width).slice(0, 4);
                doc.text(nameLines, x, y + 9.4);
                let cy = y + 9.4 + nameLines.length * 4.1 + 0.6;
                font('normal', 8.4, MID);
                lines.filter(Boolean).forEach((line) => {
                    const part = wrap(line, width).slice(0, 3);
                    doc.text(part, x, cy);
                    cy += part.length * 3.7 + 0.5;
                });
                return cy;
            };
            const s = m.seller;
            const b = m.buyer;
            const end = Math.max(
                column(M, 'Emisor', s.name, [`NIT ${s.taxId}`, s.tradeName && s.tradeName !== s.name ? `${s.tradeName} · Establecimiento ${s.branchCode}` : `Establecimiento ${s.branchCode}`, [s.address, s.place].filter(Boolean).join(', ')]),
                column(M + width + gap, 'Receptor', b.name, [b.idLabel ? `${b.idLabel} ${b.id}` : b.id, b.address])
            );
            return end - 2;
        }

        // Detalle: No., cantidad, tipo, descripcion, precio unitario y total
        const cols = (() => {
            const widths = { n: 9, qty: 17, type: 19, price: 27, total: 27 };
            const description = CW - widths.n - widths.qty - widths.type - widths.price - widths.total;
            const x = { n: M };
            x.qty = x.n + widths.n; x.type = x.qty + widths.qty; x.description = x.type + widths.type;
            x.price = x.description + description; x.total = x.price + widths.price;
            return { widths: { ...widths, description }, x };
        })();
        function tableHead(y) {
            fill(BAND); doc.rect(M, y, CW, 7.6, 'F');
            const t = (text, x, align) => label(text, x, y + 4.9, align, WHITE);
            t('No.', cols.x.n + 2.5);
            t('Cantidad', cols.x.qty + cols.widths.qty - 2.5, 'right');
            t('Tipo', cols.x.type + 2.5);
            t('Descripción', cols.x.description + 2.5);
            t('Precio unitario', cols.x.price + cols.widths.price - 2.5, 'right');
            t('Total', cols.x.total + cols.widths.total - 2.5, 'right');
            return y + 7.6;
        }
        function table(y) {
            y = tableHead(y);
            m.items.forEach((item, index) => {
                font('normal', 8.6);
                const lines = wrap(item.description, cols.widths.description - 5);
                const height = Math.max(7.4, 4.8 + lines.length * 3.8);
                if (y + height > bottom - 4) { y = tableHead(nextPage() + 5); font('normal', 8.6); }
                if (index % 2 === 1) { fill(ZEBRA); doc.rect(M, y, CW, height, 'F'); }
                const base = y + 4.9;
                font('normal', 8.6, MID);
                doc.text(String(item.n), cols.x.n + 2.5, base);
                doc.text(item.type, cols.x.type + 2.5, base);
                font('normal', 8.6);
                doc.text(item.qty, cols.x.qty + cols.widths.qty - 2.5, base, { align: 'right' });
                doc.text(lines, cols.x.description + 2.5, base);
                doc.text(item.price, cols.x.price + cols.widths.price - 2.5, base, { align: 'right' });
                font('bold', 8.6);
                doc.text(item.total, cols.x.total + cols.widths.total - 2.5, base, { align: 'right' });
                y += height;
            });
            stroke(INK, 0.35); doc.line(M, y, R, y);
            return y;
        }

        // Total en letras a la izquierda y el total (con el IVA en la factura) a la derecha
        function totals(y) {
            const boxW = 74;
            const boxX = R - boxW;
            const rows = m.docType === 'FACT' ? [['Subtotal sin IVA', money(m.subtotal)], ['IVA 12 % (incluido)', money(m.tax)]] : [];
            font('normal', 8.6);
            const wordLines = wrap(m.words, CW - boxW - 10);
            const height = Math.max(rows.length * 5.4 + 11.5, 8 + wordLines.length * 3.9);
            if (y + height > bottom - 4) y = nextPage() + 4;
            label('Total en letras', M, y + 3.4);
            font('normal', 8.6); doc.text(wordLines, M, y + 8);
            let ry = y + 1.5;
            rows.forEach(([name, value]) => {
                font('normal', 8.6, MID); doc.text(name, boxX + 3, ry + 3.4);
                font('normal', 8.6); doc.text(value, R - 3, ry + 3.4, { align: 'right' });
                ry += 5.4;
            });
            fill(BAND); doc.rect(boxX, ry, boxW, 10, 'F');
            label('Total', boxX + 3.5, ry + 6.2, 'left', WHITE);
            font('bold', 12.5, WHITE); doc.text(m.totalText, R - 3.5, ry + 6.7, { align: 'right' });
            return y + height;
        }

        // Frases de la SAT y observaciones
        function notes(y) {
            const blocks = [];
            if (m.phrases.length) blocks.push(['Frases', m.phrases]);
            if (m.notes) blocks.push(['Observaciones', [m.notes]]);
            blocks.forEach(([title, texts]) => {
                font('normal', 8.2, MID);
                const lines = texts.map((text) => wrap(text, CW - 4));
                const height = 6 + lines.reduce((sum, part) => sum + part.length * 3.7 + 0.8, 0);
                if (y + height > bottom - 4) y = nextPage() + 4;
                label(title, M, y + 3);
                let cy = y + 7.4;
                lines.forEach((part) => {
                    if (title === 'Frases') { fill(MID); doc.circle(M + 0.9, cy - 1.05, 0.45, 'F'); }
                    font('normal', 8.2, MID);
                    doc.text(part, title === 'Frases' ? M + 3.2 : M, cy);
                    cy += part.length * 3.7 + 0.8;
                });
                y += height + 2.5;
            });
            return y;
        }

        // Al pie de la ultima pagina: QR del verificador de la SAT y el certificador
        const CLOSING = 34;
        function closing() {
            const top = bottom - CLOSING;
            stroke(RULE, 0.25); doc.line(M, top, R, top);
            const size = 26;
            let x = M;
            if (a.qr) {
                const quiet = 2;
                const cell = size / (a.qr.size + quiet * 2);
                fill(INK);
                qrRuns(a.qr).forEach((run) => doc.rect(M + (run.x + quiet) * cell, top + 4 + (run.y + quiet) * cell, run.w * cell + 0.01, cell + 0.01, 'F'));
                x = M + size + 5;
            }
            label('Verificación', x, top + 7.4);
            font('normal', 8.2, MID);
            doc.text(wrap(a.qr
                ? 'Escanee el código para comprobar este documento en el verificador de la SAT, o consulte el número de autorización en portal.sat.gob.gt.'
                : 'Compruebe este documento con su número de autorización en portal.sat.gob.gt.', 74), x, top + 11.8);
            if (m.reference) { font('normal', 7, SOFT); doc.text(`Referencia interna ${m.reference}`, x, top + 29.5); }
            const cx = R - 66;
            label('Certificador', cx, top + 7.4);
            font('bold', 8.6);
            const certifierLines = wrap(m.certifier.name, 66);
            doc.text(certifierLines, cx, top + 11.8);
            font('normal', 8.2, MID); doc.text(`NIT ${m.certifier.taxId}`, cx, top + 11.8 + certifierLines.length * 3.9 + 0.4);
        }

        let pages = 1;
        function nextPage() {
            doc.addPage();
            pages += 1;
            return shortHeader();
        }

        // ── Orden del documento ──
        let y = header();
        y = meta(y + 3.5);
        if (m.status === 'canceled') y = canceled(y + 4);
        y = parties(y + 7);
        y = table(y + 7);
        y = totals(y + 5);
        y = notes(y + 6);
        if (y > bottom - CLOSING - 2) nextPage();
        closing();

        // Pie y marca de agua en todas las paginas
        const mark = m.status === 'canceled' ? 'ANULADO' : m.env !== 'prod' ? 'SIN VALIDEZ' : '';
        for (let page = 1; page <= pages; page++) {
            doc.setPage(page);
            stroke(RULE, 0.25); doc.line(M, H - M - 2, R, H - M - 2);
            font('normal', 6.6, SOFT);
            doc.text(m.env === 'prod' ? 'Representación gráfica de un Documento Tributario Electrónico (DTE) · Régimen FEL' : 'DOCUMENTO DE PRUEBA SIN VALIDEZ FISCAL', M, H - M + 1.6);
            doc.text(`Página ${page} de ${pages}`, R, H - M + 1.6, { align: 'right' });
            if (mark) watermark(mark);
        }

        // Marca de agua en diagonal, encima de todo y casi transparente (se sigue leyendo lo de abajo)
        function watermark(text) {
            const angle = 34;
            const size = text.length > 8 ? 62 : 84;
            const clear = doc.GState && doc.setGState;
            if (clear) doc.setGState(new doc.GState({ opacity: 0.1 }));
            font('bold', size, clear ? [0, 0, 0] : [225, 225, 225]);
            const width = doc.getTextWidth(text);
            const rad = angle * Math.PI / 180;
            doc.text(text, W / 2 - (width / 2) * Math.cos(rad), H / 2 + (width / 2) * Math.sin(rad), { angle });
            if (clear) doc.setGState(new doc.GState({ opacity: 1 }));
        }
        return { pages };
    }

    // Arma el PDF completo. jsPDF y qrcode son las librerias (finanzas/vendor y vendor); logo: { data, width, height }.
    function build(opts) {
        const m = model(opts.invoice, opts.config);
        const doc = new opts.jsPDF({ unit: 'mm', format: 'letter', orientation: 'portrait', compress: true });
        let qr = null;
        if (opts.qrcode && m.verifyUrl) { try { qr = qrMatrix(opts.qrcode, m.verifyUrl); } catch (error) { qr = null; } }
        draw(doc, m, { logo: opts.logo || null, qr });
        if (doc.setProperties) doc.setProperties({ title: `${m.title} ${m.number || m.authNumber}`.trim(), author: m.seller.name, creator: 'SISDEL garita.app' });
        return doc;
    }
    const fileName = (invoice) => `${(DOC_TITLES[invoice.docType] || 'Documento').toLowerCase().replace(/\s+/g, '-').normalize('NFD').replace(/[̀-ͯ]/g, '')}-${invoice.number || invoice.authNumber || invoice.id || ''}.pdf`;

    return { DOC_TITLES, CERTIFIER, VERIFY_URL, PHRASES, phraseText, clean, money, dateText, localDateText, amountInWords, verifyUrl, model, qrMatrix, qrRuns, draw, build, fileName, PAGE };
});
