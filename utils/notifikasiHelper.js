const { Notifikasi, User, Anggota, Lembaga } = require('../models');
const { Op } = require('sequelize');
const { kirimWaBatch } = require('./waHelper');

/**
 * Helper terpusat untuk mengirim notifikasi in-app + WhatsApp (opsional via .env).
 * Fire-and-forget aman (tidak akan memutus proses utama jika gagal).
 */

async function resolveBaseUrlByLembaga(lembagaId) {
  const defaultUrl = String(process.env.APP_BASE_URL || 'https://portal.sisprojbg.online').replace(/\/+$/, '');
  if (!lembagaId || !Lembaga) return defaultUrl;
  try {
    const lem = await Lembaga.findByPk(lembagaId, { attributes: ['nama_organisasi'], raw: true });
    const nama = String(lem && lem.nama_organisasi || '').toLowerCase();
    if (nama.includes('ldii')) return 'https://ldii.sisprojbg.online';
    if (nama.includes('senkom')) return 'https://senkom.sisprojbg.online';
    if (nama.includes('persinas') || nama.includes('asad')) return 'https://persinas.sisprojbg.online';
    if (nama.includes('forsgi')) return 'https://forsgi.sisprojbg.online';
  } catch (e) {
    // fallback ke defaultUrl
  }
  return defaultUrl;
}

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

    const matchedUsersMap = new Map();

    if (targetRoles.length > 0 || bidangId || penerimaSet.size > 0) {
      const users = await User.findAll({
        where: whereUser,
        attributes: ['id', 'nama_lengkap', 'role', 'jabatan', 'id_bidang', 'lembagaId', 'no_wa']
      });

      const rolesLower = targetRoles.map(r => String(r).toLowerCase());
      const isSemua = rolesLower.includes('semua');

      for (const u of users) {
        const uRole = String(u.role || '').toLowerCase();
        const uJab = String(u.jabatan || '').toLowerCase();

        if (penerimaSet.has(u.id)) {
          matchedUsersMap.set(u.id, u);
          continue;
        }
        if (isSemua && uRole !== 'superadmin') {
          penerimaSet.add(u.id);
          matchedUsersMap.set(u.id, u);
          continue;
        }
        if (bidangId && Number(u.id_bidang) === Number(bidangId)) {
          penerimaSet.add(u.id);
          matchedUsersMap.set(u.id, u);
          continue;
        }
        if (rolesLower.includes('ketua') && (uRole === 'ketua' || uJab === 'ketua')) {
          penerimaSet.add(u.id);
          matchedUsersMap.set(u.id, u);
        }
        if (rolesLower.includes('bendahara') && (uRole === 'bendahara_utama' || uJab === 'bendahara' || uJab.includes('bendahara utama'))) {
          penerimaSet.add(u.id);
          matchedUsersMap.set(u.id, u);
        }
        if (rolesLower.includes('admin_lembaga') && uRole === 'admin_lembaga') {
          penerimaSet.add(u.id);
          matchedUsersMap.set(u.id, u);
        }
      }
    }

    if (excludeUserId) {
      penerimaSet.delete(Number(excludeUserId));
      matchedUsersMap.delete(Number(excludeUserId));
    }

    if (penerimaSet.size === 0) return 0;

    // 1. Simpan ke Notifikasi In-App (Lonceng)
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

    // 2. Kirim ke WhatsApp (Asynchronous, 2 Lapis: User.no_wa -> fallback Anggota.no_hp)
    if (String(process.env.WA_ENABLED || 'false').toLowerCase() === 'true') {
      (async () => {
        try {
          const waNumbers = [];
          const usersNeedFallback = [];

          for (const u of matchedUsersMap.values()) {
            if (u.no_wa && String(u.no_wa).trim().length >= 9) {
              waNumbers.push(u.no_wa);
            } else if (u.nama_lengkap && u.lembagaId) {
              usersNeedFallback.push(u);
            }
          }

          // Fallback ke tabel Anggota berdasarkan lembagaId + kecocokan nama_lengkap
          if (usersNeedFallback.length > 0 && Anggota) {
            const lembagaIds = Array.from(new Set(usersNeedFallback.map(u => u.lembagaId)));
            const anggotas = await Anggota.findAll({
              where: {
                lembagaId: { [Op.in]: lembagaIds },
                no_hp: { [Op.ne]: null }
              },
              attributes: ['lembagaId', 'nama_lengkap', 'no_hp']
            });

            const anggotaMap = new Map();
            for (const a of anggotas) {
              if (!a.no_hp) continue;
              const key = `${a.lembagaId}::${String(a.nama_lengkap || '').trim().toLowerCase()}`;
              if (!anggotaMap.has(key)) anggotaMap.set(key, a.no_hp);
            }

            for (const u of usersNeedFallback) {
              const key = `${u.lembagaId}::${String(u.nama_lengkap || '').trim().toLowerCase()}`;
              const hp = anggotaMap.get(key);
              if (hp) waNumbers.push(hp);
            }
          }

          if (waNumbers.length > 0) {
            const appUrl = await resolveBaseUrlByLembaga(lembagaId);
            const fullLink = appUrl ? `${appUrl}${link_url || ''}` : '';
            const waText = [
              `*${judul}*`,
              '',
              pesan,
              fullLink ? `\nBuka aplikasi: ${fullLink}` : ''
            ].join('\n').trim();

            await kirimWaBatch(waNumbers, waText);
          }
        } catch (waErr) {
          console.error('[NotifikasiHelper] Error async WA:', waErr.message);
        }
      })();
    }

    return rows.length;
  } catch (err) {
    console.error('[NotifikasiHelper] Gagal mengirim notifikasi:', err.message);
    return 0;
  }
}

module.exports = { kirimNotif };
