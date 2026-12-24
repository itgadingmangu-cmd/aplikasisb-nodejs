const { Notifikasi, User, Anggota, Lembaga } = require('../models');
const { Op } = require('sequelize');
const { kirimWaPersonalizedBatch, normalizeWaNumber } = require('./waHelper');
const { getTemplateBody, renderTemplate } = require('./waTemplateHelper');

/**
 * Helper terpusat untuk notifikasi in-app + WhatsApp personal berbasis template DB.
 * Fire-and-forget aman (tidak memutus proses utama jika WAHA offline).
 */

const PEMBINA_FIELDS = [
  { key: 'pembina_senkom', label: 'Pembina Senkom Jombang' },
  { key: 'pembina_1', label: 'Pembina Jombang Kota' },
  { key: 'pembina_2', label: 'Pembina Jombang Barat' },
  { key: 'pembina_3', label: 'Pembina Jombang Timur' },
  { key: 'pembina_4', label: 'Pembina Jombang Utara' },
  { key: 'pembina_5', label: 'Pembina Jombang Selatan' },
  { key: 'pembina_6', label: 'Pembina Muhajir Gadingmangu' }
];

function isPengesahanRecipient(u) {
  if (!u) return false;
  const uRole = String(u.role || '').trim().toLowerCase();
  const uJab = String(u.jabatan || '').trim().toLowerCase();
  if (!uRole && !uJab) return false;
  if (uRole === 'superadmin') return false;
  if (uRole === 'korda' || uJab.includes('korda') || uJab.includes('koordinator daerah')) return false;
  if (uRole === 'anggota' && !uJab.includes('bidang')) return false;

  if (uRole === 'ketua' || uRole === 'wakil_ketua' || uJab === 'ketua' || uJab.includes('wakil ketua')) return true;
  if (uRole === 'sekretaris' || uRole === 'wakil_sekretaris' || uJab.includes('sekretaris')) return true;
  if (uRole === 'bendahara_utama' || uRole === 'wakil_bendahara' || uJab.includes('bendahara')) return true;
  if (uRole === 'ketua_bidang' || uRole === 'anggota_bidang' || uJab.includes('bidang')) return true;
  return false;
}

function formatRupiah(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return '-';
  return 'Rp ' + Math.round(num).toLocaleString('id-ID');
}

function formatWaktuWIB(date) {
  try {
    return new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(date || new Date()) + ' WIB';
  } catch (_) {
    return new Date().toLocaleString('id-ID') + ' WIB';
  }
}

