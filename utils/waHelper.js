/**
 * Multi-Provider WhatsApp Helper (Evolution API | WAHA | Fonnte)
 * Menggunakan fetch bawaan Node.js (tanpa dependensi tambahan).
 * Dikontrol penuh lewat .env — aman jika WA_ENABLED=false.
 */

function normalizeWaNumber(raw) {
  if (!raw) return null;
  let num = String(raw).replace(/[^0-9]/g, '');
  if (!num || num.length < 9) return null;
  if (num.startsWith('0')) {
    num = '62' + num.slice(1);
  } else if (num.startsWith('8')) {
    num = '62' + num;
  }
  return num;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function makeTimeoutSignal(ms) {
  return (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function')
    ? AbortSignal.timeout(ms)
    : undefined;
}

async function kirimWaSingle(rawNumber, pesan) {
  if (String(process.env.WA_ENABLED || 'false').toLowerCase() !== 'true') {
    return { ok: false, skipped: true, reason: 'WA_ENABLED=false' };
  }

  const number = normalizeWaNumber(rawNumber);
  if (!number) return { ok: false, skipped: true, reason: 'Nomor tidak valid' };

  const provider = String(process.env.WA_PROVIDER || 'evolution').trim().toLowerCase();
  const baseUrl = String(process.env.WA_API_URL || '').replace(/\/+$/, '');
  const apiKey = String(process.env.WA_API_KEY || '');
  const session = String(process.env.WA_SESSION || process.env.WA_INSTANCE || 'default');
  const signal = makeTimeoutSignal(15000);

  try {
    let res;
    if (provider === 'evolution') {
      if (!baseUrl) return { ok: false, reason: 'WA_API_URL kosong' };
      res = await fetch(baseUrl + '/message/sendText/' + encodeURIComponent(session), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': apiKey
        },
        body: JSON.stringify({ number, text: pesan }),
        signal
      });
    } else if (provider === 'waha') {
      if (!baseUrl) return { ok: false, reason: 'WA_API_URL kosong' };
      const headers = { 'Content-Type': 'application/json' };
      if (apiKey) headers['X-Api-Key'] = apiKey;
      res = await fetch(baseUrl + '/api/sendText', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          session,
          chatId: number + '@c.us',
          text: pesan
        }),
        signal
      });
    } else if (provider === 'fonnte') {
      const url = baseUrl || 'https://api.fonnte.com/send';
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': apiKey
        },
        body: JSON.stringify({
          target: number,
          message: pesan
        }),
        signal
      });
    } else {
      return { ok: false, reason: 'Provider WA tidak dikenal: ' + provider };
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const shortErr = errText.slice(0, 200);
      console.error('[WAHelper] Gagal kirim ke ' + number + ' (' + res.status + '):', shortErr);
      return { ok: false, status: res.status, error: shortErr || ('HTTP ' + res.status) };
    }
    return { ok: true, number };
  } catch (err) {
    console.error('[WAHelper] Error kirim ke ' + number + ':', err.message);
    return { ok: false, error: err.message };
  }
}

async function kirimWaBatch(numbers = [], pesan = '') {
  if (String(process.env.WA_ENABLED || 'false').toLowerCase() !== 'true') return;
  const uniqueNums = Array.from(new Set(numbers.map(normalizeWaNumber).filter(Boolean)));
  if (uniqueNums.length === 0) return;

  const delayMs = Math.max(500, Number(process.env.WA_DELAY_MS || 1500));
  for (let i = 0; i < uniqueNums.length; i++) {
    await kirimWaSingle(uniqueNums[i], pesan);
    if (i < uniqueNums.length - 1) {
      await sleep(delayMs);
    }
  }
}

async function kirimWaPersonalizedBatch(items = []) {
  if (String(process.env.WA_ENABLED || 'false').toLowerCase() !== 'true') return [];
  const seen = new Set();
  const queue = [];
  for (const item of items) {
    if (!item || !item.phone || !item.text) continue;
    const num = normalizeWaNumber(item.phone);
    if (!num || seen.has(num)) continue;
    seen.add(num);
    queue.push({ number: num, text: String(item.text) });
  }
  if (queue.length === 0) return [];

  const delayMs = Math.max(500, Number(process.env.WA_DELAY_MS || 1500));
  const results = [];
  for (let i = 0; i < queue.length; i++) {
    const res = await kirimWaSingle(queue[i].number, queue[i].text);
    results.push(res);
    if (i < queue.length - 1) {
      await sleep(delayMs);
    }
  }
  return results;
}

module.exports = { normalizeWaNumber, kirimWaSingle, kirimWaBatch, kirimWaPersonalizedBatch };
