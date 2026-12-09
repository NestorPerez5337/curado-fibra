// ======================================================
// PANTALLA DE BURSTING: RUTAS
// ======================================================
//
// Se monta desde server.js con:
//   require('./bursting/rutas')(app, { requierePermiso, requierePermisoPagina, requiereAdmin, registrarLog, crearClienteEnsayo, ensayoEnVivo });
//
// Pantalla del ensayo de Bursting dentro de «Producción». La ven los usuarios con el
// permiso de devanadoras (y los administradores).
//
// LO ÚNICO QUE ESCRIBE son los valores de AJUSTABLES, el tiempo del ensayo PH (TIEMPOS_PH) y las
// órdenes de COMANDOS (inicio, paro, modo, tipo de ensayo), todo solo el administrador. Los valores
// necesitan BURSTING_ESCRITURA=1 y las órdenes además BURSTING_COMANDOS=1; sin las variables está
// todo apagado.
//
// Lee el mismo PLC que el monitor del ensayo (crearClienteEnsayo, de server.js, con la misma
// IP y el mismo puerto). Para no cargar al PLC con más conexiones de las necesarias:
//   - una sola lectura a la vez, aunque haya varias pantallas abiertas;
//   - la lectura se reutiliza por una fracción de segundo (CACHE_MS);
//   - la pantalla deja de consultar cuando la pestaña no se está viendo;
//   - se lee alrededor de una vez por segundo SIEMPRE, haya o no pantallas abiertas, para
//     guardar el historial del gráfico (historial.js) y tener el pico de la presión (MW1006).
//     Las pantallas usan esa misma lectura: abrirlas no le suma pedidos al PLC.

const path = require('path');
const abrirHistorial = require('./historial');
const rn = require('./rn');

// Qué se lee del PLC. Convención: Mn = bobina n; MWn = registro n; MWn.b = bit b (0 = el menos
// significativo) del registro n. ensayando, op y cano son las mismas direcciones que usa
// el monitor del ensayo (server.js). El resto las pasó el usuario el 04/12/2026: conviene
// compararlas contra la pantalla vieja.
//
// La PV es la presión: acá se lee de MW1006 y no se puede modificar. El monitor del ensayo guarda
// como curva MW361, que según el usuario es la misma variable (el monitor no se tocó).
const DIRECCIONES = {
    tipoEnsayo: 0,    // MW0.0: 1 = ensayo PH, 0 = ensayo Bursting
    tiempoPh: 1,      // registro MW1: tiempo del ensayo PH (ver TIEMPOS_PH)
    ensayando: 12,    // bobina M12: hay un ensayo en curso
    resultado: 13,    // 2 bobinas seguidas: M13 ensayo aprobado, M14 ensayo rechazado
    automatico: 119,  // bobina M119: 1 = automático, 0 = manual
    consignas: 140,   // registros MW140-MW154 en un solo pedido (ver CONSIGNAS)
    op: 150,          // registro: número de OP
    cano: 152,        // registro: número de caño
    estados: 300,     // registro MW300: bit 0 bomba, bit 4 parada de emergencia, bit 6 sensor de abajo, bit 7 sensor de arriba
    valvulas: 340,    // registro MW340: bit 4 válvula baja, bit 5 válvula sube
    rpmBomba: 440,    // registro MW440: RPM de la bomba, en la escala de ESCALA_RPM
    presion: 1006     // registro MW1006: PV (la presión)
};

// Posición de cada número dentro del bloque que empieza en MW140. Se leen como enteros de 16 bits sin signo.
const CONSIGNAS = {
    sp: 0,             // MW140
    rpmCarga: 2,       // MW142
    rpmPrueba: 4,      // MW144
    limiteCarga: 6,    // MW146
    presionEnsayo: 8,  // MW148
    presionDiseno: 14, // MW154
    tiempoEnsayo: 16   // MW156: tiempo actual del ensayo, en el PLC multiplicado por 100 (ver SOLO_MOSTRAR)
};

// El botón «Buscar datos» ya no existe: la presión de diseño de la OP se busca sola en RN
// (/api/bursting/diseno, ver rn.js) y solo se muestra.