function buildFullLink(baseUrl, linkUrl) {
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
  if (!linkUrl) return cleanBase;
  const raw = String(linkUrl).trim();
  if (/^https?:\/\//i.test(raw)) return raw;
  return cleanBase + '/' + raw.replace(/^\/+/, '');
}

function normalizeNamaBasic(nama) {
  return String(nama || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function normalizeNamaLoose(nama) {
  let s = String(nama || '').toLowerCase();
  s = s.split(',')[0];
  s = s.replace(/[().]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  const prefixRe = /^(h|hj|kh|k h|ust|ustadz|ustadzah|dr|drs|dra|ir|prof|apt|akp|purn|akbp|kompol|iptu|ipda|aiptu|aipda|bripka|brigadir|briptu|bripda|kombes|brigjen|mayjen|letjen|irjen|kol|kolonel|letkol|mayor|kapten|lettu|letda|peltu|pelda|serma|serka|sertu|serda|kopka|koptu|kopda|praka|pratu|prada|pol|tni)\s+/i;
  let prev;
  do {
    prev = s;
    s = s.replace(prefixRe, '');
  } while (s !== prev);
  s = s.replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
  return s;
}

function findAnggotaByNama(anggotas, rawNama) {
  const basic = normalizeNamaBasic(rawNama);
  if (!basic || !Array.isArray(anggotas) || anggotas.length === 0) return null;
  const exactMatches = anggotas.filter(a => normalizeNamaBasic(a.nama_lengkap) === basic);
  if (exactMatches.length > 0) {
    return exactMatches.find(a => normalizeWaNumber(a.no_hp)) || exactMatches[0];
  }
  const loose = normalizeNamaLoose(rawNama);
  if (loose.length >= 3) {
    const looseMatches = anggotas.filter(a => normalizeNamaLoose(a.nama_lengkap) === loose);
    if (looseMatches.length > 0) {
      return looseMatches.find(a => normalizeWaNumber(a.no_hp)) || looseMatches[0];
    }
  }
  return null;
}

async function resolveLembagaInfo(lembagaId) {
  const defaultUrl = String(process.env.APP_BASE_URL || 'https://portal.sisprojbg.online').replace(/\/+$/, '');
  const defaultNama = 'PUSAT / SEMUA LEMBAGA';
  if (!lembagaId || !Lembaga) return { url: defaultUrl, nama: defaultNama };
  try {
    const lem = await Lembaga.findByPk(lembagaId, { attributes: ['nama_organisasi'], raw: true });
    const namaAsli = String((lem && lem.nama_organisasi) || '').trim();
    const namaLow = namaAsli.toLowerCase();
    let url = defaultUrl;
    if (namaLow.includes('ldii')) url = 'https://ldii.sisprojbg.online';
    else if (namaLow.includes('senkom')) url = 'https://senkom.sisprojbg.online';
    else if (namaLow.includes('persinas') || namaLow.includes('asad')) url = 'https://persinas.sisprojbg.online';
    else if (namaLow.includes('forsgi')) url = 'https://forsgi.sisprojbg.online';
    return { url, nama: namaAsli ? namaAsli.toUpperCase() : defaultNama };
  } catch (_) {
    return { url: defaultUrl, nama: defaultNama };
  }
}

async function resolveBaseUrlByLembaga(lembagaId) {
  const info = await resolveLembagaInfo(lembagaId);
  return info.url;
}

async function findLdiiLembaga() {
  if (!Lembaga) return null;
  const rows = await Lembaga.findAll({
    attributes: ['id', 'nama_organisasi', 'pembina_lembaga', 'pembina_senkom', 'pembina_1', 'pembina_2', 'pembina_3', 'pembina_4', 'pembina_5', 'pembina_6'],
    raw: true
  });
  return rows.find(r => String(r.nama_organisasi || '').toLowerCase().includes('ldii')) || null;
}

async function getPembinaSyncInfo(lembagaObj) {
  if (!Anggota) return { anggotaList: [], syncMap: {} };
  const ldii = await findLdiiLembaga();
  const activeId = (lembagaObj && lembagaObj.id) ? Number(lembagaObj.id) : null;
  const ldiiId = (ldii && ldii.id) ? Number(ldii.id) : null;
  const queryIds = Array.from(new Set([ldiiId, activeId].filter(Boolean)));
  if (queryIds.length === 0) return { anggotaList: [], syncMap: {} };

  const allAnggota = await Anggota.findAll({
    where: { lembagaId: { [Op.in]: queryIds } },
    attributes: ['id', 'nama_lengkap', 'no_hp', 'unsur', 'jabatan', 'lembagaId'],
    order: [['nama_lengkap', 'ASC']],
    raw: true
  });

  const anggotaLdii = ldiiId ? allAnggota.filter(a => Number(a.lembagaId) === ldiiId) : [];
  const anggotaLokal = (activeId && activeId !== ldiiId)
    ? allAnggota.filter(a => Number(a.lembagaId) === activeId)
    : [];

  const listMap = new Map();
  for (const a of allAnggota) {
    const k = normalizeNamaBasic(a.nama_lengkap);
    if (!listMap.has(k) || (!normalizeWaNumber(listMap.get(k).no_hp) && normalizeWaNumber(a.no_hp))) {
      listMap.set(k, a);
    }
  }
  const anggotaList = Array.from(listMap.values());

  const syncMap = {};
  if (lembagaObj) {
    const namaLokal = String(lembagaObj.nama_organisasi || 'Lembaga Ini').trim();
    for (const f of PEMBINA_FIELDS) {
      const rawVal = String(lembagaObj[f.key] || '').trim();
      if (!rawVal) continue;
      const mLdii = findAnggotaByNama(anggotaLdii, rawVal);
      const mLokal = findAnggotaByNama(anggotaLokal, rawVal);

      if (mLdii && normalizeWaNumber(mLdii.no_hp)) {
        syncMap[f.key] = { status: 'ok', nama: mLdii.nama_lengkap, no_hp: mLdii.no_hp, message: 'Sinkron Anggota LDII (' + mLdii.no_hp + ')' };
      } else if (mLokal && normalizeWaNumber(mLokal.no_hp)) {
        syncMap[f.key] = { status: 'ok', nama: mLokal.nama_lengkap, no_hp: mLokal.no_hp, message: 'Sinkron Anggota ' + namaLokal + ' (' + mLokal.no_hp + ')' };
      } else if (mLdii || mLokal) {
        const found = mLdii || mLokal;
        syncMap[f.key] = { status: 'no_hp', nama: found.nama_lengkap, message: 'Ditemukan (' + found.nama_lengkap + '), tapi No. HP kosong' };
      } else {
        syncMap[f.key] = {
          status: 'missing',
          message: activeId && ldiiId && activeId !== ldiiId
            ? 'Belum ada di Anggota LDII / ' + namaLokal
            : 'Belum ada di Daftar Anggota LDII'
        };
      }
    }
  }
  return { anggotaList, syncMap, ldiiLembaga: ldii };
}

async function getPembinaRecipientsForBroadcast() {
  if (!Lembaga || !Anggota) return { matched: [], missing: [] };
  const allLembagas = await Lembaga.findAll({
    attributes: ['id', 'nama_organisasi', 'pembina_lembaga', 'pembina_senkom', 'pembina_1', 'pembina_2', 'pembina_3', 'pembina_4', 'pembina_5', 'pembina_6'],
    raw: true
  });
  const ldii = allLembagas.find(r => String(r.nama_organisasi || '').toLowerCase().includes('ldii')) || null;
  if (!ldii) return { matched: [], missing: [] };

  const entryMap = new Map();
  const sourceIdsSet = new Set([Number(ldii.id)]);
  const addNama = (val, srcLembagaId) => {
    const clean = String(val || '').trim();
    if (!clean) return;
    const k = normalizeNamaLoose(clean) || normalizeNamaBasic(clean);
    if (!k) return;
    const srcId = Number(srcLembagaId);
    sourceIdsSet.add(srcId);
    if (!entryMap.has(k)) {
      entryMap.set(k, { name: clean, sourceIds: new Set([srcId]) });
    } else {
      entryMap.get(k).sourceIds.add(srcId);
    }
  };

  // Prioritaskan nama dari LDII sebagai nama sapaan utama
  addNama(ldii.pembina_lembaga, ldii.id);
  addNama(ldii.pembina_senkom, ldii.id);
  for (let i = 1; i <= 6; i++) addNama(ldii['pembina_' + i], ldii.id);
  for (const l of allLembagas) {
    addNama(l.pembina_senkom, l.id);
  }

  if (entryMap.size === 0) return { matched: [], missing: [] };

  const anggotas = await Anggota.findAll({
    where: { lembagaId: { [Op.in]: Array.from(sourceIdsSet) } },
    attributes: ['id', 'nama_lengkap', 'no_hp', 'lembagaId'],
    raw: true
  });
  const byLembaga = new Map();
  for (const a of anggotas) {
    const lid = Number(a.lembagaId);
    if (!byLembaga.has(lid)) byLembaga.set(lid, []);
    byLembaga.get(lid).push(a);
  }

  const ldiiId = Number(ldii.id);
  const matched = [];
  const missing = [];
  for (const entry of entryMap.values()) {
    const orderIds = [ldiiId, ...Array.from(entry.sourceIds).filter(id => id !== ldiiId)];
    let foundWithHp = null;
    let foundAny = null;
    for (const lid of orderIds) {
      const ang = findAnggotaByNama(byLembaga.get(lid) || [], entry.name);
      if (!ang) continue;
      if (!foundAny) foundAny = ang;
      if (normalizeWaNumber(ang.no_hp)) {
        foundWithHp = ang;
        break;
      }
    }
    if (foundWithHp) {
      matched.push({ name: entry.name, phone: foundWithHp.no_hp });
    } else if (foundAny) {
      missing.push(entry.name + ' (No. HP kosong)');
    } else {
      missing.push(entry.name + ' (belum terdaftar di Anggota LDII / lembaga asal)');
    }
  }
  return { matched, missing };
}

async function buildProkerTemplateVars({ proposal, proker, pengajuUser = null, extra = {} } = {}) {
  const db = require('../models');
  let prokerObj = proker;
  if (!prokerObj && proposal && proposal.prokerId && db.Proker) {
    prokerObj = await db.Proker.findByPk(proposal.prokerId, { attributes: ['id', 'nama_program', 'bidangId', 'tahun', 'anggaran', 'waktu_pelaksanaan'] });
  }

  let namaBidang = '-';
  if (prokerObj && prokerObj.bidangId && db.Bidang) {
    try {
      const b = await db.Bidang.findByPk(prokerObj.bidangId, { attributes: ['nama_bidang'], raw: true });
      if (b && b.nama_bidang) namaBidang = b.nama_bidang;
    } catch (_) {}
  }

  let namaPengaju = (pengajuUser && pengajuUser.nama_lengkap) || '';
  if (!namaPengaju && proposal && proposal.userId && db.User) {
    try {
      const u = await db.User.findByPk(proposal.userId, { attributes: ['nama_lengkap'], raw: true });
      if (u && u.nama_lengkap) namaPengaju = u.nama_lengkap;
    } catch (_) {}
  }
  if (!namaPengaju) namaPengaju = namaBidang !== '-' ? namaBidang : 'Pengaju';

  let nominal = prokerObj ? Number(prokerObj.anggaran) : 0;
  if ((!Number.isFinite(nominal) || nominal <= 0) && prokerObj && prokerObj.id && db.RincianBiaya) {
    try {
      const totalRab = await db.RincianBiaya.sum('total', { where: { prokerId: prokerObj.id } });
      if (Number(totalRab) > 0) nominal = Number(totalRab);
    } catch (_) {}
  }

  const namaProker = (prokerObj && prokerObj.nama_program) || 'Program Kerja';
  const tanggalKegiatan = (proposal && proposal.tanggal_kegiatan) || (prokerObj && prokerObj.waktu_pelaksanaan) || '-';
  const tahun = (prokerObj && prokerObj.tahun) || new Date().getFullYear();

  return Object.assign({
    nama_proker: namaProker,
    bidang: namaBidang,
    nama_pengaju: namaPengaju,
    tanggal_kegiatan: tanggalKegiatan,
    anggaran: formatRupiah(nominal),
    waktu: formatWaktuWIB(),
    tahun: String(tahun),
    catatan: '-',
    status: '-',
    reviewer: '-'
  }, extra);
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
      tahun = new Date().getFullYear(),
      templateKey = null,
      templateVars = {},
      includePembina = false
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
      const isPengesahan = rolesLower.includes('pengesahan');

      for (const u of users) {
        const uRole = String(u.role || '').toLowerCase();
        const uJab = String(u.jabatan || '').toLowerCase();

        if (penerimaSet.has(u.id)) {
          matchedUsersMap.set(u.id, u);
          continue;
        }
        if (isPengesahan && isPengesahanRecipient(u)) {
          penerimaSet.add(u.id);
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
          continue;
        }
        if (rolesLower.includes('bendahara') && (uRole === 'bendahara_utama' || uRole === 'wakil_bendahara' || uJab === 'bendahara' || uJab.includes('bendahara utama') || uJab.includes('wakil bendahara'))) {
          penerimaSet.add(u.id);
          matchedUsersMap.set(u.id, u);
          continue;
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

    // 1. Simpan ke Notifikasi In-App (Lonceng)
    let savedCount = 0;
    if (penerimaSet.size > 0) {
      const rows = Array.from(penerimaSet).map(uid => {
        const uObj = matchedUsersMap.get(uid);
        return {
          lembagaId: lembagaId || (uObj && uObj.lembagaId) || null,
          userId: uid,
          judul: String(judul).slice(0, 150),
          pesan: String(pesan),
          link_url: link_url || '/lembaga-admin',
          kategori,
          is_read: false,
          tahun: tahun || new Date().getFullYear()
        };
      });
      await Notifikasi.bulkCreate(rows);
      savedCount = rows.length;
    }

    // 2. Kirim ke WhatsApp (Asynchronous, Personal + Deduplikasi Nomor)
    if (String(process.env.WA_ENABLED || 'false').toLowerCase() === 'true' && (matchedUsersMap.size > 0 || includePembina)) {
      (async () => {
        try {
          const waTargets = [];
          const usersNeedFallback = [];

          for (const u of matchedUsersMap.values()) {
            const validWa = normalizeWaNumber(u.no_wa);
            if (validWa) {
              waTargets.push({ phone: validWa, name: u.nama_lengkap || 'Bapak/Ibu Pengurus' });
            } else if (u.nama_lengkap && u.lembagaId) {
              usersNeedFallback.push(u);
            }
          }

          if (usersNeedFallback.length > 0 && Anggota) {
            const lembagaIds = Array.from(new Set(usersNeedFallback.map(u => u.lembagaId)));
            const anggotas = await Anggota.findAll({
              where: { lembagaId: { [Op.in]: lembagaIds }, no_hp: { [Op.ne]: null } },
              attributes: ['lembagaId', 'nama_lengkap', 'no_hp'],
              raw: true
            });
            const byLembaga = new Map();
            for (const a of anggotas) {
              if (!byLembaga.has(a.lembagaId)) byLembaga.set(a.lembagaId, []);
              byLembaga.get(a.lembagaId).push(a);
            }
            for (const u of usersNeedFallback) {
              const ang = findAnggotaByNama(byLembaga.get(u.lembagaId) || [], u.nama_lengkap);
              if (ang && normalizeWaNumber(ang.no_hp)) {
                waTargets.push({ phone: ang.no_hp, name: u.nama_lengkap || ang.nama_lengkap });
              }
            }
          }

          if (includePembina) {
            const pembinaRes = await getPembinaRecipientsForBroadcast();
            for (const p of pembinaRes.matched) {
              waTargets.push({ phone: p.phone, name: p.name });
            }
            if (pembinaRes.missing.length > 0) {
              console.warn('[NotifikasiHelper] Pembina tanpa no_hp/belum di Anggota LDII:', pembinaRes.missing.join('; '));
            }
            console.log('[NotifikasiHelper] Pembina tersinkron untuk broadcast:', pembinaRes.matched.length);
          }

          if (waTargets.length > 0) {
            const lemInfo = await resolveLembagaInfo(lembagaId);
            const fullLink = buildFullLink(lemInfo.url, link_url);
            const tplBody = templateKey ? await getTemplateBody(templateKey) : null;

            const waItems = waTargets.map(target => {
              let text;
              if (tplBody) {
                text = renderTemplate(tplBody, Object.assign({
                  nama_lembaga: lemInfo.nama,
                  nama_penerima: target.name,
                  tahun: String(tahun || new Date().getFullYear()),
                  waktu: formatWaktuWIB(),
                  link_sistem: fullLink,
                  link_website: lemInfo.url
                }, templateVars));
              } else {
                text = [
                  lemInfo.nama,
                  '*' + judul + '*',
                  '',
                  pesan,
                  fullLink ? '\nBuka aplikasi: ' + fullLink : '',
                  '🌐 ' + lemInfo.url
                ].join('\n').trim();
              }
              return { phone: target.phone, text };
            });

            await kirimWaPersonalizedBatch(waItems);
          }
        } catch (waErr) {
          console.error('[NotifikasiHelper] Error async WA:', waErr.message);
        }
      })();
    }

    return savedCount;
  } catch (err) {
    console.error('[NotifikasiHelper] Gagal mengirim notifikasi:', err.message);
    return 0;
  }
}

module.exports = {
  kirimNotif,
  resolveBaseUrlByLembaga,
  resolveLembagaInfo,
  buildProkerTemplateVars,
  formatRupiah,
  formatWaktuWIB,
  getPembinaSyncInfo,
  getPembinaRecipientsForBroadcast,
  isPengesahanRecipient,
  PEMBINA_FIELDS
};
