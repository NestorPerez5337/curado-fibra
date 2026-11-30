// ======================================================
// PDF DEL REPORTE DE UN CAÑO (FLUJO DISPERSO)
// ======================================================
//
// Es el mismo reporte que arma el programa NDT-Inspección al terminar cada
// caño (ndt/core/reporte.py): A4 vertical, mismos textos, colores, tipografía
// (DejaVu Sans) y posiciones, para que el que se baja desde acá se vea igual.
// Las posiciones están como fracción de la hoja (x desde la izquierda, y
// desde ABAJO, el baseline del texto), igual que en el original.
//
// El gráfico se dibuja como vectores (no como imagen), con el mismo criterio
// de marcas de los ejes que matplotlib. Devuelve un Buffer; no guarda nada
// en disco. Si las fallas no entran en la primera hoja, sigue en otras.

const path = require('path');
const PDFDocument = require('pdfkit');

const FUENTES = path.join(__dirname, 'fuentes');

const ANCHO = 8.27 * 72;     // A4 en pulgadas del original (595,44 x 841,68 pt)
const ALTO = 11.69 * 72;
const MM_POR_PIE = 304.8;

const ALTO_FILA = 0.0205;    // de la hoja
const PISO_TABLA = 0.085;    // la tabla no baja de acá (arriba del pie)
const COLUMNAS_MITAD = [0.0, 0.045, 0.15, 0.235, 0.32];   // dentro de cada mitad de la hoja
const MITADES = [0.07, 0.53];

const TINTA = '#17202b';
const SUAVE = '#5a6675';
const LINEA = '#c9d1da';
const ACERO = '#2b5d8a';
const ROJO = '#c4332b';
const AZUL = '#1f7fc4';
const VERDE = '#1d8a5b';
const AMBAR = '#b7790c';
const SENAL = '#1d6f8a';

const TEXTO_CLASE = {
    1: ['C1', 'Sin fallas', VERDE],
    2: ['C2', 'Solo fallas menores', AMBAR],
    3: ['C3', 'Con fallas críticas', ROJO]
};

// Altura de las letras con subida ("l") y bajada ("p") de DejaVu Sans, en em:
// matplotlib alinea los textos por el borde de una línea "lp".
const SUBIDA = 0.76;
const BAJADA = 0.236;

const dos = n => String(n).padStart(2, '0');

// Número con coma decimal, como se escribe en planta.
const num = (valor, decimales = 2) => Number(valor).toFixed(decimales).replace('.', ',');

// 'YYYY-MM-DD HH:MM:SS' -> 'DD/MM/YYYY  HH:MM:SS'
const fechaHora = t => `${t.slice(8, 10)}/${t.slice(5, 7)}/${t.slice(0, 4)}  ${t.slice(11, 19)}`;

const dato = v => (v === null || v === undefined || String(v).trim() === '') ? '-' : String(v).trim();

const limpio = v => String(v || '').replace(/[^A-Za-z0-9-]+/g, '-');

function nombreArchivoPdf(r) {
    const hora = r.fecha.slice(11, 13) + r.fecha.slice(14, 16);
    return `FLUJO_OP${limpio(r.op)}_CANO${limpio(r.cano)}_${r.fecha.slice(0, 10)}_${hora}_R${r.id}.pdf`;
}

// ---------- Marcas de los ejes (como el AutoLocator de matplotlib) ----------
//
// Hasta 9 divisiones, con pasos de 1, 2, 2.5, 5 y 10 por potencia de diez.
function marcas(minimo, maximo) {

    const NBINS = 9;
    const PASOS = [0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20];

    const dv = Math.abs(maximo - minimo);
    if (!(dv > 0)) return [minimo];

    const escala = Math.pow(10, Math.floor(Math.log10(dv / NBINS)));
    const pasos = PASOS.map(p => p * escala);
    const pasoCrudo = (maximo - minimo) / NBINS;

    let indice = pasos.findIndex(p => p >= pasoCrudo);
    if (indice < 0) indice = pasos.length - 1;

    const tolerancia = dv * 1e-9;
    let marcasFinales = [];

    for (let i = indice; i >= 0; i--) {

        const paso = pasos[i];
        const base = Math.floor(minimo / paso) * paso;
        const bajo = Math.floor((minimo - base) / paso + 1e-9);
        const alto = Math.ceil((maximo - base) / paso - 1e-9);

        marcasFinales = [];
        for (let k = bajo; k <= alto; k++) marcasFinales.push(k * paso + base);

        const visibles = marcasFinales.filter(t => t >= minimo - tolerancia && t <= maximo + tolerancia);
        if (visibles.length >= 2) break;
    }

    return marcasFinales
        .filter(t => t >= minimo - tolerancia && t <= maximo + tolerancia)
        .map(t => Math.abs(t) < tolerancia ? 0 : t);
}

