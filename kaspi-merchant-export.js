/*
  Kaspi Merchant Catalog Exporter (unofficial)
  Аналитика публичного каталога продавца Kaspi.kz по отзывам о товарах.
  Запуск: откройте страницу kaspi.kz в браузере, F12 -> Console, вставьте код.
  НЕ собирает пароли, токены или cookies; НЕ отправляет данные на сторонние серверы.
*/
(async () => {
  'use strict';

  // =============================================================
  // НАСТРОЙКИ. ДЛЯ ДРУГОГО МАГАЗИНА МЕНЯЙТЕ ТОЛЬКО ЭТОТ БЛОК.
  // =============================================================
  const SETTINGS = {
    SHOP_URL_OR_ID: '',  // <-- ВСТАВЬТЕ ССЫЛКУ НА МАГАЗИН ИЛИ ID.
                         // Пример: 'https://kaspi.kz/shop/m/12345678/products'
                         // Или просто: '12345678'
                         // Пусто = использовать ID магазина из адреса открытой страницы.
    CITY_CODE: '',       // <-- Код города из ?c= в ссылке на товар.
                         // Пример: '750000000' (Алматы).
                         // Пусто = из URL, иначе скрипт спросит город.
    EXCLUDE_WORDS: ['пакет', 'упаковка', 'плёнка'],
                         // <-- Необязательный фильтр по названию.
                         // [] = не создавать второй файл без этих слов.
    MAX_PAGES: 100,      // Максимум страниц каталога для одного запуска.
    DELAY_MS: 1300,      // Пауза между запросами, миллисекунды.
    TOP_IN_CONSOLE: 20   // Сколько товаров показать в консоли в виде ТОП.
  };
  // ===================== КОНЕЦ НАСТРОЕК =======================

  const text = x => String(x ?? '').trim();
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

  if (location.hostname !== 'kaspi.kz') {
    console.error('Откройте страницу https://kaspi.kz/shop/m/.../products и повторите запуск.');
    return;
  }

  function parseShopId(input) {
    const raw = text(input);
    if (/^\d{5,}$/.test(raw)) return raw;
    const found = raw.match(/\/shop\/m\/(\d{5,})(?:\/|\?|#|$)/);
    return found ? found[1] : '';
  }

  const fromPage = parseShopId(location.pathname);
  const merchantId = parseShopId(SETTINGS.SHOP_URL_OR_ID) || fromPage ||
    parseShopId(prompt('Вставьте ссылку на магазин Kaspi или его ID:', '') ?? '');
  if (!merchantId) {
    console.warn('Не найден ID магазина. Выгрузка отменена.');
    return;
  }

  const fromUrlCity = new URL(location.href).searchParams.get('c') || '';
  const cityCode = text(SETTINGS.CITY_CODE || fromUrlCity ||
    prompt('Код города Kaspi (?c=...): для Алматы 750000000', '750000000'));
  if (!/^\d{6,12}$/.test(cityCode)) {
    console.error('Неверный код города. Укажите цифры, например 750000000.');
    return;
  }

  const excluded = (Array.isArray(SETTINGS.EXCLUDE_WORDS) ? SETTINGS.EXCLUDE_WORDS : [])
    .map(x => text(x).toLocaleLowerCase('ru')).filter(Boolean);
  const columns = [
    'Название', 'Отзывы о товаре', 'Рейтинг товара', 'Цена в карточке, тг',
    'Kaspi ID', 'Ссылка', 'Фото', 'Бренд', 'ID продавца', 'Код города'
  ];
  const rows = [];
  const seen = new Set();
  let errorMessage = '';
  let complete = false;
  let pageCount = 0;

  const makeRequest = page => {
    const qs = new URLSearchParams({
      page: String(page),
      q: ':allMerchants:' + merchantId,
      sort: 'relevance',
      ui: 'd',
      i: '-1',
      c: cityCode,
      requestId: (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID().replace(/-/g, '')
        : `${Date.now()}${page}`
    });
    return '/yml/product-view/pl/results?' + qs.toString();
  };

  function extractCards(json) {
    return [
      json?.data?.data, json?.data?.cards, json?.data?.products, json?.data?.items,
      json?.cards, json?.products, json?.items, json?.data
    ].find(Array.isArray) ?? null;
  }

  async function loadPage(page) {
    const response = await fetch(makeRequest(page), {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json, text/plain, */*', 'X-KS-City': cityCode }
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} на странице ${page + 1}`);
    const json = await response.json();
    const cards = extractCards(json);
    if (!cards) throw new Error(`Неизвестная структура API, страница ${page + 1}`);
    return cards;
  }

  function asUrl(raw, fallback = '') {
    if (!raw) return fallback;
    try { return new URL(raw, location.origin).href; } catch { return fallback; }
  }

  function countReviews(card) {
    const raw = card.reviewsQuantity ?? card.reviewsCount ?? card.reviewCount;
    if (raw === null || raw === undefined || raw === '') return '';
    const cleaned = text(raw).replace(/[\s\u00a0\u202f]/g, '');
    const n = Number(cleaned);
    return Number.isFinite(n) && n >= 0 ? n : '';
  }

  function toRow(card) {
    const id = text(card.id ?? card.productId ?? card.masterSku ?? card.configSku);
    if (!id || seen.has(id)) return false;
    seen.add(id);

    const name = text(card.title ?? card.name ?? card.shortNameText);
    const productLink = text(card.shopLink ?? card.url);
    const normalized = productLink.startsWith('/p/') ? '/shop' + productLink : productLink;
    const fallbackLink = `https://kaspi.kz/shop/p/-${encodeURIComponent(id)}/?c=${cityCode}`;
    const productUrl = asUrl(normalized, fallbackLink);
    const productWithCity = productUrl ? (() => {
      try { const u = new URL(productUrl); if (u.hostname === 'kaspi.kz' && !u.searchParams.has('c')) u.searchParams.set('c', cityCode); return u.href; }
      catch { return productUrl; }
    })() : fallbackLink;

    const images = card.previewImages ?? card.images ?? [];
    const firstImage = Array.isArray(images) ? images[0] : '';
    const rawImage = typeof firstImage === 'string' ? firstImage :
      text(firstImage?.large ?? firstImage?.medium ?? firstImage?.small ?? firstImage?.url);
    const rawPrice = card.unitSalePrice ?? card.unitPrice ?? card.price ?? '';
    const price = rawPrice !== null && typeof rawPrice === 'object' ? JSON.stringify(rawPrice) : rawPrice;

    rows.push({
      'Название': name,
      'Отзывы о товаре': countReviews(card),
      'Рейтинг товара': card.rating ?? '',
      'Цена в карточке, тг': price,
      'Kaspi ID': id,
      'Ссылка': productWithCity,
      'Фото': asUrl(rawImage),
      'Бренд': text(card.brand),
      'ID продавца': merchantId,
      'Код города': cityCode
    });
    return true;
  }

  function toCsv(items) {
    const quote = value => {
      let v = text(value).replace(/[\r\n]+/g, ' ');
      // Защита от формул при открытии CSV в Excel и подобных программах.
      if (/^[\s]*[=+@-]/.test(v)) v = "'" + v;
      return '"' + v.replace(/"/g, '""') + '"';
    };
    return '\ufeff' + [columns.map(quote).join(';'),
      ...items.map(item => columns.map(col => quote(item[col])).join(';'))].join('\r\n');
  }

  function downloadCsv(name, items) {
    const blob = new Blob([toCsv(items)], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  console.log(`Экспорт каталога Kaspi: магазин ${merchantId}, город ${cityCode}`);
  for (let page = 0; page < SETTINGS.MAX_PAGES; page++) {
    try {
      const cards = await loadPage(page);
      if (!cards.length) {
        complete = true;
        console.log('Каталог закончился (пустая страница).');
        break;
      }
      let added = 0;
      for (const card of cards) if (toRow(card)) added++;
      pageCount++;
      console.log(`Страница ${page + 1}: ${cards.length} карточек, новых ${added}, всего ${rows.length}`);
      if (!added) {
        complete = true;
        console.log('Повторилась страница без новых товаров.');
        break;
      }
      if (page + 1 < SETTINGS.MAX_PAGES) await pause(SETTINGS.DELAY_MS);
    } catch (err) {
      errorMessage = err?.message || String(err);
      console.warn(`Остановка экспорта: ${errorMessage}. Сохраняю частичный результат.`);
      break;
    }
  }

  if (rows.length === 0) {
    alert('Kaspi: товары не получены. Проверьте ссылку на магазин, город и сообщения консоли.' +
      (errorMessage ? '\n' + errorMessage : ''));
    return;
  }

  rows.sort((a, b) => (Number(b['Отзывы о товаре']) || 0) - (Number(a['Отзывы о товаре']) || 0));
  const day = new Date().toISOString().slice(0, 10);
  const prefix = `kaspi_merchant_${merchantId}_${day}`;
  downloadCsv(prefix + '_full.csv', rows);

  let filteredCount = null;
  if (excluded.length) {
    const filtered = rows.filter(row => !excluded.some(word =>
      row['Название'].toLocaleLowerCase('ru').includes(word)));
    filteredCount = filtered.length;
    downloadCsv(prefix + '_filtered.csv', filtered);
  }

  console.table(rows.slice(0, SETTINGS.TOP_IN_CONSOLE).map((r, i) => ({
    'Место': i + 1,
    'Название': r['Название'],
    'Отзывы о товаре': r['Отзывы о товаре'],
    'Цена, тг': r['Цена в карточке, тг'],
    'Ссылка': r['Ссылка']
  })));
  const status = errorMessage ? `Неполная выгрузка: ${errorMessage}` :
    complete ? 'Каталог завершён.' : `Достигнут лимит ${SETTINGS.MAX_PAGES} страниц, возможно есть другие товары.`;
  console.log(`${status} Страниц: ${pageCount}, товаров: ${rows.length}.`);
  alert(`Экспорт Kaspi завершён: ${rows.length} товаров.` +
    (filteredCount === null ? '' : ` После исключений: ${filteredCount}.`) +
    `\nФайлы сохранены в «Загрузки».\n${status}`);
})().catch(e => console.error('Kaspi Merchant Catalog Exporter:', e));