// COMANDOS: los botones que mueven la máquina. Solo con BURSTING_COMANDOS=1 además de la escritura.
//   pulso: como un pulsador, la bobina se pone en 1 y enseguida vuelve a 0. FALTA COMPARARLO con lo
//          que hace el programa anterior; en reposo M102 y M117 se leen en 0.
//   bobina: queda en ese valor (M119: 1 = automático).
//   ph: bit 0 de MW0 (0 = Bursting, 1 = PH). El resto de la palabra se deja como está.
// sinEnsayo: solo sin un ensayo en curso. urgente: no espera a otro cambio que esté en marcha.
const COMANDOS = {
    inicio:     { nombre: 'Inicio de ensayo', pulso: 102, sinEnsayo: true },
    paro:       { nombre: 'Paro de ensayo',   pulso: 117, urgente: true },
    automatico: { nombre: 'Modo automático',  bobina: 119, valor: true,  sinEnsayo: true },
    manual:     { nombre: 'Modo manual',      bobina: 119, valor: false, sinEnsayo: true },
    bursting:   { nombre: 'Ensayo Bursting',  ph: false, sinEnsayo: true },
    ph:         { nombre: 'Ensayo PH',        ph: true,  sinEnsayo: true }
};
const PULSO_MS = 500;             // cuánto queda en 1 un pulsador
const ESPERA_SOLTAR_MS = 1000;    // entre intentos de volverlo a 0
const PLAZO_SOLTAR_MS = 5000;     // pasado esto se avisa (se sigue intentando)
const PLAZO_EFECTO_MS = 3000;     // cuánto se espera a que el PLC marque que empezó o terminó

// Las RPM (de carga, de prueba y de la bomba) no están en el PLC en revoluciones sino en otra
// escala: 10000 = 1500 RPM. Sale de la planta: con 6667 en MW142 y MW144 el programa anterior
// muestra 1000 RPM. La pantalla y sus rutas trabajan siempre en RPM; se convierte al leer y al escribir.
const ESCALA_RPM = {
    aPlc: rpm => Math.round(rpm * 10000 / 1500),
    dePlc: valor => Math.round(valor * 1500 / 10000)
};
const RPM_MAXIMAS = 1500;     // el 100 % de la escala

// RPM de la bomba (MW440). En el historial se guarda como está en el PLC y se convierte al
// mostrarla: así lo guardado de antes también se ve en RPM. Sin dato sigue siendo sin dato.
const rpmBombaDe = valor => valor === null || valor === undefined ? null : ESCALA_RPM.dePlc(valor);

// Los ÚNICOS registros que esta pantalla puede escribir, cada uno con su máximo. maximo: null =
// falta definirlo y ese valor no se puede escribir. Los de presión usan el tope de la pantalla.
//
// OP y caño: el monitor del ensayo los lee UNA sola vez, al empezar. Por eso no se cambian con un
// ensayo en curso (sinEnsayo): el registro ya quedó con los anteriores. El máximo 32767 entra en un
// registro de 16 bits, tenga o no signo. El legajo no está: es solo visual y no va al PLC.
const AJUSTABLES = {
    op:          { nombre: 'N.º de OP',       direccion: DIRECCIONES.op,                                  maximo: 32767, sinEnsayo: true },
    cano:        { nombre: 'N.º de caño',     direccion: DIRECCIONES.cano,                                maximo: 32767, sinEnsayo: true },
    sp:         { nombre: 'SP',              direccion: DIRECCIONES.consignas + CONSIGNAS.sp,            maximo: 10000 },
    limiteCarga: { nombre: 'Límite de carga', direccion: DIRECCIONES.consignas + CONSIGNAS.limiteCarga,   maximo: 10000 },
    rpmCarga:    { nombre: 'RPM de carga',    direccion: DIRECCIONES.consignas + CONSIGNAS.rpmCarga,      maximo: RPM_MAXIMAS, escala: ESCALA_RPM },
    rpmPrueba:   { nombre: 'RPM de prueba',   direccion: DIRECCIONES.consignas + CONSIGNAS.rpmPrueba,     maximo: RPM_MAXIMAS, escala: ESCALA_RPM }
};

// Valores que solo se muestran y vienen del PLC multiplicados por 100: se dividen y se redondean
// para que no tengan decimales. El tiempo actual del ensayo (MW156) es el único.
const SOLO_MOSTRAR = {
    tiempoEnsayo: valor => Math.round(valor / 100)
};

// El número que se muestra (y se pide) a partir del que está en el PLC
const dePlc = (campo, valor) => SOLO_MOSTRAR[campo] ? SOLO_MOSTRAR[campo](valor)
    : AJUSTABLES[campo]?.escala ? AJUSTABLES[campo].escala.dePlc(valor) : valor;

// Lo que se escribe en MW1 con cada botón de tiempo (solo en ensayo PH). Valores del usuario.
const TIEMPOS_PH = { 2: 1250, 10: 6050 };     // minutos del botón: valor

// Apagada si no está la variable (así queda en las PC de desarrollo). En el servidor la enciende
// docker-compose.yml.
const ESCRITURA_HABILITADA = process.env.BURSTING_ESCRITURA === '1';

// Los botones de la máquina tienen su propio interruptor: se pueden apagar sin perder lo demás.
const COMANDOS_HABILITADOS = ESCRITURA_HABILITADA && process.env.BURSTING_COMANDOS === '1';

const MAXIMOS = Object.fromEntries(Object.entries(AJUSTABLES).map(([campo, a]) => [campo, a.maximo]));

