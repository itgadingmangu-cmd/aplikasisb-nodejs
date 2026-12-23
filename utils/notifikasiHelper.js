const { Notifikasi, User, Bidang } = require('../models');
const { Op } = require('sequelize');

/**
 * Helper terpusat untuk mengirim notifikasi in-app.
 * Fire-and-forget aman (tidak akan memutus proses utama jika gagal).
 *
 * @param {Object} opts
 * @param {number|null} opts.lembagaId - ID lembaga target (null jika broadcast semua lembaga)
 * @param {Array<string>} [opts.targetRoles] - ['ketua', 'bendahara', 'admin_lembaga', 'semua']
 * @param {number|null} [opts.bidangId] - ID bidang target (untuk notifikasi ke pengurus bidang pengaju)
 * @param {Array<number>} [opts.userIds] - ID user spesifik (opsional)
 * @param {number|null} [opts.excludeUserId] - ID pelaku agar tidak menerima notif sendiri
 * @param {string} opts.judul
 * @param {string} opts.pesan
 * @param {string} [opts.link_url]
 * @param {string} [opts.kategori]
 * @param {number|null} [opts.tahun]
 */
async function kirimNotif(opts = {}) {
  try {
    const {
      lembagaId = null,
      targetRoles = [],
      bidangId = null,
      userIds = [],
      excludeUserId = null,
      judul = 'Notifikasi Sistem',
      pesan = '',
      link_url = '/lembaga-admin',
      kategori = 'umum',
      tahun = new Date().getFullYear()
    } = opts;

    const penerimaSet = new Set();
    if (Array.isArray(userIds)) {
      userIds.forEach(id => { if (id) penerimaSet.add(Number(id)); });
    }

    const whereUser = {};
    if (lembagaId) whereUser.lembagaId = lembagaId;

    // Ambil user di lembaga terkait (atau semua lembaga jika lembagaId null & targetRoles includes 'semua')
    if (targetRoles.length > 0 || bidangId) {
      const users = await User.findAll({
        where: whereUser,
        attributes: ['id', 'role', 'jabatan', 'id_bidang', 'lembagaId']
      });

      const rolesLower = targetRoles.map(r => String(r).toLowerCase());
      const isSemua = rolesLower.includes('semua');

      for (const u of users) {
        const uRole = String(u.role || '').toLowerCase();
        const uJab = String(u.jabatan || '').toLowerCase();

        if (isSemua && uRole !== 'superadmin') {
          penerimaSet.add(u.id);
          continue;
        }
        if (bidangId && Number(u.id_bidang) === Number(bidangId)) {
          penerimaSet.add(u.id);
          continue;
        }
        if (rolesLower.includes('ketua') && (uRole === 'ketua' || uJab === 'ketua')) {
          penerimaSet.add(u.id);
        }
        if (rolesLower.includes('bendahara') && (uRole === 'bendahara_utama' || uJab === 'bendahara' || uJab.includes('bendahara utama'))) {
          penerimaSet.add(u.id);
        }
        if (rolesLower.includes('admin_lembaga') && uRole === 'admin_lembaga') {
          penerimaSet.add(u.id);
        }
      }
    }

    if (excludeUserId) {
      penerimaSet.delete(Number(excludeUserId));
    }

    if (penerimaSet.size === 0) return 0;

    const rows = Array.from(penerimaSet).map(uid => ({
      lembagaId: lembagaId || null,
      userId: uid,
      judul: String(judul).slice(0, 150),
      pesan: String(pesan),
      link_url: link_url || '/lembaga-admin',
      kategori,
      is_read: false,
      tahun: tahun || new Date().getFullYear()
    }));

    await Notifikasi.bulkCreate(rows);
    return rows.length;
  } catch (err) {
    console.error('[NotifikasiHelper] Gagal mengirim notifikasi:', err.message);
    return 0;
  }
}

module.exports = { kirimNotif };
