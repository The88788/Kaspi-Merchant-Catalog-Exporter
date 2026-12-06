/* Offline smoke tests. No connection to Kaspi.kz; Node.js 20+ required for testing only. */
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'kaspi-merchant-export.js'), 'utf8');

async function runScenario({ url = 'https://kaspi.kz/shop/m/987654321/products?c=750000000',
                             pages, configuredId, configuredCity, expectedDownloads }) {
  let script = source;
  if (configuredId) script = script.replace("SHOP_URL_OR_ID: ''", `SHOP_URL_OR_ID: '${configuredId}'`);
  if (configuredCity) script = script.replace("CITY_CODE: ''", `CITY_CODE: '${configuredCity}'`);
  const downloads = [];
  const queried = [];
  const blobMap = new Map();
  const info = [];
  const location = new URL(url);
  const ctx = {
    URL,
    URLSearchParams,
    Blob,
    Date,
    location: { hostname: location.hostname, href: location.href, pathname: location.pathname, origin: location.origin },
    crypto: { randomUUID: () => '1234-abcd' },
    console: { log: (...a) => info.push(a.join(' ')), warn: (...a) => info.push(a.join(' ')),
               error: (...a) => info.push(a.join(' ')), table: x => info.push(JSON.stringify(x)) },
    prompt: () => '750000000',
    alert: x => info.push(x),
    setTimeout: cb => { cb(); return 1; },
    document: {
      body: { appendChild: () => {} },
      createElement: () => ({
        href: '', download: '',
        click() { const blob = blobMap.get(this.href); downloads.push({ name: this.download, blob }); },
        remove() {}
      })
    },
    fetch: async (req, opts) => {
      const u = new URL(req, 'https://kaspi.kz');
      queried.push({ url: u, opts });
      const page = Number(u.searchParams.get('page'));
      const data = pages[page] ?? [];
      if (data === 'HTTP_400') return { ok: false, status: 400 };
      return { ok: true, status: 200, async json() { return { data: { data } }; } };
    }
  };
  ctx.URL.createObjectURL = b => { const id = `blob:${blobMap.size}`; blobMap.set(id, b); return id; };
  ctx.URL.revokeObjectURL = () => {};
  vm.runInNewContext(script, ctx, { timeout: 5000 });
  for (let i = 0; i < 30 && downloads.length < expectedDownloads; ++i) await new Promise(resolve => setImmediate(resolve));
  return { downloads, queried, info };
}

(async () => {
  const a = await runScenario({
    pages: {
      0: [
        { id: 111, title: 'Подставка', reviewsQuantity: 5, rating: 4.7, price: 2000, shopLink: '/shop/p/podstavka-111/' },
        { id: 222, title: 'Пакет для товаров', reviewsCount: 60, price: 100 },
        { id: 333, title: '=BAD() пример', reviewsQuantity: 0, price: 1000 },
      ],
      1: [
        { id: 111, title: 'Подставка (дубликат)', reviewsQuantity: 5 },
        { id: 444, title: 'Ёлка', reviewsQuantity: 18, unitPrice: 6000 },
      ],
      2: []
    },
    expectedDownloads: 2
  });
  assert.equal(a.downloads.length, 2, 'Expected full + filtered CSV files');
  assert.equal(a.queried[0].url.pathname, '/yml/product-view/pl/results');
  assert.equal(a.queried[0].url.searchParams.get('q'), ':allMerchants:987654321');
  assert.equal(a.queried[0].url.searchParams.get('c'), '750000000');
  assert.equal(a.queried[0].opts.credentials, 'same-origin');
  const full = await a.downloads[0].blob.text();
  const filtered = await a.downloads[1].blob.text();
  assert.equal(Buffer.from(await a.downloads[0].blob.arrayBuffer()).subarray(0, 3).toString('hex'), 'efbbbf');
  assert.ok(full.indexOf('"Ёлка"') < full.indexOf('"Подставка"'));
  assert.ok(full.indexOf('"Пакет для товаров"') < full.indexOf('=BAD() пример'));
  assert.ok(full.includes('"\'=BAD() пример"'), 'Excel formula injection guard');
  assert.ok(!full.includes('Подставка (дубликат)'));
  assert.ok(!filtered.includes('"Пакет для товаров"'));
  assert.ok(filtered.includes('"Ёлка"'));

  const b = await runScenario({
    url: 'https://kaspi.kz/shop/m/987654321/products?c=750000000',
    configuredId: '12345678', configuredCity: '123456789',
    pages: { 0: [{ id: 90, title: 'Крепёж', reviewsQuantity: 10 }], 1: 'HTTP_400' },
    expectedDownloads: 2
  });
  assert.equal(b.queried[0].url.searchParams.get('q'), ':allMerchants:12345678', 'Configured merchant overrides page URL');
  assert.equal(b.queried[0].url.searchParams.get('c'), '123456789', 'Configured city overrides page URL');
  assert.ok(b.info.join(' ').includes('Неполная выгрузка: HTTP 400'));
  assert.ok((await b.downloads[0].blob.text()).includes('Крепёж'));
  console.log('PASS: pages, deduplication, sorting, filtering, CSV, merchant override, city override, partial save');
})().catch(err => { console.error(err); process.exitCode = 1; });