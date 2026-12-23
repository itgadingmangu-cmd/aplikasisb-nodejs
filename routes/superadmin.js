const express = require('express');
const router = express.Router();
const { User, Lembaga, Bidang, Proker, RincianBiaya } = require('../models');

// Pastikan fungsi middleware ini didefinisikan dengan benar atau diimpor dengan jalur yang tepat
function isLoggedIn(req, res, next) {
    if (req.session && req.session.user) return next();
    res.redirect('/login');
}

function isSuperAdmin(req, res, next) {
    if (req.session && req.session.user && req.session.user.role === 'superadmin') return next();
    res.status(403).send("Akses ditolak: Halaman ini khusus untuk Superadmin!");
}

// Rute Superadmin masuk ke panel kontrol lembaga tertentu (Impersonation)
router.get('/lembaga/kelola/:id', isLoggedIn, isSuperAdmin, async (req, res) => {
    try {
        const targetLembagaId = req.params.id;

        const lembagaData = await Lembaga.findByPk(targetLembagaId, {
            include: [
                { model: Bidang, as: 'Bidangs' },
                { model: User, as: 'Users' },
                { model: Proker, as: 'Prokers', include: [{ model: Bidang, as: 'Bidang' }] }
            ]
        });

        if (!lembagaData) {
            req.session.error_msg = "Lembaga tidak ditemukan!";
            return res.redirect('/');
        }

        let totalAnggaranLembaga = 0;
        if (lembagaData.Prokers && lembagaData.Prokers.length > 0) {
            totalAnggaranLembaga = lembagaData.Prokers.reduce((sum, proker) => {
                return sum + (parseFloat(proker.anggaran) || 0);
            }, 0);
        }

        const userSession = {
            id: req.session.user.id,
            nama_lengkap: req.session.user.nama_lengkap,
            username: req.session.user.username,
            role: 'admin_lembaga', 
            lembagaId: targetLembagaId
        };

        res.render('lembaga_admin', {
            userSession,
            lembagaData,
            totalAnggaranLembaga
        });

    } catch (err) {
        console.error("Error superadmin kelola lembaga:", err);
        res.status(500).send("Terjadi kesalahan pada server: " + err.message);
    }
});


// ======================================================
// WA GATEWAY SUPERADMIN (PROXY KE WAHA LOKAL)
// ======================================================
function getWahaConfig() {
  return {
    baseUrl: String(process.env.WA_API_URL || 'http://192.168.100.246:3000').replace(/\/+$/, ''),
    apiKey: String(process.env.WA_API_KEY || ''),
    session: String(process.env.WA_SESSION || 'default')
  };
}

router.get('/wa-gateway', (req, res) => {
  const cfg = getWahaConfig();
  res.render('superadmin_wa_gateway', { sessionName: cfg.session });
});

router.get('/wa-gateway/api/status', async (req, res) => {
  const cfg = getWahaConfig();
  try {
    const r = await fetch(`${cfg.baseUrl}/api/sessions/${encodeURIComponent(cfg.session)}`, {
      headers: { 'X-Api-Key': cfg.apiKey }
    });
    if (r.status === 404) {
      return res.json({ ok: true, status: 'STOPPED', me: null });
    }
    const data = await r.json();
    return res.json({ ok: true, status: data.status || 'STOPPED', me: data.me || null });
  } catch (err) {
    return res.json({ ok: false, message: 'Tidak dapat terhubung ke WAHA: ' + err.message });
  }
});

router.get('/wa-gateway/api/qr', async (req, res) => {
  const cfg = getWahaConfig();
  try {
    const r = await fetch(`${cfg.baseUrl}/api/${encodeURIComponent(cfg.session)}/auth/qr`, {
      headers: { 'X-Api-Key': cfg.apiKey, 'Accept': 'image/png' }
    });
    if (!r.ok) {
      return res.json({ ok: false, message: 'QR belum tersedia (status ' + r.status + ').' });
    }
    const buf = Buffer.from(await r.arrayBuffer());
    return res.json({ ok: true, qr: 'data:image/png;base64,' + buf.toString('base64') });
  } catch (err) {
    return res.json({ ok: false, message: err.message });
  }
});

router.post('/wa-gateway/api/start', async (req, res) => {
  const cfg = getWahaConfig();
  try {
    let r = await fetch(`${cfg.baseUrl}/api/sessions/${encodeURIComponent(cfg.session)}/start`, {
      method: 'POST',
      headers: { 'X-Api-Key': cfg.apiKey }
    });
    if (r.status === 404) {
      r = await fetch(`${cfg.baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'X-Api-Key': cfg.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: cfg.session, start: true })
      });
    }
    const text = await r.text();
    return res.json({ ok: r.ok, raw: text });
  } catch (err) {
    return res.json({ ok: false, message: err.message });
  }
});

router.post('/wa-gateway/api/restart', async (req, res) => {
  const cfg = getWahaConfig();
  try {
    const r = await fetch(`${cfg.baseUrl}/api/sessions/${encodeURIComponent(cfg.session)}/restart`, {
      method: 'POST',
      headers: { 'X-Api-Key': cfg.apiKey }
    });
    return res.json({ ok: r.ok });
  } catch (err) {
    return res.json({ ok: false, message: err.message });
  }
});

router.post('/wa-gateway/api/logout', async (req, res) => {
  const cfg = getWahaConfig();
  try {
    const r = await fetch(`${cfg.baseUrl}/api/sessions/${encodeURIComponent(cfg.session)}/logout`, {
      method: 'POST',
      headers: { 'X-Api-Key': cfg.apiKey }
    });
    return res.json({ ok: r.ok });
  } catch (err) {
    return res.json({ ok: false, message: err.message });
  }
});

router.post('/wa-gateway/api/test-send', async (req, res) => {
  try {
    const { phone, message } = req.body || {};
    const waHelper = require('../utils/waHelper');
    const result = await waHelper.sendWA(phone, message);
    return res.json({ ok: !!(result && result.ok), message: result && result.error ? result.error : 'OK' });
  } catch (err) {
    return res.json({ ok: false, message: err.message });
  }
});

module.exports = router;
