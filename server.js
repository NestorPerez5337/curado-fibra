require('dotenv').config();

const express = require('express');
const session = require('express-session');
const path = require('path');
const Modbus = require('jsmodbus');
const net = require('net');
const sqlite3 = require('sqlite3').verbose();
const crypto = require('crypto');

const fs = require('fs');

const app = express();

const PORT = process.env.PORT || 3000;


app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

app.use(express.static(path.join(__dirname, 'public')));

app.set('trust proxy', 1);

// No avisar con qué está hecho el servidor en cada respuesta ("X-Powered-By: Express").
app.disable('x-powered-by');

// ======================================================
// ESTADO DEL SISTEMA: MEDICIÓN
// ======================================================
// Empieza a medir memoria/CPU y a guardar los últimos errores lo antes
// posible, así también queda registrado lo que falle durante el arranque.
// El panel (solo admin) se monta al final de este archivo; código en ./estado.

require('./estado/sistema').iniciar();

// ======================================================
// MANEJO GLOBAL DE ERRORES
// ======================================================

process.on('uncaughtException', err => {
    console.error('ERROR GLOBAL:', err);
});

process.on('unhandledRejection', err => {
    console.error('PROMESA FALLIDA:', err);
});

// ======================================================
// SESIONES
// ======================================================

// La sesión dura como máximo 2 horas desde que se inicia sesión
// (no se renueva con la actividad: pasadas las 2hs hay que volver a
// loguearse aunque se haya estado usando el sistema todo ese tiempo).
const SESION_DURACION_MS = 2 * 60 * 60 * 1000;

// Si falta SESSION_SECRET en el entorno, generamos uno al azar en vez de
// usar un valor fijo (que quedaría visible en el propio repositorio, que
// es público). Con esto el sistema sigue arrancando igual, solo que el
// secreto cambia en cada arranque. En producción se carga en Portainer
// (Stacks -> curado-fibra -> Environment variables).
if (!process.env.SESSION_SECRET) {
    console.warn(
        '⚠️ No está seteada la variable de entorno SESSION_SECRET. ' +
        'Se generó una al azar solo para esta ejecución (las sesiones no van a sobrevivir a un reinicio).'
    );
}
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

app.use(session({
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    rolling: false,
    cookie: {
        maxAge: SESION_DURACION_MS,
        secure: false,
        httpOnly: true,
        sameSite: 'lax'
    }
}));

// ======================================================
// CONFIGURACIÓN PLCs
// ======================================================

const CONFIG_PLCS = {
    1: {
        ip: '10.10.104.46',
        puerto: 502,
        mapa: {
            canal1: { t1: 904, t2: 905, t3: 906, t4: 907, t5: 908, t6: 909, t7: 970, t8: 911, t9: 912, t10: 913, t11: 914, t12: 915, t13: 916, ti: 944, tp: 945, td: 946, pot_macho: 919, pot_hembra: 920, te: 972 },
            canal2: { t1: 921, t2: 922, t3: 923, t4: 924, t5: 925, t6: 926, t7: 927, t8: 928, t9: 929, t10: 930, t11: 931, t12: 932, t13: 933, ti: 947, tp: 948, td: 949, pot_macho: 936, pot_hembra: 937, te: 973 }
        }
    },

    2: {
        ip: '10.10.104.47',
        puerto: 502,
        mapa: {
            canal1: { t1: 904, t2: 905, t3: 906, t4: 907, t5: 908, t6: 909, t7: 970, t8: 911, t9: 912, t10: 913, t11: 914, t12: 915, t13: 916, ti: 944, tp: 945, td: 946, pot_macho: 919, pot_hembra: 920, te: 70 },
            canal2: { t1: 921, t2: 922, t3: 923, t4: 924, t5: 925, t6: 926, t7: 927, t8: 928, t9: 929, t10: 930, t11: 931, t12: 932, t13: 933, ti: 947, tp: 948, td: 949, pot_macho: 936, pot_hembra: 937, te: 71 }
        }
    },

    3: {
        ip: '10.10.104.47',
        puerto: 502,
        mapa: {
            canal1: { t1: 5010, t2: 5011, t3: 5012, t4: 5013, t5: 5014, t6: 5015, t7: 5016, t8: 5017, t9: 5018, t10: 5019, t11: 5020, t12: 5021, t13: 5022, ti: 5350, tp: 5351, td: 5352, pot_macho: 2216, pot_hembra: 2217, te: 72 },
            canal2: { t1: 5030, t2: 5031, t3: 5032, t4: 5033, t5: 5034, t6: 5035, t7: 5036, t8: 5037, t9: 5038, t10: 5039, t11: 5040, t12: 5041, t13: 5042, ti: 5353, tp: 5354, td: 5355, pot_macho: 2237, pot_hembra: 2236, te: 73 }
        }
    },

    4: {
        ip: '10.10.104.47',
        puerto: 502,
        mapa: {
            canal1: { t1: 10, t2: 11, t3: 12, t4: 13, t5: 14, t6: 15, t7: 16, t8: 17, t9: 18, t10: 19, t11: 20, t12: 21, t13: 22, ti: 350, tp: 351, td: 352, pot_macho: 29, pot_hembra: 28, te: 74 },
            canal2: { t1: 30, t2: 31, t3: 32, t4: 33, t5: 34, t6: 35, t7: 36, t8: 37, t9: 38, t10: 39, t11: 40, t12: 41, t13: 42, ti: 353, tp: 354, td: 355, pot_macho: 46, pot_hembra: 45, te: 75 }
        }
    },

    5: {
        ip: '10.10.104.47',
        puerto: 502,
        mapa: {
            canal1: { t1: 90, t2: 91, t3: 92, t4: 93, t5: 94, t6: 95, t7: 96, t8: 97, t9: 98, t10: 99, t11: 100, t12: 101, t13: 102, ti: 364, tp: 365, td: 366, pot_macho: 107, pot_hembra: 106, te: 76 },
            canal2: { t1: 110, t2: 111, t3: 112, t4: 113, t5: 114, t6: 115, t7: 116, t8: 117, t9: 118, t10: 119, t11: 120, t12: 121, t13: 122, ti: 367, tp: 368, td: 369, pot_macho: 127, pot_hembra: 126, te: 77 }
        }
    },

    6: {
        ip: '10.10.104.48',
        puerto: 502,
        mapa: {
            canal1: { t1: 1512, t2: 1513, t3: 1514, t4: 1515, t5: 1516, t6: 1517, t7: 1518, t8: 1519, t9: 1520, t10: 1521, t11: 1522, t12: 1523, t13: 1524, ti: 1526, tp: 1527, td: 1528, pot_macho: 1530, pot_hembra: 1529, te: 50 },
            canal2: { t1: 1531, t2: 1532, t3: 1533, t4: 1534, t5: 1535, t6: 1536, t7: 1537, t8: 1538, t9: 1539, t10: 1540, t11: 1541, t12: 1542, t13: 1543, ti: 1545, tp: 1546, td: 1547, pot_macho: 1549, pot_hembra: 1548, te: 51 }
        }
    }
};

// ======================================================
// SQLITE
// ======================================================

if (!fs.existsSync('./data')) {
    fs.mkdirSync('./data');
}
if (!fs.existsSync('./pdfs')) {
    fs.mkdirSync('./pdfs');
}
if (!fs.existsSync('./backups')) {
    fs.mkdirSync('./backups');
}
if (!fs.existsSync('./backups/pdfs')) {
    fs.mkdirSync('./backups/pdfs');
}
const db = new sqlite3.Database('./data/recetas.db');

