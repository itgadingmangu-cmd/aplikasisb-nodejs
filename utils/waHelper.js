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

async function kirimWaSingle(rawNumber, pesan) {
  if (String(process.env.WA_ENABLED || 'false').toLowerCase() !== 'true') {
    return { ok: false, skipped: true, reason: 'WA_ENABLED=false' };
  }

  const number = normalizeWaNumber(rawNumber);
  if (!number) return { ok: false, skipped: true, reason: 'Nomor tidak valid' };

  const provider = String(process.env.WA_PROVIDER || 'evolution').trim().toLowerCase();
  const baseUrl = String(process.env.WA_API_URL || '').replace(/\/+$/, '');
  const apiKey = String(process.env.WA_API_KEY || '');
  const instance = String(process.env.WA_INSTANCE || 'default');

  try {
    let res;
    if (provider === 'evolution') {
      // Evolution API v1/v2: POST {WA_API_URL}/message/sendText/{WA_INSTANCE}
      if (!baseUrl) return { ok: false, reason: 'WA_API_URL kosong' };
      res = await fetch(`${baseUrl}/message/sendText/${encodeURIComponent(instance)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': apiKey
        },
        body: JSON.stringify({
          number,
          text: pesan
        })
      });
    } else if (provider === 'waha') {
      // WAHA: POST {WA_API_URL}/api/sendText
      if (!baseUrl) return { ok: false, reason: 'WA_API_URL kosong' };
      const headers = { 'Content-Type': 'application/json' };
      if (apiKey) headers['X-Api-Key'] = apiKey;
      res = await fetch(`${baseUrl}/api/sendText`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          session: instance,
          chatId: `${number}@c.us`,
          text: pesan
        })
      });
    } else if (provider === 'fonnte') {
      // Fonnte: POST https://api.fonnte.com/send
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
        })
      });
    } else {
      return { ok: false, reason: `Provider WA tidak dikenal: ${provider}` };
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error(`[WAHelper] Gagal kirim ke ${number} (${res.status}):`, errText.slice(0, 200));
      return { ok: false, status: res.status };
    }
    return { ok: true, number };
  } catch (err) {
    console.error(`[WAHelper] Error kirim ke ${number}:`, err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * Kirim ke banyak nomor secara berurutan dengan jeda (anti-spam/ban).
 * Jalankan secara fire-and-forget agar tidak menahan respons HTTP.
 */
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

module.exports = { normalizeWaNumber, kirimWaSingle, kirimWaBatch };
