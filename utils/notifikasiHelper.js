const { Notifikasi, User, Anggota, Lembaga } = require('../models');
const { Op } = require('sequelize');
const { kirimWaPersonalizedBatch, normalizeWaNumber } = require('./waHelper');
const { getTemplateBody, renderTemplate } = require('./waTemplateHelper');

/**
 * Helper terpusat untuk notifikasi in-app + WhatsApp personal berbasis template DB.
 * Pengesahan global (lembagaId = null) memakai Opsi B Adaptif: 1 nomor WA = 1 pesan.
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

function getDefaultBaseUrl() {
  return String(process.env.APP_BASE_URL || 'https://portal.sisprojbg.online').replace(/\/+$/, '');
}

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

function isPembinaAnggota(a) {
  if (!a) return false;
  const unsur = String(a.unsur || '').toLowerCase();
  const jab = String(a.jabatan || '').toLowerCase();
  return unsur.includes('pembina') || jab.includes('pembina') || jab.includes('penasihat');
}

function isGenericName(name) {
  const n = normalizeNamaBasic(name);
  if (!n) return true;
  return (
    n.startsWith('pengurus ') ||
    n.startsWith('admin ') ||
    n === 'sekretaris' ||
    n === 'ketua' ||
    n === 'bendahara' ||
    n === 'wakil ketua' ||
    n === 'wakil sekretaris' ||
    n === 'wakil bendahara'
  );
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

function joinLembagaNames(names = []) {
  const clean = Array.from(new Set(names.map(n => String(n || '').trim()).filter(Boolean)));
  if (clean.length === 0) return 'PUSAT / SEMUA LEMBAGA';
  if (clean.length === 1) return clean[0];
  if (clean.length === 2) return clean[0] + ' & ' + clean[1];
  return clean.slice(0, -1).join(', ') + ' & ' + clean[clean.length - 1];
}

function mapLembagaMeta(row) {
  const defaultUrl = getDefaultBaseUrl();
  const namaAsli = String((row && row.nama_organisasi) || '').trim();
  const namaLow = namaAsli.toLowerCase();
  let url = defaultUrl;
  if (namaLow.includes('ldii')) url = 'https://ldii.sisprojbg.online';
  else if (namaLow.includes('senkom')) url = 'https://senkom.sisprojbg.online';
  else if (namaLow.includes('persinas') || namaLow.includes('asad')) url = 'https://persinas.sisprojbg.online';
  else if (namaLow.includes('forsgi')) url = 'https://forsgi.sisprojbg.online';
  return {
    id: row ? Number(row.id) : null,
    nama: namaAsli ? namaAsli.toUpperCase() : 'PUSAT / SEMUA LEMBAGA',
    url,
    isLdii: namaLow.includes('ldii')
  };
}

function normalizeNamaBasic(nama) {
  return String(nama || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function normalizeNamaLoose(nama) {
  let s = String(nama || '').toLowerCase();
  s = s.split(',')[0];
  s = s.replace(/[().]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  const prefixRe = /^(h|hj|kh|k h|ust|ustadz|ustadzah|dr|drs|dra|ir|prof|apt|kombespol|kombes pol|kombes|irjenpol|irjen pol|irjen|brigjenpol|brigjen pol|brigjen|mayjenpol|mayjen pol|mayjen|letjenpol|letjen pol|letjen|akp|purn|purnawirawan|akbp|kompol|iptu|ipda|aiptu|aipda|bripka|brigadir|briptu|bripda|kol|kolonel|letkol|mayor|kapten|lettu|letda|peltu|pelda|serma|serka|sertu|serda|kopka|koptu|kopda|praka|pratu|prada|pol|tni)\s+/i;
  let prev;
  do {
    prev = s;
    s = s.replace(prefixRe, '');
  } while (s !== prev);
  const suffixRe = /\s+(s h|sh|s pd i|spdi|s pd|spd|s kom|skom|s t|st|s kep|skep|m kn|mkn|m si|msi|m pd|mpd|m hum|mhum)$/i;
  do {
    prev = s;
    s = s.replace(suffixRe, '');
  } while (s !== prev);
  s = s.replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
  return s;
}

function findAnggotaByNama(anggotas, rawNama, minLooseLen = 3) {
  const basic = normalizeNamaBasic(rawNama);
  if (!basic || !Array.isArray(anggotas) || anggotas.length === 0) return null;
  const exactMatches = anggotas.filter(a => normalizeNamaBasic(a.nama_lengkap) === basic);
  if (exactMatches.length > 0) {
    return exactMatches.find(a => normalizeWaNumber(a.no_hp)) || exactMatches[0];
  }
  const loose = normalizeNamaLoose(rawNama);
  if (loose.length >= minLooseLen) {
    const looseMatches = anggotas.filter(a => normalizeNamaLoose(a.nama_lengkap) === loose);
    if (looseMatches.length > 0) {
      return looseMatches.find(a => normalizeWaNumber(a.no_hp)) || looseMatches[0];
    }
  }
  return null;
}

function buildPhoneIndex(anggotasAll, usersAll) {
  const angByLem = new Map();
  const angByBasic = new Map();
  const angByLoose = new Map();
  const usrByLem = new Map();
  const usrByBasic = new Map();
  const usrByLoose = new Map();

  for (const a of anggotasAll) {
    const lid = Number(a.lembagaId);
    if (!angByLem.has(lid)) angByLem.set(lid, []);
    angByLem.get(lid).push(a);

    if (normalizeWaNumber(a.no_hp)) {
      const b = normalizeNamaBasic(a.nama_lengkap);
      const l = normalizeNamaLoose(a.nama_lengkap);
      if (b && !angByBasic.has(b)) angByBasic.set(b, a);
      if (l && l.length >= 5 && !angByLoose.has(l)) angByLoose.set(l, a);
    }
  }

  for (const u of usersAll) {
    const lid = Number(u.lembagaId);
    if (!usrByLem.has(lid)) usrByLem.set(lid, []);
    usrByLem.get(lid).push(u);

    if (normalizeWaNumber(u.no_wa)) {
      const b = normalizeNamaBasic(u.nama_lengkap);
      const l = normalizeNamaLoose(u.nama_lengkap);
      if (b && !usrByBasic.has(b)) usrByBasic.set(b, u);
      if (l && l.length >= 5 && !usrByLoose.has(l)) usrByLoose.set(l, u);
    }
  }

  function resolvePhone(rawNama, lembagaId, allowCross = true) {
    const lid = Number(lembagaId);
    const sameAng = angByLem.get(lid) || [];
    const angSame = findAnggotaByNama(sameAng, rawNama, 3);
    if (angSame && normalizeWaNumber(angSame.no_hp)) {
      return { phone: normalizeWaNumber(angSame.no_hp), source: 'anggota_lokal' };
    }

    const sameUsr = usrByLem.get(lid) || [];
    const b = normalizeNamaBasic(rawNama);
    const l = normalizeNamaLoose(rawNama);
    const usrSame = sameUsr.find(u =>
      normalizeWaNumber(u.no_wa) &&
      (normalizeNamaBasic(u.nama_lengkap) === b || (l.length >= 3 && normalizeNamaLoose(u.nama_lengkap) === l))
    );
    if (usrSame) {
      return { phone: normalizeWaNumber(usrSame.no_wa), source: 'user_lokal' };
    }

    if (!allowCross) return null;

    if (b && angByBasic.has(b)) return { phone: normalizeWaNumber(angByBasic.get(b).no_hp), source: 'anggota_lintas' };
    if (l.length >= 5 && angByLoose.has(l)) return { phone: normalizeWaNumber(angByLoose.get(l).no_hp), source: 'anggota_lintas' };
    if (b && usrByBasic.has(b)) return { phone: normalizeWaNumber(usrByBasic.get(b).no_wa), source: 'user_lintas' };
    if (l.length >= 5 && usrByLoose.has(l)) return { phone: normalizeWaNumber(usrByLoose.get(l).no_wa), source: 'user_lintas' };
    return null;
  }

  return { angByLem, resolvePhone };
}

function mergeGroupedTarget(byPhone, { phone, name, lembagaId, isLdii = false }) {
  const num = normalizeWaNumber(phone);
  if (!num) return;
  const cleanName = String(name || '').trim() || 'Bapak/Ibu Pengurus';

  if (!byPhone.has(num)) {
    byPhone.set(num, {
      phone: num,
      name: cleanName,
      isLdii: !!isLdii,
      lembagaIds: new Set()
    });
  } else {
    const entry = byPhone.get(num);
    if (isGenericName(entry.name) && !isGenericName(cleanName)) {
      entry.name = cleanName;
      entry.isLdii = !!isLdii;
    } else if (!entry.isLdii && isLdii && !isGenericName(cleanName)) {
      entry.name = cleanName;
      entry.isLdii = true;
    }
  }

  if (lembagaId) {
    byPhone.get(num).lembagaIds.add(Number(lembagaId));
  }
}

async function resolveLembagaInfo(lembagaId) {
  const defaultUrl = getDefaultBaseUrl();
  const defaultNama = 'PUSAT / SEMUA LEMBAGA';
  if (!lembagaId || !Lembaga) return { url: defaultUrl, nama: defaultNama };
  try {
    const lem = await Lembaga.findByPk(lembagaId, { attributes: ['id', 'nama_organisasi'], raw: true });
    if (!lem) return { url: defaultUrl, nama: defaultNama };
    const meta = mapLembagaMeta(lem);
    return { url: meta.url, nama: meta.nama };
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

async function getPembinaRecipientsForBroadcast(lembagaId = null) {
  if (!Lembaga || !Anggota) return { matched: [], missing: [] };
  const allLembagas = await Lembaga.findAll({
    attributes: ['id', 'nama_organisasi', 'pembina_lembaga', 'pembina_senkom', 'pembina_1', 'pembina_2', 'pembina_3', 'pembina_4', 'pembina_5', 'pembina_6'],
    raw: true
  });
  const metaMap = new Map(allLembagas.map(l => [Number(l.id), mapLembagaMeta(l)]));

  const anggotasAll = await Anggota.findAll({
    attributes: ['id', 'lembagaId', 'nama_lengkap', 'unsur', 'jabatan', 'no_hp'],
    raw: true
  });
  const usersAll = User
    ? await User.findAll({ attributes: ['id', 'lembagaId', 'nama_lengkap', 'no_wa'], raw: true })
    : [];

  const { resolvePhone } = buildPhoneIndex(anggotasAll, usersAll);
  const byPhone = new Map();
  const missingMap = new Map();

  const targetLembagaFilter = lembagaId ? Number(lembagaId) : null;

  // 1. Semua Anggota dengan unsur/jabatan Pembina atau Penasihat
  for (const a of anggotasAll) {
    if (!isPembinaAnggota(a)) continue;
    const lid = Number(a.lembagaId);
    if (targetLembagaFilter && lid !== targetLembagaFilter) continue;
    const meta = metaMap.get(lid);
    const direct = normalizeWaNumber(a.no_hp);
    const resolved = direct ? { phone: direct } : resolvePhone(a.nama_lengkap, lid, true);
    if (resolved) {
      mergeGroupedTarget(byPhone, {
        phone: resolved.phone,
        name: a.nama_lengkap,
        lembagaId: lid,
        isLdii: !!(meta && meta.isLdii)
      });
    } else {
      const mk = (normalizeNamaLoose(a.nama_lengkap) || normalizeNamaBasic(a.nama_lengkap)) + '@' + lid;
      if (!missingMap.has(mk)) {
        missingMap.set(mk, a.nama_lengkap + ' [' + (meta ? meta.nama : ('ID ' + lid)) + '] (No. HP kosong)');
      }
    }
  }

  // 2. Cadangan nama dari kolom pembina_lembaga, pembina_senkom, pembina_1..6
  for (const l of allLembagas) {
    const lid = Number(l.id);
    if (targetLembagaFilter && lid !== targetLembagaFilter) continue;
    const meta = metaMap.get(lid);
    const legacyNames = [l.pembina_lembaga, l.pembina_senkom];
    for (let i = 1; i <= 6; i++) legacyNames.push(l['pembina_' + i]);

    for (const raw of legacyNames) {
      const clean = String(raw || '').trim();
      if (!clean) continue;
      const resolved = resolvePhone(clean, lid, true);
      if (resolved) {
        mergeGroupedTarget(byPhone, {
          phone: resolved.phone,
          name: clean,
          lembagaId: lid,
          isLdii: !!(meta && meta.isLdii)
        });
      } else {
        const mk = (normalizeNamaLoose(clean) || normalizeNamaBasic(clean)) + '@' + lid;
        if (!missingMap.has(mk)) {
          missingMap.set(mk, clean + ' [' + (meta ? meta.nama : ('ID ' + lid)) + '] (belum ada No. HP)');
        }
      }
    }
  }

  const matched = Array.from(byPhone.values()).map(e => ({
    name: e.name,
    phone: e.phone,
    lembagaIds: Array.from(e.lembagaIds).sort((a, b) => a - b)
  }));

  return { matched, missing: Array.from(missingMap.values()) };
}

function finalizeGroupedWaTargets(byPhone, metaMap, forcedLembagaId = null) {
  const defaultUrl = getDefaultBaseUrl();
  const defaultNama = 'PUSAT / SEMUA LEMBAGA';
  const items = [];

  for (const entry of byPhone.values()) {
    const lIds = Array.from(entry.lembagaIds).sort((a, b) => a - b);
    let namaLembaga = defaultNama;
    let linkWebsite = defaultUrl;

    if (forcedLembagaId) {
      const forcedMeta = metaMap.get(Number(forcedLembagaId));
      if (forcedMeta) {
        namaLembaga = forcedMeta.nama;
        linkWebsite = forcedMeta.url;
      }
    } else if (lIds.length === 1) {
      const singleMeta = metaMap.get(lIds[0]);
      if (singleMeta) {
        namaLembaga = singleMeta.nama;
        linkWebsite = singleMeta.url;
      }
    } else if (lIds.length > 1) {
      const metas = lIds.map(id => metaMap.get(id)).filter(Boolean);
      if (metas.length === 1) {
        namaLembaga = metas[0].nama;
        linkWebsite = metas[0].url;
      } else if (metas.length > 1) {
        namaLembaga = joinLembagaNames(metas.map(m => m.nama));
        linkWebsite = defaultUrl;
      }
    }

    items.push({
      phone: entry.phone,
      name: entry.name,
      lembagaIds: lIds,
      lembagaCount: lIds.length,
      nama_lembaga: namaLembaga,
      link_website: linkWebsite
    });
  }

  return items;
}

async function buildPengesahanWaPlan({ excludeUserId = null } = {}) {
  const allLembagas = Lembaga
    ? await Lembaga.findAll({
      attributes: ['id', 'nama_organisasi', 'pembina_lembaga', 'pembina_senkom', 'pembina_1', 'pembina_2', 'pembina_3', 'pembina_4', 'pembina_5', 'pembina_6'],
      raw: true
    })
    : [];
  const metaMap = new Map(allLembagas.map(l => [Number(l.id), mapLembagaMeta(l)]));

  const usersAll = User
    ? await User.findAll({
      attributes: ['id', 'nama_lengkap', 'role', 'jabatan', 'id_bidang', 'lembagaId', 'no_wa'],
      raw: true
    })
    : [];
  const anggotasAll = Anggota
    ? await Anggota.findAll({
      attributes: ['id', 'lembagaId', 'nama_lengkap', 'unsur', 'jabatan', 'no_hp'],
      raw: true
    })
    : [];

  const { resolvePhone } = buildPhoneIndex(anggotasAll, usersAll);
  const byPhone = new Map();
  const missingMap = new Map();

  // 1. Akun Users sesuai filter pengesahan
  for (const u of usersAll) {
    if (excludeUserId && Number(u.id) === Number(excludeUserId)) continue;
    if (!isPengesahanRecipient(u)) continue;
    const lid = u.lembagaId ? Number(u.lembagaId) : null;
    const meta = lid ? metaMap.get(lid) : null;
    const direct = normalizeWaNumber(u.no_wa);
    const resolved = direct
      ? { phone: direct }
      : (u.nama_lengkap ? resolvePhone(u.nama_lengkap, lid, true) : null);

    if (resolved) {
      mergeGroupedTarget(byPhone, {
        phone: resolved.phone,
        name: u.nama_lengkap,
        lembagaId: lid,
        isLdii: !!(meta && meta.isLdii)
      });
    } else {
      const mk = 'U:' + (normalizeNamaLoose(u.nama_lengkap) || normalizeNamaBasic(u.nama_lengkap)) + '@' + (lid || 0);
      if (!missingMap.has(mk)) {
        missingMap.set(mk, u.nama_lengkap + ' [' + (meta ? meta.nama : '-') + ' / ' + (u.jabatan || u.role) + '] (No. HP kosong)');
      }
    }
  }

  // 2. Semua Anggota dengan unsur/jabatan Pembina atau Penasihat
  for (const a of anggotasAll) {
    if (!isPembinaAnggota(a)) continue;
    const lid = Number(a.lembagaId);
    const meta = metaMap.get(lid);
    const direct = normalizeWaNumber(a.no_hp);
    const resolved = direct ? { phone: direct } : resolvePhone(a.nama_lengkap, lid, true);
    if (resolved) {
      mergeGroupedTarget(byPhone, {
        phone: resolved.phone,
        name: a.nama_lengkap,
        lembagaId: lid,
        isLdii: !!(meta && meta.isLdii)
      });
    } else {
      const mk = 'P:' + (normalizeNamaLoose(a.nama_lengkap) || normalizeNamaBasic(a.nama_lengkap)) + '@' + lid;
      if (!missingMap.has(mk)) {
        missingMap.set(mk, a.nama_lengkap + ' [' + (meta ? meta.nama : ('ID ' + lid)) + ' / Pembina] (No. HP kosong)');
      }
    }
  }

  // 3. Cadangan nama dari kolom pembina_lembaga, pembina_senkom, pembina_1..6
  for (const l of allLembagas) {
    const lid = Number(l.id);
    const meta = metaMap.get(lid);
    const legacyNames = [l.pembina_lembaga, l.pembina_senkom];
    for (let i = 1; i <= 6; i++) legacyNames.push(l['pembina_' + i]);

    for (const raw of legacyNames) {
      const clean = String(raw || '').trim();
      if (!clean) continue;
      const resolved = resolvePhone(clean, lid, true);
      if (resolved) {
        mergeGroupedTarget(byPhone, {
          phone: resolved.phone,
          name: clean,
          lembagaId: lid,
          isLdii: !!(meta && meta.isLdii)
        });
      } else {
        const mk = 'P:' + (normalizeNamaLoose(clean) || normalizeNamaBasic(clean)) + '@' + lid;
        if (!missingMap.has(mk)) {
          missingMap.set(mk, clean + ' [' + (meta ? meta.nama : ('ID ' + lid)) + ' / Pembina] (belum ada No. HP)');
        }
      }
    }
  }

  return {
    items: finalizeGroupedWaTargets(byPhone, metaMap, null),
    missing: Array.from(missingMap.values())
  };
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
    const rolesLower = targetRoles.map(r => String(r).toLowerCase());
    const isPengesahan = rolesLower.includes('pengesahan');
    const isSemua = rolesLower.includes('semua');

    if (targetRoles.length > 0 || bidangId || penerimaSet.size > 0) {
      const users = await User.findAll({
        where: whereUser,
        attributes: ['id', 'nama_lengkap', 'role', 'jabatan', 'id_bidang', 'lembagaId', 'no_wa']
      });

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

    // 2. Kirim ke WhatsApp (Asynchronous, Personal + Opsi B Adaptif per nomor)
    if (String(process.env.WA_ENABLED || 'false').toLowerCase() === 'true' && (matchedUsersMap.size > 0 || includePembina)) {
      (async () => {
        try {
          let targets = [];

          if (!lembagaId && isPengesahan && includePembina) {
            const plan = await buildPengesahanWaPlan({ excludeUserId });
            targets = plan.items;
            const multiCount = targets.filter(t => t.lembagaCount > 1).length;
            console.log('[NotifikasiHelper] Pengesahan Opsi B Adaptif:', targets.length, 'nomor unik (' + multiCount + ' multi-lembaga),', plan.missing.length, 'tanpa No. HP');
            if (plan.missing.length > 0) {
              console.warn('[NotifikasiHelper] Belum punya No. HP:', plan.missing.join('; '));
            }
          } else {
            const allLembagas = Lembaga
              ? await Lembaga.findAll({ attributes: ['id', 'nama_organisasi'], raw: true })
              : [];
            const metaMap = new Map(allLembagas.map(l => [Number(l.id), mapLembagaMeta(l)]));

            const byPhone = new Map();
            const usersNeedFallback = [];

            for (const u of matchedUsersMap.values()) {
              const lid = u.lembagaId ? Number(u.lembagaId) : null;
              const meta = lid ? metaMap.get(lid) : null;
              const validWa = normalizeWaNumber(u.no_wa);
              if (validWa) {
                mergeGroupedTarget(byPhone, {
                  phone: validWa,
                  name: u.nama_lengkap,
                  lembagaId: lid,
                  isLdii: !!(meta && meta.isLdii)
                });
              } else if (u.nama_lengkap && lid) {
                usersNeedFallback.push(u);
              }
            }

            if (usersNeedFallback.length > 0 && Anggota) {
              const allowCross = !lembagaId;
              const whereAng = allowCross
                ? { no_hp: { [Op.ne]: null } }
                : { lembagaId: { [Op.in]: Array.from(new Set(usersNeedFallback.map(u => u.lembagaId))) }, no_hp: { [Op.ne]: null } };
              const anggotas = await Anggota.findAll({
                where: whereAng,
                attributes: ['lembagaId', 'nama_lengkap', 'no_hp'],
                raw: true
              });
              const { resolvePhone } = buildPhoneIndex(anggotas, []);
              for (const u of usersNeedFallback) {
                const res = resolvePhone(u.nama_lengkap, u.lembagaId, allowCross);
                if (res) {
                  const meta = metaMap.get(Number(u.lembagaId));
                  mergeGroupedTarget(byPhone, {
                    phone: res.phone,
                    name: u.nama_lengkap,
                    lembagaId: u.lembagaId,
                    isLdii: !!(meta && meta.isLdii)
                  });
                }
              }
            }

            if (includePembina) {
              const pembinaRes = await getPembinaRecipientsForBroadcast(lembagaId);
              for (const p of pembinaRes.matched) {
                for (const pid of p.lembagaIds) {
                  const meta = metaMap.get(Number(pid));
                  mergeGroupedTarget(byPhone, {
                    phone: p.phone,
                    name: p.name,
                    lembagaId: pid,
                    isLdii: !!(meta && meta.isLdii)
                  });
                }
              }
              if (pembinaRes.missing.length > 0) {
                console.warn('[NotifikasiHelper] Pembina tanpa No. HP:', pembinaRes.missing.join('; '));
              }
            }

            targets = finalizeGroupedWaTargets(byPhone, metaMap, lembagaId);
          }

          if (targets.length > 0) {
            const tplBody = templateKey ? await getTemplateBody(templateKey) : null;

            const waItems = targets.map(target => {
              const fullLink = buildFullLink(target.link_website, link_url);
              let text;
              if (tplBody) {
                text = renderTemplate(tplBody, Object.assign({
                  nama_lembaga: target.nama_lembaga,
                  nama_penerima: target.name,
                  tahun: String(tahun || new Date().getFullYear()),
                  waktu: formatWaktuWIB(),
                  link_sistem: fullLink,
                  link_website: target.link_website
                }, templateVars));
              } else {
                text = [
                  target.nama_lembaga,
                  '*' + judul + '*',
                  '',
                  pesan,
                  fullLink ? '\nBuka aplikasi: ' + fullLink : '',
                  '🌐 ' + target.link_website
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
  buildPengesahanWaPlan,
  isPengesahanRecipient,
  PEMBINA_FIELDS
};
