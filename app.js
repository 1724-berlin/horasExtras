'use strict';

/* ================= Base de datos (IndexedDB, equivalente a Room) ================= */
const DB_NOMBRE = 'horasextras';
const DB_VERSION = 1;
const STORE = 'registros';

function abrirDB() {
  return new Promise((ok, err) => {
    const req = indexedDB.open(DB_NOMBRE, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const s = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
        s.createIndex('fecha', 'fecha');
      }
    };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => err(req.error);
  });
}
const dbPromesa = abrirDB();

async function tx(modo, fn) {
  const db = await dbPromesa;
  return new Promise((ok, err) => {
    const t = db.transaction(STORE, modo);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => ok(r && 'result' in r ? r.result : undefined);
    t.onerror = () => err(t.error);
  });
}
const dao = {
  insertar: (r) => tx('readwrite', (s) => s.add(r)),
  actualizar: (r) => tx('readwrite', (s) => s.put(r)),
  borrar: (id) => tx('readwrite', (s) => s.delete(id)),
  todos: () => tx('readonly', (s) => s.getAll()),
  reemplazarTodo: (lista) => tx('readwrite', (s) => {
    s.clear();
    lista.forEach((r) => { const c = { ...r }; delete c.id; s.add(c); });
  }),
};

/* ================= Lógica de horas extras ================= */
function aMinutos(hhmm) { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; }

// Minutos exactos entre inicio y fin. Si fin < inicio, cruza medianoche.
function calcularMinutos(inicio, fin) {
  let d = aMinutos(fin) - aMinutos(inicio);
  if (d < 0) d += 24 * 60;
  return d;
}

// Cada registro es independiente: se cuentan solo sus horas completas (1h 10m -> 1 h).
// Los minutos sobrantes NO se suman entre registros.
function horasTruncadas(minutos) { return Math.floor(minutos / 60); }

function fmtHoras(h) { return h + ' h'; }
function fmtMin(min) { const h = Math.floor(min / 60), m = min % 60; return `${h}h ${String(m).padStart(2, '0')}m`; }

const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
function fmtFecha(iso) { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; }
function fmtMes(yyyymm) { const [y, m] = yyyymm.split('-').map(Number); return `${MESES[m - 1]} ${y}`; }
function hoyISO() { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); }

function resumenDelMes(registros, yyyymm) {
  const delMes = registros.filter((r) => r.fecha.startsWith(yyyymm));
  const grupos = new Map();
  for (const r of delMes) {
    if (!grupos.has(r.trabajador)) grupos.set(r.trabajador, []);
    grupos.get(r.trabajador).push(r);
  }
  const trabajadores = [...grupos.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], 'es'))
    .map(([nombre, regs]) => {
      regs.sort((a, b) => (a.fecha + a.inicio).localeCompare(b.fecha + b.inicio));
      const minutos = regs.reduce((s, r) => s + r.minutos, 0);
      const horas = regs.reduce((s, r) => s + horasTruncadas(r.minutos), 0);
      return { nombre, regs, minutos, horas };
    });
  const total = trabajadores.reduce((s, t) => s + t.horas, 0); // suma de subtotales truncados
  return { trabajadores, total };
}


/* ================= UI ================= */
const $ = (id) => document.getElementById(id);
let cache = [];
let editandoId = null;
let mesResumen = hoyISO().slice(0, 7);
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function diaSemana(iso) { const [y, m, d] = iso.split('-').map(Number); return DIAS[new Date(y, m - 1, d).getDay()]; }
function iniciales(n) { return n.trim().split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase(); }
function moverMes(yyyymm, delta) {
  const [y, m] = yyyymm.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('ver');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('ver'), 2200);
}

async function recargar() {
  cache = await dao.todos();
  pintarRecientes();
  pintarResumen();
  pintarChips();
  $('hero-mes').textContent = fmtMes(hoyISO().slice(0, 7));
}

