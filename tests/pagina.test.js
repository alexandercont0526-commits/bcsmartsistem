// Correr con: node --test tests/pagina.test.js   (necesita playwright)
// Nada sale a internet: Analytics, WhatsApp y la hoja de cotizaciones son simulados.
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const {chromium} = require('playwright');
const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const URL_ = 'https://pagina.test/';
let nav;
before(async () => { nav = await chromium.launch(); });
after(async () => { await nav.close(); });

async function abrir(t, {id = 'G-PRUEBA123', sinMemoria = false} = {}) {
  const ctx = await nav.newContext({viewport: {width: 390, height: 844}});
  t.after(() => ctx.close());
  const red = [], errores = [];
  const html = HTML.replace(/var GA_ID = '[^']*'/, `var GA_ID = '${id}'`);
  await ctx.route('**/*', r => {
    const q = r.request(), u = q.url();
    red.push({u, cuerpo: q.postData()});
    if (u.startsWith(URL_)) return r.fulfill({contentType: 'text/html; charset=utf-8', body: html});
    return r.fulfill({status: 200, contentType: u.includes('gtag/js') ? 'text/javascript' : 'text/html', body: ''});
  });
  if (sinMemoria) await ctx.addInitScript(() => Object.defineProperty(window, 'localStorage', {get() { throw new Error('bloqueado'); }}));
  const p = await ctx.newPage();
  p.on('pageerror', e => errores.push(e.message));
  await p.goto(URL_);
  return {ctx, p, red, errores, ga: () => red.filter(x => x.u.includes('googletagmanager')).length,
    eventos: () => p.evaluate(() => (window.dataLayer || []).map(a => Array.from(a)).filter(a => a[0] === 'event'))};
}
async function llenar(p) {
  await p.click('#pick-cam'); await p.click('#q-next'); await p.click('#q-next');
}

