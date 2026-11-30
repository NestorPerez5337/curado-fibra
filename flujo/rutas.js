// ======================================================
// VISOR DE FLUJO DISPERSO: RUTAS
// ======================================================
//
// Muestra los reportes de inspección electromagnética de cada caño (los manda
// el programa NDT-Inspección a SQL Server) y genera el PDF de cada uno.
//
// Se monta desde server.js con:
//   require('./flujo/rutas')(app, { requierePermiso, requierePermisoPagina });
//
// Usa el permiso 'visor', el mismo de los otros visores de ensayos. Las
// librerías del gráfico las sirve el Visor PH (/ph-assets/): mismo permiso y
// mismas versiones, así no se copian dos veces.

const path = require('path');
const consultas = require('./consultas');
const { generarPdfReporte, nombreArchivoPdf } = require('./pdf');
const { estaConfigurado, esErrorDeConexion } = require('../ph/sql');

// OP es nvarchar(50) y caño nvarchar(30) en la tabla.
function textoValido(valor, maximo) {
    const v = typeof valor === 'string' ? valor.trim() : '';
    return v.length > 0 && v.length <= maximo ? v : null;
}

const MSG_SIN_CONEXION = 'Sin conexión con la base de ensayos. Avisá al administrador.';

function responderError(res, err) {

    console.error('Visor de flujo disperso:', err.message);

    // ELOGIN = usuario o contraseña incorrectos (para el usuario, también es "sin conexión").
    if (!estaConfigurado() || err.code === 'ELOGIN' || esErrorDeConexion(err)) {
        return res.status(503).json({ error: MSG_SIN_CONEXION });
    }

    // 208 = "Invalid object name": la tabla todavía no existe en la base.
    if (err.number === 208) {
        return res.status(503).json({ error: 'Todavía no hay reportes de flujo disperso: falta crear la tabla en la base (script sql/ndt_reporte_cano.sql). Avisá al administrador.' });
    }

    // 229 = permiso denegado: la cuenta de lectura no puede hacer SELECT sobre la tabla.
    if (err.number === 229) {
        return res.status(503).json({ error: 'La cuenta de lectura de la base no tiene permiso sobre la tabla de flujo disperso. Avisá al administrador.' });
    }

    res.status(500).json({ error: 'Error consultando los reportes de flujo disperso' });
}

module.exports = function montarVisorFlujo(app, { requierePermiso, requierePermisoPagina }) {

    const permiso = requierePermiso('visor');

    app.get('/visor-flujo', requierePermisoPagina('visor'), (req, res) => {
        res.sendFile(path.join(__dirname, '..', 'protegido', 'visor-flujo.html'));
    });

    app.get('/api/flujo/ops', permiso, async (req, res) => {
        try {
            res.json(await consultas.listarOps());
        } catch (err) {
            responderError(res, err);
        }
    });

    app.get('/api/flujo/canos', permiso, async (req, res) => {

        const op = textoValido(req.query.op, 50);
        if (!op) return res.status(400).json({ error: 'Falta la OP' });

        try {
            res.json(await consultas.listarCanos(op));
        } catch (err) {
            responderError(res, err);
        }
    });

    app.get('/api/flujo/reportes', permiso, async (req, res) => {

        const op = textoValido(req.query.op, 50);
        const cano = textoValido(req.query.cano, 30);
        if (!op || !cano) return res.status(400).json({ error: 'Faltan la OP o el caño' });

        try {
            res.json(await consultas.listarReportes(op, cano));
        } catch (err) {
            responderError(res, err);
        }
    });

    // Reporte completo (con la traza del gráfico y la lista de fallas)
    async function cargarReporte(req, res) {

        if (!/^\d{1,15}$/.test(req.params.id)) {
            res.status(400).json({ error: 'Reporte inválido' });
            return null;
        }

        const reporte = await consultas.obtenerReporte(parseInt(req.params.id, 10));

        if (!reporte) {
            res.status(404).json({ error: 'No existe ese reporte' });
            return null;
        }

        return reporte;
    }

    app.get('/api/flujo/reportes/:id', permiso, async (req, res) => {
        try {
            const reporte = await cargarReporte(req, res);
            if (reporte) res.json(reporte);
        } catch (err) {
            responderError(res, err);
        }
    });

    app.get('/api/flujo/reportes/:id/pdf', permiso, async (req, res) => {
        try {
            const reporte = await cargarReporte(req, res);
            if (!reporte) return;

            const pdf = await generarPdfReporte(reporte, req.usuario.usuario);

            // "inline": se abre en el visor de PDF del navegador. Una descarga
            // forzada ("attachment") la bloquean Chrome/Edge/Brave porque la
            // app corre en http://. El nombre igual se usa al guardarlo.
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `inline; filename="${nombreArchivoPdf(reporte)}"`);
            res.send(pdf);
        } catch (err) {
            responderError(res, err);
        }
    });
};