function nombresRecientes() {
  const vistos = [];
  for (const r of [...cache].sort((a, b) => b.id - a.id)) if (!vistos.includes(r.trabajador)) vistos.push(r.trabajador);
  return vistos;
}

function pintarChips() {
  const nombres = nombresRecientes();
  $('lista-trabajadores').innerHTML = nombres.map((n) => `<option value="${esc(n)}">`).join('');
  const actual = $('f-trabajador').value.trim();
  $('chips').innerHTML = nombres.slice(0, 8)
    .map((n) => `<button type="button" class="${n === actual ? 'sel' : ''}" data-nombre="${esc(n)}">${esc(n)}</button>`).join('');
}

function itemRegistro(r, conNombre = true) {
  const dia = r.fecha.slice(8, 10);
  const titulo = conNombre ? esc(r.trabajador) : `${r.inicio} – ${r.fin}`;
  const sub = conNombre ? `${r.inicio} – ${r.fin}` : '';
  const dur = `<b class="dur">${horasTruncadas(r.minutos)} h</b> (${fmtMin(r.minutos)})`;
  const l2 = conNombre ? `${sub} · ${dur}` : dur;
  const det = r.nota ? `<div class="det">${esc(r.nota)}</div>` : '<div class="det falta">Sin detalle: tócalo con ✎ para agregarlo</div>';
  return `<li class="reg">
    <div class="fecha-bloque"><b>${dia}</b><small>${diaSemana(r.fecha)}</small></div>
    <div class="info"><div class="l1">${titulo}</div><div class="l2">${l2}</div>${det}</div>
    <button class="icono editar" data-id="${r.id}" aria-label="Editar"><svg><use href="#i-lapiz"/></svg></button>
    <button class="icono borrar" data-id="${r.id}" aria-label="Borrar"><svg><use href="#i-basura"/></svg></button>
  </li>`;
}

function pintarRecientes() {
  const recientes = [...cache].sort((a, b) => b.id - a.id).slice(0, 15);
  $('lista-recientes').innerHTML = recientes.length
    ? recientes.map((r) => itemRegistro(r)).join('')
    : '<li class="vacio"><b>Aún no hay registros</b>Llena el formulario y aparecerán aquí.</li>';
}

function pintarResumen() {
  const { trabajadores, total } = resumenDelMes(cache, mesResumen);
  $('r-mes-titulo').textContent = fmtMes(mesResumen);
  $('r-total').textContent = total;
  const nRegs = trabajadores.reduce((s, t) => s + t.regs.length, 0);
  $('r-detalle').textContent = trabajadores.length
    ? `${trabajadores.length} ${trabajadores.length === 1 ? 'trabajador' : 'trabajadores'} · ${nRegs} ${nRegs === 1 ? 'registro' : 'registros'}`
    : 'Sin registros este mes';
  $('btn-compartir').hidden = !trabajadores.length;

  $('resumen').innerHTML = trabajadores.length
    ? trabajadores.map((t) => {
      return `<article class="trab">
        <div class="trab-cab">
          <div class="avatar">${esc(iniciales(t.nombre))}</div>
          <div class="nombre">${esc(t.nombre)}</div>
          <div class="horas">${t.horas}<small>h</small></div>
        </div>
        <p class="nota-prog">Tiempo exacto ${fmtMin(t.minutos)} · se cuentan las horas completas de cada registro</p>
        <ul class="lista">${t.regs.map((r) => itemRegistro(r, false)).join('')}</ul>
      </article>`;
    }).join('')
    : `<div class="vacio"><b>Nada en ${fmtMes(mesResumen)}</b>Cambia de mes con las flechas o agrega un registro.</div>`;
}

