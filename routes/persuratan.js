'use strict';

const express = require('express');
const router = express.Router();
const { Op } = require('sequelize');
const db = require('../models');

const {
  Lembaga,
  Bidang,
  Anggota,
  User,
  FormatNomorSurat,
  SuratDokumen,
  SuratPeserta,
  KoorbidBidang
} = db;

let _persuratanTablesReady = false;

async function ensurePersuratanTables() {
  if (_persuratanTablesReady) return;
  if (FormatNomorSurat) await FormatNomorSurat.sync();
  if (SuratDokumen) await SuratDokumen.sync();
  if (SuratPeserta) await SuratPeserta.sync();
  if (KoorbidBidang) await KoorbidBidang.sync();
  _persuratanTablesReady = true;
}

function canManageSkAndNumbering(user) {
  if (!user) return false;
  const role = String(user.role || "").trim().toLowerCase();
  const jabatan = String(user.jabatan || "").trim().toLowerCase();
  return (
    role === "superadmin" ||
    role === "admin" ||
    role === "admin_lembaga" ||
    jabatan.includes("sekretaris")
  );
}

function buildPrefillFromProker(prokers, rawProkerId) {
  const pid = parseInt(rawProkerId, 10);
  if (!pid || !Array.isArray(prokers)) return null;
  const p = prokers.find(item => Number(item.id) === pid);
  if (!p) return null;
  return {
    prokerId: p.id,
    bidangId: p.bidangId || "",
    judul: p.nama_program || "",
    waktu: p.waktu_pelaksanaan || "",
    catatan: p.deskripsi || ""
  };
}

function getReqLembagaId(req) {
  const user = req.session && req.session.user;
  const fromQuery = Number(req.query && req.query.lembagaId);
  const fromBody = Number(req.body && req.body.lembagaId);
  const fromSession = Number(
    (req.session && (req.session.activeLembagaId || req.session.lembagaId)) ||
    (user && (user.lembagaId || user.id_lembaga)) ||
    0
  );
  if (fromBody > 0) return fromBody;
  if (fromQuery > 0) return fromQuery;
  return fromSession || 0;
}

function isCentralRole(user) {
  if (!user) return false;
  const role = String(user.role || '').trim().toLowerCase();
  const jabatan = String(user.jabatan || '').trim().toLowerCase();
  const hasBidang = Boolean(user.bidangId || user.id_bidang);
  return (
    role === 'superadmin' ||
    role === 'admin' ||
    role === 'admin_lembaga' ||
    role === 'sekretaris' ||
    jabatan.includes('sekretaris') ||
    !hasBidang
  );
}

function getUserBidangId(user) {
  if (!user) return null;
  const id = Number(user.bidangId || user.id_bidang || 0);
  return id > 0 ? id : null;
}

function defaultFormatsForLembaga(lembaga) {
  const nama = String((lembaga && lembaga.nama_organisasi) || '').toUpperCase();
  const isSenkom = nama.includes('SENKOM');
  if (isSenkom) {
    return [
      {
        kode_jenis: 'SK',
        nama_jenis: 'Surat Keputusan (SK)',
        kode_label: 'SK',
        pola_format: 'SK-{NO_2DIGIT}/PENGKAB.M.03-SK.MP/{BULAN_ROMAWI}/{TAHUN}',
        reset_tahunan: false
      },
      {
        kode_jenis: 'ST',
        nama_jenis: 'Surat Tugas (ST)',
        kode_label: 'ST',
        pola_format: 'ST-{NO_2DIGIT}/PENGKAB.M.03-SK.MP/{BULAN_ROMAWI}/{TAHUN}',
        reset_tahunan: true
      },
      {
        kode_jenis: 'UND',
        nama_jenis: 'Undangan',
        kode_label: 'UND',
        pola_format: 'UND-{NO_2DIGIT}/PENGKAB/SK.MP/{BULAN_ROMAWI}/{TAHUN}',
        reset_tahunan: true
      },
      {
        kode_jenis: 'SUM',
        nama_jenis: 'Surat Permohonan / Usulan',
        kode_label: 'SUM',
        pola_format: 'SUM-{NO_2DIGIT}/PENGKAB.M.03-SK.MP/{BULAN_ROMAWI}/{TAHUN}',
        reset_tahunan: true
      }
    ];
  }

  return [
    {
      kode_jenis: 'SK',
      nama_jenis: 'Surat Keputusan (SK)',
      kode_label: 'KEP',
      pola_format: 'KEP-{NO_2DIGIT}/M.04/{BULAN_ROMAWI}/{TAHUN}',
      reset_tahunan: false
    },
    {
      kode_jenis: 'ST',
      nama_jenis: 'Surat Tugas (ST)',
      kode_label: 'S.T',
      pola_format: '{NO}/M.04/S.T/{BULAN_ROMAWI}/{TAHUN}',
      reset_tahunan: true
    },
    {
      kode_jenis: 'UND',
      nama_jenis: 'Undangan',
      kode_label: 'UND',
      pola_format: 'UND-{NO}.M.04/{BULAN_ROMAWI}/{TAHUN}',
      reset_tahunan: true
    },
    {
      kode_jenis: 'SUM',
      nama_jenis: 'Surat Permohonan / Usulan',
      kode_label: 'SUM',
      pola_format: 'SUM-{NO}/M.04/{BULAN_ROMAWI}/{TAHUN}',
      reset_tahunan: true
    }
  ];
}