// Por qué este usuario no puede usar los botones de la máquina (null = puede).
function motivoSinComandos(usuario) {
    if (!usuario || !usuario.esAdmin) return 'Solo el administrador puede usar los botones de la máquina.';
    if (!COMANDOS_HABILITADOS) return 'Los botones de la máquina no están habilitados.';
    return null;
}

const dormir = ms => new Promise(listo => setTimeout(listo, ms));

// Por qué este usuario no puede fijar valores (null = puede).
function motivoSinEscritura(usuario) {
    if (!usuario || !usuario.esAdmin) return 'Solo el administrador puede cambiar estos valores.';
    if (!ESCRITURA_HABILITADA) return 'La escritura al PLC todavía no está habilitada.';
    return null;
}

const bit = (palabra, n) => !!((palabra >> n) & 1);

// Menos que el período con que consulta cada pantalla (1 s), así una sola pantalla siempre
// ve una lectura nueva; con varias abiertas, el PLC recibe como mucho ~1 lectura por segundo.
const CACHE_MS = 900;
const PLAZO_LECTURA_MS = 4000;
const MUESTRAS_CURVA = 2000;      // algo más de 30 min, lo máximo que muestra el gráfico
const TRAMO_MAXIMO_MS = 31 * 60 * 1000;    // lo más largo que se le puede pedir al historial de una vez

// Librerías del gráfico servidas desde node_modules y no desde internet: las PCs de planta
// pueden no tener salida a internet.
function carpetaPaquete(nombre) {

    // Algunos paquetes no exportan su package.json: en ese caso subimos
    // desde su archivo principal hasta la carpeta del paquete.
    let carpeta = path.dirname(require.resolve(nombre));

    while (path.basename(carpeta) !== nombre && path.dirname(carpeta) !== carpeta) {
        carpeta = path.dirname(carpeta);
    }

    return carpeta;
}

const ARCHIVOS_ESTATICOS = {
    'chart.min.js': path.join(carpetaPaquete('chart.js'), 'dist', 'chart.min.js')
};

const textoDe = err => String((err && (err.message || err.err)) || err);

// Mensaje para la pantalla cuando no se pudo hablar con el PLC. Es siempre el mismo y no
// lleva direcciones IP ni detalles internos (el detalle lo ve el administrador en el panel
// de Estado, con los errores del monitor del ensayo).
const MENSAJE_SIN_PLC = 'No hay comunicación con el PLC del ensayo';

// jsmodbus rechaza con err = 'ModbusException' cuando el PLC contestó con un código de error
// (por ejemplo, dirección inexistente); con cualquier otro código (Offline, Timeout, OutOfSync,
// Protocol...) el problema es la comunicación.
const esRespuestaDeError = err => !!err && err.err === 'ModbusException';

// Un PLC que contesta con menos datos de los pedidos se trata como una lectura que falló
// (si no, un dato que falta se vería como "apagado" o como un valor vacío).
function exigir(valor) {
    if (valor === undefined || valor === null) {
        throw { err: 'ModbusException', message: 'el PLC contestó con menos datos de los pedidos' };
    }
    return valor;
}

// Lo que va al historial de cada lectura. Sin comunicación queda todo vacío: el gráfico muestra el corte.
function muestraDe({ hora, conectado, datos }) {
    const d = conectado ? datos : {};
    return {
        hora,
        presion: d.presion ?? null,
        ensayando: d.ensayando === true ? 1 : d.ensayando === false ? 0 : null,
        valvulas: d.valvulas ? (d.valvulas.baja ? 1 : 0) + (d.valvulas.sube ? 2 : 0) : null,
        rpm: d.rpmBomba ?? null,    // sin convertir: ver rpmBombaDe
        sp: d.consignas ? d.consignas.sp : null,
        op: d.op ?? null,
        cano: d.cano ?? null
    };
}

