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

async function recreateWahaSession(cfg) {
  var s = encodeURIComponent(cfg.session);
  try { await fetch(cfg.baseUrl + '/api/sessions/' + s + '/stop', { method: 'POST', headers: { 'X-Api-Key': cfg.apiKey } }); } catch (_) {}
  try { await fetch(cfg.baseUrl + '/api/sessions/' + s, { method: 'DELETE', headers: { 'X-Api-Key': cfg.apiKey } }); } catch (_) {}
  await new Promise(function(resolve) { setTimeout(resolve, 1000); });
  return fetch(cfg.baseUrl + '/api/sessions', {
    method: 'POST',
    headers: { 'X-Api-Key': cfg.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: cfg.session, start: true })
  });
}

router.get('/wa-gateway', function(req, res) {
  if (req.query && req.query.standalone === '1') {
    var cfg = getWahaConfig();
    return res.render('superadmin_wa_gateway', { sessionName: cfg.session });
  }
  return res.redirect('/?tab=wa-gateway');
});

router.get('/wa-gateway/api/status', async function(req, res) {
  res.set('Cache-Control', 'no-store');
  var cfg = getWahaConfig();
  try {
    var r = await fetch(cfg.baseUrl + '/api/sessions/' + encodeURIComponent(cfg.session), {
      headers: { 'X-Api-Key': cfg.apiKey }
    });
    if (r.status === 404) {
      return res.json({ ok: true, session: cfg.session, status: 'STOPPED', me: null });
    }
    if (!r.ok) {
      var errText = await r.text();
      return res.json({ ok: false, session: cfg.session, message: 'HTTP ' + r.status + ': ' + errText });
    }
    var data = await r.json();
    return res.json({ ok: true, session: cfg.session, status: data.status || 'STOPPED', me: data.me || null });
  } catch (err) {
    return res.json({ ok: false, session: cfg.session, message: 'Tidak dapat terhubung ke WAHA: ' + err.message });
  }
});

router.get('/wa-gateway/api/qr', async function(req, res) {
  res.set('Cache-Control', 'no-store');
  var cfg = getWahaConfig();
  try {
    var r = await fetch(cfg.baseUrl + '/api/' + encodeURIComponent(cfg.session) + '/auth/qr', {
      headers: { 'X-Api-Key': cfg.apiKey, 'Accept': 'image/png' }
    });
    if (!r.ok) {
      return res.json({ ok: false, message: 'QR belum tersedia (status ' + r.status + ').' });
    }
    var buf = Buffer.from(await r.arrayBuffer());
    return res.json({ ok: true, qr: 'data:image/png;base64,' + buf.toString('base64') });
  } catch (err) {
    return res.json({ ok: false, message: err.message });
  }
});

router.post('/wa-gateway/api/start', async function(req, res) {
  var cfg = getWahaConfig();
  var s = encodeURIComponent(cfg.session);
  try {
    var check = await fetch(cfg.baseUrl + '/api/sessions/' + s, { headers: { 'X-Api-Key': cfg.apiKey } });
    var r;
    if (check.status === 404) {
      r = await fetch(cfg.baseUrl + '/api/sessions', {
        method: 'POST',
        headers: { 'X-Api-Key': cfg.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: cfg.session, start: true })
      });
    } else {
      var info = await check.json().catch(function() { return {}; });
      if (info && info.status === 'FAILED') {
        r = await recreateWahaSession(cfg);
      } else {
        r = await fetch(cfg.baseUrl + '/api/sessions/' + s + '/start', {
          method: 'POST',
          headers: { 'X-Api-Key': cfg.apiKey }
        });
      }
    }
    var text = await r.text();
    return res.json({ ok: r.ok, raw: text, message: r.ok ? 'OK' : text });
  } catch (err) {
    return res.json({ ok: false, message: err.message });
  }
});

router.post('/wa-gateway/api/reset', async function(req, res) {
  var cfg = getWahaConfig();
  try {
    var r = await recreateWahaSession(cfg);
    var text = await r.text();
    return res.json({ ok: r.ok, raw: text, message: r.ok ? 'OK' : text });
  } catch (err) {
    return res.json({ ok: false, message: err.message });
  }
});

router.post('/wa-gateway/api/restart', async function(req, res) {
  var cfg = getWahaConfig();
  try {
    var r = await fetch(cfg.baseUrl + '/api/sessions/' + encodeURIComponent(cfg.session) + '/restart', {
      method: 'POST',
      headers: { 'X-Api-Key': cfg.apiKey }
    });
    var text = await r.text();
    return res.json({ ok: r.ok, raw: text, message: r.ok ? 'OK' : text });
  } catch (err) {
    return res.json({ ok: false, message: err.message });
  }
});

router.post('/wa-gateway/api/logout', async function(req, res) {
  var cfg = getWahaConfig();
  try {
    var r = await fetch(cfg.baseUrl + '/api/sessions/' + encodeURIComponent(cfg.session) + '/logout', {
      method: 'POST',
      headers: { 'X-Api-Key': cfg.apiKey }
    });
    var text = await r.text();
    return res.json({ ok: r.ok, raw: text, message: r.ok ? 'OK' : text });
  } catch (err) {
    return res.json({ ok: false, message: err.message });
  }
});

router.get('/wa-gateway/api/templates', async function(req, res) {
  res.set('Cache-Control', 'no-store');
  try {
    var waTpl = require('../utils/waTemplateHelper');
    var templates = await waTpl.getAllTemplates();
    return res.json({ ok: true, templates: templates, sampleVars: waTpl.SAMPLE_VARS });
  } catch (err) {
    return res.json({ ok: false, message: err.message });
  }
});

router.post('/wa-gateway/api/templates/:key', async function(req, res) {
  try {
    var waTpl = require('../utils/waTemplateHelper');
    var userLabel = (req.session && req.session.user && (req.session.user.username || req.session.user.nama_lengkap)) || 'superadmin';
    var result = await waTpl.saveTemplateBody(req.params.key, req.body && req.body.body, userLabel);
    return res.json(result);
  } catch (err) {
    return res.json({ ok: false, message: err.message });
  }
});

router.post('/wa-gateway/api/templates/:key/reset', async function(req, res) {
  try {
    var waTpl = require('../utils/waTemplateHelper');
    var result = await waTpl.resetTemplateBody(req.params.key);
    return res.json(result);
  } catch (err) {
    return res.json({ ok: false, message: err.message });
  }
});

router.post('/wa-gateway/api/test-send', async function(req, res) {
  try {
    var body = req.body || {};
    var phone = String(body.phone || '').trim();
    var message = String(body.message || '').trim();
    if (!phone || !message) {
      return res.json({ ok: false, message: 'Nomor dan pesan wajib diisi.' });
    }
    var waHelper = require('../utils/waHelper');
    var result = await waHelper.kirimWaSingle(phone, message);
    if (result && result.ok) {
      return res.json({ ok: true, message: 'OK', number: result.number });
    }
    var msg = (result && (result.error || result.reason)) || (result && result.status ? 'HTTP ' + result.status : 'Gagal mengirim pesan.');
    return res.json({ ok: false, message: msg });
  } catch (err) {
    return res.json({ ok: false, message: err.message });
  }
});

module.exports = router;