async function ensureDefaultFormats(lembagaId, lembaga) {
  if (!FormatNomorSurat || !lembagaId) return [];
  const existing = await FormatNomorSurat.findAll({
    where: { lembagaId },
    order: [['id', 'ASC']]
  });
  if (existing.length > 0) return existing;

  const defaults = defaultFormatsForLembaga(lembaga);
  const tahunSekarang = new Date().getFullYear();
  const created = [];
  for (const item of defaults) {
    const row = await FormatNomorSurat.create({
      lembagaId,
      kode_jenis: item.kode_jenis,
      nama_jenis: item.nama_jenis,
      kode_label: item.kode_label,
      pola_format: item.pola_format,
      nomor_terakhir: 0,
      tahun_counter: tahunSekarang,
      reset_tahunan: item.reset_tahunan,
      aktif: true
    });
    created.push(row);
  }
  return created;
}

async function previewNextNomor(lembagaId, kodeJenis, lembaga, tanggalStr) {
  const formats = await ensureDefaultFormats(lembagaId, lembaga);
  const kodeUpper = String(kodeJenis || "").trim().toUpperCase();
  const target = formats.find(f => String(f.kode_jenis).toUpperCase() === kodeUpper);
  const pola = (target && target.pola_format) || "{NO}/{KODE_JENIS}/{KODE_LEMBAGA}/{BULAN_ROMAWI}/{TAHUN}";
  const kodeLabel = (target && target.kode_label) || kodeUpper;
  const tgl = tanggalStr ? new Date(tanggalStr) : new Date();
  const validTgl = Number.isNaN(tgl.getTime()) ? new Date() : tgl;
  const tahun = validTgl.getFullYear();

  let lastUrut = Number((target && target.nomor_terakhir) || 0);
  if (target && target.reset_tahunan && Number(target.tahun_counter) !== tahun) {
    lastUrut = 0;
  }

  if (SuratDokumen && lembagaId && kodeUpper) {
    const existingCount = await SuratDokumen.count({
      where: { lembagaId, jenis_surat: kodeUpper }
    });
    if (Number(existingCount || 0) > lastUrut) {
      lastUrut = Number(existingCount);
    }
  }

  const nextUrut = lastUrut + 1;

  const kodeLembaga = String((lembaga && lembaga.nama_organisasi) || "ORG")
    .replace(/[^A-Za-z0-9]/g, " ")
    .trim()
    .split(/\s+/)[0] || "ORG";

  const nomorPreview = FormatNomorSurat.susunNomorSurat(pola, nextUrut, {
    tanggal: validTgl,
    tahun,
    bulan: validTgl.getMonth() + 1,
    kodeLembaga,
    kodeJenis: kodeLabel
  });

  return { format: target || null, nextUrut, nomorPreview, tahun };
}

async function consumeNomorUrut(lembagaId, kodeJenis, lembaga, tanggalStr, nomorManual) {
  const tgl = tanggalStr ? new Date(tanggalStr) : new Date();
  const validTgl = Number.isNaN(tgl.getTime()) ? new Date() : tgl;
  const tahun = validTgl.getFullYear();
  const info = await previewNextNomor(lembagaId, kodeJenis, lembaga, tanggalStr);

  const rawInput = String(nomorManual || "").trim();
  const isDuplicate = (rawInput && SuratDokumen && lembagaId)
    ? Boolean(await SuratDokumen.findOne({ where: { lembagaId, nomor_surat: rawInput } }))
    : false;

  const nomorFinal = (!rawInput || isDuplicate) ? info.nomorPreview : rawInput;

  if (info.format) {
    await info.format.update({
      nomor_terakhir: info.nextUrut,
      tahun_counter: tahun
    });
  }

  return { nomorFinal, nextUrut: info.nextUrut, tahun };
}

