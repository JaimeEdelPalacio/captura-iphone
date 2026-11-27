'use strict';
/*
 * Captura interior para iPhone (app web que se añade a la pantalla de inicio).
 * Prueba qué se puede hacer en un iPhone SIN app nativa: acelerómetro y giroscopio
 * (DeviceMotion), orientación y brújula (DeviceOrientation), GPS, pasos y plano.
 * Wi-Fi, Bluetooth y barómetro NO están al alcance de una web en iPhone.
 *
 * Graba con el mismo formato que la app Android (sensores.csv, gps.csv, marcas.csv)
 * más eventos.csv (huecos, pantalla, permisos) y pasos.csv (posición por pasos en vivo).
 * Todo se guarda en IndexedDB cada 2 s, así que sobrevive a un cierre o recarga.
 */
const VERSION = '0.1.0';
const $ = (s) => document.querySelector(s);
const RAD = Math.PI / 180;

// ------------------------------------------------------------------ utilidades
const f = (v, d = 4) => (v === null || v === undefined || Number.isNaN(v)) ? '' : (+v).toFixed(d).replace(/\.?0+$/, '');
const hyp = (x, y) => Math.sqrt(x * x + y * y);
const norm180 = (a) => ((a + 540) % 360) - 180;
function mezclarAngulos(a, b, peso) { // media circular en grados
  const x = (1 - peso) * Math.cos(a * RAD) + peso * Math.cos(b * RAD);
  const y = (1 - peso) * Math.sin(a * RAD) + peso * Math.sin(b * RAD);
  return Math.atan2(y, x) / RAD;
}
function aviso(texto, ms = 2500) {
  const a = $('#aviso'); a.textContent = texto; a.style.display = 'block';
  clearTimeout(aviso.t); aviso.t = setTimeout(() => (a.style.display = 'none'), ms);
}
function vibrar(ms) { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) { /* iPhone no vibra desde la web */ } }
const esStandalone = () => window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