/* ================= Reloj de 24 h ================= */
const RC = 110, RR = 80;
function punto(min, r = RR) {
  const a = (min / 1440) * Math.PI * 2 - Math.PI / 2;
  return [RC + r * Math.cos(a), RC + r * Math.sin(a)];
}
(function dibujarMarcas() {
  let s = '';
  for (let h = 0; h < 24; h++) {
    const mayor = h % 6 === 0;
    const [x1, y1] = punto(h * 60, 92);
    const [x2, y2] = punto(h * 60, mayor ? 84 : 88);
    s += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="marca${mayor ? ' mayor' : ''}"/>`;
    if (mayor) { const [tx, ty] = punto(h * 60, 106); s += `<text x="${tx}" y="${ty}" class="num">${h}</text>`; }
  }
  $('reloj-marcas').innerHTML = s;
})();

function actualizarReloj() {
  const i = $('f-inicio').value, f = $('f-fin').value;
  const p1 = $('reloj-p1'), p2 = $('reloj-p2');
  if (!i) {
    $('reloj-arco').setAttribute('d', '');
    p1.style.display = 'none'; p2.style.display = 'none';
    $('reloj-dur').textContent = '–';
    $('reloj-sub').textContent = 'elige las horas';
    return;
  }
  const a = aMinutos(i);
  const [x1, y1] = punto(a);
  p1.setAttribute('cx', x1); p1.setAttribute('cy', y1); p1.style.display = '';
  if (!f) {
    $('reloj-arco').setAttribute('d', '');
    p2.style.display = 'none';
    $('reloj-dur').textContent = i;
    $('reloj-sub').textContent = 'ahora la hora fin';
    return;
  }
  const dur = calcularMinutos(i, f);
  const [x2, y2] = punto(a + dur);
  p2.setAttribute('cx', x2); p2.setAttribute('cy', y2); p2.style.display = '';
  $('reloj-arco').setAttribute('d', dur ? `M${x1} ${y1} A${RR} ${RR} 0 ${dur > 720 ? 1 : 0} 1 ${x2} ${y2}` : '');
  $('reloj-dur').textContent = fmtMin(dur);
  $('reloj-sub').textContent = `cuenta ${horasTruncadas(dur)} h${aMinutos(f) < a ? ' · cruza medianoche' : ''}`;
}
$('f-inicio').addEventListener('input', actualizarReloj);
$('f-fin').addEventListener('input', actualizarReloj);
$('f-trabajador').addEventListener('input', pintarChips);

/* ================= Guardar / editar / borrar ================= */
$('form-registro').addEventListener('submit', async (e) => {
  e.preventDefault();
  const trabajador = $('f-trabajador').value.trim();
  const fecha = $('f-fecha').value, inicio = $('f-inicio').value, fin = $('f-fin').value;
  if (!trabajador || !fecha || !inicio || !fin) return;
  const minutos = calcularMinutos(inicio, fin);
  if (minutos === 0) { toast('Inicio y fin son iguales'); return; }
  const nota = $('f-nota').value.trim();
  if (!nota) { toast('Escribe el detalle del trabajo'); $('f-nota').focus(); return; }
  const registro = { trabajador, fecha, inicio, fin, minutos, nota };
  if (editandoId !== null) {
    await dao.actualizar({ ...registro, id: editandoId });
    salirEdicion();
    toast('Registro actualizado');
  } else {
    await dao.insertar(registro);
    $('f-inicio').value = ''; $('f-fin').value = ''; $('f-nota').value = '';
    actualizarReloj();
    toast(`Guardado · cuenta ${horasTruncadas(minutos)} h`);
  }
  await recargar();
});

function entrarEdicion(r) {
  editandoId = r.id;
  $('f-trabajador').value = r.trabajador;
  $('f-fecha').value = r.fecha;
  $('f-inicio').value = r.inicio;
  $('f-fin').value = r.fin;
  $('f-nota').value = r.nota || '';
  $('btn-guardar').textContent = 'Actualizar registro';
  $('btn-cancelar').hidden = false;
  $('form-registro').classList.add('editando');
  $('titulo-registro').textContent = 'Editar registro';
  actualizarReloj();
  pintarChips();
  irA('registro');
}

function salirEdicion() {
  editandoId = null;
  $('f-inicio').value = ''; $('f-fin').value = ''; $('f-nota').value = '';
  $('btn-guardar').textContent = 'Guardar registro';
  $('btn-cancelar').hidden = true;
  $('form-registro').classList.remove('editando');
  $('titulo-registro').textContent = 'Nuevo registro';
  actualizarReloj();
}
$('btn-cancelar').addEventListener('click', salirEdicion);

document.addEventListener('click', async (e) => {
  const chip = e.target.closest('.chips button');
  if (chip) { $('f-trabajador').value = chip.dataset.nombre; pintarChips(); return; }
  const ed = e.target.closest('.editar');
  if (ed) {
    const r = cache.find((x) => x.id === Number(ed.dataset.id));
    if (r) entrarEdicion(r);
    return;
  }
  const b = e.target.closest('.borrar');
  if (!b) return;
  if (!confirm('¿Borrar este registro?')) return;
  const id = Number(b.dataset.id);
  await dao.borrar(id);
  if (id === editandoId) salirEdicion();
  await recargar();
  toast('Registro borrado');
});

/* ================= Navegación ================= */
function irA(p) {
  document.querySelectorAll('.barra button').forEach((x) => x.classList.toggle('activa', x.dataset.pantalla === p));
  document.querySelectorAll('.pantalla').forEach((s) => s.classList.toggle('activa', s.id === 'pantalla-' + p));
  window.scrollTo(0, 0);
}
document.querySelectorAll('.barra button').forEach((btn) => btn.addEventListener('click', () => irA(btn.dataset.pantalla)));
$('mes-ant').addEventListener('click', () => { mesResumen = moverMes(mesResumen, -1); pintarResumen(); });
$('mes-sig').addEventListener('click', () => { mesResumen = moverMes(mesResumen, 1); pintarResumen(); });

/* ================= Imagen para compartir (equivalente a crearBitmapResumen) ================= */
const IMG = {
  ANCHO: 1080, MARGEN: 64,
  ALTO_CABECERA_IMG: 400, ESPACIO_TRAS_CABECERA: 40,
  ALTO_NOMBRE: 110, ALTO_LINEA1: 56, ALTO_LINEA2: 46, ESPACIO_REGISTRO: 18,
  ALTO_SUBTOTAL: 60, ESPACIO_GRUPO: 40, ALTO_PIE: 90,
};
const COL = { cobalto: '#2347ff', sol: '#ffd23f', ink: '#0d1030', tenue: '#646a8a', detalle: '#3a3f66', campo: '#f1f3fa', blanco: '#ffffff' };
const F_TIT = 'Sora, -apple-system, sans-serif';
const F_TXT = '-apple-system, "Segoe UI", sans-serif';
const F_DETALLE = `400 32px ${F_TXT}`;

// Parte un texto en líneas que quepan en maxAncho, sin cortar nada (usa measureText).
function envolverTexto(ctx, texto, maxAncho) {
  const lineas = [];
  let actual = '';
  for (let palabra of texto.split(/\s+/).filter(Boolean)) {
    // Palabras más largas que el ancho se parten por letras
    while (ctx.measureText(palabra).width > maxAncho) {
      let i = palabra.length - 1;
      while (i > 1 && ctx.measureText(palabra.slice(0, i) + '-').width > maxAncho) i--;
      if (actual) { lineas.push(actual); actual = ''; }
      lineas.push(palabra.slice(0, i) + '-');
      palabra = palabra.slice(i);
    }
    const prueba = actual ? actual + ' ' + palabra : palabra;
    if (ctx.measureText(prueba).width <= maxAncho) actual = prueba;
    else { lineas.push(actual); actual = palabra; }
  }
  if (actual) lineas.push(actual);
  return lineas;
}

// Recorta un texto con "…" para que quepa en maxAncho (usa measureText).
function recortar(ctx, texto, maxAncho) {
  if (ctx.measureText(texto).width <= maxAncho) return texto;
  let t = texto;
  while (t.length > 1 && ctx.measureText(t + '…').width > maxAncho) t = t.slice(0, -1);
  return t + '…';
}

function rectRedondo(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// La misma función mide (dibujar=false) y dibuja, así nunca se desincronizan.
function layoutResumen(ctx, datos, mes, dibujar) {
  const { ANCHO, MARGEN } = IMG;
  const util = ANCHO - MARGEN * 2;
  const txt = (s, x, y, font, color, align = 'left') => {
    if (!dibujar) return;
    ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(s, x, y);
  };
  let y = 0;

  // Cabecera cobalto con el total grande
  if (dibujar) {
    ctx.fillStyle = COL.cobalto; ctx.fillRect(0, 0, ANCHO, IMG.ALTO_CABECERA_IMG);
    ctx.fillStyle = 'rgba(255,255,255,.08)';
    ctx.beginPath(); ctx.arc(ANCHO - 80, 60, 260, 0, Math.PI * 2); ctx.fill();
  }
  txt('Horas extras', MARGEN, 110, `700 44px ${F_TIT}`, 'rgba(255,255,255,.85)');
  txt(fmtMes(mes).replace(/^./, (c) => c.toUpperCase()), MARGEN, 170, `600 36px ${F_TXT}`, 'rgba(255,255,255,.7)');
  txt(String(datos.total), MARGEN, 340, `800 170px ${F_TIT}`, COL.blanco);
  if (dibujar) {
    ctx.font = `800 170px ${F_TIT}`;
    const w = ctx.measureText(String(datos.total)).width;
    txt('horas', MARGEN + w + 24, 335, `700 48px ${F_TIT}`, COL.sol);
  }
  y = IMG.ALTO_CABECERA_IMG + IMG.ESPACIO_TRAS_CABECERA;

  for (const t of datos.trabajadores) {
    // Nombre + subtotal
    y += IMG.ALTO_NOMBRE;
    if (dibujar) {
      ctx.fillStyle = COL.cobalto;
      ctx.beginPath(); ctx.arc(MARGEN + 36, y - 48, 36, 0, Math.PI * 2); ctx.fill();
    }
    txt(iniciales(t.nombre), MARGEN + 36, y - 36, `700 30px ${F_TIT}`, COL.blanco, 'center');
    ctx.font = `700 46px ${F_TIT}`;
    txt(recortar(ctx, t.nombre, util - 300), MARGEN + 96, y - 32, ctx.font, COL.ink);
    txt(`${t.horas} h`, ANCHO - MARGEN, y - 30, `800 60px ${F_TIT}`, COL.cobalto, 'right');

    // Registros: línea 1 fecha+horas, debajo el detalle completo en las líneas que necesite
    for (const r of t.regs) {
      ctx.font = F_DETALLE;
      const lineasDet = envolverTexto(ctx, r.nota || 'Sin detalle', util - 56);
      const altoReg = IMG.ALTO_LINEA1 + lineasDet.length * IMG.ALTO_LINEA2;
      if (dibujar) { ctx.fillStyle = COL.campo; rectRedondo(ctx, MARGEN, y + 4, util, altoReg + 20, 22); ctx.fill(); }
      y += IMG.ALTO_LINEA1;
      txt(`${fmtFecha(r.fecha)}  ·  ${r.inicio} – ${r.fin}`, MARGEN + 28, y, `500 36px ${F_TXT}`, COL.ink);
      txt(`${horasTruncadas(r.minutos)} h`, ANCHO - MARGEN - 28, y, `700 36px ${F_TIT}`, COL.cobalto, 'right');
      if (dibujar) { ctx.font = `700 36px ${F_TIT}`; const w = ctx.measureText(`${horasTruncadas(r.minutos)} h`).width;
        txt(`(${fmtMin(r.minutos)})`, ANCHO - MARGEN - 40 - w, y, `500 30px ${F_TXT}`, COL.tenue, 'right'); }
      for (const linea of lineasDet) {
        y += IMG.ALTO_LINEA2;
        txt(linea, MARGEN + 28, y, F_DETALLE, r.nota ? COL.detalle : COL.tenue);
      }
      y += 20 + IMG.ESPACIO_REGISTRO;
    }

    y += IMG.ALTO_SUBTOTAL;
    txt(`Tiempo exacto ${fmtMin(t.minutos)}  ·  cuenta ${t.horas} h`, MARGEN + 4, y - 20, `500 32px ${F_TXT}`, COL.tenue);
    y += IMG.ESPACIO_GRUPO;
  }

  y += IMG.ALTO_PIE;
  txt('Se cuentan solo las horas completas de cada registro', ANCHO / 2, y - 40, `500 28px ${F_TXT}`, COL.tenue, 'center');
  return y;
}

async function crearImagenResumen(datos, mes) {
  if (document.fonts) await document.fonts.ready;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  canvas.width = IMG.ANCHO;
  canvas.height = layoutResumen(ctx, datos, mes, false);   // pasada de medición
  ctx.fillStyle = COL.blanco; ctx.fillRect(0, 0, canvas.width, canvas.height);
  layoutResumen(ctx, datos, mes, true);                     // pasada de dibujo
  return new Promise((ok) => canvas.toBlob(ok, 'image/png'));
}

async function compartirResumen() {
  const datos = resumenDelMes(cache, mesResumen);
  if (!datos.trabajadores.length) { toast('No hay registros en este mes'); return; }
  const blob = await crearImagenResumen(datos, mesResumen);
  const archivo = new File([blob], `horas-extras-${mesResumen}.png`, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [archivo] })) {
    try { await navigator.share({ files: [archivo], title: `Horas extras ${fmtMes(mesResumen)}` }); }
    catch (e) { if (e.name !== 'AbortError') toast('No se pudo compartir'); }
  } else {
    descargar(blob, archivo.name);
  }
}
$('btn-compartir').addEventListener('click', compartirResumen);

/* ================= Respaldo ================= */
function descargar(blob, nombre) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = nombre; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

$('btn-exportar').addEventListener('click', async () => {
  const json = JSON.stringify({ app: 'horasextras', version: 1, registros: cache }, null, 2);
  const archivo = new File([json], `horasextras-respaldo-${hoyISO()}.json`, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [archivo] })) {
    try { await navigator.share({ files: [archivo] }); } catch (_) { /* cancelado */ }
  } else {
    descargar(archivo, archivo.name);
  }
});

$('in-importar').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const datos = JSON.parse(await f.text());
    const lista = Array.isArray(datos) ? datos : datos.registros;
    if (!Array.isArray(lista)) throw new Error('formato no reconocido');
    const validos = lista.filter((r) => r && r.trabajador && /^\d{4}-\d{2}-\d{2}$/.test(r.fecha) && /^\d{2}:\d{2}$/.test(r.inicio) && /^\d{2}:\d{2}$/.test(r.fin))
      .map((r) => ({ trabajador: String(r.trabajador), fecha: r.fecha, inicio: r.inicio, fin: r.fin,
        minutos: calcularMinutos(r.inicio, r.fin), nota: r.nota ? String(r.nota) : '' }));
    if (!confirm(`Se reemplazarán tus ${cache.length} registros actuales por ${validos.length} del respaldo. ¿Continuar?`)) return;
    await dao.reemplazarTodo(validos);
    await recargar();
    toast('Respaldo restaurado');
  } catch (err) {
    alert('No se pudo importar: ' + err.message);
  }
});

/* ================= Inicio ================= */
$('f-fecha').value = hoyISO();
actualizarReloj();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
recargar();
