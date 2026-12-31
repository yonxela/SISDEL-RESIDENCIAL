// Un PDF de EJEMPLO (una hoja, con datos inventados) armado a mano, sin librerias: Meta lo pide como muestra al crear una
// plantilla con un documento arriba (estado_cuenta, set-whatsapp-plantillas.mjs --crear-estado). Lo ve solo quien revisa la
// plantilla en Meta; a los vecinos les llega SU estado de cuenta, que arma OIKOS. Se prueba en test-meta-estado.mjs.
// Solo letras sin acentos ni parentesis (la fuente es Helvetica de PDF, sin incrustar).
export const SAMPLE_LINES = [
    'ESTADO DE CUENTA - EJEMPLO',
    'Residencial Ejemplo',
    'Lote A-12 - Ana Lopez',
    'Cuotas pendientes de pago al 30/11/2026',
    'Pendiente pago mes de noviembre de 2026: Q 350.00',
    'TOTAL QUE DEBE: Q 350.00',
    'Agradeceriamos pagar su cuota los primeros cinco dias de cada mes.'
];

// El del marbete general del propietario (marbete_sin_placas_de_vehiculos, --crear-marbete): datos inventados
export const MARBETE_SAMPLE_LINES = [
    'MARBETE GENERAL - EJEMPLO',
    'Residencial Ejemplo',
    'LOTE A-12',
    'Identificacion del propietario',
    'Propietario: Ana Lopez',
    'Sin placas: se presenta en la garita para identificarse como propietario.'
];

export function samplePdf(lines = SAMPLE_LINES) {
    const safe = (t) => String(t).replace(/[^\x20-\x7e]/g, '?').replace(/[()\\]/g, ' ');
    const content = [`BT /F1 18 Tf 50 780 Td (${safe(lines[0])}) Tj ET`]
        .concat(lines.slice(1).map((t, i) => `BT /F1 12 Tf 50 ${740 - i * 24} Td (${safe(t)}) Tj ET`))
        .join('\n');
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`
    ];
    let out = '%PDF-1.4\n';
    const offsets = [];
    objects.forEach((obj, i) => {
        offsets.push(Buffer.byteLength(out, 'latin1'));
        out += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
}