module.exports = function montarBursting(app, { requierePermiso, requierePermisoPagina, requiereAdmin, registrarLog, crearClienteEnsayo, ensayoEnVivo }) {

    const permiso = requierePermiso('devanadoras');

    // Variables que el PLC se negó a leer y ya se avisaron en el log (se vuelve a avisar si
    // después se leen bien y vuelven a fallar). Así el log no se llena con una línea por segundo.
    // Los cortes de comunicación no se avisan acá: ya los registra el monitor del ensayo.
    const avisados = new Set();

    function recordarFallo(campo, err) {
        if (avisados.has(campo)) return;
        avisados.add(campo);

        // El motivo que dio el PLC (por ejemplo "ILLEGAL DATA ADDRESS"), si lo trae.
        const motivo = (err.response && err.response.body && err.response.body.message) || textoDe(err);

        console.warn(`Pantalla de Bursting: el PLC no dejó leer «${campo}» (dirección ${DIRECCIONES[campo]}): ${motivo}`);
    }

    // Una lectura completa. Nunca falla: si no hay comunicación devuelve conectado: false.
    async function hacerLectura() {

        const lectura = {
            hora: Date.now(),
            conectado: false,
            fallos: [],
            datos: { ensayando: null, resultado: null, automatico: null, op: null, cano: null, presion: null, tipoEnsayo: null, tiempoPh: null, consignas: null, estados: null, valvulas: null, rpmBomba: null }
        };

        let socket = null;
        let plazo = null;
        let leidas = 0;

        try {

            const conexion = await crearClienteEnsayo();
            socket = conexion.socket;
            const client = conexion.client;

            // Si el PLC se queda a medias, se corta la conexión y las lecturas pendientes fallan.
            plazo = setTimeout(() => socket.destroy(), PLAZO_LECTURA_MS);

            const leer = async (campo, pedir) => {
                try {
                    lectura.datos[campo] = await pedir();
                    leidas++;
                    avisados.delete(campo);
                } catch (err) {
                    lectura.fallos.push(campo);
                    if (esRespuestaDeError(err)) recordarFallo(campo, err);
                }
            };

            // En las bobinas se usa valuesAsArray (un booleano por bobina): "values" trae los
            // bytes crudos, con 8 bobinas por byte, y solo sirve para leer una bobina suelta.
            await leer('ensayando', async () => {
                const v = (await client.readCoils(DIRECCIONES.ensayando, 1)).response.body.valuesAsArray;
                return !!exigir(v[0]);
            });

            await leer('resultado', async () => {
                const v = (await client.readCoils(DIRECCIONES.resultado, 2)).response.body.valuesAsArray;
                exigir(v[1]);
                return { aprobado: !!v[0], rechazado: !!v[1] };
            });

            await leer('automatico', async () => {
                const v = (await client.readCoils(DIRECCIONES.automatico, 1)).response.body.valuesAsArray;
                return !!exigir(v[0]);
            });

            const registro = async direccion =>
                exigir((await client.readHoldingRegisters(direccion, 1)).response.body.values[0]);

            await leer('op', () => registro(DIRECCIONES.op));
            await leer('cano', () => registro(DIRECCIONES.cano));
            await leer('presion', () => registro(DIRECCIONES.presion));
            await leer('tipoEnsayo', async () => bit(await registro(DIRECCIONES.tipoEnsayo), 0) ? 'ph' : 'bursting');
            await leer('tiempoPh', () => registro(DIRECCIONES.tiempoPh));

            await leer('consignas', async () => {
                const cuantos = Math.max(...Object.values(CONSIGNAS)) + 1;
                const v = (await client.readHoldingRegisters(DIRECCIONES.consignas, cuantos)).response.body.values;
                return Object.fromEntries(Object.entries(CONSIGNAS).map(([nombre, i]) => [nombre, dePlc(nombre, exigir(v[i]))]));
            });

            await leer('estados', async () => {
                const palabra = await registro(DIRECCIONES.estados);
                return { bomba: bit(palabra, 0), paradaEmergencia: bit(palabra, 4), sensorAbajo: bit(palabra, 6), sensorArriba: bit(palabra, 7) };
            });

            await leer('valvulas', async () => {
                const palabra = await registro(DIRECCIONES.valvulas);
                return { baja: bit(palabra, 4), sube: bit(palabra, 5) };
            });

            await leer('rpmBomba', () => registro(DIRECCIONES.rpmBomba));

            // Si no se pudo leer ninguna, no hay comunicación aunque la conexión se haya abierto.
            lectura.conectado = leidas > 0;

        } catch {

            lectura.conectado = false;

        } finally {

            clearTimeout(plazo);

            if (socket) {
                try { socket.destroy(); } catch { /* ya estaba cerrado */ }
            }
        }

        lectura.hora = Date.now();
        return lectura;
    }

    const historial = abrirHistorial();
    const purgar = () => historial.purgar()
        .catch(err => console.error('Error borrando lo viejo del historial de Bursting:', err.message));
    purgar();
    setInterval(purgar, 60 * 60 * 1000).unref();

    let ultima = null;
    let lecturaEnCurso = null;

    // Pico y curva de la presión del ensayo en curso, solo en memoria. Se empieza de cero con
    // cada ensayo (los distingue la hora de inicio que informa el monitor).
    let historia = { inicio: null, maximo: null, muestras: [] };    // muestras: [hora, presión | null]

    function historiaDe(vivo) {
        const inicio = vivo.activo ? vivo.inicioMs : null;
        if (historia.inicio !== inicio) historia = { inicio, maximo: null, muestras: [] };
        return historia;
    }

    function anotar(lectura) {
        const actual = historiaDe(ensayoEnVivo());
        if (actual.inicio === null) return;

        const valor = lectura.datos.presion;
        actual.muestras.push([lectura.hora, valor]);
        if (actual.muestras.length > MUESTRAS_CURVA) actual.muestras.shift();
        if (valor !== null && (actual.maximo === null || valor > actual.maximo)) actual.maximo = valor;
    }

    function leerPlc() {

        if (ultima && Date.now() - ultima.hora < CACHE_MS) {
            return Promise.resolve(ultima);
        }

        if (!lecturaEnCurso) {
            lecturaEnCurso = hacerLectura()
                .then(lectura => { ultima = lectura; anotar(lectura); historial.guardar(muestraDe(lectura)); return lectura; })
                .finally(() => { lecturaEnCurso = null; });
        }

        return lecturaEnCurso;
    }

    // Se lee siempre, para el historial. Se llama seguido pero leerPlc solo va al PLC cuando la
    // última lectura ya tiene CACHE_MS: así no se saltea ninguna si el PLC tarda en contestar.
    // (leerPlc nunca falla.)
    setInterval(leerPlc, 250).unref();

    app.get('/bursting', requierePermisoPagina('devanadoras'), (req, res) => {
        res.sendFile(path.join(__dirname, '..', 'protegido', 'bursting.html'));
    });

    app.get('/bursting-assets/:archivo', permiso, (req, res) => {
        const archivo = ARCHIVOS_ESTATICOS[req.params.archivo];
        if (!archivo) return res.status(404).send('No existe');
        res.sendFile(archivo, { maxAge: '1d' });
    });

    // Estado en vivo. Con ?curva=1 suma la curva de presión del ensayo en curso (la pantalla lo pide
    // una sola vez al abrirse, para no perder el gráfico si se recarga a mitad de un ensayo).
    app.get('/api/bursting/estado', permiso, async (req, res) => {

        const lectura = await leerPlc();
        const vivo = ensayoEnVivo();
        const actual = historiaDe(vivo);

        const motivo = motivoSinEscritura(req.usuario);
        const motivoComandos = motivoSinComandos(req.usuario);

        const respuesta = {
            hora: lectura.hora,
            escritura: { permitida: !motivo, motivo, maximos: MAXIMOS },
            comandos: { permitidos: !motivoComandos, motivo: motivoComandos },
            plc: {
                conectado: lectura.conectado,
                error: lectura.conectado ? null : MENSAJE_SIN_PLC
            },
            // Variables sueltas que no se pudieron leer aunque el PLC responda (a la pantalla le
            // alcanza con saber cuáles, el detalle queda en el log).
            fallos: lectura.conectado ? lectura.fallos : [],
            ensayando: lectura.conectado ? lectura.datos.ensayando : null,
            resultado: lectura.conectado ? lectura.datos.resultado : null,
            automatico: lectura.conectado ? lectura.datos.automatico : null,
            op: lectura.conectado ? lectura.datos.op : null,
            cano: lectura.conectado ? lectura.datos.cano : null,
            presion: lectura.conectado ? lectura.datos.presion : null,
            tipoEnsayo: lectura.conectado ? lectura.datos.tipoEnsayo : null,
            tiempoPh: lectura.conectado ? lectura.datos.tiempoPh : null,
            tiemposPh: TIEMPOS_PH,
            consignas: lectura.conectado ? lectura.datos.consignas : null,
            estados: lectura.conectado ? lectura.datos.estados : null,
            valvulas: lectura.conectado ? lectura.datos.valvulas : null,
            rpmBomba: lectura.conectado ? rpmBombaDe(lectura.datos.rpmBomba) : null,
            ensayo: {
                activo: vivo.activo,
                enGracia: vivo.activo && vivo.enGracia,
                inicio: vivo.activo ? vivo.inicioMs : null,
                muestras: actual.muestras.length,
                maximo: actual.maximo
            }
        };

        if (req.query.curva === '1' && vivo.activo) {
            respuesta.ensayo.curva = actual.muestras.slice();
        }

        res.set('Cache-Control', 'no-store');
        res.json(respuesta);
    });

    // ---------- HISTORIAL (volver atrás en el gráfico) ----------

    const leyendoHistorial = async (res, pedir) => {
        try {
            const datos = await pedir();
            res.set('Cache-Control', 'no-store');
            res.json(datos);
        } catch (err) {
            console.error('No se pudo leer el historial de Bursting:', err.message);
            res.status(500).json({ error: 'No se pudo leer lo guardado.' });
        }
    };

    // ?ultimos=segundos (hasta ahora, según el reloj del servidor) o ?desde=&hasta= (milisegundos)
    app.get('/api/bursting/historial', permiso, (req, res) => {

        const ahora = Date.now();
        const ultimos = Number(req.query.ultimos);
        const desde = ultimos > 0 ? ahora - ultimos * 1000 : Number(req.query.desde);
        const hasta = ultimos > 0 ? ahora : Number(req.query.hasta);

        if (!(Number.isFinite(desde) && Number.isFinite(hasta) && hasta > desde && hasta - desde <= TRAMO_MAXIMO_MS)) {
            return res.status(400).json({ error: 'Ese tramo no se puede pedir.' });
        }

        return leyendoHistorial(res, async () => {
            const { primera, muestras } = await historial.tramo(desde, hasta);
            // El quinto dato de cada muestra es la RPM de la bomba, guardada como está en el PLC
            return { primera, muestras: muestras.map(m => m.with(4, rpmBombaDe(m[4]))) };
        });
    });

    app.get('/api/bursting/ensayos', permiso, (req, res) =>
        leyendoHistorial(res, async () => ({ ensayos: await historial.ensayos() })));

    // ---------- PRESIÓN DE DISEÑO DE LA OP (RN, solo se muestra) ----------

    // ?op=número. encontrada: false si la OP no está en RN; esFibra: false si es de acero,
    // revestido, etc. (sin presión).
    app.get('/api/bursting/diseno', permiso, async (req, res) => {

        const texto = String(req.query.op || '');
        if (!/^\d{1,9}$/.test(texto) || Number(texto) === 0) {
            return res.status(400).json({ error: 'OP inválida.' });
        }

        const op = Number(texto);

        if (!rn.estaConfigurado()) {
            return res.status(503).json({ error: 'Falta configurar la conexión a RN.' });
        }

        try {
            const datos = await rn.buscarOp(op);
            res.set('Cache-Control', 'no-store');
            res.json(datos ? { op, encontrada: true, ...datos } : { op, encontrada: false });
        } catch (err) {
            console.error(`Pantalla de Bursting: no se pudo buscar la OP ${op} en RN:`, err.message);
            res.status(502).json({ error: 'No se pudo consultar RN.' });
        }
    });

    // ---------- ESCRIBIR EN EL PLC ----------
    let escribiendo = false;

    // Escribe un registro y lo vuelve a leer para comprobarlo; todo queda en el Registro de Cambios.
    // soloEnPh: se escribe únicamente si en ese momento el PLC está en ensayo PH.
    // sinEnsayo: se escribe únicamente si en ese momento no hay un ensayo en curso (M12 apagada).
    // escala: si el PLC guarda el valor en otra unidad. valor, antes y despues van en la de la pantalla.
    async function escribirEnPlc(req, res, { campo, nombre, direccion, valor, soloEnPh, sinEnsayo, escala }) {

        const error = (estado, mensaje) => res.status(estado).json({ error: mensaje });
        const enPlc = escala ? escala.aPlc(valor) : valor;
        const nota = escala ? ` (${enPlc} en el PLC)` : '';

        if (escribiendo) return error(409, 'Hay otro cambio en curso, probá de nuevo en unos segundos.');

        escribiendo = true;

        let socket = null;
        let plazo = null;
        let antes = null;
        let paso = 'antes';     // 'antes' | 'escribiendo' | 'escrito'

        try {

            const conexion = await crearClienteEnsayo();
            socket = conexion.socket;
            const client = conexion.client;
            plazo = setTimeout(() => socket.destroy(), PLAZO_LECTURA_MS);

            const leerRegistro = async d => exigir((await client.readHoldingRegisters(d, 1)).response.body.values[0]);
            const leerValor = async () => {
                const leido = await leerRegistro(direccion);
                return escala ? escala.dePlc(leido) : leido;
            };

            if (soloEnPh && !bit(await leerRegistro(DIRECCIONES.tipoEnsayo), 0)) {
                return error(409, 'El PLC no está en ensayo PH: no se cambió nada.');
            }

            if (sinEnsayo) {
                const v = (await client.readCoils(DIRECCIONES.ensayando, 1)).response.body.valuesAsArray;
                if (exigir(v[0])) return error(409, 'Hay un ensayo en curso: no se cambió nada. Esperá a que termine.');
            }

            antes = await leerValor();

            paso = 'escribiendo';
            await client.writeSingleRegister(direccion, enPlc);
            paso = 'escrito';

            const despues = await leerValor();

            console.log(`Pantalla de Bursting: ${req.usuario.usuario} fijó «${campo}» (dirección ${direccion}): ${antes} -> ${valor}${nota}, leído ${despues}`);
            registrarLog(req, 'bursting', `Fijó ${nombre} (MW${direccion}) en ${valor}${nota}`, { antes, pedido: valor, leido: despues });

            if (despues !== valor) {
                return error(502, `Se envió ${valor} pero el PLC quedó en ${despues}. Revisalo en la pantalla del PLC.`);
            }

            res.json({ ok: true, antes, despues });

        } catch (err) {

            // Sin cambio: falló antes de escribir, o el PLC contestó que rechaza la escritura.
            const sinCambio = paso === 'antes' || (paso === 'escribiendo' && esRespuestaDeError(err));
            const mensaje = !sinCambio ? 'No se pudo confirmar el cambio. Revisá el valor en la pantalla del PLC.'
                : esRespuestaDeError(err) ? 'El PLC rechazó el pedido: no se cambió nada.'
                : 'No hay comunicación con el PLC: no se cambió nada.';

            console.error(`Pantalla de Bursting: no se pudo fijar «${campo}» (dirección ${direccion}) en ${valor}${nota}: ${textoDe(err)}`);
            registrarLog(req, 'bursting', `No se pudo fijar ${nombre} (MW${direccion}) en ${valor}${nota}` + (sinCambio ? '' : ' (sin confirmar si se aplicó)'), { antes, pedido: valor });

            error(502, mensaje);

        } finally {

            clearTimeout(plazo);

            if (socket) {
                try { socket.destroy(); } catch { /* ya estaba cerrado */ }
            }

            ultima = null;          // la próxima consulta vuelve a leer el PLC
            escribiendo = false;
        }
    }

    // Pedidos que escriben: primero el permiso (solo administrador) y el interruptor.
    function conEscritura(atender) {
        return [requiereAdmin, (req, res) => {
            if (!ESCRITURA_HABILITADA) return res.status(403).json({ error: 'La escritura al PLC todavía no está habilitada.' });
            return atender(req, res, mensaje => res.status(400).json({ error: mensaje }));
        }];
    }

    app.post('/api/bursting/ajuste', ...conEscritura((req, res, invalido) => {

        const { campo, valor } = req.body || {};

        if (typeof campo !== 'string' || !Object.hasOwn(AJUSTABLES, campo)) return invalido('Ese valor no se puede cambiar.');

        const { nombre, direccion, maximo, sinEnsayo, escala } = AJUSTABLES[campo];

        if (maximo === null) return invalido(`Falta definir el máximo de «${nombre}».`);

        // Number.isInteger rechaza también los textos ("5000"), así que un formulario no sirve.
        if (!Number.isInteger(valor) || valor < 0 || valor > maximo) {
            return invalido(`«${nombre}» tiene que ser un número entero entre 0 y ${maximo}.`);
        }

        return escribirEnPlc(req, res, { campo, nombre, direccion, valor, sinEnsayo, escala });
    }));

    app.post('/api/bursting/tiempo', ...conEscritura((req, res, invalido) => {

        const { minutos } = req.body || {};

        if (minutos !== 2 && minutos !== 10) return invalido('El tiempo tiene que ser de 2 o de 10 minutos.');

        return escribirEnPlc(req, res, {
            campo: 'tiempoPh',
            nombre: `el tiempo de PH de ${minutos} min`,
            direccion: DIRECCIONES.tiempoPh,
            valor: TIEMPOS_PH[minutos],
            soloEnPh: true
        });
    }));

    // ---------- BOTONES DE LA MÁQUINA ----------

    // Una conexión para un trabajo corto. Si el PLC se queda a medias, se corta.
    async function conPlc(trabajo) {
        const { socket, client } = await crearClienteEnsayo();
        const plazo = setTimeout(() => socket.destroy(), PLAZO_LECTURA_MS);
        try {
            return await trabajo(client);
        } finally {
            clearTimeout(plazo);
            try { socket.destroy(); } catch { /* ya estaba cerrado */ }
        }
    }

    const leerBobina = async (client, n) => !!exigir((await client.readCoils(n, 1)).response.body.valuesAsArray[0]);

    // Vuelve a 0 la bobina de un pulsador. No se rinde: una orden que quede puesta es lo peor que
    // puede pasar acá, así que insiste con conexiones nuevas hasta lograrlo.
    function soltar(bobina) {
        return new Promise(listo => {
            let avisado = false;
            const intentar = async () => {
                try {
                    await conPlc(client => client.writeSingleCoil(bobina, false));
                    if (avisado) console.log(`Pantalla de Bursting: la orden M${bobina} ya se soltó.`);
                    listo(true);
                } catch (err) {
                    if (!avisado) console.error(`Pantalla de Bursting: la orden M${bobina} quedó sin soltar, se sigue intentando: ${textoDe(err)}`);
                    avisado = true;
                    setTimeout(intentar, ESPERA_SOLTAR_MS);
                }
            };
            intentar();
        });
    }

    // Después de un inicio o un paro: ¿el PLC marca lo que se pidió? true, false o null (no se pudo ver)
    async function esperarEnsayo(enCurso) {
        const limite = Date.now() + PLAZO_EFECTO_MS;
        let visto = null;
        do {
            try {
                visto = await conPlc(client => leerBobina(client, DIRECCIONES.ensayando)) === enCurso;
            } catch { /* se vuelve a probar */ }
            if (visto) return true;
            await dormir(250);
        } while (Date.now() < limite);
        return visto;
    }

    // Cuántas veces se pidió el paro: un inicio que venía en camino no sale si entre medio hubo uno
    let paros = 0;

    async function mandar(req, res, clave) {

        if (clave === 'paro') paros++;
        const parosAlEmpezar = paros;

        const { nombre, pulso, bobina, valor, ph, sinEnsayo, urgente } = COMANDOS[clave];
        const direccion = pulso ?? bobina;
        const donde = direccion === undefined ? `MW${DIRECCIONES.tipoEnsayo}.0` : `M${direccion}`;
        const error = (estado, mensaje) => res.status(estado).json({ error: mensaje });

        if (!urgente) {
            if (escribiendo) return error(409, 'Hay otro cambio en curso, probá de nuevo en unos segundos.');
            escribiendo = true;
        }

        let mandado = false;      // true desde que la orden pudo haber llegado al PLC

        try {

            const frenado = await conPlc(async client => {

                if (sinEnsayo && await leerBobina(client, DIRECCIONES.ensayando)) {
                    return 'Hay un ensayo en curso: no se mandó nada.';
                }
                if (clave === 'inicio' && await leerBobina(client, COMANDOS.paro.pulso)) {
                    return 'El paro está puesto en el PLC: no se mandó el inicio.';
                }
                if (clave === 'inicio' && paros !== parosAlEmpezar) {
                    return 'Se apretó el paro: no se mandó el inicio.';
                }

                if (pulso !== undefined) {
                    mandado = true;
                    await client.writeSingleCoil(pulso, true);
                } else if (bobina !== undefined) {
                    mandado = true;
                    await client.writeSingleCoil(bobina, valor);
                    if (await leerBobina(client, bobina) !== valor) throw new Error('el PLC no tomó el cambio');
                } else {
                    const leer = async () => exigir((await client.readHoldingRegisters(DIRECCIONES.tipoEnsayo, 1)).response.body.values[0]);
                    const palabra = await leer();
                    mandado = true;
                    await client.writeSingleRegister(DIRECCIONES.tipoEnsayo, ph ? palabra | 1 : palabra & 0xFFFE);
                    if (bit(await leer(), 0) !== ph) throw new Error('el PLC no tomó el cambio');
                }
                return null;
            });

            if (frenado) return error(409, frenado);

            let aviso = null;

            if (pulso !== undefined) {
                await dormir(PULSO_MS);
                const soltada = await Promise.race([soltar(pulso), dormir(PLAZO_SOLTAR_MS).then(() => false)]);
                mandado = false;      // de soltarla ya se está ocupando

                if (!soltada) {
                    aviso = `OJO: la orden quedó puesta en el PLC (M${pulso}) y no se pudo soltar. Se sigue intentando: revisalo YA en la máquina.`;
                } else {
                    const efecto = await esperarEnsayo(clave === 'inicio');
                    if (!efecto) {
                        aviso = clave === 'inicio'
                            ? 'Se mandó el inicio, pero el PLC no marca un ensayo en curso. Revisá en la máquina.'
                            : 'Se mandó el paro, pero el PLC sigue marcando un ensayo en curso. Revisá en la máquina; si hace falta, usá la parada de emergencia.';
                    }
                }
            }

            console.log(`Pantalla de Bursting: ${req.usuario.usuario} mandó «${clave}» (${donde})${aviso ? ': ' + aviso : ''}`);
            registrarLog(req, 'bursting', `Mandó ${nombre} (${donde})`, { aviso });

            if (aviso) return error(502, aviso);

            res.json({ ok: true });

        } catch (err) {

            // Si el PLC contestó que rechaza la orden, no la aplicó. Si no contestó, pudo aplicarla.
            const rechazada = esRespuestaDeError(err);
            const enDuda = mandado && !rechazada;

            // Un pulsador que pudo haber quedado en 1 se suelta pase lo que pase
            if (enDuda && pulso !== undefined) soltar(pulso);

            console.error(`Pantalla de Bursting: no se pudo mandar «${clave}» (${donde}): ${textoDe(err)}`);
            registrarLog(req, 'bursting', `No se pudo mandar ${nombre} (${donde})` + (enDuda ? ' (sin confirmar si se aplicó)' : ''), {});

            const mensaje = enDuda ? 'No se pudo confirmar la orden. Revisá en la máquina.'
                : rechazada ? 'El PLC rechazó la orden: no se hizo nada.'
                : 'No hay comunicación con el PLC: no se mandó nada.';

            error(502, clave === 'paro' ? `${mensaje} Si hace falta, usá la parada de emergencia.` : mensaje);

        } finally {

            ultima = null;          // la próxima consulta vuelve a leer el PLC
            if (!urgente) escribiendo = false;
        }
    }

    app.post('/api/bursting/comando', requiereAdmin, (req, res) => {

        if (!COMANDOS_HABILITADOS) return res.status(403).json({ error: 'Los botones de la máquina no están habilitados.' });

        const { comando } = req.body || {};

        if (typeof comando !== 'string' || !Object.hasOwn(COMANDOS, comando)) {
            return res.status(400).json({ error: 'Esa orden no existe.' });
        }

        return mandar(req, res, comando);
    });
};