// ------------------------------------------------------------------ almacén (IndexedDB)
let bd;
function abrirBD() {
  return new Promise((ok, mal) => {
    const r = indexedDB.open('captura_iphone', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('trozos', { autoIncrement: true }).createIndex('sesion', 'sesion');
      d.createObjectStore('sesiones', { keyPath: 'id' });
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => mal(r.error);
  });
}
function bdHacer(almacen, modo, fn) {
  return new Promise((ok, mal) => {
    const t = bd.transaction(almacen, modo);
    let res;
    const peticion = fn(t.objectStore(almacen));
    if (peticion) peticion.onsuccess = () => (res = peticion.result);
    t.oncomplete = () => ok(res);
    t.onerror = () => mal(t.error);
    t.onabort = () => mal(t.error);
  });
}
const guardarSesion = (s) => bdHacer('sesiones', 'readwrite', (a) => a.put(s));
const leerSesiones = () => bdHacer('sesiones', 'readonly', (a) => a.getAll());
const leerSesion = (id) => bdHacer('sesiones', 'readonly', (a) => a.get(id));
const leerTrozos = (id) => bdHacer('trozos', 'readonly', (a) => a.index('sesion').getAll(id));
async function borrarSesion(id) {
  await bdHacer('trozos', 'readwrite', (a) => {
    const r = a.index('sesion').openKeyCursor(IDBKeyRange.only(id));
    r.onsuccess = () => { const c = r.result; if (c) { a.delete(c.primaryKey); c.continue(); } };
  });
  await bdHacer('sesiones', 'readwrite', (a) => a.delete(id));
}

// ------------------------------------------------------------------ grabación
const CABECERAS = {
  'sensores.csv': 't_ns,tipo,precision,v0,v1,v2,v3,v4,v5',
  'gps.csv': 't_ns,proveedor,lat,lon,altitud,precision_m,precision_vertical_m,velocidad,rumbo',
  'marcas.csv': 't_ns,n,tipo,plano,planta,x_px,y_px,ancho_px,alto_px,nota',
  'eventos.csv': 't_ns,evento,detalle',
  'pasos.csv': 't_ns,n,rumbo_giro_grados,rumbo_brujula_grados,x_giro_m,y_giro_m,x_brujula_m,y_brujula_m',
};
let sesion = null;        // {id, inicio_epoch_ms, ...} mientras se graba
let pendiente = {};       // fichero → [líneas] aún no guardadas
let nLineas = 0, nGuardadas = 0;
const ahoraNs = () => Math.round((performance.timeOrigin + performance.now() - sesion.inicio_epoch_ms) * 1e6);

function escribir(fichero, linea) {
  if (!sesion) return;
  (pendiente[fichero] ||= []).push(linea);
  nLineas++;
}
function evento(nombre, detalle = '') {
  if (sesion) escribir('eventos.csv', `${ahoraNs()},${nombre},"${String(detalle).replace(/"/g, "'")}"`);
}
async function volcar() {
  if (!sesion || !bd) return;
  const lotes = pendiente; pendiente = {};
  const id = sesion.id;
  const filas = Object.entries(lotes).filter(([, l]) => l.length);
  if (!filas.length) return;
  try {
    await bdHacer('trozos', 'readwrite', (a) => {
      for (const [fichero, lineas] of filas) a.add({ sesion: id, fichero, texto: lineas.join('\n') + '\n' });
    });
    for (const [, l] of filas) nGuardadas += l.length;
    if (sesion && sesion.id === id) { sesion.pasos = pasos.n; await guardarSesion(sesion); }
  } catch (e) {
    // si falla, se devuelven al principio para el siguiente intento
    for (const [fichero, l] of filas) pendiente[fichero] = l.concat(pendiente[fichero] || []);
    aviso('No se pudo guardar: ' + e);
  }
}
setInterval(volcar, 2000);

function nombreSesion(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getFullYear() % 100)}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}_iPhone`;
}

async function empezar(reanudar) {
  if (reanudar) {
    sesion = await leerSesion(reanudar);
    sesion.reanudaciones = (sesion.reanudaciones || 0) + 1;
    pasos.n = sesion.pasos || 0;
  } else {
    const id = nombreSesion();
    sesion = { id, inicio_epoch_ms: Date.now(), terminada: false, app: 'pwa_iphone', version_app: VERSION, n_marca: 0 };
    pendiente = {};
    pasos.n = 0; huecos = 0; huecoMax = 0; marcas = [];
    for (const [fich, cab] of Object.entries(CABECERAS)) escribir(fich, cab);
  }
  sesion.terminada = false;
  sesion.plano = planoActual ? planoActual.fichero : null;
  await guardarSesion(sesion);
  localStorage.setItem('grabando', sesion.id);
  evento(reanudar ? 'reanudada' : 'inicio', navigator.userAgent);
  evento('plano', sesion.plano || '');
  evento('standalone', esStandalone());
  ultimoMov = 0;
  pdrG.reiniciar(); pdrB.reiniciar();
  await pedirPantalla();
  pintarModo();
  refrescarVivo();
}

async function parar() {
  if (!sesion) return;
  evento('fin', '');
  sesion.terminada = true;
  sesion.fin_epoch_ms = Date.now();
  sesion.medido = medidas();
  sesion.capacidades = capacidades();
  sesion.pasos = pasos.n;
  await volcar();
  await guardarSesion(sesion);
  localStorage.removeItem('grabando');
  const s = sesion;
  sesion = null;
  soltarPantalla();
  pintarModo();
  pintarSesiones();
  aviso(`Guardada ${s.id}: ${s.n_marca} marcas, ${s.pasos} pasos`, 4000);
}

// ------------------------------------------------------------------ pantalla encendida (Wake Lock)
let candado = null;
async function pedirPantalla() {
  if (!('wakeLock' in navigator)) { evento('wakelock', 'no existe'); return; }
  try {
    candado = await navigator.wakeLock.request('screen');
    evento('wakelock', 'concedido');
    candado.addEventListener('release', () => evento('wakelock', 'soltado'));
  } catch (e) { evento('wakelock', 'error ' + e.name); }
}
function soltarPantalla() { try { candado && candado.release(); } catch (e) { /* nada */ } candado = null; }
document.addEventListener('visibilitychange', async () => {
  evento('visible', document.visibilityState);
  if (document.visibilityState === 'hidden') volcar();
  else if (sesion) await pedirPantalla();
});
window.addEventListener('pagehide', () => { evento('pagehide', ''); volcar(); });

// ------------------------------------------------------------------ pasos (como el motor Android)
// Butterworth paso bajo 2.º orden a 3 Hz sobre el módulo del acelerómetro; pico ≥ 11 m/s²,
// separado ≥ 0,3 s del anterior y con prominencia ≥ 0,8.
const pasos = {
  n: 0, fs: 0, b0: 0, b1: 0, b2: 0, a1: 0, a2: 0,
  x1: NaN, x2: 0, y1: 0, y2: 0, f1: 0, f2: 0, t1: 0, tUlt: -1e18, minDesde: 1e9,
  coef(fs) {
    const k = Math.tan(Math.PI * 3 / fs), n = 1 / (1 + Math.SQRT2 * k + k * k);
    this.b0 = k * k * n; this.b1 = 2 * this.b0; this.b2 = this.b0;
    this.a1 = 2 * (k * k - 1) * n; this.a2 = (1 - Math.SQRT2 * k + k * k) * n; this.fs = fs;
  },
  muestra(t, ax, ay, az, fs) {
    if (!this.fs || Math.abs(fs - this.fs) / this.fs > 0.2) { this.coef(fs); this.x1 = NaN; }
    const m = hyp(hyp(ax, ay), az);
    if (Number.isNaN(this.x1)) { this.x1 = this.x2 = this.y1 = this.y2 = this.f1 = this.f2 = m; this.t1 = t; this.minDesde = m; return false; }
    const y = this.b0 * m + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = m; this.y2 = this.y1; this.y1 = y;
    let paso = false;
    if (this.f1 > this.f2 && this.f1 >= y && this.f1 >= 11.0 && this.t1 - this.tUlt >= 3e8 && this.f1 - this.minDesde >= 0.8) {
      this.tUlt = this.t1; this.minDesde = this.f1; this.n++; paso = true;
    }
    this.minDesde = Math.min(this.minDesde, y);
    this.f2 = this.f1; this.f1 = y; this.t1 = t;
    return paso;
  },
};

// ------------------------------------------------------------------ rumbo
// «giro»: rumbo de la fórmula W3C con alpha/beta/gamma de deviceorientation. En iPhone
//   alpha es relativo (giroscopio, sin brújula): no le afectan los hierros, pero deriva.
// «brújula»: webkitCompassHeading (iPhone) o alpha absoluto (Android/Chrome).
function rumboW3C(alpha, beta, gamma) {
  const x = (beta || 0) * RAD, y = (gamma || 0) * RAD, z = (alpha || 0) * RAD;
  const cX = Math.cos(x), cY = Math.cos(y), cZ = Math.cos(z), sX = Math.sin(x), sY = Math.sin(y), sZ = Math.sin(z);
  const Vx = -cZ * sY - sZ * sX * cY, Vy = -sZ * sY + cZ * sX * cY;
  let h = Math.atan(Vx / Vy);
  if (Vy < 0) h += Math.PI; else if (Vx < 0) h += 2 * Math.PI;
  return h / RAD;
}
let rumboGiro = null, rumboBrujula = null, precisionBrujula = null;

// ------------------------------------------------------------------ posición por pasos
// Empieza en la primera marca. Entre dos marcas aprende el giro entre el rumbo del móvil
// y el plano, y la escala del paso. En cada marca anota el error y se recoloca.
class Pdr {
  constructor(nombre) { this.nombre = nombre; this.reiniciar(); }
  reiniciar() { this.p = null; this.ult = null; this.offset = null; this.escala = 1; this.cx = 0; this.cy = 0; this.nc = 0; this.errores = []; this.rastro = []; }
  paso(rumbo, largo) {
    if (rumbo === null) return;
    this.cx += Math.sin(rumbo * RAD) * largo; this.cy -= Math.cos(rumbo * RAD) * largo; this.nc++;
    if (this.p && this.offset !== null) {
      const q = (rumbo + this.offset) * RAD, l = largo * this.escala;
      this.p = [this.p[0] + Math.sin(q) * l, this.p[1] - Math.cos(q) * l];
      this.rastro.push(this.p);
      if (this.rastro.length > 400) this.rastro.shift();
    }
  }
  marca(m) {
    let err = null;
    if (this.p && this.offset !== null) { err = hyp(this.p[0] - m[0], this.p[1] - m[1]); this.errores.push(err); }
    if (this.ult && this.nc >= 4) {
      const vx = m[0] - this.ult[0], vy = m[1] - this.ult[1], lv = hyp(vx, vy), lc = hyp(this.cx, this.cy);
      if (lv > 1.5 && lc > 0.5) {
        const off = norm180((Math.atan2(vx, -vy) - Math.atan2(this.cx, -this.cy)) / RAD);
        this.offset = this.offset === null ? off : mezclarAngulos(this.offset, off, 0.5);
        const esc = Math.min(1.6, Math.max(0.6, lv / lc));
        this.escala = this.errores.length ? 0.5 * this.escala + 0.5 * esc : esc;
      }
    }
    this.p = [m[0], m[1]]; this.ult = [m[0], m[1]]; this.cx = 0; this.cy = 0; this.nc = 0;
    this.rastro = [this.p];
    return err;
  }
  mediana() {
    if (!this.errores.length) return null;
    const s = [...this.errores].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  }
}
const pdrG = new Pdr('giro'), pdrB = new Pdr('brújula');
const LARGO_PASO = 0.7;

// ------------------------------------------------------------------ sensores
let permisoMov = 'sin pedir', permisoGeo = 'sin pedir';
let nMov = 0, nOri = 0, ultimoMov = 0, intervaloMov = null, hayRotacion = false, hayAccLin = false;
let hzMov = 0, hzOri = 0, huecos = 0, huecoMax = 0;
let ultimaGeo = null, nGeo = 0;
let accSignoZ = null;

function alMovimiento(e) {
  const tPerf = performance.now();
  nMov++;
  if (e.interval) intervaloMov = e.interval > 1 ? e.interval : e.interval * 1000; // iPhone da ms; la norma, s
  if (sesion && ultimoMov && tPerf - ultimoMov > 1000) {
    huecos++; huecoMax = Math.max(huecoMax, tPerf - ultimoMov);
    evento('hueco_sensores_ms', Math.round(tPerf - ultimoMov));
  }
  ultimoMov = tPerf;
  const g = e.accelerationIncludingGravity, a = e.acceleration, r = e.rotationRate;
  if (g && g.x !== null && accSignoZ === null && Math.abs(g.z) > 8) accSignoZ = Math.sign(g.z);
  if (!sesion) return;
  const t = ahoraNs();
  if (g && g.x !== null) {
    escribir('sensores.csv', `${t},acc,3,${f(g.x)},${f(g.y)},${f(g.z)},,,`);
    const fs = intervaloMov ? 1000 / intervaloMov : 60;
    if (pasos.muestra(t, g.x, g.y, g.z, fs)) darPaso(t);
  }
  if (a && a.x !== null) { hayAccLin = true; escribir('sensores.csv', `${t},acc_lin,3,${f(a.x)},${f(a.y)},${f(a.z)},,,`); }
  if (r && r.alpha !== null) { // norma: grados/s; se guarda en rad/s y en ejes x,y,z como Android
    hayRotacion = true;
    escribir('sensores.csv', `${t},giro,3,${f(r.beta * RAD, 6)},${f(r.gamma * RAD, 6)},${f(r.alpha * RAD, 6)},,,`);
  }
}

function alOrientacion(e) {
  nOri++;
  if (e.alpha !== null) rumboGiro = rumboW3C(e.alpha, e.beta, e.gamma);
  if (typeof e.webkitCompassHeading === 'number' && e.webkitCompassHeading >= 0) {
    rumboBrujula = e.webkitCompassHeading; precisionBrujula = e.webkitCompassAccuracy;
  } else if (e.absolute && e.alpha !== null) {
    rumboBrujula = rumboW3C(e.alpha, e.beta, e.gamma); // alpha absoluto → rumbo respecto al norte
  }
  if (!sesion) return;
  escribir('sensores.csv', `${ahoraNs()},orient,3,${f(e.alpha)},${f(e.beta)},${f(e.gamma)},${f(e.webkitCompassHeading)},${f(e.webkitCompassAccuracy)},${e.absolute ? 1 : 0}`);
}

function darPaso(t) {
  pdrG.paso(rumboGiro, LARGO_PASO);
  pdrB.paso(rumboBrujula, LARGO_PASO);
  // solo hay posición cuando ya ha aprendido la orientación (desde la 2.ª marca)
  const g = pdrG.offset !== null ? pdrG.p : [null, null], b = pdrB.offset !== null ? pdrB.p : [null, null];
  escribir('pasos.csv', `${t},${pasos.n},${f(rumboGiro, 1)},${f(rumboBrujula, 1)},${f(g[0], 2)},${f(g[1], 2)},${f(b[0], 2)},${f(b[1], 2)}`);
  dibujarLuego();
}

function alGeo(p) {
  nGeo++;
  ultimaGeo = p;
  if (!sesion) return;
  const c = p.coords;
  escribir('gps.csv', `${ahoraNs()},web,${f(c.latitude, 7)},${f(c.longitude, 7)},${f(c.altitude, 1)},${f(c.accuracy, 1)},${f(c.altitudeAccuracy, 1)},${f(c.speed, 2)},${f(c.heading, 1)}`);
}
function errGeo(e) { permisoGeo = 'error: ' + e.message; evento('gps_error', e.code + ' ' + e.message); }

async function pedirPermisos() {
  // Movimiento y orientación: en iPhone hay que pedirlo desde un toque
  try {
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      permisoMov = await DeviceMotionEvent.requestPermission();
      if (typeof DeviceOrientationEvent.requestPermission === 'function') await DeviceOrientationEvent.requestPermission();
    } else if (typeof DeviceMotionEvent !== 'undefined') {
      permisoMov = 'no hace falta';
    } else {
      permisoMov = 'no existe';
    }
  } catch (e) { permisoMov = 'error: ' + e.message; }
  if (permisoMov === 'granted' || permisoMov === 'no hace falta') {
    window.addEventListener('devicemotion', alMovimiento);
    window.addEventListener('deviceorientation', alOrientacion);
    if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', alOrientacion);
  }
  if ('geolocation' in navigator) {
    navigator.geolocation.watchPosition(alGeo, errGeo, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
    permisoGeo = 'pedido';
  } else permisoGeo = 'no existe';
  $('#btGrabar').disabled = false;
  localStorage.setItem('permisos_pedidos', '1');
  setTimeout(pintarCapacidades, 1500);
}

// medir frecuencias cada segundo
let cuentaAnt = { m: 0, o: 0, t: performance.now() };
setInterval(() => {
  const t = performance.now(), dt = (t - cuentaAnt.t) / 1000;
  hzMov = Math.round((nMov - cuentaAnt.m) / dt); hzOri = Math.round((nOri - cuentaAnt.o) / dt);
  cuentaAnt = { m: nMov, o: nOri, t };
  refrescarVivo();
  pintarCapacidades();
}, 1000);

function medidas() {
  return {
    hz_movimiento: hzMov, hz_orientacion: hzOri, intervalo_ms: intervaloMov,
    giroscopio: hayRotacion, acc_sin_gravedad: hayAccLin, signo_z_en_reposo: accSignoZ,
    brujula: rumboBrujula !== null, precision_brujula_grados: precisionBrujula,
    huecos, hueco_max_ms: Math.round(huecoMax), posiciones_gps: nGeo,
    precision_gps_m: ultimaGeo ? ultimaGeo.coords.accuracy : null,
    errores_pdr_giro_m: pdrG.errores, errores_pdr_brujula_m: pdrB.errores,
    escala_paso_giro: pdrG.escala, escala_paso_brujula: pdrB.escala,
  };
}
function capacidades() {
  return {
    agente: navigator.userAgent,
    standalone: esStandalone(),
    contexto_seguro: window.isSecureContext,
    devicemotion: typeof DeviceMotionEvent !== 'undefined',
    permiso_movimiento: permisoMov,
    geolocalizacion: 'geolocation' in navigator,
    permiso_ubicacion: permisoGeo,
    wake_lock: 'wakeLock' in navigator,
    compartir_ficheros: !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.txt', { type: 'text/plain' })] })),
    bluetooth_web: 'bluetooth' in navigator,
    barometro_web: 'Barometer' in window || 'PressureSensor' in window,
    sensores_genericos: 'Accelerometer' in window,
    wifi_web: false,
    pantalla: `${screen.width}x${screen.height} @${devicePixelRatio}`,
  };
}

// ------------------------------------------------------------------ pintar «Prueba»
const SI = (v) => v ? '<b class="si">sí</b>' : '<b class="no">no</b>';
function fila(nombre, valor) { return `<div class="fila"><span>${nombre}</span>${valor}</div>`; }

function pintarCapacidades() {
  const c = capacidades();
  const pedido = permisoMov !== 'sin pedir';
  const medido = (ok, texto) => !pedido ? '<b class="duda">da permisos</b>' : (ok ? `<b class="si">${texto}</b>` : '<b class="no">no</b>');
  $('#capacidades').innerHTML =
    fila('Abierta como app (pantalla de inicio)', c.standalone ? '<b class="si">sí</b>' : '<b class="duda">no, en Safari</b>') +
    fila('Acelerómetro', medido(nMov > 0, `${hzMov} Hz`)) +
    fila('Giroscopio', medido(hayRotacion, 'sí')) +
    fila('Orientación', medido(nOri > 0, `${hzOri} Hz`)) +
    fila('Brújula (norte)', medido(rumboBrujula !== null, rumboBrujula !== null ? `${Math.round(rumboBrujula)}°${precisionBrujula != null ? ' ±' + Math.round(precisionBrujula) + '°' : ''}` : '')) +
    fila('GPS', !pedido ? '<b class="duda">da permisos</b>' : (ultimaGeo ? `<b class="si">±${Math.round(ultimaGeo.coords.accuracy)} m</b>` : `<b class="duda">${permisoGeo === 'pedido' ? 'esperando…' : permisoGeo}</b>`)) +
    fila('Altitud GPS', ultimaGeo && ultimaGeo.coords.altitude !== null ? `<b class="si">${Math.round(ultimaGeo.coords.altitude)} m ±${Math.round(ultimaGeo.coords.altitudeAccuracy || 0)}</b>` : '<b class="duda">—</b>') +
    fila('Pantalla siempre encendida', SI(c.wake_lock)) +
    fila('Enviar ficheros (AirDrop/Archivos)', SI(c.compartir_ficheros)) +
    fila('Wi-Fi (antenas y señal)', '<b class="no">no (Safari no lo da)</b>') +
    fila('Bluetooth', SI(c.bluetooth_web)) +
    fila('Barómetro (plantas)', SI(c.barometro_web));
}

function refrescarVivo() {
  const t = $('#tarjVivo');
  if (!sesion) { t.style.display = 'none'; $('#estadoCorto').textContent = nMov ? `${hzMov} Hz · parado` : 'parado'; return; }
  t.style.display = 'block';
  const seg = Math.round((Date.now() - sesion.inicio_epoch_ms) / 1000);
  const mm = String(Math.floor(seg / 60)).padStart(2, '0'), ss = String(seg % 60).padStart(2, '0');
  $('#estadoCorto').textContent = `● ${mm}:${ss} · ${pasos.n} pasos`;
  const eg = pdrG.mediana(), eb = pdrB.mediana();
  $('#vivo').innerHTML =
    fila('Sesión', `<b>${sesion.id}</b>`) +
    fila('Tiempo', `<b>${mm}:${ss}</b>`) +
    fila('Pasos', `<b>${pasos.n}</b>`) +
    fila('Marcas', `<b>${sesion.n_marca}</b>`) +
    fila('Rumbo giroscopio / brújula', `<b>${rumboGiro === null ? '—' : Math.round(rumboGiro) + '°'} / ${rumboBrujula === null ? '—' : Math.round(rumboBrujula) + '°'}</b>`) +
    fila('Error al llegar a la marca (mediana)', `<b>giro ${eg === null ? '—' : eg.toFixed(1) + ' m'} · brújula ${eb === null ? '—' : eb.toFixed(1) + ' m'}</b>`) +
    fila('Huecos en los sensores', huecos ? `<b class="no">${huecos} (máx ${(huecoMax / 1000).toFixed(1)} s)</b>` : '<b class="si">0</b>') +
    fila('Datos guardados', `<b>${nGuardadas} de ${nLineas} líneas</b>`);
}

function pintarModo() {
  const enApp = esStandalone();
  const pendienteId = localStorage.getItem('grabando');
  let h = '';
  if (sesion) {
    h = `<h2 style="color:var(--rojo)">● Grabando</h2><p class="nota">No cierres la app ni bloquees el iPhone. Ve a «Plano» y marca dónde estás en cada esquina.</p>
         <button class="boton peligro" id="btParar">Parar y guardar</button>`;
  } else if (pendienteId) {
    h = `<h2 class="duda">La grabación ${pendienteId} se cortó</h2><p class="nota">La app se cerró o se recargó mientras grababa. Lo grabado hasta entonces está guardado.</p>
         <button class="boton" id="btReanudar">Seguir grabando en la misma</button>
         <button class="boton secundario" id="btCerrarCortada">Darla por terminada</button>`;
  } else if (!enApp) {
    h = `<h2>Instálala en el iPhone</h2><p class="nota">Para probarla como «app»: botón <b>Compartir</b> de Safari → <b>Añadir a pantalla de inicio</b>, y ábrela desde el icono. También funciona aquí en Safari, pero la prueba buena es la del icono.</p>`;
  } else {
    h = `<h2 class="si">Abierta como app ✓</h2><p class="nota">Versión ${VERSION}. Primero «Dar permisos», luego elige plano y «Empezar a grabar».</p>`;
  }
  $('#tarjModo').innerHTML = h;
  const bp = $('#btParar'); if (bp) bp.onclick = async () => { if (confirm('¿Parar la grabación? Lo grabado queda guardado.')) await parar(); };
  const br = $('#btReanudar'); if (br) br.onclick = async () => {
    if (permisoMov === 'sin pedir') await pedirPermisos();
    await empezar(pendienteId);
  };
  const bc = $('#btCerrarCortada'); if (bc) bc.onclick = async () => {
    const s = await leerSesion(pendienteId);
    if (s) { s.terminada = true; s.cortada = true; await guardarSesion(s); }
    localStorage.removeItem('grabando'); pintarModo(); pintarSesiones();
  };
  $('#btGrabar').textContent = sesion ? 'Grabando…' : 'Empezar a grabar';
  $('#btGrabar').disabled = !!sesion || permisoMov === 'sin pedir';
  $('#btAqui').disabled = !sesion;
  $('#btAnular').disabled = !sesion;
}

// ------------------------------------------------------------------ plano
let planos = [], planoActual = null, imagen = null;
const vista = { s: 1, x: 0, y: 0 };      // pantalla = imagen * s + (x, y), en px CSS
let cursor = null;                         // punto elegido (px de la imagen)
let marcas = [];                           // {n, x_px, y_px, tipo, plano}
const lienzo = $('#lienzo'), ctx = lienzo.getContext('2d');

// Planos privados: van cifrados en planos/privados.bin (AES-GCM). La clave llega en el
// enlace (#clave=…, no viaja al servidor) o se escribe en «Datos», y se guarda en el iPhone.
function leerClaveDelEnlace() {
  const m = location.hash.match(/clave=([A-Za-z0-9_-]+)/);
  if (m) {
    localStorage.setItem('clave_planos', m[1]);
    history.replaceState(null, '', location.pathname + location.search);
  }
}
async function planosPrivados() {
  const txt = localStorage.getItem('clave_planos');
  if (!txt) return { planos: [], estado: 'sin clave' };
  let r;
  try { r = await fetch('planos/privados.bin'); } catch (e) { return { planos: [], estado: 'sin conexión' }; }
  if (!r.ok) return { planos: [], estado: 'no hay planos privados' };
  const buf = new Uint8Array(await r.arrayBuffer());
  try {
    const b = atob(txt.replace(/-/g, '+').replace(/_/g, '/'));
    const clave = await crypto.subtle.importKey('raw', Uint8Array.from(b, (c) => c.charCodeAt(0)), 'AES-GCM', false, ['decrypt']);
    const claro = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, clave, buf.slice(12));
    const datos = JSON.parse(new TextDecoder().decode(claro));
    for (const q of datos.planos) {
      const bin = atob(q.datos);
      q.url = URL.createObjectURL(new Blob([Uint8Array.from(bin, (c) => c.charCodeAt(0))], { type: 'image/png' }));
      delete q.datos;
    }
    return { planos: datos.planos, estado: `${datos.planos.length} planos desbloqueados` };
  } catch (e) {
    return { planos: [], estado: 'clave incorrecta' };
  }
}
let estadoPlanos = '';
async function cargarPlanos() {
  planos = await (await fetch('planos/planos.json')).json();
  const priv = await planosPrivados();
  estadoPlanos = priv.estado;
  for (const q of priv.planos) if (!planos.some((p) => p.fichero === q.fichero)) planos.push(q);
  pintarClave();
  const sel = $('#selPlano');
  sel.innerHTML = planos.map((p, i) => `<option value="${i}">${p.nombre}</option>`).join('');
  const guardado = localStorage.getItem('plano');
  const i = Math.max(0, planos.findIndex((p) => p.fichero === guardado));
  sel.value = i;
  await elegirPlano(i);
  sel.onchange = () => elegirPlano(+sel.value);
}
async function elegirPlano(i) {
  planoActual = planos[i];
  localStorage.setItem('plano', planoActual.fichero);
  evento('plano', planoActual.fichero);
  imagen = new Image();
  await new Promise((ok) => { imagen.onload = imagen.onerror = ok; imagen.src = planoActual.url || 'planos/' + planoActual.fichero; });
  cursor = null;
  encajar();
}
function encajar() {
  if (!imagen) return;
  const r = lienzo.getBoundingClientRect();
  if (!r.width) return;
  // planos anchos: que llene el alto (se arrastra a los lados)
  vista.s = Math.max(r.width / imagen.width, Math.min(r.height / imagen.height, r.width * 2.5 / imagen.width));
  vista.x = (r.width - imagen.width * vista.s) / 2;
  vista.y = (r.height - imagen.height * vista.s) / 2;
  dibujar();
}
const aMetros = (px, py) => [(px - planoActual.origen_px[0]) / planoActual.px_por_metro, (py - planoActual.origen_px[1]) / planoActual.px_por_metro];
const aPx = (mx, my) => [mx * planoActual.px_por_metro + planoActual.origen_px[0], my * planoActual.px_por_metro + planoActual.origen_px[1]];

let pendienteDibujo = false;
function dibujarLuego() { if (!pendienteDibujo) { pendienteDibujo = true; requestAnimationFrame(() => { pendienteDibujo = false; dibujar(); }); } }
function dibujar() {
  const r = lienzo.getBoundingClientRect(), dpr = devicePixelRatio || 1;
  if (lienzo.width !== Math.round(r.width * dpr)) { lienzo.width = Math.round(r.width * dpr); lienzo.height = Math.round(r.height * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, r.width, r.height);
  if (!imagen || !imagen.complete) return;
  ctx.save();
  ctx.translate(vista.x, vista.y); ctx.scale(vista.s, vista.s);
  ctx.drawImage(imagen, 0, 0);
  ctx.restore();
  const P = (px, py) => [px * vista.s + vista.x, py * vista.s + vista.y];
  // marcas de esta grabación en este plano
  ctx.font = 'bold 11px -apple-system,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const m of marcas) {
    if (m.plano !== planoActual.fichero) continue;
    const [sx, sy] = P(m.x_px, m.y_px);
    ctx.fillStyle = '#2f9e44'; ctx.beginPath(); ctx.arc(sx, sy, 9, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(String(m.n), sx, sy + 0.5);
  }
  // rastros de la posición por pasos
  for (const [pdr, color] of [[pdrB, '#ae3ec9'], [pdrG, '#3b5bdb']]) {
    if (!pdr.p) continue;
    ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.globalAlpha = 0.7; ctx.beginPath();
    pdr.rastro.forEach((q, i) => { const [sx, sy] = P(...aPx(q[0], q[1])); i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
    ctx.stroke(); ctx.globalAlpha = 1;
    const [sx, sy] = P(...aPx(pdr.p[0], pdr.p[1]));
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(sx, sy, 8, 0, 7); ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
  }
  if (cursor) {
    const [sx, sy] = P(cursor[0], cursor[1]);
    ctx.strokeStyle = '#e03131'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(sx, sy, 13, 0, 7); ctx.moveTo(sx - 20, sy); ctx.lineTo(sx + 20, sy); ctx.moveTo(sx, sy - 20); ctx.lineTo(sx, sy + 20); ctx.stroke();
  }
}

// gestos: un dedo arrastra, dos dedos acercan, toque corto elige punto
const dedos = new Map();
let gesto = null;
lienzo.addEventListener('pointerdown', (e) => {
  lienzo.setPointerCapture(e.pointerId);
  dedos.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
  gesto = { t: performance.now(), x: e.offsetX, y: e.offsetY, movido: dedos.size > 1, vista: { ...vista }, inicio: new Map([...dedos].map(([k, v]) => [k, { ...v }])) };
});
lienzo.addEventListener('pointermove', (e) => {
  if (!dedos.has(e.pointerId) || !gesto) return;
  dedos.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
  const ini = [...gesto.inicio.values()], act = [...dedos.values()];
  if (act.length === 1 && ini.length === 1) {
    const dx = act[0].x - ini[0].x, dy = act[0].y - ini[0].y;
    if (hyp(dx, dy) > 8) gesto.movido = true;
    if (gesto.movido) { vista.x = gesto.vista.x + dx; vista.y = gesto.vista.y + dy; }
  } else if (act.length >= 2 && ini.length >= 2) {
    gesto.movido = true;
    const d0 = hyp(ini[0].x - ini[1].x, ini[0].y - ini[1].y), d1 = hyp(act[0].x - act[1].x, act[0].y - act[1].y);
    const c0 = [(ini[0].x + ini[1].x) / 2, (ini[0].y + ini[1].y) / 2], c1 = [(act[0].x + act[1].x) / 2, (act[0].y + act[1].y) / 2];
    const s = Math.min(8, Math.max(0.05, gesto.vista.s * d1 / Math.max(d0, 1)));
    const ix = (c0[0] - gesto.vista.x) / gesto.vista.s, iy = (c0[1] - gesto.vista.y) / gesto.vista.s;
    vista.s = s; vista.x = c1[0] - ix * s; vista.y = c1[1] - iy * s;
  }
  dibujarLuego();
});
function finDedo(e) {
  if (!dedos.has(e.pointerId)) return;
  dedos.delete(e.pointerId);
  if (gesto && !gesto.movido && dedos.size === 0 && performance.now() - gesto.t < 500) {
    cursor = [(e.offsetX - vista.x) / vista.s, (e.offsetY - vista.y) / vista.s];
    const [mx, my] = aMetros(...cursor);
    $('#infoPlano').textContent = `Punto elegido: ${mx.toFixed(1)} m, ${my.toFixed(1)} m. Pulsa «Estoy aquí» cuando estés encima.`;
    dibujarLuego();
  }
  if (dedos.size === 0) gesto = null;
  else gesto = { t: 0, movido: true, vista: { ...vista }, inicio: new Map([...dedos].map(([k, v]) => [k, { ...v }])) };
}
lienzo.addEventListener('pointerup', finDedo);
lienzo.addEventListener('pointercancel', finDedo);
lienzo.addEventListener('wheel', (e) => { // ratón (para probar en el ordenador)
  e.preventDefault();
  const s = Math.min(8, Math.max(0.05, vista.s * Math.exp(-e.deltaY * 0.002)));
  const ix = (e.offsetX - vista.x) / vista.s, iy = (e.offsetY - vista.y) / vista.s;
  vista.s = s; vista.x = e.offsetX - ix * s; vista.y = e.offsetY - iy * s;
  dibujarLuego();
}, { passive: false });
window.addEventListener('resize', () => encajar());

$('#btAqui').onclick = () => {
  if (!sesion) return aviso('Primero empieza a grabar');
  if (!cursor) return aviso('Toca antes en el plano dónde estás');
  const n = ++sesion.n_marca;
  const m = { n, tipo: 'punto', plano: planoActual.fichero, x_px: cursor[0], y_px: cursor[1] };
  marcas.push(m);
  escribir('marcas.csv', `${ahoraNs()},${n},punto,${planoActual.fichero},${planoActual.planta},${f(cursor[0], 1)},${f(cursor[1], 1)},${imagen.width},${imagen.height},`);
  const pm = aMetros(...cursor);
  const eg = pdrG.marca(pm), eb = pdrB.marca(pm);
  guardarSesion(sesion);
  vibrar(60);
  $('#infoPlano').textContent = `Marca ${n} guardada.` + (eg !== null ? ` Los pasos te ponían a ${eg.toFixed(1)} m (giroscopio) y ${eb === null ? '—' : eb.toFixed(1)} m (brújula).` : ' Marca la siguiente esquina para que aprenda la orientación.');
  cursor = null;
  dibujarLuego();
};
$('#btAnular').onclick = () => {
  if (!sesion || !marcas.length) return;
  const m = marcas.pop();
  escribir('marcas.csv', `${ahoraNs()},${++sesion.n_marca},anular,${m.plano},,,,,,anula ${m.n}`);
  $('#infoPlano').textContent = `Marca ${m.n} anulada.`;
  dibujarLuego();
};

// ------------------------------------------------------------------ exportar (zip sin comprimir)
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function zip(ficheros) { // [{nombre, datos: Uint8Array}]
  const enc = new TextEncoder(), partes = [], central = [];
  let off = 0;
  for (const fi of ficheros) {
    const nom = enc.encode(fi.nombre), crc = crc32(fi.datos), n = fi.datos.length;
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
    h.setUint32(14, crc, true); h.setUint32(18, n, true); h.setUint32(22, n, true); h.setUint16(26, nom.length, true);
    partes.push(new Uint8Array(h.buffer), nom, fi.datos);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true); c.setUint32(20, n, true); c.setUint32(24, n, true); c.setUint16(28, nom.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), nom);
    off += 30 + nom.length + n;
  }
  const tc = central.reduce((s, p) => s + p.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, ficheros.length, true); e.setUint16(10, ficheros.length, true);
  e.setUint32(12, tc, true); e.setUint32(16, off, true);
  return new Blob([...partes, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
}
async function prepararZip(id) {
  if (sesion && sesion.id === id) await volcar();
  const s = await leerSesion(id), trozos = await leerTrozos(id), textos = {};
  for (const t of trozos) (textos[t.fichero] ||= []).push(t.texto);
  const enc = new TextEncoder();
  const ficheros = Object.entries(textos).map(([nombre, l]) => ({ nombre: `${id}/${nombre}`, datos: enc.encode(l.join('')) }));
  const meta = { ...s, exportado_epoch_ms: Date.now(), capacidades: s.capacidades || capacidades() };
  ficheros.push({ nombre: `${id}/meta.json`, datos: enc.encode(JSON.stringify(meta, null, 1)) });
  return new File([zip(ficheros)], `${id}.zip`, { type: 'application/zip' });
}
const preparados = {};
async function pintarSesiones() {
  const l = (await leerSesiones()).sort((a, b) => b.inicio_epoch_ms - a.inicio_epoch_ms);
  const ul = $('#listaSesiones');
  if (!l.length) { ul.innerHTML = '<li><div class="nota">Aún no hay grabaciones.</div></li>'; return; }
  ul.innerHTML = l.map((s) => {
    const min = s.fin_epoch_ms ? ((s.fin_epoch_ms - s.inicio_epoch_ms) / 60000).toFixed(1) + ' min' : (s.terminada ? 'cortada' : 'en curso');
    return `<li><div><b>${s.id}</b><br><span class="nota">${min} · ${s.n_marca || 0} marcas · ${s.pasos ?? '?'} pasos</span></div>
      <button data-preparar="${s.id}">${preparados[s.id] ? 'Enviar' : 'Preparar'}</button>
      <button data-borrar="${s.id}" style="background:#fff0f0;color:#c92a2a">Borrar</button></li>`;
  }).join('');
  ul.querySelectorAll('[data-preparar]').forEach((b) => (b.onclick = async () => {
    const id = b.dataset.preparar;
    if (!preparados[id]) {
      b.textContent = '…';
      preparados[id] = await prepararZip(id);
      b.textContent = 'Enviar';
      aviso(`Listo (${(preparados[id].size / 1e6).toFixed(1)} MB). Pulsa «Enviar».`);
      return;
    }
    const fi = preparados[id];
    // Enviar va en un toque propio: Safari exige que share() salga directamente de un toque
    try {
      if (navigator.canShare && navigator.canShare({ files: [fi] })) await navigator.share({ files: [fi], title: id });
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(fi); a.download = fi.name; a.click(); }
    } catch (e) { if (e.name !== 'AbortError') aviso('No se pudo enviar: ' + e.message, 4000); }
  }));
  ul.querySelectorAll('[data-borrar]').forEach((b) => (b.onclick = async () => {
    const id = b.dataset.borrar;
    if (sesion && sesion.id === id) return aviso('Está grabando');
    if (!confirm(`¿Borrar ${id} de este iPhone? No se puede deshacer.`)) return;
    await borrarSesion(id); delete preparados[id]; pintarSesiones();
  }));
}

// ------------------------------------------------------------------ pestañas y arranque
document.querySelectorAll('nav button').forEach((b) => (b.onclick = () => {
  document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('activa', x === b));
  document.querySelectorAll('.pagina').forEach((p) => p.classList.toggle('activa', p.id === b.dataset.pag));
  if (b.dataset.pag === 'pagPlano') requestAnimationFrame(encajar);
  if (b.dataset.pag === 'pagDatos') pintarSesiones();
}));
function pintarClave() {
  const e = $('#estadoClave');
  if (e) e.textContent = estadoPlanos + (localStorage.getItem('clave_planos') ? '' : '. Sin clave solo está la cuadrícula.');
}
$('#btClave').onclick = async () => {
  const v = $('#txtClave').value.trim().replace(/^.*clave=/, '');
  if (!v) return;
  localStorage.setItem('clave_planos', v);
  $('#txtClave').value = '';
  await cargarPlanos();
  aviso(estadoPlanos, 3000);
};
$('#btPermisos').onclick = pedirPermisos;
$('#btGrabar').onclick = () => empezar(null);

(async () => {
  leerClaveDelEnlace();
  bd = await abrirBD();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  $('#acerca').innerHTML = `Versión ${VERSION}. Prueba de investigación de Mission Track: no envía nada a ningún servidor; los datos solo salen si tú los envías.<br>${navigator.userAgent}`;
  pintarModo();
  pintarCapacidades();
  pintarSesiones();
  cargarPlanos().catch((e) => aviso('No se pudieron cargar los planos: ' + e, 5000));
})();
