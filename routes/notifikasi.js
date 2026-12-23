const express = require('express');
const router = express.Router();
const { Notifikasi } = require('../models');

function requireLoginJson(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ ok: false, message: 'Unauthorized' });
  }
  next();
}

// Ambil 15 notifikasi terbaru + jumlah unread
router.get('/', requireLoginJson, async (req, res) => {
  try {
    const userId = req.session.user.id;
    const [items, unreadCount] = await Promise.all([
      Notifikasi.findAll({
        where: { userId },
        order: [['createdAt', 'DESC']],
        limit: 15
      }),
      Notifikasi.count({
        where: { userId, is_read: false }
      })
    ]);
    return res.json({ ok: true, unreadCount, items });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message });
  }
});

// Tandai 1 notifikasi sudah dibaca
router.post('/baca/:id', requireLoginJson, async (req, res) => {
  try {
    await Notifikasi.update(
      { is_read: true },
      { where: { id: req.params.id, userId: req.session.user.id } }
    );
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message });
  }
});

// Tandai semua notifikasi sudah dibaca
router.post('/baca-semua', requireLoginJson, async (req, res) => {
  try {
    await Notifikasi.update(
      { is_read: true },
      { where: { userId: req.session.user.id, is_read: false } }
    );
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message });
  }
});

module.exports = router;