test('sin ID: no hay aviso ni Analytics', async t => {
  const x = await abrir(t, {id: ''});
  assert.equal(await x.p.isVisible('#ck'), false);
  assert.equal(await x.p.isVisible('#ck-edit'), false);
  assert.equal(x.ga(), 0); assert.deepEqual(x.errores, []);
});
test('no carga nada de Analytics antes de aceptar', async t => {
  const x = await abrir(t);
  assert.ok(await x.p.isVisible('#ck'));
  await x.p.evaluate(() => document.querySelector('.float').click());
  assert.equal(x.ga(), 0); assert.deepEqual(await x.eventos(), []);
});
test('aceptar carga Analytics una vez y se recuerda', async t => {
  const x = await abrir(t);
  await x.p.click('#ck-si');
  await x.p.waitForFunction(() => document.querySelector('script[src*="gtag/js"]'));
  await x.p.waitForTimeout(100);
  assert.equal(x.ga(), 1); assert.equal(await x.p.isVisible('#ck'), false);
  await x.p.reload(); await x.p.waitForTimeout(100);
  assert.equal(x.ga(), 2); assert.equal(await x.p.isVisible('#ck'), false);
});
test('rechazar se recuerda y no carga Analytics', async t => {
  const x = await abrir(t);
  await x.p.click('#ck-no'); await x.p.reload();
  assert.equal(await x.p.isVisible('#ck'), false); assert.equal(x.ga(), 0);
});
test('se puede cambiar de opinión: apaga y borra cookies', async t => {
  const x = await abrir(t);
  await x.p.click('#ck-si');
  await x.p.evaluate(() => { document.cookie = '_ga=1; path=/; domain=.pagina.test'; document.cookie = '_ga_PRUEBA123=1; path=/'; document.cookie = 'otra=1; path=/'; });
  await x.p.click('#ck-edit'); await x.p.click('#ck-no');
  assert.equal(await x.p.evaluate(() => window['ga-disable-G-PRUEBA123']), true);
  assert.equal(await x.p.evaluate(() => document.cookie), 'otra=1');
  await x.p.evaluate(() => document.querySelector('.float').click());
  assert.deepEqual(await x.eventos(), []);
});
test('funciona si el navegador bloquea la memoria', async t => {
  const x = await abrir(t, {sinMemoria: true});
  await x.p.click('#ck-si');
  assert.equal(await x.p.isVisible('#ck'), false); assert.deepEqual(x.errores, []);
});
test('cuenta WhatsApp y Llamar por parte de la página', async t => {
  const x = await abrir(t);
  await x.p.click('#ck-si');
  await x.p.evaluate(() => {
    ['.hero .btn-wa', '.float', '#contacto .btn-wa', '#contacto a[href^="tel:"]'].forEach(s => document.querySelector(s).click());
  });
  assert.deepEqual((await x.eventos()).map(e => [e[1], e[2]]), [
    ['toque_whatsapp', {parte: 'inicio'}], ['toque_whatsapp', {parte: 'boton_flotante'}],
    ['toque_whatsapp', {parte: 'contacto'}], ['toque_llamar', {parte: 'contacto'}]]);
});
test('cotizador: valida, guarda, abre WhatsApp y no da datos a Analytics', async t => {
  const x = await abrir(t);
  await x.p.click('#ck-si');
  await x.p.click('#q-next');
  assert.match(await x.p.textContent('#q-err'), /Elige al menos un servicio/);
  await llenar(x.p);
  await x.p.click('#q-send');
  assert.match(await x.p.textContent('#q-err'), /Escribe tu nombre/);
  assert.deepEqual(await x.eventos(), [], 'un envío incompleto no cuenta');
  await x.p.fill('#q-name', 'María Prueba'); await x.p.fill('#q-tel', '809 555 1234');
  const [wa] = await Promise.all([x.ctx.waitForEvent('page'), x.p.click('#q-send')]);
  await x.p.waitForSelector('#q-s4:visible');
  await wa.waitForLoadState();
  const url = new URL(x.red.find(r => r.u.startsWith('https://wa.me/')).u);
  assert.equal(url.pathname, '/18097674597');
  assert.match(url.searchParams.get('text'), /María Prueba[\s\S]*Cámaras de seguridad[\s\S]*4 cámaras/);
  const hoja = x.red.filter(r => r.u.startsWith('https://script.google.com/') && r.cuerpo);
  assert.equal(hoja.length, 1);
  const d = JSON.parse(hoja[0].cuerpo);
  assert.equal(d.nombre, 'María Prueba'); assert.equal(d.whatsapp, '18095551234');
  assert.deepEqual((await x.eventos()).map(e => [e[1], e[2]]), [['toque_whatsapp', {parte: 'cotizador'}]]);
  const capa = await x.p.evaluate(() => JSON.stringify(window.dataLayer.map(a => Array.from(a))));
  assert.doesNotMatch(capa, /María|555|wa\.me/);
});
test('el botón copiar sigue funcionando', async t => {
  const x = await abrir(t);
  await x.ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await x.p.click('#ck-no'); await x.p.click('#copy-1');
  await x.p.waitForFunction(() => document.getElementById('copy-1').textContent === 'Copiado');
  assert.equal(await x.p.evaluate(() => navigator.clipboard.readText()), '+18097674597');
});
test('el aviso no tapa el botón de WhatsApp ni se sale de la pantalla', async t => {
  const x = await abrir(t);
  for (const width of [320, 390, 1280]) {
    await x.p.setViewportSize({width, height: 760}); await x.p.waitForTimeout(100);
    const c = await x.p.locator('#ck').boundingBox(), f = await x.p.locator('.float').boundingBox();
    assert.ok(f.y + f.height <= c.y, `ancho ${width}`);
    assert.ok(c.x >= 0 && c.x + c.width <= width);
  }
  if (process.env.CAPTURAS) {
    for (const [n, width, height] of [['celular', 390, 844], ['pc', 1280, 800]]) {
      await x.p.setViewportSize({width, height}); await x.p.waitForTimeout(200);
      await x.p.screenshot({path: path.join(process.env.CAPTURAS, `aviso-${n}.png`)});
    }
  }
});