async function loadCommonContext(req) {
  await ensurePersuratanTables();
  const user = req.session.user || {};
  const lembagaId = getReqLembagaId(req);
  const lembaga = lembagaId ? await Lembaga.findByPk(lembagaId, { raw: true }) : null;

  const bidangsRaw = lembagaId
    ? await Bidang.findAll({
        where: { lembagaId },
        order: [["tahun", "DESC"], ["id", "ASC"]],
        raw: true
      })
    : [];

  const tahunTerbaruBidang = bidangsRaw.length ? Number(bidangsRaw[0].tahun || 0) : 0;
  const unsurHarianSet = new Set(["ketua", "wakil ketua", "sekretaris", "bendahara"]);
  const seenNamaBidang = new Set();
  const bidangs = bidangsRaw.filter(b => {
    if (tahunTerbaruBidang && Number(b.tahun || 0) !== tahunTerbaruBidang) return false;
    const key = String(b.nama_bidang || "").trim().toLowerCase();
    if (!key || unsurHarianSet.has(key) || seenNamaBidang.has(key)) return false;
    seenNamaBidang.add(key);
    return true;
  });

  const angs = lembagaId
    ? await Anggota.findAll({
        where: { lembagaId },
        order: [["nama_lengkap", "ASC"]],
        raw: true
      })
    : [];

  const usersLembaga = (lembagaId && User)
    ? await User.findAll({
        where: { lembagaId },
        attributes: ["id", "nama_lengkap", "role", "jabatan", "id_bidang", "lembagaId"],
        order: [["id", "ASC"]],
        raw: true
      })
    : [];

  const anggotaMap = new Map(angs.map(a => [Number(a.id), a]));
  const bidangMap = new Map(bidangs.map(b => [Number(b.id), b]));
  const central = isCentralRole(user);
  const userBidangId = getUserBidangId(user);

  const isJabatanSekretaris = (u) => {
    const j = String((u && u.jabatan) || "").trim().toLowerCase();
    return j.includes("sekretaris") && !j.includes("pembina");
  };
  const isJabatanKetua = (u) => {
    const j = String((u && u.jabatan) || "").trim().toLowerCase();
    return (j === "ketua" || j.startsWith("ketua ")) && !j.includes("pembina") && !j.includes("wakil");
  };

  const sekUser = usersLembaga.find(u => isJabatanSekretaris(u));
  const ketUser = usersLembaga.find(u => isJabatanKetua(u));

  const defaultSekretaris =
    (isJabatanSekretaris(user) && user && user.nama_lengkap) ||
    (sekUser && sekUser.nama_lengkap) ||
    "";

  const defaultKetua =
    (lembaga && lembaga.nama_ketua) ||
    (ketUser && ketUser.nama_lengkap) ||
    "";

  const ketuaSekretarisPerBidang = {};
  for (const b of bidangs) {
    const bidId = Number(b.id);
    const usersBidang = usersLembaga.filter(u => Number(u.id_bidang) === bidId);
    const ketBid = usersBidang.find(u => isJabatanKetua(u));
    const sekBid = usersBidang.find(u => isJabatanSekretaris(u));
    ketuaSekretarisPerBidang[bidId] = {
      ketua: (ketBid && ketBid.nama_lengkap) || "",
      sekretaris: (sekBid && sekBid.nama_lengkap) || ""
    };
  }

  const koorbidsRaw = lembagaId
    ? await KoorbidBidang.findAll({
        where: { lembagaId },
        order: [["urutan", "ASC"], ["id", "ASC"]],
        raw: true
      })
    : [];

  const koorbids = koorbidsRaw.map(kb => ({
    ...kb,
    anggotaNama: (anggotaMap.get(Number(kb.anggotaId)) && anggotaMap.get(Number(kb.anggotaId)).nama_lengkap) || "-",
    anggotaJabatan: (anggotaMap.get(Number(kb.anggotaId)) && anggotaMap.get(Number(kb.anggotaId)).jabatan) || "",
    bidangNama: (bidangMap.get(Number(kb.bidangId)) && bidangMap.get(Number(kb.bidangId)).nama_bidang) || "-"
  }));

  return {
    user,
    lembagaId,
    lembaga,
    bidangs,
    angs,
    defaultKetua,
    defaultSekretaris,
    ketuaSekretarisPerBidang,
    anggotaMap,
    bidangMap,
    central,
    userBidangId,
    koorbids
  };
}

function renderPersuratanPage(req, res, viewName, payload = {}) {
  const user = req.session.user || {};
  const flash = req.session.flash || null;
  if (req.session) req.session.flash = null;

  return res.render(viewName, {
    user,
    userSession: user,
    flash,
    ...payload
  });
}