// Decimales que necesitan todas las marcas (0 para 0, 50, 100...; 1 para 0.5, 1.0...)
function textoMarcas(lista) {
    let decimales = 0;
    for (const v of lista) {
        for (let d = 0; d <= 4; d++) {
            if (Math.abs(Number(v.toFixed(d)) - v) < 1e-9) { decimales = Math.max(decimales, d); break; }
        }
    }
    return lista.map(v => v.toFixed(decimales));
}

// ---------- Reporte ----------

async function generarPdfReporte(r, usuario) {

    const doc = new PDFDocument({
        size: [ANCHO, ALTO],
        margin: 0,
        info: { Title: `Reporte caño ${r.cano}`, Creator: 'NDT-Inspección' }
    });

    const partes = [];
    doc.on('data', p => partes.push(p));
    const terminado = new Promise((resolve, reject) => {
        doc.on('end', () => resolve(Buffer.concat(partes)));
        doc.on('error', reject);
    });

    doc.registerFont('DV', path.join(FUENTES, 'DejaVuSans.ttf'));
    doc.registerFont('DV-Bold', path.join(FUENTES, 'DejaVuSans-Bold.ttf'));
    doc.registerFont('DV-Oblique', path.join(FUENTES, 'DejaVuSans-Oblique.ttf'));

    const archivo = nombreArchivoPdf(r);
    const ahora = new Date();
    const generado = `${dos(ahora.getDate())}/${dos(ahora.getMonth() + 1)}/${ahora.getFullYear()} ${dos(ahora.getHours())}:${dos(ahora.getMinutes())}`;

    // x, y como fracción de la hoja (y desde abajo); la letra queda con su base en y.
    const X = f => f * ANCHO;
    const Y = f => (1 - f) * ALTO;

    function texto(x, y, cadena, { tam = 8.5, color = TINTA, estilo = 'DV', alinear = 'left' } = {}) {
        doc.font(estilo).fontSize(tam).fillColor(color);
        const ancho = doc.widthOfString(cadena);
        const izquierda = alinear === 'right' ? x - ancho : (alinear === 'center' ? x - ancho / 2 : x);
        doc.text(cadena, izquierda, y - doc._font.ascender / 1000 * tam, { lineBreak: false });
    }

    const textoFig = (xf, yf, cadena, opciones) => texto(X(xf), Y(yf), cadena, opciones);

    function linea(yf, color = LINEA, ancho = 0.6) {
        doc.save().lineWidth(ancho).strokeColor(color)
            .moveTo(X(0.07), Y(yf)).lineTo(X(0.93), Y(yf)).stroke().restore();
    }

    function encabezado(hoja, hojas) {
        const titulo = `Caño ${r.cano}${r.calibracion ? '  (calibración)' : ''}`;
        textoFig(0.07, 0.955, 'REPORTE DE INSPECCIÓN ELECTROMAGNÉTICA', { tam: 8.5, color: ACERO, estilo: 'DV-Bold' });
        textoFig(0.07, 0.925, titulo, { tam: 20, color: TINTA, estilo: 'DV-Bold' });
        textoFig(0.93, 0.955, fechaHora(r.fecha), { tam: 9, color: SUAVE, alinear: 'right' });
        textoFig(0.93, 0.93, `Hoja ${hoja} de ${hojas}`, { tam: 9, color: SUAVE, alinear: 'right' });
        linea(0.912, ACERO, 1.5);
    }

    function pie() {
        linea(0.045);
        textoFig(0.07, 0.028, `NDT-Inspección · generado desde el SCADA por ${usuario || 'el sistema'} el ${generado}`, { tam: 7, color: SUAVE });
        textoFig(0.93, 0.028, archivo, { tam: 7, color: SUAVE, alinear: 'right' });
    }

    function bloque(x, y, titulo, filas, anchoEtiqueta = 0.17) {
        textoFig(x, y, titulo.toUpperCase(), { tam: 7.5, color: ACERO, estilo: 'DV-Bold' });
        filas.forEach(([etiqueta, valor], i) => {
            const yy = y - 0.021 * (i + 1);
            textoFig(x, yy, etiqueta, { tam: 8.5, color: SUAVE });
            textoFig(x + anchoEtiqueta, yy, valor, { tam: 8.5, color: TINTA });
        });
        return y - 0.021 * (filas.length + 1);
    }

    function datosOrden(y) {
        const izquierda = [
            ['Orden de producción', dato(r.op)],
            ['Cliente / diseño', dato(r.orden.clienteDiseno)],
            ['Lote', dato(r.orden.lote)],
            ['Especificación', dato(r.orden.especificacion)],
            ['Operador', dato(r.orden.operador)],
            ['Locación', dato(r.orden.locacion)]
        ];
        const derecha = [
            ['Diámetro', dato(r.tuberia.diametro)],
            ['Pared', dato(r.tuberia.pared)],
            ['Grado', dato(r.tuberia.grado)],
            ['Peso', dato(r.tuberia.peso)],
            ['Conexiones', dato(r.tuberia.conexiones)],
            ['Rango', dato(r.tuberia.rango)]
        ];
        const fin1 = bloque(0.07, y, 'Orden', izquierda);
        const fin2 = bloque(0.53, y, 'Tubería', derecha, 0.11);
        return Math.min(fin1, fin2);
    }

    function resultado(y) {
        const [codigo, descripcion, color] = TEXTO_CLASE[r.clase] || ['C?', '', TINTA];
        textoFig(0.07, y, 'RESULTADO', { tam: 7.5, color: ACERO, estilo: 'DV-Bold' });
        textoFig(0.07, y - 0.05, codigo, { tam: 34, color, estilo: 'DV-Bold' });
        textoFig(0.07, y - 0.068, descripcion, { tam: 9, color, estilo: 'DV-Bold' });
        const largo = r.largoMm ? `${num(r.largoMm / 1000)} m  (${num(r.largoMm / MM_POR_PIE)} pies)` : '-';
        const filas = [
            ['Largo', largo],
            ['Fallas críticas', String(r.criticas)],
            ['Fallas menores', String(r.menores)],
            ['Señal máxima', r.amplitudMaxima === null ? '-' : num(r.amplitudMaxima, 1)],
            ['Umbrales', `crítico ${num(r.umbralCritico, 1)}  /  menor ${num(r.umbralMenor, 1)}`],
            ['Zonas ciegas', `${num(r.mascaraEntradaMm / 1000)} m al entrar y ${num(r.mascaraSalidaMm / 1000)} m al salir`]
        ];
        filas.forEach(([etiqueta, valor], i) => {
            const yy = y - 0.021 * (i + 1);
            textoFig(0.27, yy, etiqueta, { tam: 8.5, color: SUAVE });
            textoFig(0.45, yy, valor, { tam: 8.5, color: TINTA });
        });
        return y - 0.021 * (filas.length + 1);
    }

    // rect = [izquierda, abajo, ancho, alto] como fracción de la hoja
    function grafico(rect) {

        const izq = X(rect[0]);
        const ancho = rect[2] * ANCHO;
        const alto = rect[3] * ALTO;
        const arriba = Y(rect[1] + rect[3]);
        const abajo = arriba + alto;

        const largoM = (r.largoMm || (r.traza.length ? Math.max(...r.traza.map(p => p[0])) : 1000)) / 1000;
        const techo = Math.max(r.umbralCritico * 1.4, ...r.traza.map(p => p[1] * 1.1));

        const px = m => izq + m / largoM * ancho;
        const py = a => abajo - a / techo * alto;

        const marcasX = marcas(0, largoM);
        const marcasY = marcas(0, techo);
        const marcasPies = marcas(0, largoM * 1000 / MM_POR_PIE);

        // zonas ciegas
        doc.save().rect(izq, arriba, ancho, alto).clip();
        doc.fillColor(LINEA).fillOpacity(0.45);
        doc.rect(px(0), arriba, px(r.mascaraEntradaMm / 1000) - px(0), alto).fill();
        doc.rect(px(largoM - r.mascaraSalidaMm / 1000), arriba, px(largoM) - px(largoM - r.mascaraSalidaMm / 1000), alto).fill();
        doc.restore();

        // cuadrícula
        doc.save().lineWidth(0.4).strokeColor(LINEA).strokeOpacity(0.7);
        marcasX.forEach(m => doc.moveTo(px(m), arriba).lineTo(px(m), abajo).stroke());
        marcasY.forEach(a => doc.moveTo(izq, py(a)).lineTo(izq + ancho, py(a)).stroke());
        doc.restore();

        // umbrales, traza y fallas (recortados al gráfico)
        doc.save().rect(izq, arriba, ancho, alto).clip();

        [[r.umbralCritico, ROJO], [r.umbralMenor, AZUL]].forEach(([valor, color]) => {
            doc.save().lineWidth(0.9).strokeColor(color).dash(3.7 * 0.9, { space: 1.6 * 0.9 })
                .moveTo(izq, py(valor)).lineTo(izq + ancho, py(valor)).stroke().restore();
        });

        if (r.traza.length) {
            doc.save().lineWidth(0.8).strokeColor(SENAL).lineJoin('round');
            r.traza.forEach(([mm, amplitud], i) => {
                if (i === 0) doc.moveTo(px(mm / 1000), py(amplitud));
                else doc.lineTo(px(mm / 1000), py(amplitud));
            });
            doc.stroke().restore();
        }

        r.fallas.forEach(f => {
            const x = px(f.mm / 1000), y = py(f.amplitud);
            const color = f.nivel === 'critica' ? ROJO : AZUL;
            doc.save().fillColor(color).strokeColor(color).lineWidth(1).lineJoin('miter')
                .moveTo(x, y + 2.5).lineTo(x - 2.5, y - 2.5).lineTo(x + 2.5, y - 2.5).closePath().fillAndStroke().restore();
        });

        doc.restore();

        // bordes: izquierdo e inferior suaves; arriba, el del eje en pies
        doc.save().lineWidth(0.8).strokeColor(LINEA)
            .moveTo(izq, arriba).lineTo(izq, abajo).lineTo(izq + ancho, abajo).stroke().restore();
        doc.save().lineWidth(0.8).strokeColor('#000000')
            .moveTo(izq, arriba).lineTo(izq + ancho, arriba).stroke().restore();

        // marcas y números
        const LARGO_MARCA = 3.5, SEPARACION = 3.5;
        doc.save().lineWidth(0.8).strokeColor(SUAVE);
        marcasX.forEach(m => doc.moveTo(px(m), abajo).lineTo(px(m), abajo + LARGO_MARCA).stroke());
        marcasY.forEach(a => doc.moveTo(izq, py(a)).lineTo(izq - LARGO_MARCA, py(a)).stroke());
        marcasPies.forEach(p => {
            const x = px(p * MM_POR_PIE / 1000);
            doc.moveTo(x, arriba).lineTo(x, arriba - LARGO_MARCA).stroke();
        });
        doc.restore();

        const baseX = abajo + LARGO_MARCA + SEPARACION + SUBIDA * 7.5;
        textoMarcas(marcasX).forEach((t, i) => texto(px(marcasX[i]), baseX, t, { tam: 7.5, color: SUAVE, alinear: 'center' }));

        textoMarcas(marcasY).forEach((t, i) =>
            texto(izq - LARGO_MARCA - SEPARACION, py(marcasY[i]) + SUBIDA * 7.5 / 2, t, { tam: 7.5, color: SUAVE, alinear: 'right' }));

        const baseArriba = arriba - LARGO_MARCA - SEPARACION - BAJADA * 7;
        textoMarcas(marcasPies).forEach((t, i) =>
            texto(px(marcasPies[i] * MM_POR_PIE / 1000), baseArriba, t, { tam: 7, color: SUAVE, alinear: 'center' }));

        // títulos de los ejes
        const baseTituloX = baseX + BAJADA * 7.5 + 4 + SUBIDA * 8;
        texto(izq + ancho / 2, baseTituloX, 'Posición desde la punta (m)', { tam: 8, color: SUAVE, alinear: 'center' });

        texto(izq + ancho / 2, baseArriba - 6.97 - 4 - BAJADA * 7.5, 'pies', { tam: 7.5, color: SUAVE, alinear: 'center' });

        const anchoMarcaY = Math.max(...textoMarcas(marcasY).map(t => { doc.font('DV').fontSize(7.5); return doc.widthOfString(t); }));
        const baseTituloY = izq - LARGO_MARCA - SEPARACION - anchoMarcaY - 4 - BAJADA * 8;
        doc.save();
        doc.rotate(-90, { origin: [baseTituloY, arriba + alto / 2] });
        texto(baseTituloY, arriba + alto / 2, 'Señal TDS', { tam: 8, color: SUAVE, alinear: 'center' });
        doc.restore();

        // el nombre de cada línea de umbral, afuera del gráfico y a su altura
        [[r.umbralCritico, ROJO, 'crítico'], [r.umbralMenor, AZUL, 'menor']].forEach(([valor, color, nombre]) =>
            texto(izq + ancho * 1.008, py(valor) + 0.262 * 7, nombre, { tam: 7, color }));
    }

    function tablaFallas(filas, yInicio, desdeNumero, filasPorColumna) {
        const titulos = ['N.º', 'Metros', 'Pies', 'Señal', 'Nivel'];
        const mitades = filas.length > filasPorColumna ? MITADES : MITADES.slice(0, 1);

        mitades.forEach(x0 => titulos.forEach((t, k) =>
            textoFig(x0 + COLUMNAS_MITAD[k], yInicio, t.toUpperCase(), { tam: 6.5, color: SUAVE, estilo: 'DV-Bold' })));
        linea(yInicio - 0.006);

        filas.forEach((f, i) => {
            const x0 = MITADES[Math.floor(i / filasPorColumna)];
            const yy = yInicio - ALTO_FILA * (i % filasPorColumna + 1);
            const critica = f.nivel === 'critica';
            const valores = [String(desdeNumero + i), num(f.mm / 1000), num(f.mm / MM_POR_PIE), num(f.amplitud, 1), critica ? 'Crítica' : 'Menor'];
            valores.forEach((v, k) => {
                const color = k === valores.length - 1 ? (critica ? ROJO : AZUL) : TINTA;
                textoFig(x0 + COLUMNAS_MITAD[k], yy, v, { tam: 8.5, color });
            });
        });
    }

    const filasQueEntran = yTitulos => Math.max(1, Math.floor((yTitulos - PISO_TABLA) / ALTO_FILA));

    // ----- primera hoja: datos, resultado, gráfico y las fallas que entren -----
    const fallas = r.fallas;

    let y = datosOrden(0.885);
    linea(y + 0.008);
    y = resultado(y - 0.012);
    textoFig(0.07, y - 0.004, 'GRÁFICO DEL CAÑO', { tam: 7.5, color: ACERO, estilo: 'DV-Bold' });

    const altoGrafico = 0.22;
    grafico([0.1, y - 0.045 - altoGrafico, 0.83, altoGrafico]);
    y = y - 0.045 - altoGrafico - 0.065;

    textoFig(0.07, y, `FALLAS (${fallas.length})  ·  POSICIÓN DESDE LA PUNTA DEL CAÑO`, { tam: 7.5, color: ACERO, estilo: 'DV-Bold' });

    const yTabla = y - 0.022;
    let filas1 = filasQueEntran(yTabla);
    if (fallas.length > 2 * filas1) filas1 -= 1;     // lugar para "Sigue en la hoja 2"
    const enPrimera = 2 * filas1;
    const resto = fallas.slice(enPrimera);
    const filasN = filasQueEntran(0.86);
    const porHoja = 2 * filasN;
    const hojas = 1 + Math.ceil(resto.length / porHoja);

    encabezado(1, hojas);

    if (fallas.length) {
        tablaFallas(fallas.slice(0, enPrimera), yTabla, 1, filas1);
        if (resto.length) {
            textoFig(0.07, yTabla - ALTO_FILA * (filas1 + 1), 'Sigue en la hoja 2.', { tam: 8, color: SUAVE, estilo: 'DV-Oblique' });
        }
    } else {
        textoFig(0.07, y - 0.025, 'No se detectaron fallas fuera de las zonas ciegas.', { tam: 9, color: TINTA });
    }
    pie();

    // ----- hojas siguientes: el resto de las fallas -----
    for (let h = 0; h < hojas - 1; h++) {
        doc.addPage({ size: [ANCHO, ALTO], margin: 0 });
        encabezado(h + 2, hojas);
        textoFig(0.07, 0.885, 'FALLAS (continuación)  ·  POSICIÓN DESDE LA PUNTA DEL CAÑO', { tam: 7.5, color: ACERO, estilo: 'DV-Bold' });
        tablaFallas(resto.slice(h * porHoja, (h + 1) * porHoja), 0.86, enPrimera + h * porHoja + 1, filasN);
        pie();
    }

    doc.end();
    return terminado;
}

module.exports = { generarPdfReporte, nombreArchivoPdf, marcas };