db.serialize(() => {

    db.run(`
        CREATE TABLE IF NOT EXISTS recetas (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            nombre TEXT,
            valores TEXT,
            fecha DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS ensayos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            op TEXT,
            cano TEXT,
            archivo TEXT,
            fecha DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS usuarios (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            usuario TEXT UNIQUE NOT NULL,
            salt TEXT NOT NULL,
            hash TEXT NOT NULL,
            es_admin INTEGER NOT NULL DEFAULT 0,
            perm_devanadoras INTEGER NOT NULL DEFAULT 0,
            perm_horometros INTEGER NOT NULL DEFAULT 0,
            perm_visor INTEGER NOT NULL DEFAULT 0,
            perm_compresores INTEGER NOT NULL DEFAULT 0,
            perm_energia INTEGER NOT NULL DEFAULT 0,
            fecha DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    // Migración: si la tabla usuarios ya existía de una versión anterior
    // (sin alguna de las columnas de permisos más nuevas), la agregamos ahora.
    db.all(`PRAGMA table_info(usuarios)`, [], (err, columnas) => {

        if (err) {
            console.error('Error leyendo esquema de usuarios:', err);
            return;
        }

        ['perm_compresores', 'perm_energia'].forEach(columna => {

            const tieneColumna =
                columnas.some(c => c.name === columna);

            if (tieneColumna) {
                return;
            }

            db.run(
                `ALTER TABLE usuarios ADD COLUMN ${columna} INTEGER NOT NULL DEFAULT 0`,
                err2 => {

                    if (err2) {
                        console.error(`Error migrando columna ${columna}:`, err2);
                        return;
                    }

                    console.log(`Columna ${columna} agregada a usuarios.`);

                    // Los administradores ya existentes quedan con el permiso
                    // marcado (igual tienen acceso total por ser admin, esto
                    // es solo para que se vea consistente en la pantalla).
                    db.run(`UPDATE usuarios SET ${columna} = 1 WHERE es_admin = 1`);
                }
            );
        });
    });

    // Si todavía no existe ningún administrador, creamos uno inicial con
    // ADMIN_USER / ADMIN_PASS del entorno. No hay contraseña por defecto
    // (el repositorio es público: cualquiera conocería "1234"). Si falta
    // ADMIN_PASS se genera una al azar y se muestra una sola vez en el log.
    db.get(
        `SELECT COUNT(*) AS total FROM usuarios WHERE es_admin = 1`,
        [],
        (err, row) => {

            if (err) {
                console.error('Error verificando administrador:', err);
                return;
            }

            if (row.total > 0) {
                return;
            }

            const usuarioAdmin = process.env.ADMIN_USER || 'admin';
            const passConfigurada = Boolean(process.env.ADMIN_PASS);
            const passAdmin = process.env.ADMIN_PASS || crypto.randomBytes(12).toString('base64url');
            const { salt, hash } = hashearPassword(passAdmin);

            db.run(
                `INSERT INTO usuarios
                    (usuario, salt, hash, es_admin, perm_devanadoras, perm_horometros, perm_visor, perm_compresores, perm_energia)
                 VALUES (?, ?, ?, 1, 1, 1, 1, 1, 1)`,
                [usuarioAdmin, salt, hash],
                err2 => {

                    if (err2) {
                        console.error('Error creando administrador inicial:', err2);
                        return;
                    }

                    console.log(`Usuario administrador inicial creado: ${usuarioAdmin}`);

                    if (!passConfigurada) {
                        // console.log y no warn/error a propósito: el panel de Estado
                        // copia lo que sale por esas dos y la clave no debe quedar ahí.
                        console.log(`Contraseña inicial de "${usuarioAdmin}" (se muestra una sola vez; cambiarla desde Administración): ${passAdmin}`);
                    }
                }
            );
        }
    );

    // ======================================================
    // TABLAS: PROGRAMACIÓN DE COMPRESORES
    // ======================================================

    db.run(`
        CREATE TABLE IF NOT EXISTS compresores (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            nombre TEXT NOT NULL,
            ip TEXT,
            puerto INTEGER DEFAULT 502,
            marca TEXT,
            hora_apagado TEXT,
            hora_encendido TEXT,
            coil_marcha INTEGER,
            coil_estado INTEGER,
            activo INTEGER NOT NULL DEFAULT 1,
            fecha DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    // Migración: agregar a compresores las columnas de encendido programado,
    // dirección del coil Modbus de comando (marcha/paro) y dirección del
    // coil de estado (lectura del contacto de "marcha" real del compresor,
    // para mostrar en pantalla si está encendido) si la tabla ya existía
    // de una versión anterior sin ellas.
    db.all(`PRAGMA table_info(compresores)`, [], (err, columnas) => {

        if (err) {
            console.error('Error leyendo esquema de compresores:', err);
            return;
        }

        if (!columnas.some(c => c.name === 'hora_encendido')) {
            db.run(`ALTER TABLE compresores ADD COLUMN hora_encendido TEXT`, err2 => {
                if (err2) console.error('Error migrando columna hora_encendido:', err2);
                else console.log('Columna hora_encendido agregada a compresores.');
            });
        }

        if (!columnas.some(c => c.name === 'coil_marcha')) {
            db.run(`ALTER TABLE compresores ADD COLUMN coil_marcha INTEGER`, err2 => {
                if (err2) console.error('Error migrando columna coil_marcha:', err2);
                else console.log('Columna coil_marcha agregada a compresores.');
            });
        }

        if (!columnas.some(c => c.name === 'coil_estado')) {
            db.run(`ALTER TABLE compresores ADD COLUMN coil_estado INTEGER`, err2 => {
                if (err2) console.error('Error migrando columna coil_estado:', err2);
                else console.log('Columna coil_estado agregada a compresores.');
            });
        }
    });

    db.run(`
        CREATE TABLE IF NOT EXISTS compresores_config (
            clave TEXT PRIMARY KEY,
            valor TEXT
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS compresores_excepciones (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            compresor_id INTEGER NOT NULL,
            fecha TEXT NOT NULL,
            hora_apagado TEXT,
            hora_encendido TEXT,
            UNIQUE(compresor_id, fecha)
        )
    `);

    // Migración: agregar hora_encendido a las excepciones de calendario
    // si la tabla ya existía de una versión anterior sin esa columna.
    db.all(`PRAGMA table_info(compresores_excepciones)`, [], (err, columnas) => {

        if (err) {
            console.error('Error leyendo esquema de compresores_excepciones:', err);
            return;
        }

        if (!columnas.some(c => c.name === 'hora_encendido')) {
            db.run(`ALTER TABLE compresores_excepciones ADD COLUMN hora_encendido TEXT`, err2 => {
                if (err2) console.error('Error migrando columna hora_encendido en excepciones:', err2);
                else console.log('Columna hora_encendido agregada a compresores_excepciones.');
            });
        }
    });

    db.run(`
        CREATE TABLE IF NOT EXISTS compresores_eventos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            compresor_id INTEGER NOT NULL,
            tipo TEXT NOT NULL,
            origen TEXT NOT NULL,
            fecha_hora DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    // ======================================================
    // TABLA: LOG DE CAMBIOS (auditoría)
    // ======================================================

    db.run(`
        CREATE TABLE IF NOT EXISTS log_cambios (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            usuario_id INTEGER,
            usuario TEXT NOT NULL,
            modulo TEXT NOT NULL,
            accion TEXT NOT NULL,
            detalle TEXT,
            fecha_hora DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

});

// ======================================================
// BACKUPS AUTOMÁTICOS
// ======================================================
// Guardan una copia de las bases (recetas_*.db y la del Monitor de
// Variables, monitor_*.db) y de los PDFs en un volumen aparte
// (backups_curado_fibra) para que, aunque algo le pase a los volumes
// principales en una actualización, haya de dónde recuperar los datos.
// Se generan solos cada 6 horas y también se pueden disparar a mano
// (y descargar) desde la pantalla de Administración.

const monitorAlmacen = require('./monitor/almacen');

const BACKUPS_A_CONSERVAR = 28; // ~7 días si corre cada 6hs

// Cada base se rota por separado: siempre quedan los últimos
// BACKUPS_A_CONSERVAR de cada una.
const PREFIJOS_BACKUP_DB = ['recetas_', 'monitor_'];

// La rotación nunca tira abajo el backup: si un archivo viejo no se puede
// borrar, queda el aviso y se sigue con los demás.
function rotarBackups(prefijo) {

    const carpeta = path.join(__dirname, 'backups');

    let archivos;

    try {
        archivos = fs.readdirSync(carpeta)
            .filter(n => n.startsWith(prefijo) && n.endsWith('.db'))
            .sort();
    } catch (err) {
        console.error(`Error borrando backups viejos (${prefijo}...): no se pudo leer la carpeta de backups:`, err.message);
        return;
    }

    while (archivos.length > BACKUPS_A_CONSERVAR) {

        const nombre = archivos.shift();

        try {
            fs.unlinkSync(path.join(carpeta, nombre));
        } catch (err) {
            console.error(`Error borrando backups viejos: no se pudo borrar ${nombre}:`, err.message);
        }
    }
}

function timestampBackup() {

    const d = new Date();

    return (
        d.getFullYear() +
        String(d.getMonth() + 1).padStart(2, '0') +
        String(d.getDate()).padStart(2, '0') +
        '_' +
        String(d.getHours()).padStart(2, '0') +
        String(d.getMinutes()).padStart(2, '0') +
        String(d.getSeconds()).padStart(2, '0')
    );
}

// El nombre lleva el segundo en que se hizo. Si ya hay un backup de ese mismo
// segundo (dos pedidos casi juntos), se le agrega _02, _03... para no pisarlo
// ni fallar (VACUUM INTO exige que el archivo no exista). "_02" ordena después
// del nombre sin sufijo, así que la rotación sigue borrando siempre los más viejos.
function nombresDeBackupLibres() {

    const carpeta = path.join(__dirname, 'backups');
    const sello = timestampBackup();

    for (let n = 1; n <= 99; n++) {

        const sufijo = n === 1 ? '' : `_${String(n).padStart(2, '0')}`;
        const nombreDb = `recetas_${sello}${sufijo}.db`;
        const nombreMonitor = `monitor_${sello}${sufijo}.db`;

        if (!fs.existsSync(path.join(carpeta, nombreDb)) && !fs.existsSync(path.join(carpeta, nombreMonitor))) {
            return { nombreDb, nombreMonitor };
        }
    }

    throw new Error(`Ya hay 99 backups del mismo segundo (${sello})`);
}

function quitarArchivo(ruta) {

    try {
        fs.rmSync(ruta, { force: true });
    } catch {
        // no se pudo borrar: se queda como está
    }
}

// Copiamos al backup los PDFs que todavía no estén ahí (los PDFs no cambian
// una vez generados, así que no hace falta volver a copiar los que ya están).
// Cada archivo va por su cuenta: uno que falle no deja sin copiar a los demás,
// y se copia con un nombre ".parcial" que recién se renombra al terminar, así
// un corte a la mitad no deja un PDF truncado que después se dé por copiado.
async function copiarPdfsAlBackup() {

    const origen = path.join(__dirname, 'pdfs');
    const destino = path.join(__dirname, 'backups', 'pdfs');
    const resultado = { copiados: 0, fallidos: [], error: null };

    const existe = ruta => fs.promises.access(ruta).then(() => true, () => false);

    let entradas;

    try {

        await fs.promises.mkdir(destino, { recursive: true });

        // restos de una copia que quedó a medias en una vuelta anterior
        for (const nombre of await fs.promises.readdir(destino)) {
            if (nombre.endsWith('.parcial')) {
                await fs.promises.rm(path.join(destino, nombre), { force: true }).catch(() => {});
            }
        }

        entradas = await fs.promises.readdir(origen, { withFileTypes: true });

    } catch (err) {
        resultado.error = err;
        return resultado;
    }

    for (const entrada of entradas) {

        // una subcarpeta no es un PDF
        if (!entrada.isFile()) {
            continue;
        }

        const rutaDestino = path.join(destino, entrada.name);
        const rutaParcial = rutaDestino + '.parcial';

        try {

            if (await existe(rutaDestino)) {
                continue;
            }

            await fs.promises.copyFile(path.join(origen, entrada.name), rutaParcial);
            await fs.promises.rename(rutaParcial, rutaDestino);

            resultado.copiados++;

        } catch (err) {

            resultado.fallidos.push({ nombre: entrada.name, motivo: err.message });
            await fs.promises.rm(rutaParcial, { force: true }).catch(() => {});
        }
    }

    return resultado;
}

async function hacerBackupAhora() {

    const { nombreDb, nombreMonitor } = nombresDeBackupLibres();
    const rutaDb = path.join(__dirname, 'backups', nombreDb);
    const rutaMonitor = path.join(__dirname, 'backups', nombreMonitor);

    try {

        // VACUUM INTO genera una copia consistente de la base aunque
        // esté siendo usada en simultáneo, a diferencia de copiar el
        // archivo .db directamente.
        try {

            await new Promise((resolve, reject) => {
                db.run(`VACUUM INTO ?`, [rutaDb], err => (err ? reject(err) : resolve()));
            });

        } catch (err) {

            console.error('Error haciendo backup de la base:', err);

            // El nombre es nuevo: si quedó un archivo a medias es de este
            // intento, y no puede figurar como un backup bueno.
            quitarArchivo(rutaDb);

            throw err;
        }

        const advertencias = [];

        // Base del Monitor de Variables. Si falla no se tira abajo el
        // backup: la base principal ya quedó guardada, se deja el
        // error en el log y se informa en el resultado.
        let monitorGuardado = true;

        try {
            await monitorAlmacen.respaldar(rutaMonitor);
        } catch (errMonitor) {

            monitorGuardado = false;
            console.error('Error haciendo backup de la base del monitor:', errMonitor);
            advertencias.push('No se pudo guardar la copia de la base del Monitor de Variables.');

            // Si quedó un archivo a medias lo sacamos para que no figure
            // como un backup bueno.
            quitarArchivo(rutaMonitor);
        }

        // Un problema con los PDFs no invalida el backup: la base ya quedó guardada.
        const pdfs = await copiarPdfsAlBackup();

        if (pdfs.error) {

            console.error(`Error copiando PDFs al backup: no se pudo leer la carpeta de PDFs (${pdfs.error.message}). La base sí quedó guardada.`);
            advertencias.push('No se pudo leer la carpeta de PDFs, así que no se copiaron.');

        } else if (pdfs.fallidos.length > 0) {

            const intentados = pdfs.copiados + pdfs.fallidos.length;
            const primero = pdfs.fallidos[0];

            console.error(
                `Error copiando PDFs al backup: no se pudieron copiar ${pdfs.fallidos.length} de ${intentados} PDF ` +
                `(por ejemplo "${primero.nombre}": ${primero.motivo}). La base sí quedó guardada.`
            );
            advertencias.push(`No se pudieron copiar ${pdfs.fallidos.length} PDF.`);
        }

        console.log(
            `Backup generado: ${nombreDb}` +
            (monitorGuardado ? ` y ${nombreMonitor}` : ' (sin la base del monitor)') +
            ` (${pdfs.copiados} PDF nuevos copiados)`
        );

        return {
            nombreDb,
            nombreMonitor: monitorGuardado ? nombreMonitor : null,
            pdfsCopiados: pdfs.copiados,
            pdfsFallidos: pdfs.fallidos.length,
            advertencias
        };

    } finally {

        // Rotación: nos quedamos solo con los últimos N backups de cada base.
        // Corre siempre, aunque algo de esta vuelta haya fallado: antes solo
        // corría si se habían copiado bien los PDFs, y mientras eso fallaba
        // los backups se acumulaban sin límite.
        PREFIJOS_BACKUP_DB.forEach(rotarBackups);
    }
}

// Un backup a la vez: el automático y uno manual, o dos clics seguidos, no
// se pisan (se hacen uno después del otro).
let colaBackups = Promise.resolve();

function hacerBackup() {

    const turno = colaBackups.then(hacerBackupAhora);

    colaBackups = turno.catch(() => {});

    return turno;
}

// Primer backup a los 30s de arrancar (para no competir con el arranque),
// y después cada 6 horas.
setTimeout(() => hacerBackup().catch(() => {}), 30 * 1000);
setInterval(() => hacerBackup().catch(() => {}), 6 * 60 * 60 * 1000);

// ======================================================
// AUTH
// ======================================================

function hashearPassword(password) {

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(password, salt, 64).toString('hex');

    return { salt, hash };
}

// scrypt en el pool de hilos de Node (con los mismos parámetros que scryptSync,
// así los hashes ya guardados siguen sirviendo). La versión síncrona frenaba
// todo el servidor ~30 ms por cada intento de login.
const scryptAsync = (password, salt) => new Promise((resolver, rechazar) => {
    crypto.scrypt(password, salt, 64, (err, clave) => err ? rechazar(err) : resolver(clave));
});

async function verificarPassword(password, salt, hash) {

    try {

        const hashIntentado = await scryptAsync(password, salt);

        return crypto.timingSafeEqual(
            Buffer.from(hash, 'hex'),
            hashIntentado
        );

    } catch {

        return false;
    }
}

// Registra en el log de auditoría una acción que CAMBIÓ algo (crear,
// editar, eliminar, setear un PLC, etc). Las acciones de solo lectura
// (ver un gráfico, listar algo) nunca deben llamar a esto.
function registrarLog(req, modulo, accion, detalle) {

    const usuario = req.usuario ? req.usuario.usuario : 'desconocido';
    const usuarioId = req.usuario ? req.usuario.id : null;

    db.run(
        `INSERT INTO log_cambios (usuario_id, usuario, modulo, accion, detalle)
         VALUES (?, ?, ?, ?, ?)`,
        [
            usuarioId,
            usuario,
            modulo,
            accion,
            detalle ? JSON.stringify(detalle) : null
        ],
        err => {

            if (err) {
                console.error('Error registrando log de cambios:', err);
            }
        }
    );
}

// Todas las fechas "locales" del programa son de esta zona (no cambia de
// horario en verano desde 2009).
const ZONA_HORARIA = 'America/Argentina/Buenos_Aires';

const formatoPartesEnZona = new Intl.DateTimeFormat('en-US', {
    timeZone: ZONA_HORARIA,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
});

// SQLite graba los DATETIME DEFAULT CURRENT_TIMESTAMP en UTC siempre,
// sin importar el TZ del contenedor. Esto convierte ese string
// ("YYYY-MM-DD HH:MM:SS" en UTC) a la hora local de Argentina antes de
// mandarlo al frontend, que hasta ahora lo mostraba crudo (3hs adelantado).
function fechaUtcALocal(fechaUtcSqlite) {

    if (!fechaUtcSqlite) {
        return fechaUtcSqlite;
    }

    const fechaUtc = new Date(fechaUtcSqlite.replace(' ', 'T') + 'Z');

    return fechaUtc.toLocaleString('es-AR', {
        timeZone: ZONA_HORARIA,
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
}

// Los días que se eligen en pantalla (Registro de Cambios, historial de
// compresores, Horómetros) son días de hora local, pero las fechas se
// guardan en UTC. Comparar date(fecha_hora) con el día elegido corría el
// límite 3 horas: lo ocurrido entre las 21:00 y las 24:00 de un día caía en
// el siguiente. Por eso cada día elegido se convierte a su rango en UTC
// (desde la medianoche local hasta la medianoche local siguiente) y se
// compara contra ese rango.

// Las partes de un instante (ms) vistas en la hora local
function partesEnZona(ms) {

    const partes = {};

    for (const p of formatoPartesEnZona.formatToParts(new Date(ms))) {
        if (p.type !== 'literal') {
            partes[p.type] = Number(p.value);
        }
    }

    return partes;
}

// Hora local menos UTC en ese instante, en ms (-3 horas en Argentina)
function desfaseDeZonaMs(ms) {

    const p = partesEnZona(ms);

    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

// Instante UTC (ms) en que empieza el día a/m/d en la hora local
function inicioDeDiaLocalMs(a, m, d) {

    const nominal = Date.UTC(a, m - 1, d);
    const primero = nominal - desfaseDeZonaMs(nominal);

    // segunda pasada por si el desfase cambia entre la medianoche y ese instante
    return nominal - desfaseDeZonaMs(primero);
}

const aFormatoSqlite = ms => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

// "AAAA-MM-DD" válido (existe en el calendario) -> { a, m, d }, o null
function leerDia(texto) {

    if (typeof texto !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(texto)) {
        return null;
    }

    const [a, m, d] = texto.split('-').map(Number);
    const f = new Date(Date.UTC(a, m - 1, d));

    if (f.getUTCFullYear() !== a || f.getUTCMonth() !== m - 1 || f.getUTCDate() !== d) {
        return null;
    }

    return { a, m, d };
}

// Día local (AAAA-MM-DD) de un instante guardado en UTC
function diaLocalDeFechaUtc(fechaUtcSqlite) {

    const ms = Date.parse(String(fechaUtcSqlite).replace(' ', 'T') + 'Z');

    if (Number.isNaN(ms)) {
        return null;
    }

    const p = partesEnZona(ms);

    return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

// Pasa los días "desde" y "hasta" (cualquiera puede faltar) a un rango en UTC
// para comparar contra las columnas de fecha: fecha >= desdeUtc AND fecha < hastaUtc.
// Devuelve { error } si alguno no es una fecha AAAA-MM-DD válida.
function rangoDeDiasEnUtc(desde, hasta) {

    const rango = { desdeUtc: null, hastaUtc: null, error: null };

    if (desde) {

        const f = leerDia(desde);

        if (!f) {
            return { error: 'La fecha "desde" no es válida (se espera AAAA-MM-DD)' };
        }

        rango.desdeUtc = aFormatoSqlite(inicioDeDiaLocalMs(f.a, f.m, f.d));
    }

    if (hasta) {

        const f = leerDia(hasta);

        if (!f) {
            return { error: 'La fecha "hasta" no es válida (se espera AAAA-MM-DD)' };
        }

        // el día "hasta" entra completo: el límite es la medianoche siguiente
        rango.hastaUtc = aFormatoSqlite(inicioDeDiaLocalMs(f.a, f.m, f.d + 1));
    }

    return rango;
}

function usuarioDesdeFila(fila) {

    return {
        id: fila.id,
        usuario: fila.usuario,
        esAdmin: !!fila.es_admin,
        permisos: {
            devanadoras: !!fila.perm_devanadoras,
            horometros: !!fila.perm_horometros,
            visor: !!fila.perm_visor,
            compresores: !!fila.perm_compresores,
            energia: !!fila.perm_energia
        }
    };
}

// Buscamos el usuario en la base en cada request (en vez de confiar en un
// snapshot guardado en la sesión) para que si un admin le quita permisos
// a alguien, el cambio se aplique de inmediato aunque esa persona ya
// tenga una sesión abierta.
const requiereLogin = (req, res, next) => {

    if (!req.session.usuarioId) {
        return res.status(401).json({ error: 'No autenticado' });
    }

    db.get(
        `SELECT * FROM usuarios WHERE id = ?`,
        [req.session.usuarioId],
        (err, fila) => {

            if (err) {
                console.error(err);
                return res.status(500).send('Error');
            }

            if (!fila) {
                return res.status(401).json({ error: 'No autenticado' });
            }

            req.usuario = usuarioDesdeFila(fila);
            next();
        }
    );
};

const requierePermiso = (permiso) => (req, res, next) => {

    requiereLogin(req, res, () => {

        if (req.usuario.esAdmin || req.usuario.permisos[permiso]) {
            return next();
        }

        res.status(403).json({ error: 'Sin permiso para esta sección' });
    });
};

const requiereAdmin = (req, res, next) => {

    requiereLogin(req, res, () => {

        if (req.usuario.esAdmin) {
            return next();
        }

        res.status(403).json({ error: 'Solo administrador' });
    });
};

// Variantes para rutas de PÁGINA (no de API): si no hay sesión válida
// o falta el permiso, en vez de devolver un JSON de error mandan
// directo al login. Es lo que corresponde cuando alguien navega o
// recarga una URL protegida con la sesión ya vencida (las rutas de
// API siguen devolviendo JSON, que es lo que necesita el fetch()
// del navegador para saber que tiene que redirigir).
function paginaProtegida(chequeoApi) {

    return (req, res, next) => {

        const resFalso = {
            status: () => resFalso,
            json: () => res.redirect('/')
        };

        chequeoApi(req, resFalso, next);
    };
}

const requierePermisoPagina = (permiso) => paginaProtegida(requierePermiso(permiso));
const requiereAdminPagina = paginaProtegida(requiereAdmin);

// ======================================================
// LOGIN
// ======================================================

// ---- Límite de intentos fallidos
// Tres contadores independientes, cada uno con su tope dentro de LOGIN_VENTANA_MS;
// al llegar al tope se bloquea por LOGIN_BLOQUEO_MS (aunque después se escriba la
// contraseña correcta, si no, el bloqueo no frenaría a nadie):
//   usuario + dirección  5   el caso común: alguien que se equivoca o prueba claves
//   usuario              25  desde cualquier dirección. Existe porque el programa se publica
//                            directo (sin proxy) y la dirección IP se puede falsear con
//                            X-Forwarded-For, así que el tope por dirección solo se esquiva.
//   dirección            30  alguien que prueba muchos usuarios distintos
// Los pedidos bloqueados no suman, así que el bloqueo no se alarga solo.
const LOGIN_VENTANA_MS = 10 * 60 * 1000;
const LOGIN_BLOQUEO_MS = 10 * 60 * 1000;
const LOGIN_MAX_USUARIO_Y_DIRECCION = 5;
const LOGIN_MAX_USUARIO = 25;
const LOGIN_MAX_DIRECCION = 30;

// scrypt corre en el pool de hilos de Node (4 por defecto), que comparte con la
// base de datos y los archivos. Con todos los hilos ocupados verificando
// contraseñas, el resto del programa esperaría; este tope deja libre al menos uno.
const LOGIN_SIMULTANEOS_MAX = 3;
let loginsEnCurso = 0;

const LOGIN_LARGO_MAX_USUARIO = 100;

// Para un usuario que no existe se hace igual la cuenta de scrypt contra un
// hash falso: sin esto, el login tardaba ~1 ms con un usuario inexistente y ~30 ms
// con uno real, y esa diferencia delata qué usuarios existen.
const SALT_FALSA = '00'.repeat(16);
const HASH_FALSO = '00'.repeat(64);

const intentosFallidosLogin = new Map();   // clave -> { cuenta, desde, bloqueadoHasta }
const LOGIN_MAX_CLAVES = 20000;

function clavesDeLogin(direccion, usuario) {

    const nombre = usuario.trim().toLowerCase();

    return [
        { clave: `par|${direccion}|${nombre}`, max: LOGIN_MAX_USUARIO_Y_DIRECCION, quien: `con el usuario «${nombre}» desde ${direccion}` },
        { clave: `usuario|${nombre}`, max: LOGIN_MAX_USUARIO, quien: `con el usuario «${nombre}» (desde varias direcciones)` },
        { clave: `direccion|${direccion}`, max: LOGIN_MAX_DIRECCION, quien: `desde ${direccion} (con varios usuarios)` }
    ];
}

// Minutos que faltan para que se libere el bloqueo (0 si no hay ninguno)
function minutosDeBloqueoLogin(claves) {

    const ahora = Date.now();

    let hasta = 0;

    for (const { clave } of claves) {

        const e = intentosFallidosLogin.get(clave);

        if (e && e.bloqueadoHasta > ahora && e.bloqueadoHasta > hasta) {
            hasta = e.bloqueadoHasta;
        }
    }

    return hasta ? Math.ceil((hasta - ahora) / 60000) : 0;
}

function registrarFalloLogin(claves) {

    const ahora = Date.now();

    for (const { clave, max, quien } of claves) {

        let e = intentosFallidosLogin.get(clave);

        if (!e || ahora - e.desde > LOGIN_VENTANA_MS) {

            e = { cuenta: 0, desde: ahora, bloqueadoHasta: 0 };

            intentosFallidosLogin.set(clave, e);

            if (intentosFallidosLogin.size > LOGIN_MAX_CLAVES) {
                intentosFallidosLogin.delete(intentosFallidosLogin.keys().next().value);
            }
        }

        e.cuenta++;

        if (e.cuenta >= max && e.bloqueadoHasta <= ahora) {

            e.bloqueadoHasta = ahora + LOGIN_BLOQUEO_MS;

            console.warn(
                `Login: demasiados intentos fallidos ${quien}: se bloqueó por ${LOGIN_BLOQUEO_MS / 60000} minutos.`
            );
        }
    }
}

// Cuando un administrador le cambia la contraseña a alguien, se le levantan los
// bloqueos: lo típico es un operador que la olvidó, se bloqueó probando y ahora
// tiene la nueva.
function levantarBloqueosDeLogin(usuario) {

    const nombre = String(usuario).trim().toLowerCase();

    for (const clave of [...intentosFallidosLogin.keys()]) {

        if (clave === `usuario|${nombre}` || (clave.startsWith('par|') && clave.endsWith(`|${nombre}`))) {
            intentosFallidosLogin.delete(clave);
        }
    }
}

setInterval(() => {

    const ahora = Date.now();

    for (const [clave, e] of intentosFallidosLogin) {

        if (e.bloqueadoHasta <= ahora && ahora - e.desde > LOGIN_VENTANA_MS) {
            intentosFallidosLogin.delete(clave);
        }
    }

}, 5 * 60 * 1000);

const buscarUsuarioPorNombre = (usuario) => new Promise((resolver, rechazar) => {
    db.get(`SELECT * FROM usuarios WHERE usuario = ?`, [usuario], (err, fila) => err ? rechazar(err) : resolver(fila));
});

app.post('/api/login', async (req, res) => {

    const { user, pass } = req.body || {};

    if (typeof user !== 'string' || typeof pass !== 'string' || user.length > LOGIN_LARGO_MAX_USUARIO) {
        return res.status(401).send('Error');
    }

    const claves = clavesDeLogin(req.ip, user);

    const bloqueo = minutosDeBloqueoLogin(claves);

    if (bloqueo) {
        res.set('Retry-After', String(bloqueo * 60));
        return res.status(429).type('text/plain').send(
            `Demasiados intentos fallidos. Esperá ${bloqueo} minuto${bloqueo === 1 ? '' : 's'} e intentá de nuevo.`
        );
    }

    if (loginsEnCurso >= LOGIN_SIMULTANEOS_MAX) {
        return res.status(503).type('text/plain').send(
            'El servidor está procesando otros inicios de sesión. Probá de nuevo en unos segundos.'
        );
    }

    loginsEnCurso++;

    try {

        const fila = await buscarUsuarioPorNombre(user);

        const correcta = fila
            ? await verificarPassword(pass, fila.salt, fila.hash)
            : await verificarPassword(pass, SALT_FALSA, HASH_FALSO);

        if (!fila || !correcta) {

            registrarFalloLogin(claves);

            const bloqueoNuevo = minutosDeBloqueoLogin(claves);

            if (bloqueoNuevo) {
                res.set('Retry-After', String(bloqueoNuevo * 60));
                return res.status(429).type('text/plain').send(
                    `Demasiados intentos fallidos. Esperá ${bloqueoNuevo} minuto${bloqueoNuevo === 1 ? '' : 's'} e intentá de nuevo.`
                );
            }

            return res.status(401).send('Error');
        }

        // Entró bien: se borra solo el contador de este usuario en esta dirección
        intentosFallidosLogin.delete(claves[0].clave);

        req.session.usuarioId = fila.id;

        res.json({ status: 'ok' });

    } catch (err) {

        console.error(err);

        res.status(500).send('Error');

    } finally {

        loginsEnCurso--;
    }
});

app.post('/api/logout', (req, res) => {

    req.session.destroy(() => {
        res.json({ status: 'ok' });
    });
});

app.get('/api/me', requiereLogin, (req, res) => {

    res.json(req.usuario);
});

// ======================================================
// ADMINISTRACIÓN DE USUARIOS (solo admin)
// ======================================================

app.get('/api/usuarios', requiereAdmin, (req, res) => {

    db.all(
        `SELECT id, usuario, es_admin, perm_devanadoras, perm_horometros, perm_visor, perm_compresores, perm_energia, fecha
         FROM usuarios ORDER BY usuario ASC`,
        [],
        (err, filas) => {

            if (err) {
                console.error(err);
                return res.status(500).send('Error');
            }

            res.json(filas.map(f => ({
                id: f.id,
                usuario: f.usuario,
                esAdmin: !!f.es_admin,
                permisos: {
                    devanadoras: !!f.perm_devanadoras,
                    horometros: !!f.perm_horometros,
                    visor: !!f.perm_visor,
                    compresores: !!f.perm_compresores,
                    energia: !!f.perm_energia
                },
                fecha: f.fecha
            })));
        }
    );
});

app.post('/api/usuarios', requiereAdmin, (req, res) => {

    const { usuario, pass, esAdmin, permisos } = req.body || {};

    if (!usuario || !pass || typeof usuario !== 'string' || typeof pass !== 'string') {
        return res.status(400).send('Usuario y contraseña son obligatorios');
    }

    const { salt, hash } = hashearPassword(pass);

    db.run(
        `INSERT INTO usuarios
            (usuario, salt, hash, es_admin, perm_devanadoras, perm_horometros, perm_visor, perm_compresores, perm_energia)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            usuario,
            salt,
            hash,
            esAdmin ? 1 : 0,
            permisos && permisos.devanadoras ? 1 : 0,
            permisos && permisos.horometros ? 1 : 0,
            permisos && permisos.visor ? 1 : 0,
            permisos && permisos.compresores ? 1 : 0,
            permisos && permisos.energia ? 1 : 0
        ],
        function (err) {

            if (err) {

                if (String(err.message).includes('UNIQUE')) {
                    return res.status(409).send('Ese usuario ya existe');
                }

                console.error(err);
                return res.status(500).send('Error');
            }

            registrarLog(req, 'usuarios', `Creó el usuario "${usuario}"`, {
                esAdmin: !!esAdmin,
                permisos
            });

            res.json({ status: 'ok', id: this.lastID });
        }
    );
});

app.put('/api/usuarios/:id', requiereAdmin, (req, res) => {

    const { pass, esAdmin, permisos } = req.body || {};
    const id = req.params.id;

    if (pass !== undefined && pass !== null && typeof pass !== 'string') {
        return res.status(400).send('La contraseña no es válida');
    }

    const aplicarCampos = (nombreUsuario, salt, hash) => {

        const campos = [
            'es_admin = ?',
            'perm_devanadoras = ?',
            'perm_horometros = ?',
            'perm_visor = ?',
            'perm_compresores = ?',
            'perm_energia = ?'
        ];

        const valores = [
            esAdmin ? 1 : 0,
            permisos && permisos.devanadoras ? 1 : 0,
            permisos && permisos.horometros ? 1 : 0,
            permisos && permisos.visor ? 1 : 0,
            permisos && permisos.compresores ? 1 : 0,
            permisos && permisos.energia ? 1 : 0
        ];

        if (salt && hash) {
            campos.push('salt = ?', 'hash = ?');
            valores.push(salt, hash);
        }

        valores.push(id, esAdmin ? 1 : 0);

        // La guarda "tiene que quedar al menos un administrador" va DENTRO de la
        // misma sentencia que modifica: si se chequeara antes en otra consulta,
        // dos administradores quitándose el permiso a la vez pasarían los dos el
        // chequeo y el sistema quedaría sin ninguno. Si la guarda frena el
        // cambio, no se modifica nada (tampoco la contraseña).
        db.run(
            `UPDATE usuarios SET ${campos.join(', ')}
             WHERE id = ?
               AND (? = 1 OR es_admin = 0 OR (SELECT COUNT(*) FROM usuarios WHERE es_admin = 1) > 1)`,
            valores,
            function (err) {

                if (err) {
                    console.error(err);
                    return res.status(500).send('Error');
                }

                if (this.changes === 0) {
                    return res.status(400).send('No se puede quitar el permiso de administrador al último administrador');
                }

                if (salt && hash) {
                    levantarBloqueosDeLogin(nombreUsuario);
                }

                registrarLog(req, 'usuarios', `Editó el usuario "${nombreUsuario}"`, {
                    esAdmin: !!esAdmin,
                    permisos,
                    contraseñaCambiada: !!(salt && hash)
                });

                res.json({ status: 'ok' });
            }
        );
    };

    db.get(`SELECT usuario FROM usuarios WHERE id = ?`, [id], (errNombre, filaNombre) => {

        if (errNombre) {
            console.error(errNombre);
            return res.status(500).send('Error');
        }

        // Antes un id que no existe respondía "ok" y dejaba "Editó el usuario id X"
        // en el Registro de Cambios sin haber cambiado nada.
        if (!filaNombre) {
            return res.status(404).send('No existe');
        }

        const nombreUsuario = filaNombre.usuario;

        if (pass) {

            const { salt, hash } = hashearPassword(pass);

            aplicarCampos(nombreUsuario, salt, hash);

        } else {

            aplicarCampos(nombreUsuario, null, null);
        }
    });
});

app.delete('/api/usuarios/:id', requiereAdmin, (req, res) => {

    const id = req.params.id;

    db.get(
        `SELECT usuario, es_admin FROM usuarios WHERE id = ?`,
        [id],
        (err, fila) => {

            if (err) {
                console.error(err);
                return res.status(500).send('Error');
            }

            if (!fila) {
                return res.status(404).send('No existe');
            }

            // Evitamos quedarnos sin administradores. La guarda va dentro de la
            // misma sentencia que borra (ver el PUT): con un chequeo aparte, dos
            // administradores borrándose entre sí a la vez dejaban el sistema vacío.
            db.run(
                `DELETE FROM usuarios
                 WHERE id = ?
                   AND (es_admin = 0 OR (SELECT COUNT(*) FROM usuarios WHERE es_admin = 1) > 1)`,
                [id],
                function (err2) {

                    if (err2) {
                        console.error(err2);
                        return res.status(500).send('Error');
                    }

                    if (this.changes === 0) {
                        return res.status(400).send('No se puede eliminar al último administrador');
                    }

                    registrarLog(req, 'usuarios', `Eliminó el usuario "${fila.usuario}"`);

                    res.json({ status: 'ok' });
                }
            );
        }
    );
});

// ======================================================
// LOG DE CAMBIOS (auditoría, solo admin)
// ======================================================

app.get('/api/log', requiereAdmin, (req, res) => {

    const { usuario, modulo, desde, hasta } = req.query;

    let sql = `SELECT * FROM log_cambios WHERE 1 = 1`;
    const params = [];

    if (usuario) {
        // Búsqueda parcial e insensible a mayúsculas: el campo en pantalla
        // tiene pinta de buscador libre (placeholder "Todos"), así que
        // antes una coincidencia exacta hacía que escribir "Nestor" en vez
        // de "nestor", o un nombre parcial, devolviera 0 resultados sin
        // ninguna pista de que el problema era el filtro.
        sql += ` AND usuario LIKE ? COLLATE NOCASE`;
        params.push(`%${usuario}%`);
    }

    if (modulo) {
        sql += ` AND modulo = ?`;
        params.push(modulo);
    }

    const rango = rangoDeDiasEnUtc(desde, hasta);

    if (rango.error) {
        return res.status(400).send(rango.error);
    }

    if (rango.desdeUtc) {
        sql += ` AND fecha_hora >= ?`;
        params.push(rango.desdeUtc);
    }

    if (rango.hastaUtc) {
        sql += ` AND fecha_hora < ?`;
        params.push(rango.hastaUtc);
    }

    sql += ` ORDER BY fecha_hora DESC LIMIT 1000`;

    db.all(sql, params, (err, filas) => {

        if (err) {
            console.error(err);
            return res.status(500).send('Error');
        }

        res.json(filas.map(f => ({
            id: f.id,
            usuario: f.usuario,
            modulo: f.modulo,
            accion: f.accion,
            fechaHora: fechaUtcALocal(f.fecha_hora),
            detalle: f.detalle ? JSON.parse(f.detalle) : null
        })));
    });
});

// ======================================================
// BACKUPS (solo admin)
// ======================================================

app.get('/api/backups', requiereAdmin, (req, res) => {

    const carpeta = path.join(__dirname, 'backups');

    fs.readdir(carpeta, (err, archivos) => {

        if (err) {
            console.error(err);
            return res.status(500).send('Error');
        }

        const backups = archivos
            .filter(a => PREFIJOS_BACKUP_DB.some(p => a.startsWith(p)) && a.endsWith('.db'))
            .map(a => {

                const stats = fs.statSync(path.join(carpeta, a));

                return {
                    archivo: a,
                    tamanioKb: Math.round(stats.size / 1024),
                    // Hora local (toISOString() la daba en UTC, 3 horas adelantada)
                    fecha: ensayosDatos.fechaLocal(stats.mtime)
                };
            })
            .sort((a, b) => b.fecha.localeCompare(a.fecha));

        res.json(backups);
    });
});

app.post('/api/backups', requiereAdmin, async (req, res) => {

    try {

        const resultado = await hacerBackup();

        registrarLog(req, 'sistema', 'Generó un backup manual de la base de datos');

        res.json({ status: 'ok', archivo: resultado.nombreDb, advertencias: resultado.advertencias });

    } catch (err) {

        console.error(err);
        res.status(500).send('Error generando el backup');
    }
});

app.get('/api/backups/:archivo', requiereAdmin, (req, res) => {

    const archivo = path.basename(req.params.archivo);
    const ruta = path.join(__dirname, 'backups', archivo);

    if (!fs.existsSync(ruta)) {
        return res.status(404).send('No existe');
    }

    res.download(ruta);
});

// ======================================================
// COMPRESORES: CRUD
// ======================================================
// NOTA: todavía no tenemos la IP ni el mapeo Modbus real de cada
// compresor (depende de la marca del PLC). Por eso "ip", "puerto" y
// "marca" son opcionales por ahora: se puede cargar y programar el
// horario de cada compresor sin esos datos, y cuando se agreguen el
// apagado programado pasará de "simulado" (solo registra el evento)
// a mandar la orden real por Modbus.

// Hora de un horario programado ("HH:MM"; se acepta también "H:MM"). Devuelve la
// hora como "HH:MM", null si viene vacía (= sin horario) o false si no es una
// hora válida. Se guarda siempre con dos dígitos: así la muestra el campo de hora
// de las pantallas, y una hora mal escrita no queda guardada sin que el
// programador la encuentre nunca.
function normalizarHora(valor) {

    if (valor === undefined || valor === null || valor === '') {
        return null;
    }

    if (typeof valor !== 'string') {
        return false;
    }

    const minutos = minutoDelDia(valor);

    if (minutos === null) {
        return false;
    }

    return String(Math.floor(minutos / 60)).padStart(2, '0') + ':' + String(minutos % 60).padStart(2, '0');
}

app.get('/api/compresores', requierePermiso('compresores'), (req, res) => {

    db.all(
        `SELECT * FROM compresores ORDER BY nombre ASC`,
        [],
        (err, filas) => {

            if (err) {
                console.error(err);
                return res.status(500).send('Error');
            }

            // La IP/puerto/marca del PLC solo se exponen al administrador:
            // el resto de los usuarios únicamente programa horarios, así
            // que ni siquiera reciben esos datos en la respuesta.
            res.json(filas.map(f => {

                const compresor = {
                    id: f.id,
                    nombre: f.nombre,
                    horaApagado: f.hora_apagado,
                    horaEncendido: f.hora_encendido,
                    activo: !!f.activo
                };

                if (req.usuario.esAdmin) {
                    compresor.ip = f.ip;
                    compresor.puerto = f.puerto;
                    compresor.marca = f.marca;
                    compresor.coilMarcha = f.coil_marcha;
                    compresor.coilEstado = f.coil_estado;
                }

                return compresor;
            }));
        }
    );
});

app.post('/api/compresores', requiereAdmin, (req, res) => {

    const { nombre, ip, puerto, marca, coilMarcha, coilEstado } = req.body;

    if (!nombre) {
        return res.status(400).send('El nombre es obligatorio');
    }

    const aEntero = v => (v === '' || v == null ? null : parseInt(v));

    db.run(
        `INSERT INTO compresores (nombre, ip, puerto, marca, coil_marcha, coil_estado)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [nombre, ip || null, puerto || 502, marca || null, aEntero(coilMarcha), aEntero(coilEstado)],
        function (err) {

            if (err) {
                console.error(err);
                return res.status(500).send('Error');
            }

            registrarLog(req, 'compresores', `Creó el compresor "${nombre}"`, { ip, puerto, marca, coilMarcha, coilEstado });

            res.json({ status: 'ok', id: this.lastID });
        }
    );
});

// ======================================================
// COMPRESORES: HORARIO GLOBAL
// ======================================================
// (Registradas antes de las rutas con "/:id" para que Express no
// confunda "config"/"excepciones"/"eventos" con un id de compresor.)

app.get('/api/compresores/config', requierePermiso('compresores'), (req, res) => {

    db.all(
        `SELECT clave, valor FROM compresores_config
         WHERE clave IN ('hora_apagado_global', 'hora_encendido_global', 'modo_prueba')`,
        [],
        (err, filas) => {

            if (err) {
                console.error(err);
                return res.status(500).send('Error');
            }

            const porClave = {};
            filas.forEach(f => { porClave[f.clave] = f.valor; });

            res.json({
                horaApagadoGlobal: porClave.hora_apagado_global || null,
                horaEncendidoGlobal: porClave.hora_encendido_global || null,
                modoPrueba: porClave.modo_prueba === '1'
            });
        }
    );
});

app.put('/api/compresores/config', requierePermiso('compresores'), (req, res) => {

    const { horaApagadoGlobal, horaEncendidoGlobal, modoPrueba } = req.body;

    // Las horas se validan antes de guardar nada: una mal escrita quedaba
    // guardada y el programador no la encontraba nunca, sin ningún aviso.
    const apagadoGlobal = horaApagadoGlobal === undefined ? undefined : normalizarHora(horaApagadoGlobal);
    const encendidoGlobal = horaEncendidoGlobal === undefined ? undefined : normalizarHora(horaEncendidoGlobal);

    if (apagadoGlobal === false || encendidoGlobal === false) {
        return res.status(400).send('La hora no es válida (se espera HH:MM)');
    }

    // Cada valor de config se guarda por separado, y solo se toca el que
    // realmente vino en el pedido (si no vino, queda como estaba) — así
    // guardar el modo prueba desde Administración no pisa con NULL el
    // horario global que se guarda desde la pantalla de Compresores, y
    // viceversa.
    const tareas = [];

    if (apagadoGlobal !== undefined) {
        tareas.push(next => db.run(
            `INSERT INTO compresores_config (clave, valor) VALUES ('hora_apagado_global', ?)
             ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor`,
            [apagadoGlobal],
            next
        ));
    }

    if (encendidoGlobal !== undefined) {
        tareas.push(next => db.run(
            `INSERT INTO compresores_config (clave, valor) VALUES ('hora_encendido_global', ?)
             ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor`,
            [encendidoGlobal],
            next
        ));
    }

    // El modo prueba saca el límite de "una vez por día" del programador
    // automático. Es peligroso dejarlo prendido en producción (podría
    // repetir encendido/apagado cada vez que el reloj vuelva a coincidir
    // con el horario), así que solo el administrador lo puede tocar; si
    // lo manda alguien sin ese permiso, se ignora en silencio.
    if (modoPrueba !== undefined && req.usuario.esAdmin) {
        tareas.push(next => db.run(
            `INSERT INTO compresores_config (clave, valor) VALUES ('modo_prueba', ?)
             ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor`,
            [modoPrueba ? '1' : '0'],
            next
        ));
    }

    let pendientes = tareas.length;
    let huboError = false;

    if (pendientes === 0) {
        return res.json({ status: 'ok' });
    }

    tareas.forEach(tarea => tarea(err => {

        if (err && !huboError) {
            huboError = true;
            console.error(err);
            return res.status(500).send('Error');
        }

        pendientes--;

        if (pendientes === 0 && !huboError) {

            const detalles = [];
            if (apagadoGlobal !== undefined) detalles.push(`apagado "${apagadoGlobal || 'sin definir'}"`);
            if (encendidoGlobal !== undefined) detalles.push(`encendido "${encendidoGlobal || 'sin definir'}"`);
            if (modoPrueba !== undefined && req.usuario.esAdmin) detalles.push(`modo prueba ${modoPrueba ? 'activado' : 'desactivado'}`);

            registrarLog(req, 'compresores', `Cambió la configuración de compresores (${detalles.join(', ')})`);

            res.json({ status: 'ok' });
        }
    }));
});

// ======================================================
// COMPRESORES: ESTADO EN VIVO (¿está encendido ahora?)
// ======================================================
// Lee el contacto de "marcha" real de cada compresor (no lo que le
// ordenamos, sino lo que el compresor informa). Es aparte del resto del
// CRUD para que la pantalla lo pueda pedir sola, cada tantos segundos,
// sin frenar la carga del resto de la página si el PLC de algún
// compresor está lento o desconectado.
app.get('/api/compresores/estado', requierePermiso('compresores'), (req, res) => {

    db.all(`SELECT * FROM compresores`, [], async (err, filas) => {

        if (err) {
            console.error(err);
            return res.status(500).send('Error');
        }

        const estados = await Promise.all(filas.map(async f => {

            const resultado = await leerEstadoCompresor(f);

            return {
                id: f.id,
                disponible: resultado.disponible,
                encendido: resultado.disponible ? resultado.encendido : null
            };
        }));

        res.json(estados);
    });
});

app.put('/api/compresores/:id', requierePermiso('compresores'), (req, res) => {

    const { nombre, ip, puerto, marca, coilMarcha, coilEstado, horaApagado, horaEncendido, activo } = req.body;
    const id = req.params.id;

    // Solo se cambia lo que viene en el pedido; lo que falta queda como estaba.
    // (Antes un pedido sin "activo" activaba el compresor y uno sin horas se
    // las borraba.) Una hora vacía ("" o null) sí es un pedido: borra el horario.
    const cambios = {};

    // Solo el administrador puede tocar los datos de configuración del
    // PLC (nombre, ip, puerto, marca, coils), y solo cuando manda el nombre
    // de verdad (formulario de Administración): el resto de los usuarios con
    // permiso de compresores, e incluso un admin editando desde la
    // pantalla de Compresores, únicamente programan los horarios propios
    // y activan/desactivan el compresor, sin tocar esos campos de
    // configuración (si no vienen en el body, no se pisan).
    const esConfiguracion = req.usuario.esAdmin && nombre !== undefined;

    if (esConfiguracion) {

        const aEntero = v => (v === '' || v == null ? null : parseInt(v));

        if (typeof nombre !== 'string' || !nombre.trim()) {
            return res.status(400).send('El nombre es obligatorio');
        }

        cambios.nombre = nombre;

        if (ip !== undefined) cambios.ip = ip || null;
        if (puerto !== undefined) cambios.puerto = puerto || 502;
        if (marca !== undefined) cambios.marca = marca || null;
        if (coilMarcha !== undefined) cambios.coil_marcha = aEntero(coilMarcha);
        if (coilEstado !== undefined) cambios.coil_estado = aEntero(coilEstado);
    }

    const apagado = horaApagado === undefined ? undefined : normalizarHora(horaApagado);
    const encendido = horaEncendido === undefined ? undefined : normalizarHora(horaEncendido);

    if (apagado === false || encendido === false) {
        return res.status(400).send('La hora no es válida (se espera HH:MM)');
    }

    if (apagado !== undefined) cambios.hora_apagado = apagado;
    if (encendido !== undefined) cambios.hora_encendido = encendido;

    if (activo !== undefined) {

        if (typeof activo !== 'boolean') {
            return res.status(400).send('"activo" tiene que ser verdadero o falso');
        }

        cambios.activo = activo ? 1 : 0;
    }

    // Los nombres de columna son los de arriba (nunca texto del pedido)
    const columnas = Object.keys(cambios);

    if (columnas.length === 0) {
        return res.status(400).send('No se mandó ningún dato para cambiar');
    }

    db.get(`SELECT nombre FROM compresores WHERE id = ?`, [id], (errNombre, filaNombre) => {

        if (errNombre) {
            console.error(errNombre);
            return res.status(500).send('Error');
        }

        if (!filaNombre) {
            return res.status(404).send('No existe ese compresor');
        }

        db.run(
            `UPDATE compresores SET ${columnas.map(c => `${c} = ?`).join(', ')} WHERE id = ?`,
            [...columnas.map(c => cambios[c]), id],
            err => {

                if (err) {
                    console.error(err);
                    return res.status(500).send('Error');
                }

                if (esConfiguracion) {

                    registrarLog(req, 'compresores', `Editó el compresor "${nombre}"`, {
                        ip, puerto, marca, coilMarcha, coilEstado, horaApagado: apagado, horaEncendido: encendido, activo
                    });

                } else {

                    registrarLog(req, 'compresores', `Editó el horario del compresor "${filaNombre.nombre}"`, {
                        horaApagado: apagado, horaEncendido: encendido, activo
                    });
                }

                res.json({ status: 'ok' });
            }
        );
    });
});

app.delete('/api/compresores/:id', requiereAdmin, (req, res) => {

    db.get(`SELECT nombre FROM compresores WHERE id = ?`, [req.params.id], (errNombre, filaNombre) => {

        const nombreCompresor = filaNombre ? filaNombre.nombre : `id ${req.params.id}`;

        db.run(
            `DELETE FROM compresores WHERE id = ?`,
            [req.params.id],
            err => {

                if (err) {
                    console.error(err);
                    return res.status(500).send('Error');
                }

                db.run(`DELETE FROM compresores_excepciones WHERE compresor_id = ?`, [req.params.id]);
                db.run(`DELETE FROM compresores_eventos WHERE compresor_id = ?`, [req.params.id]);

                registrarLog(req, 'compresores', `Eliminó el compresor "${nombreCompresor}"`);

                res.json({ status: 'ok' });
            }
        );
    });
});

// Botón manual de Encendido/Apagado: manda la orden real por Modbus al
// PLC del compresor (a través del relé auxiliar cableado en el borne de
// marcha/paro) y, si se pudo mandar, registra el evento en el historial.
app.post('/api/compresores/:id/evento', requierePermiso('compresores'), async (req, res) => {

    const { tipo } = req.body;

    if (tipo !== 'encendido' && tipo !== 'apagado') {
        return res.status(400).send('Tipo inválido');
    }

    db.get(`SELECT * FROM compresores WHERE id = ?`, [req.params.id], async (errCompresor, compresor) => {

        if (errCompresor) {
            console.error(errCompresor);
            return res.status(500).send('Error');
        }

        if (!compresor) {
            return res.status(404).send('Compresor no encontrado');
        }

        const resultado = await escribirOrdenCompresor(compresor, tipo === 'encendido');

        if (!resultado.ok) {
            return res.status(502).json({
                error: resultado.motivo === 'sin_configurar'
                    ? 'Este compresor todavía no tiene IP/coil configurados por el administrador.'
                    : 'No se pudo comunicar con el PLC del compresor.'
            });
        }

        db.run(
            `INSERT INTO compresores_eventos (compresor_id, tipo, origen)
             VALUES (?, ?, 'manual')`,
            [compresor.id, tipo],
            err => {

                if (err) {
                    console.error(err);
                    return res.status(500).send('Error');
                }

                registrarLog(req, 'compresores', `Comandó "${tipo}" manualmente en el compresor "${compresor.nombre}"`);

                res.json({ status: 'ok' });
            }
        );
    });
});

// ======================================================
// COMPRESORES: EXCEPCIONES POR CALENDARIO
// ======================================================

app.get('/api/compresores/excepciones', requierePermiso('compresores'), (req, res) => {

    const { desde, hasta } = req.query;

    let sql = `SELECT * FROM compresores_excepciones`;
    const params = [];

    if (desde && hasta) {
        sql += ` WHERE fecha >= ? AND fecha <= ?`;
        params.push(desde, hasta);
    }

    sql += ` ORDER BY fecha ASC`;

    db.all(sql, params, (err, filas) => {

        if (err) {
            console.error(err);
            return res.status(500).send('Error');
        }

        res.json(filas.map(f => ({
            id: f.id,
            compresorId: f.compresor_id,
            fecha: f.fecha,
            horaApagado: f.hora_apagado,
            horaEncendido: f.hora_encendido
        })));
    });
});

app.post('/api/compresores/excepciones', requierePermiso('compresores'), (req, res) => {

    const { compresorId, fecha, horaApagado, horaEncendido } = req.body;

    if (!compresorId || !fecha) {
        return res.status(400).send('Falta compresor o fecha');
    }

    // El programador compara la fecha de hoy ("AAAA-MM-DD") con esta, letra por
    // letra: una fecha con otro formato o que no existe ("2026-1-5", "2026-02-31")
    // quedaba guardada y esa excepción nunca se aplicaba, sin ningún aviso.
    if (!leerDia(fecha)) {
        return res.status(400).send('La fecha no es válida (se espera AAAA-MM-DD)');
    }

    const apagado = normalizarHora(horaApagado);
    const encendido = normalizarHora(horaEncendido);

    if (apagado === false || encendido === false) {
        return res.status(400).send('La hora no es válida (se espera HH:MM)');
    }

    // La pantalla ya evita mandar esto, pero lo validamos también acá:
    // una excepción con las dos horas vacías crea una fila "fantasma" que
    // el programador automático interpreta como "hay excepción" (aunque
    // sus horarios sean null) y anula el horario propio/global de ese
    // compresor ese día sin ningún aviso. Cualquiera que llame a esta API
    // directo (no solo el botón de la pantalla) tiene que respetar esto.
    if (!apagado && !encendido) {
        return res.status(400).send('Hay que cargar al menos un horario (apagado o encendido)');
    }

    db.run(
        `INSERT INTO compresores_excepciones (compresor_id, fecha, hora_apagado, hora_encendido)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(compresor_id, fecha) DO UPDATE SET
            hora_apagado = excluded.hora_apagado,
            hora_encendido = excluded.hora_encendido`,
        [compresorId, fecha, apagado, encendido],
        function (err) {

            if (err) {
                console.error(err);
                return res.status(500).send('Error');
            }

            db.get(`SELECT nombre FROM compresores WHERE id = ?`, [compresorId], (errNombre, filaNombre) => {

                const nombreCompresor = filaNombre ? filaNombre.nombre : `id ${compresorId}`;

                registrarLog(
                    req,
                    'compresores',
                    `Programó una excepción de calendario para "${nombreCompresor}" el ${fecha} ` +
                    `(${apagado ? 'apaga a las ' + apagado : 'no apaga ese día'}, ` +
                    `${encendido ? 'enciende a las ' + encendido : 'no enciende ese día'})`
                );
            });

            res.json({ status: 'ok' });
        }
    );
});

app.delete('/api/compresores/excepciones/:id', requierePermiso('compresores'), (req, res) => {

    db.get(`SELECT * FROM compresores_excepciones WHERE id = ?`, [req.params.id], (errPrev, filaPrev) => {

        db.run(
            `DELETE FROM compresores_excepciones WHERE id = ?`,
            [req.params.id],
            err => {

                if (err) {
                    console.error(err);
                    return res.status(500).send('Error');
                }

                if (filaPrev) {

                    db.get(`SELECT nombre FROM compresores WHERE id = ?`, [filaPrev.compresor_id], (errNombre, filaNombre) => {

                        const nombreCompresor = filaNombre ? filaNombre.nombre : `id ${filaPrev.compresor_id}`;

                        registrarLog(
                            req,
                            'compresores',
                            `Eliminó la excepción de calendario del ${filaPrev.fecha} para "${nombreCompresor}"`
                        );
                    });
                }

                res.json({ status: 'ok' });
            }
        );
    });
});

// ======================================================
// COMPRESORES: HISTORIAL DE EVENTOS
// ======================================================

app.get('/api/compresores/eventos', requierePermiso('compresores'), (req, res) => {

    const { compresorId, desde, hasta } = req.query;

    let sql = `
        SELECT e.*, c.nombre AS compresor_nombre
        FROM compresores_eventos e
        JOIN compresores c ON c.id = e.compresor_id
        WHERE 1 = 1
    `;
    const params = [];

    if (compresorId) {
        sql += ` AND e.compresor_id = ?`;
        params.push(compresorId);
    }

    const rango = rangoDeDiasEnUtc(desde, hasta);

    if (rango.error) {
        return res.status(400).send(rango.error);
    }

    if (rango.desdeUtc) {
        sql += ` AND e.fecha_hora >= ?`;
        params.push(rango.desdeUtc);
    }

    if (rango.hastaUtc) {
        sql += ` AND e.fecha_hora < ?`;
        params.push(rango.hastaUtc);
    }

    sql += ` ORDER BY e.fecha_hora DESC LIMIT 500`;

    db.all(sql, params, (err, filas) => {

        if (err) {
            console.error(err);
            return res.status(500).send('Error');
        }

        res.json(filas.map(f => ({
            id: f.id,
            compresorId: f.compresor_id,
            compresor: f.compresor_nombre,
            tipo: f.tipo,
            origen: f.origen,
            fechaHora: fechaUtcALocal(f.fecha_hora)
        })));
    });
});

// ======================================================
// COMPRESORES: ORDEN REAL POR MODBUS (marcha/paro)
// ======================================================
// El compresor NO habla Modbus directamente: lo que hay cableado en su
// borne de marcha/paro es el contacto seco de un relé auxiliar, y ese
// relé lo comanda un coil del PLC (contacto cerrado = marcha, abierto =
// parada). "ip"/"puerto" son los del PLC que tiene ese coil, y
// "coil_marcha" es la dirección de ese coil — los tres los carga el
// administrador. Mientras algún compresor no los tenga cargados, la
// orden queda registrada como "no se pudo enviar" en vez de fallar en
// silencio.
async function escribirOrdenCompresor(compresor, encender) {

    if (!compresor.ip || compresor.coil_marcha === null || compresor.coil_marcha === undefined) {

        console.log(
            `⚠️ Compresor "${compresor.nombre}": falta IP o coil de marcha configurado por el ` +
            `administrador, no se pudo enviar la orden de ${encender ? 'encendido' : 'apagado'}.`
        );

        return { ok: false, motivo: 'sin_configurar' };
    }

    let socket = null;

    try {

        const conexion = await crearClienteModbus(compresor.ip, compresor.puerto || 502);

        socket = conexion.socket;

        await conexion.client.writeSingleCoil(compresor.coil_marcha, encender);

        console.log(
            `Compresor "${compresor.nombre}": orden de ${encender ? 'encendido' : 'apagado'} ` +
            `enviada por Modbus (coil ${compresor.coil_marcha} en ${compresor.ip}:${compresor.puerto || 502}).`
        );

        return { ok: true };

    } catch (err) {

        console.error(
            `Error enviando orden de ${encender ? 'encendido' : 'apagado'} al compresor "${compresor.nombre}":`,
            err.message
        );

        return { ok: false, motivo: 'error_modbus', error: err.message };

    } finally {

        if (socket) socket.destroy();
    }
}

// Lee el estado real del compresor (no lo que le ordenamos, sino lo que
// el propio compresor informa que está haciendo) a través del contacto
// seco de "marcha" que ya identificamos en cada tablero (por ejemplo,
// X117 100-101 en el Atlas Copco o J1 4-5 en el Sullair), cableado a un
// coil del PLC aparte del que usamos para comandar. Se usa solo para
// mostrar en pantalla, nunca para decidir si mandar una orden.
async function leerEstadoCompresor(compresor) {

    if (!compresor.ip || compresor.coil_estado === null || compresor.coil_estado === undefined) {
        return { disponible: false };
    }

    let socket = null;

    try {

        const conexion = await crearClienteModbus(compresor.ip, compresor.puerto || 502);

        socket = conexion.socket;

        const respuesta = await conexion.client.readCoils(compresor.coil_estado, 1);

        return { disponible: true, encendido: !!respuesta.response.body.values[0] };

    } catch (err) {

        console.error(`Error leyendo el estado del compresor "${compresor.nombre}":`, err.message);

        return { disponible: false };

    } finally {

        if (socket) socket.destroy();
    }
}

// ======================================================
// COMPRESORES: PROGRAMADOR AUTOMÁTICO (apagado y encendido)
// ======================================================

// Un horario programado se puede cumplir hasta estos minutos DESPUÉS de su
// hora. Sirve para tres cosas: si el PLC del compresor no responde justo a esa
// hora, se vuelve a intentar cada minuto; si el programa se estaba reiniciando
// (por ejemplo por una actualización), la orden sale apenas vuelve; y si el
// reloj del programador se saltea un minuto, no se pierde la orden. Pasada la
// ventana ya no se manda: una orden de las 18:00 no debe apagar un compresor
// que alguien prendió a mano a las 19:00.
const VENTANA_ORDEN_PROGRAMADA_MIN = 10;

// Día (AAAA-MM-DD, hora local) en que ya quedó resuelto el apagado o el
// encendido programado de cada compresor: o se cumplió, o no hay nada más para
// reintentar ese día.
const ultimoApagadoPorCompresor = {};
const ultimoEncendidoPorCompresor = {};

// Órdenes programadas que se están enviando en este momento ("id:tipo")
const ordenesProgramadasEnCurso = new Set();

// Fecha en horario LOCAL, no UTC: toISOString() ya se adelanta al día
// siguiente durante la noche en Argentina (UTC-3), lo que desalineaba esto
// contra la hora (que sí es local) y contra las excepciones de calendario
// guardadas con la fecha local real.
function fechaLocalAAAAMMDD(fecha) {

    return fecha.getFullYear() + '-' +
        String(fecha.getMonth() + 1).padStart(2, '0') + '-' +
        String(fecha.getDate()).padStart(2, '0');
}

// "18:00" (o "8:00") -> minutos desde la medianoche. null si no es una hora válida.
function minutoDelDia(texto) {

    const partes = /^(\d{1,2}):(\d{2})$/.exec(String(texto === null || texto === undefined ? '' : texto).trim());

    if (!partes) {
        return null;
    }

    const horas = Number(partes[1]);
    const minutos = Number(partes[2]);

    return horas < 24 && minutos < 60 ? horas * 60 + minutos : null;
}

// ¿Está vigente ahora esta hora programada? En modo prueba solo vale el minuto
// exacto (así se puede probar el horario sin que se repita durante toda la ventana).
function ordenProgramadaVigente(horaObjetivo, minutoActual, modoPrueba) {

    const desde = minutoDelDia(horaObjetivo);

    if (desde === null) {
        return false;
    }

    if (modoPrueba) {
        return minutoActual === desde;
    }

    return minutoActual >= desde && minutoActual < desde + VENTANA_ORDEN_PROGRAMADA_MIN;
}

// Manda la orden programada de apagado o encendido. Solo si el PLC la recibió se
// anota en el historial y el día se da por cumplido; si no, el día queda sin
// marcar y el próximo minuto se reintenta (hasta que se cierra la ventana).
async function ejecutarOrdenProgramada(compresor, tipo, horaObjetivo, hoy, minutoActual, modoPrueba) {

    const encender = tipo === 'encendido';

    const resueltoHoy = encender ? ultimoEncendidoPorCompresor : ultimoApagadoPorCompresor;

    const clave = `${compresor.id}:${tipo}`;

    if (ordenesProgramadasEnCurso.has(clave)) {
        return;
    }

    ordenesProgramadasEnCurso.add(clave);

    try {

        const resultado = await escribirOrdenCompresor(compresor, encender);

        if (resultado.ok) {

            if (!modoPrueba) {
                resueltoHoy[compresor.id] = hoy;
            }

            db.run(
                `INSERT INTO compresores_eventos (compresor_id, tipo, origen)
                 VALUES (?, ?, 'programado')`,
                [compresor.id, tipo],
                err => {

                    if (err) {
                        console.error(`Error anotando en el historial el ${tipo} programado del compresor "${compresor.nombre}":`, err);
                    }
                }
            );

            return;
        }

        if (resultado.motivo === 'sin_configurar') {

            // Reintentar no sirve de nada: falta cargar la configuración
            if (!modoPrueba) {
                resueltoHoy[compresor.id] = hoy;
            }

            console.warn(
                `Compresor "${compresor.nombre}": el ${tipo} programado de las ${horaObjetivo} no se cumplió: ` +
                `falta cargar la IP o el coil de marcha de este compresor en Administración.`
            );

            return;
        }

        // El PLC no recibió la orden (el detalle ya quedó en el log, en
        // escribirOrdenCompresor). Si todavía queda ventana, se reintenta en el
        // próximo ciclo; si no, se avisa que no se cumplió.
        const desde = minutoDelDia(horaObjetivo);

        if (modoPrueba || minutoActual + 1 >= desde + VENTANA_ORDEN_PROGRAMADA_MIN) {

            console.error(
                `Compresor "${compresor.nombre}": el ${tipo} programado de las ${horaObjetivo} no se cumplió: ` +
                `no se pudo enviar la orden al PLC${modoPrueba ? '' : ` en ${VENTANA_ORDEN_PROGRAMADA_MIN} minutos de intentos`}. ` +
                `El compresor no recibió la orden.`
            );
        }

    } finally {

        ordenesProgramadasEnCurso.delete(clave);
    }
}

// Al arrancar: el historial dice qué órdenes programadas ya se cumplieron hoy.
// Sin esto, un reinicio del programa dentro de la ventana repetiría la orden
// (lo que se guarda en memoria se pierde al reiniciar). Corre unos segundos
// después de arrancar, para que las tablas ya estén creadas; el primer ciclo
// del programador es recién a los 60 s.
function cargarOrdenesProgramadasDeHoy() {

    db.all(
        `SELECT compresor_id, tipo, fecha_hora FROM compresores_eventos
         WHERE origen = 'programado' AND fecha_hora >= datetime('now', '-2 days')`,
        [],
        (err, filas) => {

            if (err) {
                console.error('Error leyendo el historial de compresores al arrancar:', err);
                return;
            }

            const hoy = fechaLocalAAAAMMDD(new Date());

            filas.forEach(f => {

                // fecha_hora está en UTC (ver fechaUtcALocal)
                const fecha = new Date(f.fecha_hora.replace(' ', 'T') + 'Z');

                if (fechaLocalAAAAMMDD(fecha) !== hoy) {
                    return;
                }

                const resueltoHoy = f.tipo === 'encendido' ? ultimoEncendidoPorCompresor : ultimoApagadoPorCompresor;

                resueltoHoy[f.compresor_id] = hoy;
            });
        }
    );
}

setTimeout(cargarOrdenesProgramadasDeHoy, 10 * 1000);

setInterval(() => {

    const ahora = new Date();

    const hoy = fechaLocalAAAAMMDD(ahora);

    const minutoActual = ahora.getHours() * 60 + ahora.getMinutes();

    db.all(
        `SELECT clave, valor FROM compresores_config
         WHERE clave IN ('hora_apagado_global', 'hora_encendido_global', 'modo_prueba')`,
        [],
        (err, filasGlobal) => {

            if (err) {
                console.error('Error leyendo horario global de compresores:', err);
                return;
            }

            const globales = {};
            filasGlobal.forEach(f => { globales[f.clave] = f.valor; });

            const horaApagadoGlobal = globales.hora_apagado_global || null;
            const horaEncendidoGlobal = globales.hora_encendido_global || null;

            // En modo prueba no se aplica el límite de "una vez por día":
            // sirve para poder probar el horario varias veces seguidas sin
            // esperar al día siguiente. Se activa/desactiva solo desde
            // Administración (ver /api/compresores/config) y no debería
            // quedar prendido en uso normal, porque si el reloj vuelve a
            // coincidir con el mismo horario (por ejemplo al otro día,
            // dado que el horario queda guardado) va a repetir la orden
            // sin ningún límite.
            const modoPrueba = globales.modo_prueba === '1';

            db.all(
                `SELECT * FROM compresores WHERE activo = 1`,
                [],
                (err2, compresores) => {

                    if (err2) {
                        console.error('Error leyendo compresores:', err2);
                        return;
                    }

                    compresores.forEach(c => {

                        const faltaApagado = modoPrueba || ultimoApagadoPorCompresor[c.id] !== hoy;
                        const faltaEncendido = modoPrueba || ultimoEncendidoPorCompresor[c.id] !== hoy;

                        if (!faltaApagado && !faltaEncendido) {
                            return;
                        }

                        db.get(
                            `SELECT hora_apagado, hora_encendido FROM compresores_excepciones
                             WHERE compresor_id = ? AND fecha = ?`,
                            [c.id, hoy],
                            (err3, excepcion) => {

                                if (err3) {
                                    console.error('Error leyendo excepción de compresor:', err3);
                                    return;
                                }

                                const apagadoObjetivo =
                                    excepcion
                                        ? excepcion.hora_apagado
                                        : (c.hora_apagado || horaApagadoGlobal);

                                const encendidoObjetivo =
                                    excepcion
                                        ? excepcion.hora_encendido
                                        : (c.hora_encendido || horaEncendidoGlobal);

                                if (faltaApagado && ordenProgramadaVigente(apagadoObjetivo, minutoActual, modoPrueba)) {
                                    ejecutarOrdenProgramada(c, 'apagado', apagadoObjetivo, hoy, minutoActual, modoPrueba);
                                }

                                if (faltaEncendido && ordenProgramadaVigente(encendidoObjetivo, minutoActual, modoPrueba)) {
                                    ejecutarOrdenProgramada(c, 'encendido', encendidoObjetivo, hoy, minutoActual, modoPrueba);
                                }
                            }
                        );
                    });
                }
            );
        }
    );

}, 60 * 1000);

// ======================================================
// FUNCION MODBUS SEGURA
// ======================================================

function crearClienteModbus(ip, puerto) {

    return new Promise((resolve, reject) => {

        const socket = new net.Socket();

        const client = new Modbus.client.TCP(socket);

        socket.setTimeout(3000);

        socket.on('timeout', () => {

            socket.destroy();

            reject(new Error('Timeout PLC'));
        });

        socket.on('error', err => {

            socket.destroy();

            reject(err);
        });

        socket.connect({
            host: ip,
            port: puerto
        }, () => {

            resolve({
                socket,
                client
            });
        });
    });
}

// ======================================================
// LEER PLC
// ======================================================

app.get('/api/leer-plc', requierePermiso('devanadoras'), async (req, res) => {

    let socket = null;

    try {

        const { dev, canal } = req.query;

        const config = CONFIG_PLCS[dev];

        if (!config) {
            return res.status(404).send("PLC no encontrado");
        }

        const conexion = await crearClienteModbus(
            config.ip,
            config.puerto
        );

        socket = conexion.socket;

        const client = conexion.client;

        const mapa =
            canal == 1
                ? config.mapa.canal1
                : config.mapa.canal2;

        let resultados = {};

        for (const key in mapa) {

            const data =
                await client.readHoldingRegisters(
                    mapa[key],
                    1
                );

            resultados[key] =
                data.response.body.values[0];
        }

        socket.end();
        socket.destroy();

        res.json(resultados);

    } catch (e) {

        console.error(e);

        if (socket) {
            socket.destroy();
        }

        res.status(500).send("Error");
    }
});

// ======================================================
// ESCRIBIR PLC
// ======================================================

// Los registros del PLC son de 16 bits sin signo.
const REGISTRO_PLC_MAX = 65535;

// Pasa un valor de la receta tal como llega de la pantalla (el texto de un
// campo numérico) a entero. null si no sirve para un registro: vacío, con
// decimales ("12.7"), en notación científica ("1e3"), negativo o fuera de
// rango. parseInt() los aceptaba recortándolos en silencio ("12.7" -> 12,
// "1e3" -> 1) o fallaba recién a mitad de la escritura.
function enteroDeRegistroPlc(valor) {

    let numero;

    if (typeof valor === 'number') {
        numero = valor;
    } else if (typeof valor === 'string' && /^\d+(\.\d+)?$/.test(valor.trim())) {
        numero = Number(valor.trim());
    } else {
        return null;
    }

    return Number.isInteger(numero) && numero >= 0 && numero <= REGISTRO_PLC_MAX ? numero : null;
}

// Valida la receta que mandó la pantalla ANTES de tocar ningún PLC: así una
// receta con un dato malo no se escribe a medias. "mapasDestino" son los mapas
// de registros donde se va a escribir; cada campo tiene que existir en todos.
// Devuelve { limpios } (los valores ya convertidos a entero) o { error }.
function validarRecetaPlc(valores, mapasDestino) {

    if (!valores || typeof valores !== 'object' || Array.isArray(valores)) {
        return { error: 'No llegaron valores para enviar al PLC.' };
    }

    const claves = Object.keys(valores);

    if (claves.length === 0) {
        return { error: 'No hay ningún valor para enviar: completá al menos un campo.' };
    }

    const limpios = {};

    for (const clave of claves) {

        if (!mapasDestino.every(mapa => Object.hasOwn(mapa, clave))) {
            return { error: `El campo "${String(clave).slice(0, 30)}" no existe en el PLC.` };
        }

        const entero = enteroDeRegistroPlc(valores[clave]);

        if (entero === null) {
            return {
                error: `El valor de ${clave.toUpperCase()} no es válido ("${String(valores[clave]).slice(0, 20)}"): ` +
                    `tiene que ser un número entero entre 0 y ${REGISTRO_PLC_MAX}. No se envió nada al PLC.`
            };
        }

        limpios[clave] = entero;
    }

    return { limpios };
}

// El PLC de la devanadora número "dev" (1 a 6), o null si no existe. Se busca
// solo entre las claves propias: CONFIG_PLCS["__proto__"] o ["constructor"]
// devolverían cosas que no son una máquina.
function plcDeDevanadora(dev) {

    if (typeof dev !== 'number' && typeof dev !== 'string') {
        return null;
    }

    return Object.hasOwn(CONFIG_PLCS, String(dev)) ? CONFIG_PLCS[String(dev)] : null;
}

// Un solo seteo de recetas por vez, de cualquier usuario: dos operadores
// escribiendo a la vez (o uno durante el seteo masivo) mezclaban sus valores
// registro por registro y la máquina quedaba con una receta que nadie armó.
let seteoPlcEnCurso = false;

const MENSAJE_SETEO_OCUPADO =
    'Hay otro seteo de receta en curso (de otro usuario o el masivo). Esperá unos segundos y volvé a intentar.';

app.post('/api/setear-plc', requierePermiso('devanadoras'), async (req, res) => {

    const { dev, canal, valores } = req.body || {};

    const config = plcDeDevanadora(dev);

    if (!config) {
        return res.status(404).send("PLC no encontrado");
    }

    // Antes cualquier canal distinto de 1 caía en el canal 2
    if ((typeof canal !== 'number' && typeof canal !== 'string') || (String(canal) !== '1' && String(canal) !== '2')) {
        return res.status(400).type('text/plain').send('Canal inválido: tiene que ser 1 o 2. No se envió nada al PLC.');
    }

    const mapa =
        String(canal) === '1'
            ? config.mapa.canal1
            : config.mapa.canal2;

    const receta = validarRecetaPlc(valores, [mapa]);

    if (receta.error) {
        return res.status(400).type('text/plain').send(receta.error);
    }

    if (seteoPlcEnCurso) {
        return res.status(409).type('text/plain').send(MENSAJE_SETEO_OCUPADO);
    }

    seteoPlcEnCurso = true;

    let socket = null;

    try {

        const conexion =
            await crearClienteModbus(
                config.ip,
                config.puerto
            );

        socket = conexion.socket;

        const client = conexion.client;

        for (const [clave, valor] of Object.entries(receta.limpios)) {

            await client.writeSingleRegister(
                mapa[clave],
                valor
            );
        }

        socket.end();
        socket.destroy();

        registrarLog(req, 'devanadoras', `Seteó DEV ${String(dev)} - CANAL ${String(canal)}`, receta.limpios);

        res.json({
            status: 'ok'
        });

    } catch (e) {

        console.error(e);

        if (socket) {
            socket.destroy();
        }

        res.status(500).send("Error");

    } finally {

        seteoPlcEnCurso = false;
    }
});

// ======================================================
// ESCRIBIR EN TODAS LAS MÁQUINAS (PROCESO MASIVO)
// ======================================================
// ======================================================
// ESCRIBIR EN TODOS LOS CANALES DE TODAS LAS MÁQUINAS (12 CANALES EN TOTAL)
// ======================================================
app.post('/api/setear-todas', requierePermiso('devanadoras'), async (req, res) => {

    const { valores } = req.body || {};

    // La receta se valida entera antes de tocar ninguna máquina. Antes un valor
    // inválido hacía fallar cada PLC a mitad de la escritura y las 6 máquinas
    // quedaban con la receta a medias.
    const receta = validarRecetaPlc(
        valores,
        Object.values(CONFIG_PLCS).flatMap(config => [config.mapa.canal1, config.mapa.canal2])
    );

    if (receta.error) {
        return res.status(400).type('text/plain').send(receta.error);
    }

    if (seteoPlcEnCurso) {
        return res.status(409).type('text/plain').send(MENSAJE_SETEO_OCUPADO);
    }

    seteoPlcEnCurso = true;

    try {

        console.log(`🚀 Iniciando seteo masivo total: Escribiendo receta en Canal 1 y Canal 2 de las 6 máquinas...`);

        // Máquinas en las que falló la escritura, para poder avisarle al
        // operador cuáles quedaron con la receta vieja en vez de reportar
        // éxito total aunque alguna (o todas) hayan fallado.
        const fallos = [];

        // Recorremos los 6 PLCs declarados en tu CONFIG_PLCS
        for (let dev = 1; dev <= 6; dev++) {
            const config = CONFIG_PLCS[dev];
            if (!config) continue;

            let socket = null;
            try {
                // Conexión Modbus individual a cada PLC
                const conexion = await crearClienteModbus(config.ip, config.puerto);
                socket = conexion.socket;
                const client = conexion.client;

                // 1. ESCRIBIR EN EL CANAL 1 DE ESTA MÁQUINA
                const mapaCanal1 = config.mapa.canal1;
                for (const [clave, valor] of Object.entries(receta.limpios)) {
                    await client.writeSingleRegister(mapaCanal1[clave], valor);
                }
                console.log(`✅ PLC DEV ${dev} - Canal 1: Configurado.`);

                // 2. ESCRIBIR EN EL CANAL 2 DE ESTA MÁQUINA
                const mapaCanal2 = config.mapa.canal2;
                for (const [clave, valor] of Object.entries(receta.limpios)) {
                    await client.writeSingleRegister(mapaCanal2[clave], valor);
                }
                console.log(`✅ PLC DEV ${dev} - Canal 2: Configurado.`);

                // Cerramos la conexión de forma limpia antes de pasar al siguiente PLC
                socket.end();
                socket.destroy();

            } catch (errPlc) {
                // Si una máquina falla o está apagada, reporta el error pero sigue con las otras
                console.error(`❌ Error al escribir en el PLC DEV ${dev} (${config.ip}):`, errPlc.message);
                fallos.push(dev);
                if (socket) socket.destroy();
            }
        }

        if (fallos.length > 0) {
            registrarLog(
                req,
                'devanadoras',
                `Seteó una receta masiva con fallas en las máquinas ${fallos.join(', ')} de 6`,
                receta.limpios
            );
        } else {
            registrarLog(req, 'devanadoras', 'Seteó una receta en TODAS las máquinas (canal 1 y 2, las 6)', receta.limpios);
        }

        // Siempre respondemos 200 (la operación en sí no reventó), pero
        // incluimos qué máquinas fallaron para que el frontend no muestre
        // "éxito total" cuando en realidad alguna se quedó con la receta
        // vieja.
        res.json({ status: fallos.length > 0 ? 'parcial' : 'ok', fallos });

    } catch (e) {
        console.error("Error general en el proceso masivo total:", e);
        res.status(500).send("Error interno en seteo masivo total");
    } finally {
        seteoPlcEnCurso = false;
    }
});
// ======================================================
// RECETAS SQLITE
// ======================================================

app.get('/api/recetas', requierePermiso('devanadoras'), (req, res) => {

    db.all(
        `SELECT * FROM recetas ORDER BY fecha DESC`,
        [],
        (err, rows) => {

            if (err) {

                console.error(err);

                return res.status(500).send("Error");
            }

            const recetas = rows.map(r => {

                let valoresParseados = {};

                try {

                    valoresParseados =
                        typeof r.valores === 'string'
                            ? JSON.parse(r.valores)
                            : r.valores;

                } catch (e) {

                    valoresParseados = {};
                }

                return {
                    ...r,
                    valores: valoresParseados
                };
            });

            res.json(recetas);
        }
    );
});

app.post('/api/recetas', requierePermiso('devanadoras'), (req, res) => {

    const { nombre, valores } = req.body;

    db.run(
        `INSERT INTO recetas (nombre, valores)
         VALUES (?, ?)`,
        [
            nombre,
            JSON.stringify(valores)
        ],
        err => {

            if (err) {

                console.error(err);

                return res.status(500).send("Error");
            }

            registrarLog(req, 'devanadoras', `Guardó la receta "${nombre}"`, valores);

            res.json({
                status: 'ok'
            });
        }
    );
});
// ======================================================
// ELIMINAR RECETA
// ======================================================

app.delete('/api/recetas/:id', requierePermiso('devanadoras'), (req, res) => {

    db.get(`SELECT nombre FROM recetas WHERE id = ?`, [req.params.id], (errNombre, filaNombre) => {

        const nombreReceta = filaNombre ? filaNombre.nombre : `id ${req.params.id}`;

        db.run(
            `DELETE FROM recetas WHERE id = ?`,
            [req.params.id],
            err => {

                if (err) {

                    console.error(err);

                    return res.status(500).send("Error");
                }

                registrarLog(req, 'devanadoras', `Eliminó la receta "${nombreReceta}"`);

                res.json({
                    status: 'ok'
                });
            }
        );
    });
});

// ======================================================
// HEALTHCHECK
// ======================================================

app.get('/health', (req, res) => {

    res.json({
        status: 'ok',
        uptime: process.uptime()
    });
});

// ======================================================
// ENSAYO PRESIÓN
// ======================================================

const ensayosDatos = require('./ensayos-datos')({ db });

const ENSAYO_IP = '10.10.104.37';
const ENSAYO_PUERTO = 502;

let ensayoActivo = false;
let datosEnsayo = [];
let opActual = '';
let canoActual = '';

// Para el semáforo de actualización (ver estado/semaforo.js): cuándo empezó el ensayo en
// curso, y si se está guardando uno recién terminado (en ese rato ensayoActivo ya es false
// pero el ensayo todavía no está a salvo).
let inicioEnsayoMs = null;
let guardandoEnsayo = false;

let lecturaEnCurso = false;

// Al apagarse la variable del PLC, seguimos tomando muestras
// durante este tiempo extra antes de cerrar el ensayo y guardarlo.
const GRACIA_FIN_ENSAYO_MS = 2000;

// Tope de seguridad: si la variable M12 del PLC queda pegada en ON (falla
// de cableado, corte de comunicación, bug del programa del PLC) sin este
// límite el ensayo seguiría tomando muestras para siempre, creciendo sin
// cota en memoria y guardando un ensayo con un gráfico imposible de renderizar.
// A 1 muestra/segundo, esto son 30 minutos de ensayo — muy por encima de
// la duración real de un ensayo de presión normal.
const MAX_MUESTRAS_ENSAYO = 1800;

let enGracia = false;
let tiempoApagado = null;

// Se activa al cortar un ensayo por el tope de muestras. Mientras la variable
// del PLC siga en ON no se inicia otro ensayo: sin esto, una variable pegada en
// ON generaba un ensayo nuevo cada 30 minutos, uno atrás del otro. Se libera
// recién cuando la variable se apaga.
let esperaApagadoTrasTope = false;

// Cómo viene la comunicación con el PLC del ensayo (la lee el panel de
// Estado del Sistema, así no hace falta abrirle otra conexión al PLC).
const estadoPlcEnsayo = {
    ultimaLecturaOk: null,
    ultimoFallo: null,
    mensajeFallo: null,
    fallosSeguidos: 0
};

// Estado del ensayo para el semáforo "¿se puede actualizar ahora?" del panel de Estado y del menú.
// Combina lo que está en memoria con el avance guardado en la base local (si por algún motivo
// uno de los dos dice que hay un ensayo, se considera que lo hay).
async function estadoEnsayoParaSemaforo() {

    const enCurso = await ensayosDatos.obtenerEnCurso().catch(() => null);

    const activo = ensayoActivo || !!enCurso;

    return {
        ensayo: {
            activo,
            enGracia: ensayoActivo && enGracia,
            guardando: guardandoEnsayo,
            op: ensayoActivo ? opActual : (enCurso ? enCurso.op : null),
            cano: ensayoActivo ? canoActual : (enCurso ? enCurso.cano : null),
            muestras: ensayoActivo ? datosEnsayo.length : (enCurso ? enCurso.cantidad : 0),
            inicio: ensayoActivo
                ? inicioEnsayoMs
                : (enCurso && enCurso.inicio ? new Date(String(enCurso.inicio).replace(' ', 'T')).getTime() : null)
        },
        plc: {
            ultimaLecturaOk: estadoPlcEnsayo.ultimaLecturaOk,
            fallosSeguidos: estadoPlcEnsayo.fallosSeguidos,
            mensajeFallo: estadoPlcEnsayo.mensajeFallo
        }
    };
}

// ======================================================
// MODBUS ENSAYO
// ======================================================

async function crearClienteEnsayo() {

    return new Promise((resolve, reject) => {

        const socket = new net.Socket();

        const client = new Modbus.client.TCP(socket);

        let cerrado = false;

        socket.setTimeout(2000);

        socket.on('timeout', () => {

            if (!cerrado) {

                cerrado = true;

                socket.destroy();

                reject(new Error('Timeout PLC ensayo'));
            }
        });

        socket.on('error', err => {

            if (!cerrado) {

                cerrado = true;

                socket.destroy();

                reject(err);
            }
        });

        socket.connect({
            host: ENSAYO_IP,
            port: ENSAYO_PUERTO
        }, () => {

            resolve({
                socket,
                client
            });
        });
    });
}

// ======================================================
// GUARDADO DEL ENSAYO TERMINADO
// ======================================================
// Las muestras se guardan en la base local a medida que se toman (ensayo "en
// curso", ver ensayos-datos.js) y, al terminar, el ensayo queda guardado
// completo y se sube a SQL Server. El PDF no se genera solo: lo arma el
// usuario desde el Visor de Ensayos, con el botón "Generar PDF", cuando lo
// necesita. Así no se llena el disco de PDFs y los ensayos de prueba no dejan
// archivos de más.

const INTENTOS_GUARDAR_ENSAYO = 3;
const ESPERA_ENTRE_INTENTOS_MS = 1000;

async function guardarEnsayoTerminado() {

    if (datosEnsayo.length <= 0) {

        console.log('Ensayo sin muestras: no se guarda nada');

        await ensayosDatos.cerrarEnCurso().catch(() => {});

        return;
    }

    const ensayo = {
        op: String(opActual),
        cano: String(canoActual),
        fecha: new Date(),
        muestras: [...datosEnsayo]
    };

    // Como ya no queda un PDF de respaldo, si la base local falla se
    // reintenta unos segundos; si igual no se puede, las muestras quedan
    // completas en el log para poder recuperarlas a mano.
    let ultimoError = null;

    for (let intento = 1; intento <= INTENTOS_GUARDAR_ENSAYO; intento++) {

        try {

            const ensayoId = await ensayosDatos.guardarEnsayo(ensayo);

            console.log(
                `Ensayo guardado (id ${ensayoId}): OP ${ensayo.op}, Caño ${ensayo.cano}, ${ensayo.muestras.length} muestras.`
            );

            // Ya está guardado completo: se borra el avance. Si esto fallara, no pasa
            // nada grave: al próximo arranque se ve que ya estaba guardado y se descarta.
            await ensayosDatos.cerrarEnCurso()
                .catch(err => console.error('No se pudo borrar el avance del ensayo en curso:', err.message));

            // Sube el ensayo a SQL Server sin esperarlo (no frena el monitor del PLC).
            ensayosDatos.sincronizar();

            return;

        } catch (err) {

            ultimoError = err;

            console.error(`No se pudo guardar el ensayo (intento ${intento} de ${INTENTOS_GUARDAR_ENSAYO}):`, err.message);

            if (intento < INTENTOS_GUARDAR_ENSAYO) {
                await new Promise(resolver => setTimeout(resolver, ESPERA_ENTRE_INTENTOS_MS));
            }
        }
    }

    console.error(
        `⚠️ ENSAYO NO GUARDADO (OP ${ensayo.op}, Caño ${ensayo.cano}, ${ensayo.muestras.length} muestras). ` +
        `Fecha ${ensayosDatos.fechaLocal(ensayo.fecha)}. Muestras: ${JSON.stringify(ensayo.muestras)}`,
        ultimoError
    );
}

// ======================================================
// LOOP ENSAYO
// ======================================================

setInterval(async () => {

    if (lecturaEnCurso) {
        return;
    }

    lecturaEnCurso = true;

    let socket = null;

    // Para distinguir un fallo de comunicación con el PLC de cualquier otro
    // error de este ciclo (ej.: el guardado del ensayo).
    let leyoPlc = false;

    try {

        const conexion =
            await crearClienteEnsayo();

        socket = conexion.socket;

        const client = conexion.client;

        // ==========================================
        // LEER M12
        // ==========================================

        const estado =
            await client.readCoils(12, 1);

        leyoPlc = true;
        estadoPlcEnsayo.ultimaLecturaOk = Date.now();
        estadoPlcEnsayo.fallosSeguidos = 0;

        const ensayando =
            estado.response.body.values[0];

        // ==========================================
        // INICIO ENSAYO
        // ==========================================

        if (!ensayando && esperaApagadoTrasTope) {

            esperaApagadoTrasTope = false;

            console.log('Variable apagada: ya se puede iniciar un ensayo nuevo');
        }

        if (ensayando && !ensayoActivo && !esperaApagadoTrasTope) {

            // Primero se leen la OP y el caño; recién con eso en mano el ensayo se
            // da por iniciado. Si la lectura falla, el ensayo queda sin iniciar y el
            // próximo ciclo (1 s después) lo reintenta. Antes se marcaba como activo
            // antes de leer, y si la lectura fallaba el ensayo seguía con la OP y el
            // caño del ensayo anterior (o con la OP vacía) y se guardaba así.
            let opLeida;
            let canoLeido;

            try {

                const opData =
                    await client.readHoldingRegisters(150, 1);

                const canoData =
                    await client.readHoldingRegisters(152, 1);

                opLeida =
                    opData.response.body.values[0];

                canoLeido =
                    canoData.response.body.values[0];

            } catch (err) {

                throw new Error(
                    `No se pudo leer la OP y el caño para iniciar el ensayo, se reintenta en 1 s (${err.message})`
                );
            }

            ensayoActivo = true;

            enGracia = false;

            tiempoApagado = null;

            datosEnsayo = [];

            inicioEnsayoMs = Date.now();

            opActual = opLeida;

            canoActual = canoLeido;

            console.log('INICIO ENSAYO');

            console.log(
                `OP ${opActual} | Caño ${canoActual}`
            );

            // Desde acá las muestras se guardan a medida que se toman: si el
            // programa se reinicia en pleno ensayo, no se pierde. Si no se
            // pudiera preparar el guardado, el ensayo sigue igual (solo en memoria).
            await ensayosDatos.iniciarEnCurso({ op: opActual, cano: canoActual })
                .catch(err => console.error('No se pudo preparar el guardado progresivo del ensayo:', err.message));
        }

        // ==========================================
        // VARIABLE APAGADA: inicia/cancela la gracia
        // ==========================================

        if (ensayoActivo && !ensayando && !enGracia) {

            enGracia = true;

            tiempoApagado = Date.now();

            console.log(
                `Variable apagada, tomando muestras ${GRACIA_FIN_ENSAYO_MS / 1000}s más...`
            );

        } else if (ensayoActivo && ensayando && enGracia) {

            enGracia = false;

            tiempoApagado = null;

            console.log('Variable volvió a activarse, ensayo continúa');
        }

        const dentroDeGracia =
            enGracia &&
            (Date.now() - tiempoApagado < GRACIA_FIN_ENSAYO_MS);

        // ==========================================
        // MUESTRA
        // ==========================================

        if (ensayoActivo && (ensayando || dentroDeGracia)) {

            const presionData =
                await client.readHoldingRegisters(361, 1);

            const presion =
                presionData.response.body.values[0];

            datosEnsayo.push(presion);

            // No espera: si falla solo deja el aviso en el log
            ensayosDatos.actualizarEnCurso(datosEnsayo);

            console.log(
                `Muestra ${datosEnsayo.length}: ${presion}`
            );
        }

        // ==========================================
        // FIN ENSAYO
        // ==========================================

        const alcanzoTopeMuestras = datosEnsayo.length >= MAX_MUESTRAS_ENSAYO;

        if (ensayoActivo && ((enGracia && !dentroDeGracia) || alcanzoTopeMuestras)) {

            if (alcanzoTopeMuestras) {
                console.warn(
                    `⚠️ Ensayo cortado por seguridad: llegó a ${MAX_MUESTRAS_ENSAYO} muestras sin que la ` +
                    `variable del PLC se apague. Revisar si quedó pegada en ON. No se inicia otro ensayo ` +
                    `hasta que la variable se apague.`
                );

                esperaApagadoTrasTope = true;
            } else {
                console.log('FIN ENSAYO');
            }

            ensayoActivo = false;

            enGracia = false;

            tiempoApagado = null;

            inicioEnsayoMs = null;

            // Mientras se guarda, el ensayo ya no figura "en curso" pero todavía no está a salvo
            guardandoEnsayo = true;

            try {
                await guardarEnsayoTerminado();
            } finally {
                guardandoEnsayo = false;
            }

            datosEnsayo = [];
        }

        if (socket) {

            socket.end();

            socket.destroy();
        }

    } catch (err) {

        if (!leyoPlc) {
            estadoPlcEnsayo.ultimoFallo = Date.now();
            estadoPlcEnsayo.mensajeFallo = err.message;
            estadoPlcEnsayo.fallosSeguidos++;
        }

        console.error(
            'Error monitor ensayo:',
            err.message
        );

        if (socket) {

            try {
                socket.destroy();
            } catch {}
        }

    } finally {

        lecturaEnCurso = false;
    }

}, 1000);
app.get('/api/pdfs', requierePermiso('visor'), (req, res) => {

    fs.readdir('./pdfs', (err, archivos) => {

        if (err) {
            return res.status(500).send("Error");
        }

        const pdfs =
            archivos
                .filter(a => a.endsWith('.pdf'))
                .sort()
                .reverse();

        res.json(pdfs);
    });
});
// ======================================================
// LISTADO DE ENSAYOS
// ======================================================

// ======================================================
// LISTADO DE ENSAYOS
// ======================================================

// Cuántos PDFs se consultan a la vez. Leerlos de a uno con funciones síncronas
// frenaba todo el programa (PLCs, pantallas, ensayo en curso) mientras duraba
// el listado, y crece con cada ensayo guardado.
const PDFS_POR_TANDA = 100;

app.get('/api/ensayos', requierePermiso('visor'), async (req, res) => {
    // IMPORTANTE: Asegurate de que aquí diga 'pdfs' como arreglamos antes
    const carpeta = path.join(__dirname, 'pdfs');

    let archivos;

    try {
        archivos = await fs.promises.readdir(carpeta);
    } catch (err) {

        if (err.code === 'ENOENT') {
            return res.json([]);
        }

        throw err;
    }

    const nombresPdf = archivos.filter(nombreArchivo => nombreArchivo.endsWith('.pdf'));
    const ensayos = [];

    for (let i = 0; i < nombresPdf.length; i += PDFS_POR_TANDA) {

        const tanda = await Promise.all(nombresPdf.slice(i, i + PDFS_POR_TANDA).map(async nombreArchivo => {

            // Dividimos el nombre por los guiones bajos "_"
            // Ejemplo: OP_1234_CANO_5_2026...pdf
            const partes = nombreArchivo.replace('.pdf', '').split('_');

            // Como sabemos el formato exacto, tomamos las posiciones correspondientes:
            // partes[0] = "OP", partes[1] = "1234", partes[2] = "CANO", partes[3] = "5"
            let op = partes.length > 1 ? partes[1] : '';
            let cano = partes.length > 3 ? partes[3] : '';

            let stats;

            try {
                stats = await fs.promises.stat(path.join(carpeta, nombreArchivo));
            } catch (err) {

                // Se borró mientras se armaba la lista: no está más
                if (err.code === 'ENOENT') {
                    return null;
                }

                throw err;
            }

            return {
                op: op,
                cano: cano,
                fecha: ensayosDatos.fechaLocal(stats.mtime),
                archivo: nombreArchivo
            };
        }));

        ensayos.push(...tanda.filter(Boolean));
    }

    // Ordenamos del más nuevo al más viejo
    ensayos.sort((a, b) => b.fecha.localeCompare(a.fecha));

    res.json(ensayos);
});

// Ensayos con las muestras guardadas en la base (gráfico y PDF bajo demanda)
ensayosDatos.montarRutas(app, { requierePermiso, registrarLog });
// ======================================================
// SERVER
// ======================================================
app.get('/api/pdf/:nombre', requierePermiso('visor'), (req, res) => {

    const archivo =
        path.join(
            __dirname,
            'pdfs',
            path.basename(req.params.nombre)
        );

    if (!fs.existsSync(archivo)) {

        return res.status(404)
            .send("No existe");
    }

    res.download(archivo);
});

// Descarga/visualización directa de un PDF (usada por el enlace del Visor de Ensayos)
app.get('/pdfs/:archivo', requierePermiso('visor'), (req, res) => {

    const ruta =
        path.join(
            __dirname,
            'pdfs',
            path.basename(req.params.archivo)
        );

    if (!fs.existsSync(ruta)) {

        return res.status(404)
            .send("No existe");
    }

    res.sendFile(ruta);
});
// ======================================================
// CONTROL DE HORÓMETROS VIA MQTT Y SQLITE (OBJETO JSON)
// ======================================================
const mqtt = require('mqtt');

// Conexión a tu servidor Mosquitto específico
const clienteMqtt = mqtt.connect('mqtt://10.106.100.50:1883');

// Estructura en memoria para guardar el último valor de cada máquina
let ultimosHorometros = {};

// Estado de la conexión al broker (lo lee el panel de Estado del Sistema)
const estadoMqttHorometros = {
    conectadoDesde: null,
    caidoDesde: null,
    ultimoMensaje: null
};

// Tope de seguridad: no hay una lista fija de máquinas válidas (se
// descubren dinámicamente de lo que llega por MQTT), pero sin ningún
// límite, cualquier dispositivo mal configurado que publique en este
// tópico con nombres de clave nuevos haría crecer este objeto para
// siempre. Une vez alcanzado el tope, se siguen actualizando las
// máquinas ya conocidas, pero se ignoran claves nuevas.
const MAX_MAQUINAS_HOROMETROS = 50;

// Creamos la tabla 'horometros' en tu base de datos SQLite si no existe
db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS horometros (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        maquina TEXT,
        horas REAL,
        fecha DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
});

// Al conectarse al broker, nos suscribimos al tópico
clienteMqtt.on('connect', () => {
    estadoMqttHorometros.conectadoDesde = Date.now();
    estadoMqttHorometros.caidoDesde = null;
    console.log('📡 Conectado exitosamente al Mosquitto en 10.106.100.50');
    clienteMqtt.subscribe('horometros2');
});

clienteMqtt.on('close', () => {
    if (estadoMqttHorometros.caidoDesde === null) {
        estadoMqttHorometros.caidoDesde = Date.now();
    }
});

// Sin este listener, un error de conexión/reconexión al broker quedaba
// dependiendo únicamente del manejador global de uncaughtException (que
// solo loguea sin contexto). La librería mqtt reintenta la conexión sola;
// esto solo deja un rastro claro de qué está pasando mientras tanto.
clienteMqtt.on('error', err => {
    console.error('Error en la conexión MQTT con el Mosquitto:', err.message);
});

// Al recibir un mensaje, procesamos el objeto JSON completo
clienteMqtt.on('message', (topic, message) => {
    try {
        if (topic === 'horometros2') {
            estadoMqttHorometros.ultimoMensaje = Date.now();
            // Parseamos el mensaje completo como un objeto JSON
            const payload = JSON.parse(message.toString());
            
            // Recorremos cada par clave/valor del objeto (Ej: clave = "TM6", valor = 15806)
            for (const [maquina, horas] of Object.entries(payload)) {
                const valorHoras = parseFloat(horas);
                
                if (maquina && !isNaN(valorHoras)) {
                    const esMaquinaNueva = !(maquina in ultimosHorometros);

                    if (esMaquinaNueva && Object.keys(ultimosHorometros).length >= MAX_MAQUINAS_HOROMETROS) {
                        console.warn(`⚠️ Se ignoró la máquina nueva "${maquina}" por MQTT: se alcanzó el tope de ${MAX_MAQUINAS_HOROMETROS} máquinas.`);
                    } else {
                        // Guardamos o actualizamos el valor más fresco en memoria
                        ultimosHorometros[maquina] = valorHoras;
                    }
                }
            }
        }
    } catch (err) {
        console.error('Error al procesar el JSON de Node-RED:', err.message);
    }
});


// INTERVALO: Cada 30 minutos guarda los datos acumulados en la Base de Datos
setInterval(() => {
    // Formato de fecha para SQLite: YYYY-MM-DD HH:MM:SS
    const ahora = new Date().toISOString().slice(0, 19).replace('T', ' ');
    
    // Verificamos si hay datos cargados en memoria para no insertar vacíos
    const maquinasParaGuardar = Object.entries(ultimosHorometros);
    
    if (maquinasParaGuardar.length > 0) {
        for (const [maquina, horas] of maquinasParaGuardar) {
            db.run(
                `INSERT INTO horometros (maquina, horas, fecha) VALUES (?, ?, ?)`,
                [maquina, horas, ahora],
                (err) => {
                    if (err) console.error(`Error al insertar en DB para la máquina ${maquina}:`, err);
                }
            );
        }
        console.log(`💾 Volcado de horómetros completado a las ${ahora}`);
    }
}, 30*60 * 1000); // Cada 30 minutos

// ======================================================
// ENDPOINTS PARA LA PÁGINA DE GRÁFICOS
// ======================================================

// 1. Obtener lista de máquinas únicas para los filtros de la pantalla
app.get('/api/horometros/maquinas', requierePermiso('horometros'), (req, res) => {
    db.all(`SELECT DISTINCT maquina FROM horometros ORDER BY maquina ASC`, [], (err, rows) => {
        if (err) {
            // El detalle va al log, no a quien hizo el pedido
            console.error('Error leyendo las máquinas de Horómetros:', err);
            return res.status(500).json({ error: 'Error consultando las máquinas de horómetros.' });
        }
        res.json(rows.map(r => r.maquina));
    });
});

// 2. Obtener los datos filtrados por máquina y fecha
app.get('/api/horometros/datos', requierePermiso('horometros'), (req, res) => {
    const { maquinas, desde, hasta } = req.query;
    
    if (!maquinas || !desde || !hasta) {
        return res.status(400).json({ error: 'Faltan parámetros de filtro.' });
    }

    const rango = rangoDeDiasEnUtc(desde, hasta);

    if (rango.error) {
        return res.status(400).json({ error: rango.error });
    }

    const listaMaquinas = maquinas.split(',');
    const placeholders = listaMaquinas.map(() => '?').join(',');

    const sql = `
        SELECT maquina, horas, fecha
        FROM horometros
        WHERE maquina IN (${placeholders})
          AND fecha >= ?
          AND fecha < ?
        ORDER BY fecha ASC
    `;

    db.all(sql, [...listaMaquinas, rango.desdeUtc, rango.hastaUtc], (err, rows) => {
        if (err) {
            console.error('Error leyendo los datos de Horómetros:', err);
            return res.status(500).json({ error: 'Error consultando los datos de horómetros.' });
        }

        // "fecha" se guarda en UTC; "dia" es el día de hora local al que
        // pertenece la lectura, que es el que usa la pantalla para agrupar.
        res.json(rows.map(r => ({ ...r, dia: diaLocalDeFechaUtc(r.fecha) })));
    });
});

// 3. Ruta para que Express sirva la nueva interfaz gráfica
app.get('/horometros', requierePermisoPagina('horometros'), (req, res) => {
    res.sendFile(path.join(__dirname, 'protegido', 'horometros.html'));
});

// ======================================================
// PÁGINAS PROTEGIDAS: VISOR Y ADMINISTRADOR
// ======================================================

app.get('/visor', requierePermisoPagina('visor'), (req, res) => {
    res.sendFile(path.join(__dirname, 'protegido', 'visor.html'));
});

app.get('/admin', requiereAdminPagina, (req, res) => {
    res.sendFile(path.join(__dirname, 'protegido', 'admin.html'));
});

app.get('/log', requiereAdminPagina, (req, res) => {
    res.sendFile(path.join(__dirname, 'protegido', 'log.html'));
});

app.get('/compresores', requierePermisoPagina('compresores'), (req, res) => {
    res.sendFile(path.join(__dirname, 'protegido', 'compresores.html'));
});

app.get('/compresores/historial', requierePermisoPagina('compresores'), (req, res) => {
    res.sendFile(path.join(__dirname, 'protegido', 'compresores-historial.html'));
});

// ======================================================
// VISOR DE ENSAYOS PH (código en ./ph)
// ======================================================

require('./ph/rutas')(app, { requierePermiso, requierePermisoPagina });

// ======================================================
// VISOR DE FLUJO DISPERSO (código en ./flujo)
// ======================================================

require('./flujo/rutas')(app, { requierePermiso, requierePermisoPagina });

// ======================================================
// CONSUMOS DE ENERGÍA (código en ./energia)
// ======================================================

require('./energia/rutas')(app, { requierePermiso, requierePermisoPagina });

// ======================================================
// PANTALLA DE BURSTING (código en ./bursting, permiso de devanadoras)
// ======================================================
// Escribe únicamente algunos valores (ver bursting/rutas.js). Lee el mismo PLC que el monitor del ensayo y le pide a este
// si hay un ensayo en curso y desde cuándo.

require('./bursting/rutas')(app, {
    requierePermiso,
    requierePermisoPagina,
    requiereAdmin,
    registrarLog,
    crearClienteEnsayo,
    ensayoEnVivo: () => ({
        activo: ensayoActivo,
        enGracia,
        inicioMs: inicioEnsayoMs
    })
});

// ======================================================
// MONITOR DE VARIABLES (código en ./monitor, solo administradores)
// ======================================================

const monitorVariables = require('./monitor/rutas')(app, { requiereAdmin, requiereAdminPagina, registrarLog });

// ======================================================
// ESTADO DEL SISTEMA (código en ./estado, solo administradores)
// ======================================================
// Panel con la memoria, el disco y los backups del servidor, y si el
// programa llega a los PLCs, los compresores, el SQL Server y el broker MQTT.

const ensayosSql = require('./ensayos-sql');
const phSql = require('./ph/sql');

// "servidor\instancia (o :puerto) / base", sin credenciales
function destinoSqlServer() {

    if (!process.env.PH_SQL_SERVER) {
        return null;
    }

    const instancia = process.env.PH_SQL_PORT
        ? ':' + process.env.PH_SQL_PORT
        : (process.env.PH_SQL_INSTANCE ? '\\' + process.env.PH_SQL_INSTANCE : '');

    return `${process.env.PH_SQL_SERVER}${instancia} / ${process.env.PH_SQL_DATABASE || 'Automatizacion'}`;
}

function estadoPlcDelEnsayo() {

    const { ultimaLecturaOk, mensajeFallo, fallosSeguidos } = estadoPlcEnsayo;

    const ensayoEnCurso = ensayoActivo
        ? ` Ensayo en curso: OP ${opActual}, caño ${canoActual}, ${datosEnsayo.length} muestras.`
        : '';

    if (ultimaLecturaOk === null && fallosSeguidos === 0) {
        return { estado: 'esperando', detalle: 'Todavía no hubo ninguna lectura (recién arrancó el programa).' };
    }

    const sinRespuesta = fallosSeguidos >= 3 ||
        (ultimaLecturaOk !== null && Date.now() - ultimaLecturaOk > 15 * 1000);

    if (sinRespuesta) {
        return {
            estado: 'error',
            detalle: `Sin respuesta (${fallosSeguidos} intentos seguidos)${mensajeFallo ? ': ' + mensajeFallo : ''}.${ensayoEnCurso}`
        };
    }

    return { estado: 'ok', detalle: `Se lee cada 1 s sin problemas.${ensayoEnCurso}` };
}

function estadoMqttDeHorometros() {

    if (clienteMqtt.connected) {

        const ultimo = estadoMqttHorometros.ultimoMensaje;

        return {
            estado: 'ok',
            detalle: ultimo
                ? `Conectado. Último dato de horómetros: ${ensayosDatos.fechaLocal(new Date(ultimo))}.`
                : 'Conectado. Todavía no llegó ningún dato de horómetros.'
        };
    }

    const desde = estadoMqttHorometros.caidoDesde;

    return {
        estado: 'error',
        detalle: desde ? `Desconectado desde ${ensayosDatos.fechaLocal(new Date(desde))}.` : 'Desconectado.'
    };
}

function compresoresConIp() {

    return new Promise((resolve, reject) => {

        db.all(
            `SELECT id, nombre, ip, puerto FROM compresores
             WHERE activo = 1 AND ip IS NOT NULL AND TRIM(ip) <> '' ORDER BY nombre`,
            [],
            (err, filas) => err ? reject(err) : resolve(filas)
        );
    });
}

async function objetivosEstado() {

    const objetivos = [];

    // Varias devanadoras comparten el mismo PLC (misma IP): se prueba una vez.
    const plcs = new Map();

    for (const [dev, config] of Object.entries(CONFIG_PLCS)) {

        const clave = `${config.ip}:${config.puerto}`;

        if (!plcs.has(clave)) {
            plcs.set(clave, { ip: config.ip, puerto: config.puerto, devs: [] });
        }

        plcs.get(clave).devs.push(dev);
    }

    for (const { ip, puerto, devs } of plcs.values()) {
        objetivos.push({
            grupo: 'PLCs',
            nombre: `PLC de las devanadoras ${devs.join(', ')}`,
            destino: `${ip}:${puerto}`,
            tipo: 'tcp',
            host: ip,
            puerto
        });
    }

    objetivos.push({
        grupo: 'PLCs',
        nombre: 'PLC del ensayo de presión',
        destino: `${ENSAYO_IP}:${ENSAYO_PUERTO}`,
        tipo: 'vivo',
        critico: true,
        leer: estadoPlcDelEnsayo
    });

    for (const c of await compresoresConIp()) {

        const puerto = Number.isInteger(c.puerto) && c.puerto > 0 && c.puerto < 65536 ? c.puerto : 502;

        objetivos.push({
            grupo: 'Compresores',
            nombre: c.nombre,
            destino: `${c.ip.trim()}:${puerto}`,
            tipo: 'tcp',
            host: c.ip.trim(),
            puerto
        });
    }

    objetivos.push({
        grupo: 'Horómetros',
        nombre: 'Broker MQTT (Mosquitto)',
        destino: '10.106.100.50:1883',
        tipo: 'vivo',
        critico: true,
        leer: estadoMqttDeHorometros
    });

    objetivos.push({
        grupo: 'Base de datos',
        nombre: 'SQL Server: guardado de ensayos (escritura)',
        destino: destinoSqlServer(),
        tipo: 'sql',
        critico: true,
        configurado: ensayosSql.estaConfigurado,
        faltante: 'Faltan las variables ENSAYOS_SQL_USER y ENSAYOS_SQL_PASSWORD (se cargan en Portainer): los ensayos quedan solo en la base local.',
        probar: ensayosSql.probar,
        nota: ensayosSql.descripcionCortes
    });

    // Esta misma conexión la usan el Visor PH y Consumos de Energía
    objetivos.push({
        grupo: 'Base de datos',
        nombre: 'SQL Server: Visor PH y Consumos de Energía (lectura)',
        destino: destinoSqlServer(),
        tipo: 'sql',
        configurado: phSql.estaConfigurado,
        faltante: 'Falta la variable PH_SQL_PASSWORD (se carga en Portainer): el Visor PH y Consumos de Energía no pueden consultar.',
        probar: phSql.probar,
        nota: phSql.descripcionCortes
    });

    return objetivos;
}

const { crearRegistroArranques, mensajeDeReinicio } = require('./estado/arranques');

// Historial de la conexión al SQL Server por capas (ver sql-pool.js): se guarda
// como mínimo una medición por minuto y todas las que salen lentas o con error,
// durante 30 días (unos 12 MB). Sirve para ver, con día y hora, dónde se demora (red o servidor).
const HISTORIAL_SQL_DIAS = 30;
const MEDICION_SQL_LENTA_MS = 500;
const ultimoGuardadoSql = {};

function guardarMedicionSql(servicio, m) {

    const lenta = (m.consultaMs || 0) > MEDICION_SQL_LENTA_MS ||
        (m.tcpMs || 0) > MEDICION_SQL_LENTA_MS ||
        (m.loginMs || 0) > MEDICION_SQL_LENTA_MS;

    const anormal = !!m.error || m.tcpMs === -1 || lenta || m.fase === 'caida' || m.fase === 'lenta';
    const pasoUnMinuto = m.t - (ultimoGuardadoSql[servicio] || 0) >= 60 * 1000;

    if (m.tipo === 'frio' || anormal || pasoUnMinuto) {

        ultimoGuardadoSql[servicio] = m.t;

        monitorAlmacen.registrarLatidoSql(servicio, m)
            .catch(err => console.error('No se pudo guardar la medición de SQL:', err.message));
    }
}

phSql.alLatir(m => guardarMedicionSql('PH', m));
ensayosSql.alLatir(m => guardarMedicionSql('ensayos', m));

// Reinicios del servicio de SQL Server: cada cuenta lee cuándo arrancó el servicio
// (ver sql-pool.js); si arrancó después de lo último que teníamos guardado, hubo un
// reinicio: se guarda (sirve para el panel de Estado) y queda en "Últimos errores".
const registroArranquesSql = crearRegistroArranques({
    ultimoGuardado: monitorAlmacen.ultimoArranqueSql,
    guardar: monitorAlmacen.registrarArranqueSql,
    alReiniciar: reinicio => console.warn(mensajeDeReinicio(reinicio))
});

const guardarArranqueSql = servicio => lectura => registroArranquesSql.registrar(servicio, lectura)
    .catch(err => console.error('No se pudo guardar el arranque del SQL Server:', err.message));

phSql.alArranque(guardarArranqueSql('PH'));
ensayosSql.alArranque(guardarArranqueSql('ensayos'));

const purgarHistorialSql = () => monitorAlmacen.purgarLatidosSql(HISTORIAL_SQL_DIAS)
    .catch(err => console.error('Error purgando el historial de SQL:', err.message));

setTimeout(purgarHistorialSql, 60 * 1000).unref();
setInterval(purgarHistorialSql, 24 * 60 * 60 * 1000).unref();

require('./estado/rutas')(app, {
    requiereAdmin,
    requiereAdminPagina,
    listarObjetivos: objetivosEstado,
    resumenEnsayos: () => ensayosDatos.resumenSincronizacion(),
    resumenMonitor: () => monitorVariables.resumen(),
    listarLatidosSql: monitorAlmacen.listarLatidosSql,
    listarLatidosAnormalesSql: monitorAlmacen.listarLatidosAnormalesSql,
    contarLatidosSql: monitorAlmacen.contarLatidosSql,
    listarArranquesSql: monitorAlmacen.listarArranquesSql,
    destinoSql: destinoSqlServer,
    estadoEnsayo: estadoEnsayoParaSemaforo
});

// ======================================================
// PEDIDOS QUE FALLAN: QUÉ SE LE CONTESTA A QUIEN LOS HIZO
// ======================================================
// Va después de todas las rutas. Sin esto Express arma una página con el
// stack completo del error (rutas internas del servidor, versiones de las
// librerías) y se la manda a cualquiera: no hace falta haber iniciado sesión,
// alcanza con mandarle un JSON roto a /api/login. Acá el detalle queda solo
// en el log y quien hizo el pedido recibe un mensaje corto.

const MENSAJES_ERROR_HTTP = {
    400: 'El pedido llegó mal armado.',
    404: 'No se encontró lo que se pidió.',
    413: 'El pedido es demasiado grande.',
    415: 'El tipo de datos del pedido no está admitido.'
};

// Los errores de Express y de las librerías traen su código HTTP en status / statusCode
// (JSON roto: 400, cuerpo enorme: 413...). Un error sin código, o con uno que no
// sea de error, es un fallo del programa: 500.
function estadoHttpDeError(err) {
    const estado = Number(err && (err.status || err.statusCode));

    return Number.isInteger(estado) && estado >= 400 && estado <= 599 ? estado : 500;
}

function mensajeDeErrorHttp(estado) {
    if (MENSAJES_ERROR_HTTP[estado]) {
        return MENSAJES_ERROR_HTTP[estado];
    }

    return estado >= 500
        ? 'Error interno del servidor. Probá de nuevo y, si se repite, avisá a soporte.'
        : 'No se pudo procesar el pedido.';
}

app.use((err, req, res, next) => {

    // Ya se empezó a responder: no se puede cambiar la respuesta; Express corta la conexión.
    if (res.headersSent) {
        return next(err);
    }

    const estado = estadoHttpDeError(err);

    // Solo los fallos del programa van al log (y al panel de Estado). Los pedidos mal armados
    // (4xx) son culpa de quien los manda y cualquiera puede generarlos: no deben llenar la lista.
    if (estado >= 500) {
        console.error(`Error no controlado en ${req.method} ${req.path}:`, err);
    }

    const mensaje = mensajeDeErrorHttp(estado);

    if (req.path.startsWith('/api/')) {
        return res.status(estado).json({ error: mensaje });
    }

    res.status(estado).type('text/plain').send(mensaje);
});

const servidorHttp = app.listen(PORT, '0.0.0.0', () => {

    console.log(
        `Servidor iniciado en puerto ${PORT}`
    );
});

// ======================================================
// APAGADO ORDENADO
// ======================================================
// Docker (docker stop, y cada redespliegue desde Portainer) avisa con SIGTERM y
// espera 10 s antes de matar el programa. Node, que en el contenedor es el
// proceso 1, ignora SIGTERM si nadie lo escucha: cada redespliegue esperaba los
// 10 s completos y cortaba de golpe lo que estuviera haciendo (un pedido a
// medias, un backup copiándose). Ahora deja de aceptar pedidos nuevos, espera
// a que terminen los que están en curso y el backup que esté saliendo, y sale.
// El ensayo en curso no necesita nada más: su avance se guarda en cada muestra
// y se rescata solo al arrancar.

const ESPERA_MAXIMA_APAGADO_MS = 8000;

let apagando = false;

function apagarOrdenadamente(senal) {

    // Una segunda señal (por ejemplo otro Ctrl+C) corta ya mismo
    if (apagando) {
        process.exit(1);
    }

    apagando = true;

    console.log(`Llegó ${senal}: el servidor se apaga. Se terminan los pedidos en curso y el backup que esté saliendo.`);

    // Si algo no termina, se corta antes de que Docker lo haga a la fuerza
    setTimeout(() => {
        console.warn(`El apagado ordenado no terminó en ${ESPERA_MAXIMA_APAGADO_MS / 1000} s: se corta.`);
        process.exit(1);
    }, ESPERA_MAXIMA_APAGADO_MS).unref();

    const pedidosEnCurso = new Promise(resolver => servidorHttp.close(resolver));

    // Las conexiones ociosas (keep-alive del navegador) se cierran ya, así no demoran el apagado
    servidorHttp.closeIdleConnections();

    Promise.all([pedidosEnCurso, colaBackups]).then(() => {
        console.log('Servidor apagado.');
        process.exit(0);
    });
}

process.on('SIGTERM', () => apagarOrdenadamente('SIGTERM'));
process.on('SIGINT', () => apagarOrdenadamente('SIGINT'));