// ==========================================
// 1. SUB-MENU: SURAT KEPUTUSAN (SK) + KOORBID
// ==========================================
router.get('/sk', async (req, res) => {
  if (!canManageSkAndNumbering(req.session && req.session.user)) return res.redirect('/lembaga-admin/persuratan/st');
  try {
    const ctx = await loadCommonContext(req);
    if (!ctx.lembagaId) return res.redirect('/lembaga-admin');

    const subJenisFilter = String(req.query.sub_jenis || 'ALL').toUpperCase();
    const periodeFilter = String(req.query.periode || '').trim();
    const qFilter = String(req.query.q || '').trim();

    const where = { lembagaId: ctx.lembagaId, jenis_surat: 'SK' };
    if (!ctx.central && ctx.userBidangId) {
      where.bidangId = ctx.userBidangId;
    }
    if (subJenisFilter && subJenisFilter !== 'ALL') {
      where.sub_jenis = subJenisFilter;
    }
    if (periodeFilter) {
      where.masa_bakti = { [Op.iLike]: `%${periodeFilter}%` };
    }
    if (qFilter) {
      where[Op.or] = [
        { nomor_surat: { [Op.iLike]: `%${qFilter}%` } },
        { nama_unit: { [Op.iLike]: `%${qFilter}%` } },
        { wilayah_pc: { [Op.iLike]: `%${qFilter}%` } },
        { wilayah_pac: { [Op.iLike]: `%${qFilter}%` } }
      ];
    }

    const daftarSk = await SuratDokumen.findAll({
      where,
      include: [
        { model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'] },
        { model: SuratPeserta, as: 'Pesertas' }
      ],
      order: [['tanggal_surat', 'DESC'], ['id', 'DESC']]
    });

    const nextSk = await previewNextNomor(ctx.lembagaId, 'SK', ctx.lembaga);
    const defaultTpl = SuratDokumen.getDefaultTemplateSk({
      subJenis: 'SK_UTAMA',
      namaUnit: (ctx.lembaga && ctx.lembaga.nama_organisasi) || 'Organisasi',
      masaBakti: '2025 - 2030',
      namaKetua: (ctx.lembaga && ctx.lembaga.nama_ketua) || ''
    });

    return renderPersuratanPage(req, res, 'persuratan/sk', {
      activeSubmenu: 'sk',
      ...ctx,
      daftarSk,
      nextSk,
      defaultTpl,
      filters: { sub_jenis: subJenisFilter, periode: periodeFilter, q: qFilter }
    });
  } catch (err) {
    console.error('Error GET /persuratan/sk:', err);
    return res.status(500).send('Gagal memuat halaman Surat Keputusan: ' + err.message);
  }
});

router.post('/sk/simpan', async (req, res) => {
  if (!canManageSkAndNumbering(req.session && req.session.user)) return res.status(403).send('Akses ditolak: khusus Admin Lembaga / Sekretaris.');
  try {
    const ctx = await loadCommonContext(req);
    if (!ctx.lembagaId) return res.redirect('/lembaga-admin');

    const b = req.body || {};
    const subJenis = String(b.sub_jenis || 'SK_UTAMA').toUpperCase();
    const bidangIdRaw = !ctx.central && ctx.userBidangId
      ? ctx.userBidangId
      : (Number(b.bidangId || 0) || null);
    const bidangObj = bidangIdRaw ? ctx.bidangMap.get(bidangIdRaw) : null;

    const namaUnit = String(
      b.nama_unit ||
      b.wilayah_pac ||
      b.wilayah_pc ||
      (bidangObj && bidangObj.nama_bidang) ||
      (ctx.lembaga && ctx.lembaga.nama_organisasi) ||
      'Kepengurusan'
    ).trim();

    const masaBakti = String(b.masa_bakti || '2025 - 2030').trim();
    const tanggalSurat = b.tanggal_surat || new Date().toISOString().slice(0, 10);

    const noInfo = await consumeNomorUrut(
      ctx.lembagaId,
      'SK',
      ctx.lembaga,
      tanggalSurat,
      b.nomor_surat
    );

    const baseTpl = SuratDokumen.getDefaultTemplateSk({
      subJenis,
      namaUnit,
      masaBakti,
      tempatDitetapkan: b.tempat_pelaksanaan || 'Jombang',
      tanggalDitetapkan: tanggalSurat,
      namaKetua: b.nama_ketua || (ctx.lembaga && ctx.lembaga.nama_ketua) || '',
      namaSekretaris: b.nama_sekretaris || ''
    });

    const menimbangLines = parseLinesField(b.menimbang_teks);
    const mengingatLines = parseLinesField(b.mengingat_teks);
    const memperhatikanLines = parseLinesField(b.memperhatikan_teks);

    const isiJson = {
      ...baseTpl,
      menimbang: menimbangLines.length ? menimbangLines : baseTpl.menimbang,
      mengingat: mengingatLines.length ? mengingatLines : baseTpl.mengingat,
      memperhatikan: memperhatikanLines.length ? memperhatikanLines : baseTpl.memperhatikan,
      diktum: {
        kesatu: String(b.diktum_kesatu || baseTpl.diktum.kesatu).trim(),
        kedua: String(b.diktum_kedua || baseTpl.diktum.kedua).trim(),
        ketiga: String(b.diktum_ketiga || baseTpl.diktum.ketiga).trim(),
        keempat: String(b.diktum_keempat || baseTpl.diktum.keempat).trim()
      },
      penandatangan: {
        jabatan_kiri: String(b.jabatan_kiri || 'Ketua').trim(),
        nama_kiri: String(b.nama_ketua || baseTpl.penandatangan.nama_kiri || '').trim(),
        jabatan_kanan: String(b.jabatan_kanan || 'Sekretaris').trim(),
        nama_kanan: String(b.nama_sekretaris || baseTpl.penandatangan.nama_kanan || '').trim()
      }
    };

    const surat = await SuratDokumen.create({
      lembagaId: ctx.lembagaId,
      bidangId: bidangIdRaw,
      dibuatOlehId: (ctx.user && ctx.user.id) || null,
      jenis_surat: 'SK',
      sub_jenis: subJenis,
      nomor_surat: noInfo.nomorSurat,
      nomor_urut: noInfo.nomorUrut,
      tahun_surat: noInfo.tahunSurat,
      tanggal_surat: tanggalSurat,
      tanggal_selesai: b.tanggal_selesai || null,
      masa_bakti: masaBakti,
      nama_unit: namaUnit,
      wilayah_pc: String(b.wilayah_pc || '').trim() || null,
      wilayah_pac: String(b.wilayah_pac || '').trim() || null,
      perihal_atau_maksud: `Pengesahan Susunan Kepengurusan ${namaUnit} Masa Bakti ${masaBakti}`,
      tempat_pelaksanaan: String(b.tempat_pelaksanaan || 'Jombang').trim(),
      catatan: String(b.catatan || '').trim() || null,
      isi_json: isiJson,
      status: String(b.status || 'Terbit').trim() || 'Terbit'
    });

    const pesertaRows = parsePesertaPayload(b, ctx.anggotaMap);
    if (pesertaRows.length > 0 && SuratPeserta) {
      await SuratPeserta.bulkCreate(
        pesertaRows.map(r => ({ ...r, suratId: surat.id }))
      );
    }

    req.session.flash = { type: 'success', text: `SK ${surat.nomor_surat} berhasil disimpan.` };
    return res.redirect('/lembaga-admin/persuratan/sk');
  } catch (err) {
    console.error('Error POST /persuratan/sk/simpan:', err);
    return res.status(500).send('Gagal menyimpan SK: ' + err.message);
  }
});

router.post('/sk/koorbid/tambah', async (req, res) => {
  try {
    const ctx = await loadCommonContext(req);
    if (!ctx.lembagaId || !ctx.central) return res.redirect('/lembaga-admin/persuratan/sk');

    const anggotaId = Number(req.body.anggotaId || 0);
    const bidangId = Number(req.body.bidangId || 0);
    const periode = String(req.body.periode || '2025 - 2030').trim();
    const urutan = Number(req.body.urutan || 1) || 1;

    if (anggotaId > 0 && bidangId > 0) {
      const exists = await KoorbidBidang.findOne({
        where: { lembagaId: ctx.lembagaId, anggotaId, bidangId, periode }
      });
      if (!exists) {
        await KoorbidBidang.create({
          lembagaId: ctx.lembagaId,
          anggotaId,
          bidangId,
          periode,
          urutan
        });
      }
      req.session.flash = { type: 'success', text: 'Pemetaan Koorbid bidang berhasil disimpan.' };
    }
    return res.redirect('/lembaga-admin/persuratan/sk');
  } catch (err) {
    console.error('Error POST /persuratan/sk/koorbid/tambah:', err);
    return res.status(500).send('Gagal menyimpan Koorbid: ' + err.message);
  }
});

router.post('/sk/koorbid/hapus/:id', async (req, res) => {
  try {
    const ctx = await loadCommonContext(req);
    if (!ctx.lembagaId || !ctx.central) return res.redirect('/lembaga-admin/persuratan/sk');

    await KoorbidBidang.destroy({
      where: { id: Number(req.params.id), lembagaId: ctx.lembagaId }
    });
    req.session.flash = { type: 'success', text: 'Pemetaan Koorbid dihapus.' };
    return res.redirect('/lembaga-admin/persuratan/sk');
  } catch (err) {
    console.error('Error POST /persuratan/sk/koorbid/hapus:', err);
    return res.status(500).send('Gagal menghapus Koorbid: ' + err.message);
  }
});

// ==========================================
// 2. SUB-MENU: SURAT TUGAS (ST)
// ==========================================
router.get('/st', async (req, res) => {
  try {
    const ctx = await loadCommonContext(req);
    if (!ctx.lembagaId) return res.redirect('/lembaga-admin');

    const qFilter = String(req.query.q || '').trim();
    const where = { lembagaId: ctx.lembagaId, jenis_surat: 'ST' };
    if (qFilter) {
      where[Op.or] = [
        { nomor_surat: { [Op.iLike]: `%${qFilter}%` } },
        { perihal_atau_maksud: { [Op.iLike]: `%${qFilter}%` } },
        { tempat_pelaksanaan: { [Op.iLike]: `%${qFilter}%` } }
      ];
    }

    const daftarSt = await SuratDokumen.findAll({
      where,
      include: [{ model: SuratPeserta, as: 'Pesertas' }],
      order: [['tanggal_surat', 'DESC'], ['id', 'DESC']]
    });

    const nextSt = await previewNextNomor(ctx.lembagaId, 'ST', ctx.lembaga);

    return renderPersuratanPage(req, res, 'persuratan/st', {
      activeSubmenu: 'st',
      ...ctx,
      daftarSt,
      nextSt,
      filters: { q: qFilter }
    });
  } catch (err) {
    console.error('Error GET /persuratan/st:', err);
    return res.status(500).send('Gagal memuat halaman Surat Tugas: ' + err.message);
  }
});

router.post('/st/simpan', async (req, res) => {
  try {
    const ctx = await loadCommonContext(req);
    if (!ctx.lembagaId) return res.redirect('/lembaga-admin');

    const b = req.body || {};
    const tanggalSurat = b.tanggal_surat || new Date().toISOString().slice(0, 10);
    const noInfo = await consumeNomorUrut(
      ctx.lembagaId,
      'ST',
      ctx.lembaga,
      tanggalSurat,
      b.nomor_surat
    );

    const surat = await SuratDokumen.create({
      lembagaId: ctx.lembagaId,
      bidangId: Number(b.bidangId || 0) || null,
      dibuatOlehId: (ctx.user && ctx.user.id) || null,
      jenis_surat: 'ST',
      sub_jenis: String(b.sub_jenis || 'ST_UMUM').trim(),
      nomor_surat: noInfo.nomorSurat,
      nomor_urut: noInfo.nomorUrut,
      tahun_surat: noInfo.tahunSurat,
      tanggal_surat: tanggalSurat,
      tanggal_selesai: b.tanggal_selesai || null,
      perihal_atau_maksud: String(b.perihal_atau_maksud || '').trim(),
      rujukan: String(b.rujukan || '').trim() || null,
      hari_pelaksanaan: String(b.hari_pelaksanaan || '').trim() || null,
      waktu_pelaksanaan: String(b.waktu_pelaksanaan || '').trim() || null,
      tempat_pelaksanaan: String(b.tempat_pelaksanaan || '').trim() || null,
      catatan: String(b.catatan || 'Selesai melaksanakan tugas supaya membuat laporan.').trim() || null,
      isi_json: {
        penandatangan: {
          jabatan_kiri: String(b.jabatan_kiri || 'Ketua').trim(),
          nama_kiri: String(b.nama_ketua || (ctx.lembaga && ctx.lembaga.nama_ketua) || '').trim(),
          jabatan_kanan: String(b.jabatan_kanan || 'Sekretaris').trim(),
          nama_kanan: String(b.nama_sekretaris || '').trim()
        }
      },
      status: 'Terbit'
    });

    const pesertaRows = parsePesertaPayload({ ...b, blok_default: 'Penerima Tugas' }, ctx.anggotaMap);
    if (pesertaRows.length > 0 && SuratPeserta) {
      await SuratPeserta.bulkCreate(
        pesertaRows.map(r => ({ ...r, suratId: surat.id, blok_struktur: r.blok_struktur || 'Penerima Tugas' }))
      );
    }

    req.session.flash = { type: 'success', text: `Surat Tugas ${surat.nomor_surat} berhasil diterbitkan.` };
    return res.redirect('/lembaga-admin/persuratan/st');
  } catch (err) {
    console.error('Error POST /persuratan/st/simpan:', err);
    return res.status(500).send('Gagal menyimpan Surat Tugas: ' + err.message);
  }
});

// ==========================================
// 3. SUB-MENU: UNDANGAN
// ==========================================
router.get('/undangan', async (req, res) => {
  try {
    const ctx = await loadCommonContext(req);
    if (!ctx.lembagaId) return res.redirect('/lembaga-admin');

    const qFilter = String(req.query.q || '').trim();
    const where = { lembagaId: ctx.lembagaId, jenis_surat: 'UND' };
    if (qFilter) {
      where[Op.or] = [
        { nomor_surat: { [Op.iLike]: `%${qFilter}%` } },
        { perihal_atau_maksud: { [Op.iLike]: `%${qFilter}%` } },
        { tempat_pelaksanaan: { [Op.iLike]: `%${qFilter}%` } }
      ];
    }

    const daftarUndangan = await SuratDokumen.findAll({
      where,
      include: [{ model: SuratPeserta, as: 'Pesertas' }],
      order: [['tanggal_surat', 'DESC'], ['id', 'DESC']]
    });

    const nextUnd = await previewNextNomor(ctx.lembagaId, 'UND', ctx.lembaga);

    return renderPersuratanPage(req, res, 'persuratan/undangan', {
      activeSubmenu: 'undangan',
      ...ctx,
      daftarUndangan,
      nextUnd,
      filters: { q: qFilter }
    });
  } catch (err) {
    console.error('Error GET /persuratan/undangan:', err);
    return res.status(500).send('Gagal memuat halaman Undangan: ' + err.message);
  }
});

router.post('/undangan/simpan', async (req, res) => {
  try {
    const ctx = await loadCommonContext(req);
    if (!ctx.lembagaId) return res.redirect('/lembaga-admin');

    const b = req.body || {};
    const tanggalSurat = b.tanggal_surat || new Date().toISOString().slice(0, 10);
    const noInfo = await consumeNomorUrut(
      ctx.lembagaId,
      'UND',
      ctx.lembaga,
      tanggalSurat,
      b.nomor_surat
    );

    const modeUndangan = String(b.sub_jenis || 'UND_KELOMPOK').toUpperCase();
    const sasaranKelompok = parseLinesField(b.sasaran_kelompok_teks);
    const sertakanSlipIzin = Boolean(b.sertakan_slip_izin);

    const surat = await SuratDokumen.create({
      lembagaId: ctx.lembagaId,
      bidangId: Number(b.bidangId || 0) || null,
      dibuatOlehId: (ctx.user && ctx.user.id) || null,
      jenis_surat: 'UND',
      sub_jenis: modeUndangan,
      nomor_surat: noInfo.nomorSurat,
      nomor_urut: noInfo.nomorUrut,
      tahun_surat: noInfo.tahunSurat,
      tanggal_surat: tanggalSurat,
      perihal_atau_maksud: String(b.perihal_atau_maksud || '').trim(),
      hari_pelaksanaan: String(b.hari_pelaksanaan || '').trim() || null,
      waktu_pelaksanaan: String(b.waktu_pelaksanaan || '').trim() || null,
      tempat_pelaksanaan: String(b.tempat_pelaksanaan || '').trim() || null,
      pakaian: String(b.pakaian || '').trim() || null,
      catatan: String(b.catatan || '').trim() || null,
      isi_json: {
        salam_pembuka: String(b.salam_pembuka || 'Assalamu’alaikum warahmatullahi wabarakatuh').trim(),
        narasi_pembuka: String(b.narasi_pembuka || '').trim(),
        sasaran_kelompok: sasaranKelompok,
        sertakan_slip_izin: sertakanSlipIzin,
        penandatangan: {
          jabatan_kiri: String(b.jabatan_kiri || 'Ketua').trim(),
          nama_kiri: String(b.nama_ketua || (ctx.lembaga && ctx.lembaga.nama_ketua) || '').trim(),
          jabatan_kanan: String(b.jabatan_kanan || 'Sekretaris').trim(),
          nama_kanan: String(b.nama_sekretaris || '').trim()
        }
      },
      status: 'Terbit'
    });

    const pesertaRows = parsePesertaPayload({ ...b, blok_default: 'Terundang' }, ctx.anggotaMap);
    if (pesertaRows.length > 0 && SuratPeserta) {
      await SuratPeserta.bulkCreate(
        pesertaRows.map(r => ({ ...r, suratId: surat.id, blok_struktur: r.blok_struktur || 'Terundang' }))
      );
    }

    req.session.flash = { type: 'success', text: `Undangan ${surat.nomor_surat} berhasil dibuat.` };
    return res.redirect('/lembaga-admin/persuratan/undangan');
  } catch (err) {
    console.error('Error POST /persuratan/undangan/simpan:', err);
    return res.status(500).send('Gagal menyimpan Undangan: ' + err.message);
  }
});

// ==========================================
// 4. SUB-MENU: PENOMORAN SURAT & LOG
// ==========================================
router.get('/penomoran', async (req, res) => {
  if (!canManageSkAndNumbering(req.session && req.session.user)) return res.redirect('/lembaga-admin/persuratan/st');
  try {
    const ctx = await loadCommonContext(req);
    if (!ctx.lembagaId) return res.redirect('/lembaga-admin');

    const formats = await ensureDefaultFormats(ctx.lembagaId, ctx.lembaga);
    const enrichedFormats = await Promise.all(
      formats.map(async f => {
        const prev = await previewNextNomor(ctx.lembagaId, f.kode_jenis, ctx.lembaga);
        return {
          ...f.toJSON(),
          nextPreview: prev.nomorPreview,
          nextUrut: prev.nextUrut
        };
      })
    );

    const logSurat = await SuratDokumen.findAll({
      where: { lembagaId: ctx.lembagaId },
      order: [['id', 'DESC']],
      limit: 100
    });

    return renderPersuratanPage(req, res, 'persuratan/penomoran', {
      activeSubmenu: 'penomoran',
      ...ctx,
      formats: enrichedFormats,
      logSurat
    });
  } catch (err) {
    console.error('Error GET /persuratan/penomoran:', err);
    return res.status(500).send('Gagal memuat halaman Penomoran Surat: ' + err.message);
  }
});

router.post('/penomoran/simpan', async (req, res) => {
  if (!canManageSkAndNumbering(req.session && req.session.user)) return res.status(403).send('Akses ditolak: khusus Admin Lembaga / Sekretaris.');
  try {
    const ctx = await loadCommonContext(req);
    if (!ctx.lembagaId || !ctx.central) return res.redirect('/lembaga-admin/persuratan/penomoran');

    const b = req.body || {};
    const kodeJenis = String(b.kode_jenis || '').trim().toUpperCase();
    const namaJenis = String(b.nama_jenis || kodeJenis).trim();
    const kodeLabel = String(b.kode_label || kodeJenis).trim();
    const polaFormat = String(b.pola_format || '{NO}/{KODE_JENIS}/{KODE_LEMBAGA}/{BULAN_ROMAWI}/{TAHUN}').trim();
    const nomorTerakhir = Math.max(0, Number(b.nomor_terakhir || 0));
    const tahunCounter = Number(b.tahun_counter || new Date().getFullYear()) || new Date().getFullYear();
    const resetTahunan = Boolean(b.reset_tahunan);

    if (kodeJenis) {
      const [row, created] = await FormatNomorSurat.findOrCreate({
        where: { lembagaId: ctx.lembagaId, kode_jenis: kodeJenis },
        defaults: {
          lembagaId: ctx.lembagaId,
          kode_jenis: kodeJenis,
          nama_jenis: namaJenis,
          kode_label: kodeLabel,
          pola_format: polaFormat,
          nomor_terakhir: nomorTerakhir,
          tahun_counter: tahunCounter,
          reset_tahunan: resetTahunan,
          aktif: true
        }
      });

      if (!created) {
        await row.update({
          nama_jenis: namaJenis,
          kode_label: kodeLabel,
          pola_format: polaFormat,
          nomor_terakhir: nomorTerakhir,
          tahun_counter: tahunCounter,
          reset_tahunan: resetTahunan
        });
      }
      req.session.flash = { type: 'success', text: `Format & urutan nomor jenis ${kodeJenis} tersimpan.` };
    }

    return res.redirect('/lembaga-admin/persuratan/penomoran');
  } catch (err) {
    console.error('Error POST /persuratan/penomoran/simpan:', err);
    return res.status(500).send('Gagal menyimpan format nomor: ' + err.message);
  }
});

router.post('/surat/:id/batal', async (req, res) => {
  try {
    const ctx = await loadCommonContext(req);
    if (!ctx.lembagaId) return res.redirect('/lembaga-admin');

    const surat = await SuratDokumen.findOne({
      where: { id: Number(req.params.id), lembagaId: ctx.lembagaId }
    });
    if (surat) {
      await surat.update({
        status: 'Batal',
        alasan_batal: String(req.body.alasan_batal || 'Dibatalkan oleh admin/sekretaris').trim()
      });
      req.session.flash = { type: 'warning', text: `Nomor surat ${surat.nomor_surat} ditandai Batal.` };
    }
    const back = String(req.body.redirect_to || '/lembaga-admin/persuratan/penomoran');
    return res.redirect(back.startsWith('/lembaga-admin/') ? back : '/lembaga-admin/persuratan/penomoran');
  } catch (err) {
    console.error('Error POST /persuratan/surat/:id/batal:', err);
    return res.status(500).send('Gagal membatalkan surat: ' + err.message);
  }
});

// ==========================================
// 5. CETAK DOKUMEN (SK, ST, UNDANGAN)
// ==========================================
router.post('/surat/:id/edit', async (req, res) => {
  try {
    const ctx = await loadCommonContext(req);
    const { lembagaId, user } = ctx;
    const surat = await SuratDokumen.findByPk(req.params.id);
    if (!surat || (lembagaId && Number(surat.lembagaId) !== Number(lembagaId))) {
      return res.status(404).send("Dokumen surat tidak ditemukan.");
    }
    if (String(surat.jenis_surat).toUpperCase() === "SK" && !canManageSkAndNumbering(user)) {
      return res.status(403).send("Akses ditolak.");
    }

    const isi = Object.assign({}, surat.isi_json || {});
    isi.penandatangan = Object.assign({}, isi.penandatangan || {}, {
      nama_kiri: req.body.nama_ketua !== undefined ? String(req.body.nama_ketua).trim() : ((isi.penandatangan && isi.penandatangan.nama_kiri) || ""),
      nama_kanan: req.body.nama_sekretaris !== undefined ? String(req.body.nama_sekretaris).trim() : ((isi.penandatangan && isi.penandatangan.nama_kanan) || "")
    });

    await surat.update({
      tanggal_surat: req.body.tanggal_surat ? String(req.body.tanggal_surat).trim() : surat.tanggal_surat,
      perihal_atau_maksud: req.body.perihal_atau_maksud !== undefined ? String(req.body.perihal_atau_maksud).trim() : surat.perihal_atau_maksud,
      hari_pelaksanaan: req.body.hari_pelaksanaan !== undefined ? String(req.body.hari_pelaksanaan).trim() : surat.hari_pelaksanaan,
      waktu_pelaksanaan: req.body.waktu_pelaksanaan !== undefined ? String(req.body.waktu_pelaksanaan).trim() : surat.waktu_pelaksanaan,
      tempat_pelaksanaan: req.body.tempat_pelaksanaan !== undefined ? String(req.body.tempat_pelaksanaan).trim() : surat.tempat_pelaksanaan,
      pakaian: req.body.pakaian !== undefined ? String(req.body.pakaian).trim() : surat.pakaian,
      catatan: req.body.catatan !== undefined ? String(req.body.catatan).trim() : surat.catatan,
      isi_json: isi
    });

    req.session.flash = { type: "success", text: "Perubahan dokumen " + surat.nomor_surat + " berhasil disimpan." };
    const backMap = { SK: "/lembaga-admin/persuratan/sk", ST: "/lembaga-admin/persuratan/st", UNDANGAN: "/lembaga-admin/persuratan/undangan" };
    return res.redirect(backMap[String(surat.jenis_surat).toUpperCase()] || "/lembaga-admin/persuratan/st");
  } catch (err) {
    console.error("Error edit surat:", err);
    req.session.flash = { type: "danger", text: "Gagal menyimpan perubahan dokumen." };
    return res.redirect("back");
  }
});

router.post('/surat/:id/hapus', async (req, res) => {
  try {
    const ctx = await loadCommonContext(req);
    const { lembagaId, user } = ctx;
    if (!canManageSkAndNumbering(user)) {
      return res.status(403).send("Hanya Admin Lembaga / Sekretaris yang dapat menghapus arsip surat batal.");
    }
    const surat = await SuratDokumen.findByPk(req.params.id);
    if (!surat || (lembagaId && Number(surat.lembagaId) !== Number(lembagaId))) {
      return res.status(404).send("Dokumen surat tidak ditemukan.");
    }
    if (surat.status !== "Batal") {
      req.session.flash = { type: "warning", text: "Hanya surat berstatus Batal yang dapat dihapus permanen." };
      return res.redirect("/lembaga-admin/persuratan/penomoran");
    }
    await SuratPeserta.destroy({ where: { suratId: surat.id } });
    await surat.destroy();
    req.session.flash = { type: "success", text: "Arsip nomor surat batal " + surat.nomor_surat + " telah dihapus." };
    return res.redirect("/lembaga-admin/persuratan/penomoran");
  } catch (err) {
    console.error("Error hapus surat:", err);
    req.session.flash = { type: "danger", text: "Gagal menghapus arsip surat." };
    return res.redirect("/lembaga-admin/persuratan/penomoran");
  }
});

router.get('/cetak/:id', async (req, res) => {
  try {
    const ctx = await loadCommonContext(req);
    if (!ctx.lembagaId) return res.redirect('/lembaga-admin');

    const surat = await SuratDokumen.findOne({
      where: { id: Number(req.params.id), lembagaId: ctx.lembagaId },
      include: [
        { model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'] },
        { model: SuratPeserta, as: 'Pesertas' }
      ]
    });

    if (!surat) {
      return res.status(404).send('Dokumen surat tidak ditemukan.');
    }

    const pesertas = (surat.Pesertas || [])
      .map(p => (p.toJSON ? p.toJSON() : p))
      .sort((a, b) => (Number(a.urutan || 0) - Number(b.urutan || 0)) || (Number(a.id || 0) - Number(b.id || 0)));

    // Koorbid terkait bidang surat (jika ada bidangId)
    const koorbidTerkait = surat.bidangId
      ? ctx.koorbids.filter(k => Number(k.bidangId) === Number(surat.bidangId))
      : [];

    return renderPersuratanPage(req, res, 'persuratan/cetak', {
      activeSubmenu: String(surat.jenis_surat || 'SK').toLowerCase(),
      ...ctx,
      surat: surat.toJSON(),
      pesertas,
      koorbidTerkait
    });
  } catch (err) {
    console.error('Error GET /persuratan/cetak/:id:', err);
    return res.status(500).send('Gagal memuat halaman cetak surat: ' + err.message);
  }
});

module.exports = router;
