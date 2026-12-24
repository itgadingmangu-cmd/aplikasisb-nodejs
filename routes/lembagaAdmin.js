const express = require('express');
const router = express.Router();

router.use(async function autoEnsureManajemenAnggotaSchema(_req, _res, next) {
  try {
    if (typeof ensurePresensiTables === 'function') {
      await ensurePresensiTables();
    }
  } catch (e) {
    console.error('Warning autoEnsureManajemenAnggotaSchema:', e.message);
  }
  return next();
});
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
let bcrypt;
try {
  bcrypt = require('bcrypt');
} catch (_) {
  bcrypt = require('bcryptjs');
}
const ExcelJS = require('exceljs');
const { Op } = require('sequelize');

const {
    Lembaga,
    Bidang,
    User,
    Proker,
    RincianBiaya,
    RealisasiBiaya,
    Proposal,
    RealisasiLpj,
    Pengaturan,
    Anggota,
    KegiatanPresensi,
    PresensiDetail,
    MesinPresensi
} = require('../models');

const lembagaAdminController = require('../controllers/lembagaAdminController');
const prokerController = require('../controllers/prokerController');
const realisasiLpjController = require('../controllers/realisasiLpjController');
const uploadLpjFiles = (() => {
    const candidates = ['./uploadLpj', './lpjUpload', './upload'];
    for (const rel of candidates) {
        try {
            const mod = require(path.join(__dirname, '../middleware', rel));
            if (typeof mod === 'function') return mod;
            if (mod && typeof mod.uploadLpjFiles === 'function') return mod.uploadLpjFiles;
        } catch (_) {}
    }
    const lpjDir = path.join(__dirname, '../public/uploads/lpj');
    if (!fs.existsSync(lpjDir)) {
        fs.mkdirSync(lpjDir, { recursive: true });
    }
    const lpjStorage = multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, lpjDir),
        filename: (_req, file, cb) => cb(null, 'lpj-' + Date.now() + '-' + Math.round(Math.random() * 1e9) + path.extname(file.originalname).toLowerCase())
    });
    return multer({
        storage: lpjStorage,
        limits: { fileSize: 512 * 1024 },
        fileFilter: (_req, file, cb) => {
            const allowedExt = /\.(jpe?g|png|webp)$/i;
            const allowedMime = /^image\/(jpeg|png|webp)$/i;
            if (allowedExt.test(path.extname(file.originalname || '')) && allowedMime.test(file.mimetype || '')) {
                return cb(null, true);
            }
            return cb(new Error('Format foto LPJ tidak valid! Hanya diizinkan JPG, PNG, atau WEBP maksimal 512 KB.'));
        }
    }).any();
})();

const DEFAULT_PENGATURAN = Object.freeze({
    tahun_aktif: 2026,
    nama_aplikasi: 'Aplikasi Program Kerja'
});

const USER_SAFE_ATTRIBUTES = [
    'id', 'nama_lengkap', 'username', 'role', 'jabatan',
    'id_bidang', 'lembagaId', 'must_change_password'
];

const LEMBAGA_LIGHT_ATTRIBUTES = [
    'id', 'nama_organisasi', 'nama_ketua', 'pembina_lembaga', 'pembina_senkom',
    'nomor_hp', 'alamat', 'logo', 'batas_anggaran_proposal',
    'pembina_1', 'pembina_2', 'pembina_3', 'pembina_4', 'pembina_5', 'pembina_6',
    'print_stempel', 'print_ketua', 'print_pengaju', 'print_pembina_lembaga', 'print_pembina',
    'print_ttd_ketua_img', 'print_ttd_pengaju_img', 'print_ttd_pembina_img',
    'smartcard_bg_depan', 'smartcard_bg_belakang', 'smartcard_orientasi',
    'smartcard_kode_tipe', 'smartcard_warna_utama', 'smartcard_warna_teks'
];

// --- IN-MEMORY CACHE DENGAN STALE FALLBACK ---
let cachedPengaturan = null;
let cachedPengaturanAt = 0;
const PENGATURAN_TTL_MS = 30 * 1000;

async function getCachedPengaturan() {
    const now = Date.now();
    if (cachedPengaturan && (now - cachedPengaturanAt) < PENGATURAN_TTL_MS) {
        return cachedPengaturan;
    }
    try {
        const setting = await Pengaturan.findOne({
            attributes: [
                'id', 'nama_aplikasi', 'logo_icon', 'logo_aplikasi',
                'step1_judul', 'step1_deskripsi', 'step2_judul', 'step2_deskripsi',
                'step3_judul', 'step3_deskripsi', 'step4_judul', 'step4_deskripsi',
                'tahun_aktif'
            ]
        });
        if (setting) {
            cachedPengaturan = setting;
            cachedPengaturanAt = now;
            return setting;
        }
    } catch (err) {
        console.error('[CACHE-WARN] Gagal menyegarkan Pengaturan, menggunakan stale/default:', err.message);
        if (cachedPengaturan) {
            return cachedPengaturan;
        }
    }
    return cachedPengaturan || { ...DEFAULT_PENGATURAN };
}

let cachedLembagaList = null;
let cachedLembagaListAt = 0;
const LEMBAGA_LIST_TTL_MS = 60 * 1000;

async function getCachedLembagaList(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && cachedLembagaList && (now - cachedLembagaListAt) < LEMBAGA_LIST_TTL_MS) {
        return cachedLembagaList;
    }
    try {
        const list = await Lembaga.findAll({
            attributes: ['id', 'nama_organisasi', 'logo'],
            order: [['id', 'ASC']]
        });
        cachedLembagaList = list;
        cachedLembagaListAt = now;
        return list;
    } catch (err) {
        console.error('[CACHE-WARN] Gagal menyegarkan daftar Lembaga:', err.message);
        if (cachedLembagaList) {
            return cachedLembagaList;
        }
        throw err;
    }
}

function invalidateLembagaListCache() {
    cachedLembagaList = null;
    cachedLembagaListAt = 0;
}

// --- HELPER VALIDASI & OTORISASI KETAT (BERBASIS ROLE, JABATAN & BIDANG — TANPA HARDCODE USERNAME) ---
function getActiveLembagaId(user) {
    if (!user) return null;
    const rawId = user.activeLembagaId || user.lembagaId;
    const parsed = parseInt(rawId, 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function getTahunAktifInt(pengaturan, req) {
    const qTahun = req && req.query ? parseInt(req.query.tahun, 10) : NaN;
    if (Number.isInteger(qTahun) && qTahun >= 2000 && qTahun <= 2100) return qTahun;
    const sTahun = req && req.session ? parseInt(req.session.tahunPilihan, 10) : NaN;
    if (Number.isInteger(sTahun) && sTahun >= 2000 && sTahun <= 2100) return sTahun;
    const parsed = parseInt(pengaturan && pengaturan.tahun_aktif, 10);
    return Number.isInteger(parsed) && parsed >= 2000 ? parsed : 2026;
}

function isWakilBendaharaUser(user) {
    if (!user) return false;
    const role = String(user.role || '').trim().toLowerCase();
    const jabatan = String(user.jabatan || '').trim().toLowerCase();
    const bidang = String(user.nama_bidang || '').trim().toLowerCase();
    const username = String(user.username || '').trim().toLowerCase();
    if (role === 'wakil_bendahara') return true;
    return (jabatan.includes('wakil') && jabatan.includes('bendahara'))
        || (bidang.includes('wakil') && bidang.includes('bendahara'))
        || (username.includes('wakil') && (username.includes('bendahara') || username.includes('ben')));
}

function isBendaharaUtamaUser(user) {
    if (!user || isWakilBendaharaUser(user)) return false;
    const role = String(user.role || '').trim().toLowerCase();
    const jabatan = String(user.jabatan || '').trim().toLowerCase();
    const bidang = String(user.nama_bidang || '').trim().toLowerCase();
    return role === 'bendahara_utama'
        || jabatan === 'bendahara'
        || jabatan.includes('bendahara utama')
        || bidang === 'bendahara';
}

function isKetuaApprovalUser(user) {
    if (!user) return false;
    const role = String(user.role || '').trim().toLowerCase();
    const jabatan = String(user.jabatan || '').trim().toLowerCase();
    const bidang = String(user.nama_bidang || '').trim().toLowerCase();
    return role === 'ketua' || jabatan === 'ketua' || bidang === 'ketua';
}

function isAdminStrukturalUser(user) {
    if (!user) return false;
    if (isBendaharaUtamaUser(user) || isKetuaApprovalUser(user)) return false;
    const role = String(user.role || '').trim().toLowerCase();
    return role === 'admin_lembaga' || role === 'superadmin';
}

function isPimpinanAtauBendahara(user) {
    if (!user) return false;
    return isBendaharaUtamaUser(user)
        || isKetuaApprovalUser(user)
        || isAdminStrukturalUser(user);
}

async function hydrateUserSession(req) {
    let user = req.session && req.session.user ? req.session.user : null;
    if (!user) return null;

    if (user.id && (!user.jabatan || (user.id_bidang && !user.nama_bidang))) {
        try {
            const dbUser = await User.findByPk(user.id, {
                attributes: ['id', 'nama_lengkap', 'username', 'role', 'jabatan', 'id_bidang', 'lembagaId'],
                include: [{ model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'], required: false }]
            });
            if (dbUser) {
                user = {
                    ...user,
                    nama_lengkap: dbUser.nama_lengkap || user.nama_lengkap,
                    role: dbUser.role || user.role,
                    jabatan: dbUser.jabatan || user.jabatan || '',
                    id_bidang: dbUser.id_bidang || user.id_bidang || null,
                    nama_bidang: (dbUser.Bidang && dbUser.Bidang.nama_bidang) || user.nama_bidang || ''
                };
                req.session.user = user;
            }
        } catch (err) {
            console.error('[SESSION-HYDRATE-WARN] Gagal menyegarkan profil sesi user:', err.message);
        }
    }
    return user;
}

function canManageProker(user, proker) {
    if (!user || !proker) return false;
    const activeLembagaId = getActiveLembagaId(user);
    if (!activeLembagaId || Number(proker.lembagaId) !== activeLembagaId) {
        return false;
    }
    if (isAdminStrukturalUser(user)) {
        return true;
    }
    return Boolean(user.id_bidang) && Number(proker.bidangId) === Number(user.id_bidang);
}

function parsePositiveInt(value) {
    const num = parseInt(value, 10);
    return Number.isInteger(num) && num > 0 ? num : null;
}

function parseNonNegativeNumber(value) {
    const num = parseFloat(value);
    return Number.isFinite(num) && num >= 0 ? num : null;
}

function parseBooleanFlag(val) {
    return val === 'true' || val === 'on' || val === true || val === '1';
}

function popFlashMessages(req) {
    const success_msg = req.session.success_msg || null;
    const error_msg = req.session.error_msg || null;
    delete req.session.success_msg;
    delete req.session.error_msg;
    return { success_msg, error_msg };
}

async function recalculateProkerAnggaran(prokerId) {
    const total = await RincianBiaya.sum('total', { where: { prokerId } });
    const totalAnggaran = Number.isFinite(Number(total)) ? Number(total) : 0;
    await Proker.update({ anggaran: totalAnggaran }, { where: { id: prokerId } });
    return totalAnggaran;
}

// --- KONFIGURASI MULTER UNTUK UPLOAD LOGO & TTD ---
const uploadLogoDir = path.join(__dirname, '../public/uploads/logo');
if (!fs.existsSync(uploadLogoDir)) {
    fs.mkdirSync(uploadLogoDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, uploadLogoDir);
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E6);
        cb(null, uniqueSuffix + path.extname(file.originalname).toLowerCase());
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 512 * 1024 },
    fileFilter: (req, file, cb) => {
        const filetypes = /jpeg|jpg|png|webp/;
        const mimetype = filetypes.test(file.mimetype);
        const extname = filetypes.test(path.extname(file.originalname).toLowerCase());
        if (mimetype && extname) {
            return cb(null, true);
        }
        cb(new Error('Format gambar tidak valid! Hanya diizinkan JPG, PNG, atau WEBP maksimal 512 KB.'));
    }
});

// --- KONFIGURASI MULTER KHUSUS UNTUK UPLOAD BUKTI NOTA REALISASI (Maks. 512 KB) ---
const uploadRealizDir = path.join(__dirname, '../public/uploads/realisasi');
if (!fs.existsSync(uploadRealizDir)) {
    fs.mkdirSync(uploadRealizDir, { recursive: true });
}

const storageRealisasi = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, uploadRealizDir);
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, 'realisasi-' + uniqueSuffix + path.extname(file.originalname).toLowerCase());
    }
});

const uploadRealisasi = multer({
    storage: storageRealisasi,
    limits: { fileSize: 512 * 1024 },
    fileFilter: (req, file, cb) => {
        const filetypes = /jpeg|jpg|png|pdf/;
        const mimetype = filetypes.test(file.mimetype);
        const extname = filetypes.test(path.extname(file.originalname).toLowerCase());
        if (mimetype && extname) {
            return cb(null, true);
        }
        cb(new Error('Hanya mengizinkan file gambar (JPG/PNG) atau PDF dengan ukuran maksimal 512 KB!'));
    }
}).single('bukti_nota');

// --- CACHE SINGKAT LEMBAGA AKTIF PER REQUEST ---
const activeLembagaCache = new Map();
const ACTIVE_LEMBAGA_TTL_MS = 15 * 1000;

async function getCachedActiveLembaga(lembagaId) {
    const key = String(lembagaId);
    const now = Date.now();
    const cached = activeLembagaCache.get(key);
    if (cached && (now - cached.at) < ACTIVE_LEMBAGA_TTL_MS) {
        return cached.data;
    }

    let org = null;
    try {
        org = await Lembaga.findByPk(lembagaId, {
            attributes: ['id', 'nama_organisasi', 'nama_ketua', 'logo', 'kop_surat', 'stempel', 'alamat', 'nomor_hp', 'batas_anggaran_proposal']
        });
    } catch (_) {
        try {
            org = await Lembaga.findByPk(lembagaId, {
                attributes: ['id', 'nama_organisasi', 'logo']
            });
        } catch (err) {
            console.error('[LEMBAGA-LOCALS-WARN]:', err.message);
        }
    }

    if (org) {
        const plain = typeof org.get === 'function' ? org.get({ plain: true }) : org;
        activeLembagaCache.set(key, { at: now, data: plain });
        return plain;
    }
    return null;
}

// --- MIDDLEWARE AUTENTIKASI & OTORISASI KETAT ---
async function attachActiveLembagaLocals(req, res) {
    const user = req.session && req.session.user ? req.session.user : null;
    const lembagaId = getActiveLembagaId(user);
    if (!lembagaId) return null;

    const activeOrg = await getCachedActiveLembaga(lembagaId);

    if (activeOrg) {
        const plainOrg = typeof activeOrg.get === 'function' ? activeOrg.get({ plain: true }) : activeOrg;
        res.locals.activeLembaga = plainOrg;
        if (!res.locals.lembagaData) res.locals.lembagaData = plainOrg;
        if (!res.locals.lembaga) res.locals.lembaga = plainOrg;

        if (req.session && req.session.user) {
            if (!req.session.user.nama_organisasi && plainOrg.nama_organisasi) {
                req.session.user.nama_organisasi = plainOrg.nama_organisasi;
            }
            if (!req.session.user.logo_lembaga && plainOrg.logo) {
                req.session.user.logo_lembaga = plainOrg.logo;
            }
            res.locals.userSession = req.session.user;
        }
    }
    return activeOrg;
}

async function isLoggedIn(req, res, next) {
    if (req.session && req.session.user) {
        await hydrateUserSession(req);
        await attachActiveLembagaLocals(req, res);
        return next();
    }
    return res.redirect('/login');
}

function isAdminLembaga(req, res, next) {
    const user = req.session && req.session.user;
    if (isAdminStrukturalUser(user)) {
        return next();
    }
    req.session.error_msg = 'Akses ditolak. Fitur ini khusus untuk Admin Lembaga / Superadmin.';
    return res.redirect('/lembaga-admin');
}

function ensureBendaharaUtama(req, res, next) {
    const user = req.session && req.session.user;
    if (isBendaharaUtamaUser(user) || isAdminStrukturalUser(user)) {
        return next();
    }
    req.session.error_msg = 'Akses ditolak. Halaman ini khusus untuk Bendahara Utama / Admin Lembaga.';
    return res.redirect('/lembaga-admin');
}

function ensureApprovalAccess(req, res, next) {
    const user = req.session && req.session.user;
    if (isKetuaApprovalUser(user) || isAdminStrukturalUser(user)) {
        return next();
    }
    req.session.error_msg = 'Akses ditolak. Halaman persetujuan proposal khusus untuk Ketua / Admin Lembaga.';
    return res.redirect('/lembaga-admin');
}

function ensureRekapBulananAccess(req, res, next) {
    const user = req.session && req.session.user;
    if (isPimpinanAtauBendahara(user) || (user && user.id_bidang)) {
        return next();
    }
    req.session.error_msg = 'Akses ditolak. Anda tidak memiliki hak akses untuk rekap bulanan.';
    return res.redirect('/lembaga-admin');
}

// ==========================================
// MODUL PROFIL & UPLOAD TTD PRIBADI
// ==========================================
router.get('/profile', isLoggedIn, async (req, res) => {
    try {
        const userId = parsePositiveInt(req.session.user.id);
        const currentUser = await User.findByPk(userId, {
            attributes: USER_SAFE_ATTRIBUTES,
            include: [{ model: Bidang, as: 'Bidang' }]
        });

        if (!currentUser) {
            req.session.error_msg = 'Data profil pengguna tidak ditemukan.';
            return res.redirect('/lembaga-admin');
        }

        const { success_msg, error_msg } = popFlashMessages(req);

        return res.render('profile', {
            title: 'Profil & Tanda Tangan Saya',
            userSession: req.session.user,
            currentUser,
            success_msg,
            error_msg,
            activeLembaga: res.locals.activeLembaga || null,
            lembagaData: res.locals.activeLembaga || null,
            lembaga: res.locals.activeLembaga || null
        });
    } catch (err) {
        console.error('Gagal memuat halaman profil:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.post('/profile/update-ttd', isLoggedIn, (req, res, next) => {
    upload.single('ttd')(req, res, (err) => {
        if (err) {
            req.session.error_msg = err.code === 'LIMIT_FILE_SIZE'
                ? 'Ukuran file tanda tangan melebihi batas maksimal 512 KB!'
                : err.message;
            return res.redirect('/lembaga-admin/profile');
        }
        next();
    });
}, lembagaAdminController.updateTtdProfile);

// ==========================================
// MODUL EKSPOR LAPORAN
// ==========================================
router.get('/ekspor/excel', isLoggedIn, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        if (!lembagaId) {
            return res.status(403).send('Sesi lembaga tidak valid.');
        }

        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        const prokerWhere = { lembagaId, tahun: tahunAktifInt };
        if (!isPimpinanAtauBendahara(user) && user.id_bidang) {
            const rawBidangId = parseInt(user.id_bidang, 10);
            const bidangAsal = Number.isInteger(rawBidangId)
                ? await Bidang.findByPk(rawBidangId, { attributes: ['id', 'nama_bidang', 'lembagaId', 'tahun'] })
                : null;
            if (bidangAsal && parseInt(bidangAsal.tahun, 10) === tahunAktifInt && parseInt(bidangAsal.lembagaId, 10) === parseInt(lembagaId, 10)) {
                prokerWhere.bidangId = bidangAsal.id;
            } else if (bidangAsal && bidangAsal.nama_bidang) {
                const bidangAktif = await Bidang.findOne({
                    where: { lembagaId, tahun: tahunAktifInt, nama_bidang: bidangAsal.nama_bidang },
                    attributes: ['id']
                });
                prokerWhere.bidangId = bidangAktif ? bidangAktif.id : rawBidangId;
            } else {
                prokerWhere.bidangId = rawBidangId;
            }
        }

        const [lembaga, prokers] = await Promise.all([
            res.locals.activeLembaga ? Promise.resolve(res.locals.activeLembaga) : Lembaga.findByPk(lembagaId, { attributes: ['id', 'nama_organisasi'] }),
            Proker.findAll({
                where: prokerWhere,
                include: [
                    { model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'] },
                    { model: RincianBiaya, as: 'RincianBiayas', attributes: ['id', 'prokerId', 'total'], separate: true },
                    { model: RealisasiBiaya, as: 'Realisasis', attributes: ['id', 'prokerId', 'nominal_realisasi'], separate: true }
                ],
                order: [['bidangId', 'ASC'], ['id', 'ASC']]
            })
        ]);

        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet('Rekapitulasi Keuangan');

        worksheet.addRow([lembaga ? lembaga.nama_organisasi.toUpperCase() : 'LAPORAN KEUANGAN']);
        worksheet.addRow([`REKAPITULASI PROGRAM KERJA & REALISASI TAHUN ${tahunAktifInt}`]);
        worksheet.addRow([]);

        worksheet.mergeCells('A1:H1');
        worksheet.mergeCells('A2:H2');

        worksheet.getRow(1).height = 24;
        worksheet.getRow(2).height = 20;
        worksheet.getRow(3).height = 10;

        worksheet.getCell('A1').font = { bold: true, size: 14, color: { argb: '1F4E78' } };
        worksheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };

        worksheet.getCell('A2').font = { bold: true, size: 11, color: { argb: '333333' } };
        worksheet.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle' };

        const headerRow = worksheet.addRow([
            'No', 'Nama Program Kerja', 'Bidang', 'Jenis',
            'Pagu RAB (Rp)', 'Realisasi Riil (Rp)', 'Selisih / Sisa (Rp)', 'Status'
        ]);

        headerRow.font = { bold: true, color: { argb: 'FFFFFF' } };
        headerRow.alignment = { horizontal: 'center', vertical: 'middle' };
        headerRow.eachCell((cell) => {
            cell.fill = {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: '1F4E78' }
            };
            cell.border = {
                top: { style: 'thin' },
                left: { style: 'thin' },
                bottom: { style: 'thin' },
                right: { style: 'thin' }
            };
        });

        let sumRAB = 0;
        let sumRealisasi = 0;
        let sumSelisih = 0;

        prokers.forEach((p, index) => {
            const totalRAB = p.RincianBiayas
                ? p.RincianBiayas.reduce((s, i) => s + (parseFloat(i.total) || 0), 0)
                : 0;
            const totalRealisasi = p.Realisasis
                ? p.Realisasis.reduce((s, r) => s + (parseFloat(r.nominal_realisasi) || 0), 0)
                : 0;
            const selisih = totalRAB - totalRealisasi;

            sumRAB += totalRAB;
            sumRealisasi += totalRealisasi;
            sumSelisih += selisih;

            const row = worksheet.addRow([
                index + 1,
                p.nama_program || p.nama_proker,
                p.Bidang ? p.Bidang.nama_bidang : '-',
                p.jenis || 'Reguler',
                totalRAB,
                totalRealisasi,
                selisih,
                p.status || 'Aktif'
            ]);

            const namaProkerText = String(p.nama_program || p.nama_proker || '');
            const namaBidangText = String((p.Bidang && p.Bidang.nama_bidang) || '-');
            const linesNama = Math.ceil(namaProkerText.length / 40) || 1;
            const linesBidang = Math.ceil(namaBidangText.length / 32) || 1;
            const maxLines = Math.max(linesNama, linesBidang, 1);

            row.height = Math.max(22, maxLines * 16 + 6);
            row.alignment = { vertical: 'middle', wrapText: true };
            row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
            row.getCell(2).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
            row.getCell(3).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
            row.getCell(4).alignment = { horizontal: 'center', vertical: 'middle' };
            row.getCell(8).alignment = { horizontal: 'center', vertical: 'middle' };

            row.getCell(5).numFmt = '"Rp" #,##0';
            row.getCell(6).numFmt = '"Rp" #,##0';
            row.getCell(7).numFmt = '"Rp" #,##0';

            row.eachCell((cell) => {
                cell.border = {
                    top: { style: 'thin', color: { argb: 'D3D3D3' } },
                    left: { style: 'thin', color: { argb: 'D3D3D3' } },
                    bottom: { style: 'thin', color: { argb: 'D3D3D3' } },
                    right: { style: 'thin', color: { argb: 'D3D3D3' } }
                };
            });
        });

        const totalRow = worksheet.addRow([
            '', 'TOTAL KESELURUHAN', '', '', sumRAB, sumRealisasi, sumSelisih, ''
        ]);

        totalRow.height = 24;
        totalRow.font = { bold: true };
        totalRow.alignment = { vertical: 'middle' };
        totalRow.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'F2F5F9' }
        };
        totalRow.getCell(2).alignment = { horizontal: 'left', vertical: 'middle' };
        totalRow.getCell(5).numFmt = '"Rp" #,##0';
        totalRow.getCell(6).numFmt = '"Rp" #,##0';
        totalRow.getCell(7).numFmt = '"Rp" #,##0';

        totalRow.eachCell((cell) => {
            cell.border = {
                top: { style: 'thin', color: { argb: '000000' } },
                bottom: { style: 'double', color: { argb: '000000' } },
                left: { style: 'thin', color: { argb: 'D3D3D3' } },
                right: { style: 'thin', color: { argb: 'D3D3D3' } }
            };
        });

        worksheet.getColumn(1).width = 6;
        worksheet.getColumn(2).width = 44;
        worksheet.getColumn(3).width = 36;
        worksheet.getColumn(4).width = 14;
        worksheet.getColumn(5).width = 20;
        worksheet.getColumn(6).width = 20;
        worksheet.getColumn(7).width = 22;
        worksheet.getColumn(8).width = 16;

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename=Rekap-Keuangan-${tahunAktifInt}.xlsx`);

        await workbook.xlsx.write(res);
        res.end();
    } catch (error) {
        console.error('ERROR EKSPOR EXCEL:', error);
        req.session.error_msg = 'Gagal mengekspor data ke Excel: ' + error.message;
        return res.redirect('/lembaga-admin');
    }
});

router.get('/ekspor/pdf', isLoggedIn, (req, res) => {
    return res.redirect('/lembaga-admin/rekap-global/print');
});

// ==========================================
// MODUL KHUSUS BENDAHARA UTAMA
// ==========================================
router.get('/bendahara/rekapitulasi', isLoggedIn, ensureBendaharaUtama, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        const [lembagaData, bidangs, prokers] = await Promise.all([
            res.locals.activeLembaga ? Promise.resolve(res.locals.activeLembaga) : Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES }),
            Bidang.findAll({
                where: { lembagaId, tahun: tahunAktifInt },
                order: [['id', 'ASC']]
            }),
            Proker.findAll({
                where: { lembagaId, tahun: tahunAktifInt },
                include: [
                    { model: Bidang, as: 'Bidang' },
                    { model: Proposal, as: 'Proposal' },
                    { model: RincianBiaya, as: 'RincianBiayas', attributes: ['id', 'prokerId', 'total'], separate: true },
                    { model: RealisasiBiaya, as: 'Realisasis', attributes: ['id', 'prokerId', 'nominal_realisasi'], separate: true }
                ],
                order: [['id', 'ASC']]
            })
        ]);

        if (!lembagaData) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin');
        }

        lembagaData.Bidangs = bidangs;
        lembagaData.Prokers = prokers;

        let totalPaguLembaga = 0;
        let totalRealisasiLembaga = 0;

        prokers.forEach(p => {
            const paguP = p.RincianBiayas
                ? p.RincianBiayas.reduce((s, i) => s + (parseFloat(i.total) || 0), 0)
                : 0;
            const realP = p.Realisasis
                ? p.Realisasis.reduce((s, r) => s + (parseFloat(r.nominal_realisasi) || 0), 0)
                : 0;
            totalPaguLembaga += paguP;
            totalRealisasiLembaga += realP;
        });

        const sisaAnggaranLembaga = totalPaguLembaga - totalRealisasiLembaga;
        const persentaseSerapan = totalPaguLembaga > 0
            ? ((totalRealisasiLembaga / totalPaguLembaga) * 100).toFixed(1)
            : 0;

        const { success_msg, error_msg } = popFlashMessages(req);

        return res.render('bendahara_rekapitulasi', {
            title: 'Rekapitulasi Keuangan Bendahara Utama',
            pengaturan,
            userSession: user,
            lembagaData,
            prokers,
            totalPaguLembaga,
            totalRealisasiLembaga,
            sisaAnggaranLembaga,
            persentaseSerapan,
            success_msg,
            error_msg
        });
    } catch (err) {
        console.error('Gagal memuat rekapitulasi bendahara utama:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

// --- RUTE KONSOLIDASI PROPOSAL & RAB BULANAN BENDAHARA UTAMA ---
router.get('/bendahara/proposal-bulanan', isLoggedIn, ensureRekapBulananAccess, lembagaAdminController.getRekapProposalBulanan);

// --- RUTE CETAK KONSOLIDASI PROPOSAL & RAB BULANAN ---
router.get('/bendahara/proposal-bulanan/print', isLoggedIn, ensureRekapBulananAccess, lembagaAdminController.printRekapProposalBulanan);

// ==========================================
// RUTE HALAMAN UTAMA / DASHBOARD DINAMIS (/lembaga-admin)
// ==========================================
router.get('/', isLoggedIn, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        if (!lembagaId) {
            req.session.error_msg = 'Sesi lembaga tidak valid.';
            return res.redirect('/login');
        }

        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);
        const hasFullAccess = isPimpinanAtauBendahara(user);

        const bidangWhere = hasFullAccess
            ? { lembagaId, tahun: tahunAktifInt }
            : { lembagaId, id: user.id_bidang || -1, tahun: tahunAktifInt };

        const userWhere = hasFullAccess
            ? { lembagaId }
            : { lembagaId, id_bidang: user.id_bidang || -1 };

        const prokerWhere = hasFullAccess
            ? { lembagaId, tahun: tahunAktifInt }
            : { lembagaId, bidangId: user.id_bidang || -1, tahun: tahunAktifInt };

        const needPendingCount = isBendaharaUtamaUser(user) || isAdminStrukturalUser(user);

        const [lembagaData, bidangs, users, prokers, listLembaga, totalPendingPencairan] = await Promise.all([
            Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES }),
            Bidang.findAll({
                where: bidangWhere,
                order: [['id', 'ASC']]
            }),
            User.findAll({
                where: userWhere,
                attributes: USER_SAFE_ATTRIBUTES,
                include: [{ model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'] }],
                order: [['id', 'ASC']]
            }),
            Proker.findAll({
                where: prokerWhere,
                include: [
                    { model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'] },
                    {
                        model: Proposal,
                        as: 'Proposal',
                        include: [{ model: RealisasiLpj, as: 'RealisasiLpj' }]
                    },
                    { model: RincianBiaya, as: 'RincianBiayas', attributes: ['id', 'prokerId', 'total', 'bulan'], separate: true },
                    { model: RealisasiBiaya, as: 'Realisasis', attributes: ['id', 'prokerId', 'nominal_realisasi'], separate: true }
                ],
                order: [['id', 'ASC']]
            }),
            getCachedLembagaList(),
            needPendingCount
                ? Proposal.count({ where: { lembagaId, status: 'Disetujui' } }).catch(() => 0)
                : Promise.resolve(0)
        ]);

        if (!lembagaData) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/');
        }

        const prokersByBidang = new Map();
        for (const p of prokers) {
            const key = Number(p.bidangId);
            if (!prokersByBidang.has(key)) prokersByBidang.set(key, []);
            prokersByBidang.get(key).push(p);
        }
        bidangs.forEach(b => {
            b.Prokers = prokersByBidang.get(Number(b.id)) || [];
        });

        lembagaData.Bidangs = bidangs;
        lembagaData.Users = users;
        lembagaData.Prokers = prokers;

        let totalAnggaranLembaga = 0;
        let totalRealisasiLembaga = 0;

        for (const proker of prokers) {
            const paguProker = (proker.RincianBiayas && proker.RincianBiayas.length > 0)
                ? proker.RincianBiayas.reduce((sum, item) => sum + (parseFloat(item.total) || 0), 0)
                : (parseFloat(proker.anggaran) || 0);
            totalAnggaranLembaga += paguProker;

            if (proker.Realisasis && proker.Realisasis.length > 0) {
                const realisasiProker = proker.Realisasis.reduce((sum, r) => sum + (parseFloat(r.nominal_realisasi) || 0), 0);
                totalRealisasiLembaga += realisasiProker;
            }
        }

        const persentaseSerapan = totalAnggaranLembaga > 0
            ? ((totalRealisasiLembaga / totalAnggaranLembaga) * 100).toFixed(1)
            : 0;

        const { success_msg, error_msg } = popFlashMessages(req);

        let titlePanel = 'Panel Bidang: ' + (user.nama_bidang || user.jabatan || 'Pengurus');
        if (isBendaharaUtamaUser(user)) {
            titlePanel = 'Panel Bendahara Utama (Eksekusi Pencairan)';
        } else if (isKetuaApprovalUser(user)) {
            titlePanel = 'Panel Ketua (Persetujuan Proposal)';
        } else if (isAdminStrukturalUser(user)) {
            titlePanel = 'Panel Pimpinan Lembaga / Admin';
        }

        return res.render('lembaga_admin', {
            title: 'Dashboard Admin Lembaga',
            pengaturan,
            userSession: user,
            lembagaData,
            bidangs,
            users,
            prokers,
            listLembaga,
            totalAnggaranLembaga,
            totalRealisasiLembaga,
            persentaseSerapan,
            success_msg,
            error_msg,
            totalPendingPencairan,
            titlePanel
        });
    } catch (err) {
        console.error('Error pada dashboard lembaga:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

// ==========================================
// MODUL MANAJEMEN BIDANG (KHUSUS ADMIN STRUKTURAL)
// ==========================================
const slugifyUsernamePart = (str) => String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);

const generateRandomPassword = (length = 10) => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789@#$%';
    const bytes = crypto.randomBytes(length);
    let pass = '';
    for (let i = 0; i < length; i++) {
        pass += chars[bytes[i] % chars.length];
    }
    return pass;
};

const ensureUniqueUsername = async (baseName) => {
    const cleanBase = slugifyUsernamePart(baseName) || 'pengurus_bidang';
    let candidate = cleanBase;
    let counter = 1;
    while (await User.findOne({ where: { username: candidate }, attributes: ['id'] })) {
        counter += 1;
        candidate = `${cleanBase.slice(0, 20)}_${counter}`;
    }
    return candidate;
};

router.get('/bidang', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const lembagaId = getActiveLembagaId(req.session.user);
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        const [lembagaData, bidangs] = await Promise.all([
            Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES }),
            Bidang.findAll({
                where: { lembagaId, tahun: tahunAktifInt },
                include: [{
                    model: User,
                    as: 'Users',
                    attributes: ['id', 'nama_lengkap', 'username', 'role', 'jabatan', 'must_change_password'],
                    required: false
                }],
                order: [['id', 'ASC']]
            })
        ]);

        if (!lembagaData) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin');
        }
        lembagaData.Bidangs = bidangs;

        const generatedBidangUsers = req.session.generated_bidang_users || null;
        delete req.session.generated_bidang_users;

        return res.render('manajemen_bidang', {
            pengaturan,
            userSession: req.session.user,
            lembagaData,
            generatedBidangUsers
        });
    } catch (err) {
        console.error('Error halaman manajemen bidang:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.post('/bidang/buat-user/:id', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const lembagaId = getActiveLembagaId(req.session.user);
        const bidangId = Number(req.params.id);
        const bidang = await Bidang.findOne({ where: { id: bidangId, lembagaId } });

        if (!bidang) {
            req.session.error_msg = 'Data bidang tidak ditemukan.';
            return res.redirect('/lembaga-admin/bidang');
        }

        const existingUser = await User.findOne({
            where: { id_bidang: bidang.id, role: 'pengurus_bidang' },
            attributes: ['id', 'username']
        });
        if (existingUser) {
            req.session.error_msg = `Bidang "${bidang.nama_bidang}" sudah memiliki akun (${existingUser.username}). Gunakan fitur reset password bila perlu.`;
            return res.redirect('/lembaga-admin/bidang');
        }

        const rawNama = (req.body.nama_lengkap || '').trim() || `Pengurus ${bidang.nama_bidang}`;
        const rawJabatan = (req.body.jabatan || '').trim() || `Pengurus ${bidang.nama_bidang}`;
        const requestedUsername = (req.body.username || '').trim();

        let finalUsername;
        if (requestedUsername) {
            const cleanReq = slugifyUsernamePart(requestedUsername);
            if (!cleanReq || cleanReq.length < 3) {
                req.session.error_msg = 'Username minimal 3 karakter huruf/angka.';
                return res.redirect('/lembaga-admin/bidang');
            }
            const taken = await User.findOne({ where: { username: cleanReq }, attributes: ['id'] });
            if (taken) {
                req.session.error_msg = `Username "${cleanReq}" sudah digunakan.`;
                return res.redirect('/lembaga-admin/bidang');
            }
            finalUsername = cleanReq;
        } else {
            finalUsername = await ensureUniqueUsername(`${bidang.nama_bidang}_${lembagaId}`);
        }

        const rawPassword = (req.body.password || '').trim() || generateRandomPassword(10);
        if (rawPassword.length < 6) {
            req.session.error_msg = 'Password minimal 6 karakter.';
            return res.redirect('/lembaga-admin/bidang');
        }

        await User.create({
            nama_lengkap: rawNama,
            username: finalUsername,
            password: bcrypt.hashSync(rawPassword, 10),
            role: 'pengurus_bidang',
            jabatan: rawJabatan,
            id_bidang: bidang.id,
            lembagaId: lembagaId,
            must_change_password: true
        });

        req.session.generated_bidang_users = [{
            bidang: bidang.nama_bidang,
            nama_lengkap: rawNama,
            username: finalUsername,
            password: rawPassword,
            status: 'Dibuat baru (multi-tahun)'
        }];
        req.session.success_msg = `Akun pengurus untuk bidang "${bidang.nama_bidang}" berhasil dibuat.`;
        return res.redirect('/lembaga-admin/bidang');
    } catch (err) {
        console.error('Error buat user bidang:', err);
        req.session.error_msg = 'Gagal membuat akun bidang: ' + err.message;
        return res.redirect('/lembaga-admin/bidang');
    }
});

router.post('/bidang/generate-users', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const lembagaId = getActiveLembagaId(req.session.user);
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        let selectedIds = req.body.bidang_ids;
        if (selectedIds && !Array.isArray(selectedIds)) {
            selectedIds = [selectedIds];
        }
        const filterIds = Array.isArray(selectedIds) && selectedIds.length > 0
            ? selectedIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
            : null;

        const whereBidang = { lembagaId, tahun: tahunAktifInt };
        if (filterIds) {
            whereBidang.id = filterIds;
        }

        const bidangs = await Bidang.findAll({
            where: whereBidang,
            include: [{
                model: User,
                as: 'Users',
                attributes: ['id', 'username', 'role'],
                required: false
            }],
            order: [['id', 'ASC']]
        });

        if (!bidangs.length) {
            req.session.error_msg = 'Tidak ada data bidang untuk digenerate.';
            return res.redirect('/lembaga-admin/bidang');
        }

        const createdList = [];
        let skippedCount = 0;

        for (const b of bidangs) {
            const hasAccount = Array.isArray(b.Users) && b.Users.some((u) => u.role === 'pengurus_bidang');
            if (hasAccount) {
                skippedCount += 1;
                continue;
            }

            const username = await ensureUniqueUsername(`${b.nama_bidang}_${lembagaId}`);
            const password = generateRandomPassword(10);
            const namaLengkap = `Pengurus ${b.nama_bidang}`;

            await User.create({
                nama_lengkap: namaLengkap,
                username,
                password: bcrypt.hashSync(password, 10),
                role: 'pengurus_bidang',
                jabatan: `Pengurus ${b.nama_bidang}`,
                id_bidang: b.id,
                lembagaId: lembagaId,
                must_change_password: true
            });

            createdList.push({
                bidang: b.nama_bidang,
                nama_lengkap: namaLengkap,
                username,
                password,
                status: 'Baru digenerate'
            });
        }

        if (createdList.length > 0) {
            req.session.generated_bidang_users = createdList;
            req.session.success_msg = `Berhasil men-generate ${createdList.length} akun bidang${skippedCount > 0 ? ` (${skippedCount} bidang dilewati karena sudah punya akun)` : ''}.`;
        } else {
            req.session.error_msg = `Tidak ada akun baru dibuat (${skippedCount} bidang sudah memiliki akun pengurus).`;
        }

        return res.redirect('/lembaga-admin/bidang');
    } catch (err) {
        console.error('Error generate users bidang:', err);
        req.session.error_msg = 'Gagal generate akun bidang: ' + err.message;
        return res.redirect('/lembaga-admin/bidang');
    }
});

router.post('/bidang/tambah', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const { nama_bidang, deskripsi_tugas } = req.body;
        const lembagaId = getActiveLembagaId(req.session.user);
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        if (!nama_bidang || nama_bidang.trim() === '') {
            req.session.error_msg = 'Nama bidang wajib diisi!';
            return res.redirect('/lembaga-admin/bidang');
        }

        await Bidang.create({
            nama_bidang: nama_bidang.trim(),
            deskripsi_tugas: deskripsi_tugas ? deskripsi_tugas.trim() : null,
            lembagaId,
            tahun: tahunAktifInt
        });

        req.session.success_msg = 'Bidang baru berhasil ditambahkan!';
        return res.redirect('/lembaga-admin/bidang');
    } catch (err) {
        console.error('Gagal menambah bidang:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.get('/bidang/edit/:id', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const bidangId = parsePositiveInt(req.params.id);
        const lembagaId = getActiveLembagaId(req.session.user);
        if (!bidangId || !lembagaId) {
            return res.status(400).send('Parameter bidang tidak valid.');
        }

        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        const bidang = await Bidang.findOne({
            where: { id: bidangId, lembagaId, tahun: tahunAktifInt }
        });
        if (!bidang) {
            return res.status(404).send('Data bidang tidak ditemukan pada tahun aktif atau Anda tidak memiliki akses.');
        }

        return res.render('edit_bidang', {
            pengaturan,
            userSession: req.session.user,
            bidang
        });
    } catch (err) {
        console.error('Error ambil data edit bidang:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.post('/bidang/edit/:id', isLoggedIn, isAdminLembaga, (req, res, next) => {
    upload.single('ttd_bidang')(req, res, (err) => {
        if (err) {
            req.session.error_msg = err.code === 'LIMIT_FILE_SIZE'
                ? 'Ukuran file TTD Bidang melebihi batas maksimal 512 KB!'
                : err.message;
            return res.redirect(`/lembaga-admin/bidang/edit/${req.params.id}`);
        }
        next();
    });
}, async (req, res) => {
    try {
        const bidangId = parsePositiveInt(req.params.id);
        const lembagaId = getActiveLembagaId(req.session.user);
        const { nama_bidang, deskripsi_tugas } = req.body;
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        if (!bidangId || !nama_bidang || nama_bidang.trim() === '') {
            req.session.error_msg = 'Nama bidang wajib diisi!';
            return res.redirect(`/lembaga-admin/bidang/edit/${req.params.id}`);
        }

        const bidang = await Bidang.findOne({
            where: { id: bidangId, lembagaId, tahun: tahunAktifInt }
        });
        if (!bidang) {
            return res.status(404).send('Data bidang tidak ditemukan!');
        }

        bidang.nama_bidang = nama_bidang.trim();
        bidang.deskripsi_tugas = deskripsi_tugas ? deskripsi_tugas.trim() : null;

        if (req.file) {
            bidang.ttd_bidang = req.file.filename;
        }

        await bidang.save();

        req.session.success_msg = 'Data bidang dan tanda tangan berhasil diperbarui!';
        return res.redirect('/lembaga-admin/bidang');
    } catch (err) {
        console.error('Gagal mengupdate bidang:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.get('/bidang/hapus/:id', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const bidangId = parsePositiveInt(req.params.id);
        const lembagaId = getActiveLembagaId(req.session.user);
        if (!bidangId || !lembagaId) {
            return res.redirect('/lembaga-admin/bidang');
        }

        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        const [jumlahProker, jumlahUser] = await Promise.all([
            Proker.count({ where: { bidangId, lembagaId, tahun: tahunAktifInt } }),
            User.count({ where: { id_bidang: bidangId, lembagaId } })
        ]);

        if (jumlahProker > 0 || jumlahUser > 0) {
            req.session.error_msg = `Bidang tidak dapat dihapus karena masih memiliki ${jumlahProker} program kerja dan ${jumlahUser} pengurus terkait.`;
            return res.redirect('/lembaga-admin/bidang');
        }

        await Bidang.destroy({ where: { id: bidangId, lembagaId, tahun: tahunAktifInt } });
        req.session.success_msg = 'Bidang berhasil dihapus.';
        return res.redirect('/lembaga-admin/bidang');
    } catch (err) {
        console.error('Gagal menghapus bidang:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

// ==========================================
// MODUL MANAJEMEN PENGURUS (KHUSUS ADMIN STRUKTURAL)
// ==========================================
let userAnggotaColReady = false;
async function ensureUserAnggotaColumn() {
  if (userAnggotaColReady) return;
  try {
    const qi = (typeof User !== 'undefined' && User.sequelize) ? User.sequelize.getQueryInterface() : null;
    if (!qi) return;
    const cols = await qi.describeTable("Users");
    if (!cols.anggotaId) {
      await qi.addColumn("Users", "anggotaId", {
        type: DataTypes.INTEGER,
        allowNull: true
      });
    }
    userAnggotaColReady = true;
  } catch (e) {
    console.warn("Info kolom anggotaId Users:", e.message);
  }
}

router.get('/pengurus', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        await ensureUserAnggotaColumn();
        const lembagaId = getActiveLembagaId(req.session.user);
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        if (typeof ensureUserAnggotaColumn === "function") {
            await ensureUserAnggotaColumn();
        }
        const [lembagaData, users, bidangs, anggotas] = await Promise.all([
            Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES }),
            User.findAll({
                where: { lembagaId },
                attributes: [...USER_SAFE_ATTRIBUTES, 'anggotaId'],
                include: [{ model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'] }],
                order: [['id', 'ASC']]
            }),
            Bidang.findAll({
                where: { lembagaId, tahun: tahunAktifInt },
                order: [['id', 'ASC']]
            }),
            Anggota.findAll({
                where: { lembagaId },
                attributes: ['id', 'nama_lengkap', 'jabatan', 'unsur', 'korda', 'no_anggota', 'no_kta'],
                order: [['nama_lengkap', 'ASC']],
                raw: true
            })
        ]);

        if (!lembagaData) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin');
        }
        const normNama = (val) => String(val || "").replace(/\s+/g, " ").trim().toLowerCase();
        const stripGelar = (val) => normNama(String(val || "").split(",")[0]);

        const anggotaMap = new Map(anggotas.map(a => [Number(a.id), a]));
        const anggotaByFullName = new Map();
        const anggotaByBaseName = new Map();
        for (const a of anggotas) {
            const fullKey = normNama(a.nama_lengkap);
            const baseKey = stripGelar(a.nama_lengkap);
            if (fullKey && !anggotaByFullName.has(fullKey)) anggotaByFullName.set(fullKey, a);
            if (baseKey && !anggotaByBaseName.has(baseKey)) anggotaByBaseName.set(baseKey, a);
        }

        for (const u of users) {
            let linked = u.anggotaId ? (anggotaMap.get(Number(u.anggotaId)) || null) : null;
            if (!linked) {
                const fullKey = normNama(u.nama_lengkap);
                const baseKey = stripGelar(u.nama_lengkap);
                const match = (fullKey && anggotaByFullName.get(fullKey)) || (baseKey && anggotaByBaseName.get(baseKey)) || null;
                if (match) {
                    linked = match;
                    if (Number(u.anggotaId) !== Number(match.id)) {
                        u.anggotaId = match.id;
                        await User.update({ anggotaId: match.id }, { where: { id: u.id, lembagaId } });
                    }
                }
            }
            u.AnggotaLinked = linked;
            if (typeof u.setDataValue === "function") {
                u.setDataValue("AnggotaLinked", linked);
            }
        }
        lembagaData.Users = users;
        lembagaData.Bidangs = bidangs;
        const sinkronAnggota = typeof evaluasiSinkronPengurusAnggota === "function"
            ? evaluasiSinkronPengurusAnggota(users, anggotas)
            : { hasAnggotaData: anggotas.length > 0, unlinkedUsers: [], mismatchedUsers: [] };

        return res.render('kelola_pengurus', {
            pengaturan,
            userSession: req.session.user,
            lembagaData,
            daftarAnggotaLembaga: anggotas,
            sinkronAnggota
        });
    } catch (err) {
        console.error('Error halaman pengurus:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.post('/pengurus/tambah', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const { nama_lengkap, username, password, role, jabatan, id_bidang, no_wa } = req.body;
        const lembagaId = getActiveLembagaId(req.session.user);

        if (!nama_lengkap || !username || !password || nama_lengkap.trim() === '' || username.trim() === '' || password.trim() === '') {
            req.session.error_msg = 'Nama lengkap, username, dan password wajib diisi!';
            return res.redirect('/lembaga-admin/pengurus');
        }

        const cleanUsername = username.trim();
        const existingUser = await User.findOne({ where: { username: cleanUsername } });
        if (existingUser) {
            req.session.error_msg = `Username "${cleanUsername}" sudah digunakan. Silakan pilih username lain.`;
            return res.redirect('/lembaga-admin/pengurus');
        }

        let validBidangId = null;
        if (id_bidang) {
            const parsedBidangId = parsePositiveInt(id_bidang);
            if (parsedBidangId) {
                const bidangValid = await Bidang.findOne({ where: { id: parsedBidangId, lembagaId } });
                if (!bidangValid) {
                    req.session.error_msg = 'Bidang yang dipilih tidak valid untuk lembaga ini.';
                    return res.redirect('/lembaga-admin/pengurus');
                }
                validBidangId = parsedBidangId;
            }
        }

        const hashedPassword = bcrypt.hashSync(password.trim(), 10);
        const lembagaAktifObj = await Lembaga.findByPk(lembagaId, { attributes: ['id', 'nama_organisasi'] });
        let safeRole = role || 'pengurus_bidang';
        if (safeRole === 'wakil_bendahara' && !isLembagaLdii(lembagaAktifObj)) {
            safeRole = 'pengurus_bidang';
        }
        if (safeRole === 'korda' && Number(lembagaId) !== SENKOM_LEMBAGA_ID) {
            safeRole = 'pengurus_bidang';
        }

        await ensureUserAnggotaColumn();
        const namaBersih = nama_lengkap.trim();
        let matchedAnggotaAdd = null;
        if (req.body.anggotaId) {
            const pId = parsePositiveInt(req.body.anggotaId);
            if (pId) matchedAnggotaAdd = await Anggota.findOne({ where: { id: pId, lembagaId }, attributes: ['id', 'nama_lengkap', 'no_hp'] });
        }
        if (!matchedAnggotaAdd) {
            const allA = await Anggota.findAll({ where: { lembagaId }, attributes: ['id', 'nama_lengkap', 'no_hp'], raw: true });
            const targetNorm = namaBersih.replace(/\s+/g, ' ').toLowerCase();
            matchedAnggotaAdd = allA.find(a => String(a.nama_lengkap || '').replace(/\s+/g, ' ').trim().toLowerCase() === targetNorm) || null;
        }

        await User.create({
            nama_lengkap: matchedAnggotaAdd ? matchedAnggotaAdd.nama_lengkap.trim() : namaBersih,
            username: cleanUsername,
            password: hashedPassword,
            role: safeRole,
            jabatan: jabatan ? jabatan.trim() : null,
            id_bidang: validBidangId,
            anggotaId: matchedAnggotaAdd ? matchedAnggotaAdd.id : null,
            no_wa: (no_wa && String(no_wa).trim() !== '') ? String(no_wa).trim() : (matchedAnggotaAdd && matchedAnggotaAdd.no_hp ? String(matchedAnggotaAdd.no_hp).trim() : null),
            lembagaId
        });

        req.session.success_msg = `Pengurus [${cleanUsername}] berhasil ditambahkan!`;
        return res.redirect('/lembaga-admin/pengurus');
    } catch (err) {
        console.error('Gagal menambah pengurus:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.get('/pengurus/edit/:id', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const userId = parsePositiveInt(req.params.id);
        const lembagaId = getActiveLembagaId(req.session.user);
        if (!userId || !lembagaId) {
            return res.redirect('/lembaga-admin/pengurus');
        }

        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        await ensureUserAnggotaColumn();
        const [targetUser, lembagaData, bidangs, anggotas] = await Promise.all([
            User.findOne({
                where: { id: userId, lembagaId },
                attributes: [...USER_SAFE_ATTRIBUTES, 'anggotaId']
            }),
            Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES }),
            Bidang.findAll({
                where: { lembagaId, tahun: tahunAktifInt },
                order: [['id', 'ASC']]
            }),
            Anggota.findAll({
                where: { lembagaId },
                attributes: ['id', 'nama_lengkap', 'jabatan', 'unsur', 'korda', 'no_anggota', 'no_kta'],
                order: [['nama_lengkap', 'ASC']],
                raw: true
            })
        ]);

        if (!targetUser) {
            req.session.error_msg = 'Data pengurus tidak ditemukan!';
            return res.redirect('/lembaga-admin/pengurus');
        }

        if (lembagaData) {
            lembagaData.Bidangs = bidangs;
        }

        return res.render('edit_pengurus', {
            pengaturan,
            userSession: req.session.user,
            targetUser,
            lembagaData,
            daftarAnggotaLembaga: anggotas
        });
    } catch (err) {
        console.error('Error halaman edit pengurus:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.post('/pengurus/edit/:id', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const userId = parsePositiveInt(req.params.id);
        const lembagaId = getActiveLembagaId(req.session.user);
        const { nama_lengkap, username, password, role, jabatan, id_bidang, no_wa } = req.body;

        if (!userId || !lembagaId) {
            return res.redirect('/lembaga-admin/pengurus');
        }

        const targetUser = await User.findOne({ where: { id: userId, lembagaId } });
        if (!targetUser) {
            req.session.error_msg = 'Data pengurus tidak ditemukan!';
            return res.redirect('/lembaga-admin/pengurus');
        }

        if (username && username.trim() !== '' && username.trim() !== targetUser.username) {
            const duplicate = await User.findOne({
                where: {
                    username: username.trim(),
                    id: { [Op.ne]: userId }
                }
            });
            if (duplicate) {
                req.session.error_msg = `Username "${username.trim()}" sudah dipakai pengguna lain.`;
                return res.redirect(`/lembaga-admin/pengurus/edit/${userId}`);
            }
            targetUser.username = username.trim();
        }

        let validBidangId = null;
        if (id_bidang) {
            const parsedBidangId = parsePositiveInt(id_bidang);
            if (parsedBidangId) {
                const bidangValid = await Bidang.findOne({ where: { id: parsedBidangId, lembagaId } });
                if (!bidangValid) {
                    req.session.error_msg = 'Bidang yang dipilih tidak valid untuk lembaga ini.';
                    return res.redirect(`/lembaga-admin/pengurus/edit/${userId}`);
                }
                validBidangId = parsedBidangId;
            }
        }

        const lembagaAktifEdit = await Lembaga.findByPk(lembagaId, { attributes: ['id', 'nama_organisasi'] });
        let safeEditRole = role || targetUser.role;
        if (safeEditRole === 'wakil_bendahara' && !isLembagaLdii(lembagaAktifEdit)) {
            safeEditRole = 'pengurus_bidang';
        }
        if (safeEditRole === 'korda' && Number(lembagaId) !== SENKOM_LEMBAGA_ID) {
            safeEditRole = 'pengurus_bidang';
        }

        await ensureUserAnggotaColumn();
        const namaEditInput = nama_lengkap && nama_lengkap.trim() !== '' ? nama_lengkap.trim() : targetUser.nama_lengkap;
        let matchedAnggotaEdit = null;
        if (req.body.anggotaId) {
            const pEditId = parsePositiveInt(req.body.anggotaId);
            if (pEditId) matchedAnggotaEdit = await Anggota.findOne({ where: { id: pEditId, lembagaId }, attributes: ['id', 'nama_lengkap', 'no_hp'] });
        }
        if (!matchedAnggotaEdit) {
            const allAEdit = await Anggota.findAll({ where: { lembagaId }, attributes: ['id', 'nama_lengkap', 'no_hp'], raw: true });
            const normEdit = namaEditInput.replace(/\s+/g, ' ').toLowerCase();
            matchedAnggotaEdit = allAEdit.find(a => String(a.nama_lengkap || '').replace(/\s+/g, ' ').trim().toLowerCase() === normEdit) || null;
        }
        targetUser.anggotaId = matchedAnggotaEdit ? matchedAnggotaEdit.id : null;
        targetUser.nama_lengkap = matchedAnggotaEdit ? matchedAnggotaEdit.nama_lengkap.trim() : namaEditInput;
        targetUser.role = safeEditRole;
        targetUser.jabatan = jabatan ? jabatan.trim() : targetUser.jabatan;
        targetUser.id_bidang = validBidangId;
        targetUser.no_wa = (no_wa && String(no_wa).trim() !== '') ? String(no_wa).trim() : (matchedAnggotaEdit && matchedAnggotaEdit.no_hp ? String(matchedAnggotaEdit.no_hp).trim() : null);

        if (password && password.trim() !== '') {
            targetUser.password = bcrypt.hashSync(password.trim(), 10);
        }

        await targetUser.save();

        req.session.success_msg = `Data pengurus [${targetUser.username}] dan Role berhasil diperbarui!`;
        return res.redirect('/lembaga-admin/pengurus');
    } catch (err) {
        console.error('Gagal mengupdate pengurus:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

// ==========================================
// MODUL PROGRAM KERJA & RAB
// ==========================================
router.get('/proker', isLoggedIn, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);
        const hasFullAccess = isPimpinanAtauBendahara(user);

        const bidangWhere = hasFullAccess
            ? { lembagaId, tahun: tahunAktifInt }
            : { lembagaId, id: user.id_bidang || -1, tahun: tahunAktifInt };

        const prokerWhere = hasFullAccess
            ? { lembagaId, tahun: tahunAktifInt }
            : { lembagaId, bidangId: user.id_bidang || -1, tahun: tahunAktifInt };

        const [lembagaData, bidangs, prokers] = await Promise.all([
            res.locals.activeLembaga ? Promise.resolve(res.locals.activeLembaga) : Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES }),
            Bidang.findAll({ where: bidangWhere, order: [['id', 'ASC']] }),
            Proker.findAll({
                where: prokerWhere,
                include: [
                    { model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'] },
                    { model: RincianBiaya, as: 'RincianBiayas', attributes: ['id', 'prokerId', 'total'], separate: true }
                ],
                order: [['id', 'ASC']]
            })
        ]);

        if (!lembagaData) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin');
        }
        lembagaData.Bidangs = bidangs;
        lembagaData.Prokers = prokers;

        return res.render('manajemen_proker', {
            pengaturan,
            userSession: user,
            lembagaData
        });
    } catch (err) {
        console.error('Error halaman proker:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.post('/proker/tambah', isLoggedIn, lembagaAdminController.storeProker, async (req, res) => {
    try {
        const user = req.session.user;
        const { nama_program, bidangId, deskripsi, status } = req.body;
        const lembagaId = getActiveLembagaId(user);
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        const targetBidangId = isAdminStrukturalUser(user)
            ? parsePositiveInt(bidangId)
            : parsePositiveInt(user.id_bidang);

        if (!nama_program || nama_program.trim() === '' || !targetBidangId) {
            req.session.error_msg = 'Nama program dan bidang penanggung jawab wajib diisi!';
            return res.redirect('/lembaga-admin/proker');
        }

        const bidangValid = await Bidang.findOne({
            where: { id: targetBidangId, lembagaId, tahun: tahunAktifInt }
        });
        if (!bidangValid) {
            req.session.error_msg = 'Bidang penanggung jawab tidak valid pada tahun aktif!';
            return res.redirect('/lembaga-admin/proker');
        }

        let bulanPelaksanaan = req.body.bulan;
        if (Array.isArray(bulanPelaksanaan)) {
            bulanPelaksanaan = bulanPelaksanaan.map(b => String(b).trim()).filter(Boolean).join(',');
        } else if (!bulanPelaksanaan) {
            bulanPelaksanaan = '';
        }

        await Proker.create({
            nama_program: nama_program.trim(),
            bidangId: targetBidangId,
            lembagaId,
            deskripsi: deskripsi ? deskripsi.trim() : null,
            waktu_pelaksanaan: bulanPelaksanaan,
            status: status || 'Direncanakan',
            anggaran: 0,
            tahun: tahunAktifInt
        });

        req.session.success_msg = 'Program kerja berhasil ditambahkan!';
        return res.redirect('/lembaga-admin/proker');
    } catch (err) {
        console.error('Gagal menambah proker:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.get('/proker/edit/:id', isLoggedIn, async (req, res) => {
    try {
        const prokerId = parsePositiveInt(req.params.id);
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        if (!prokerId || !lembagaId) {
            return res.redirect('/lembaga-admin/proker');
        }

        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        const [proker, bidangs] = await Promise.all([
            Proker.findOne({ where: { id: prokerId, lembagaId, tahun: tahunAktifInt } }),
            Bidang.findAll({ where: { lembagaId, tahun: tahunAktifInt }, order: [['id', 'ASC']] })
        ]);

        if (!proker) {
            req.session.error_msg = 'Program kerja tidak ditemukan pada tahun aktif!';
            return res.redirect('/lembaga-admin/proker');
        }

        if (!canManageProker(user, proker)) {
            req.session.error_msg = 'Anda tidak memiliki akses untuk mengedit program kerja ini!';
            return res.redirect('/lembaga-admin/proker');
        }

        return res.render('edit_proker', {
            pengaturan,
            userSession: user,
            proker,
            bidangs
        });
    } catch (err) {
        console.error('Error ambil form edit proker:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});


// --- GUARD KUNCI PROKER & RAB REGULER ---
async function guardLockedProker(req, res, next) {
  try {
    if (!req.isTahunTerkunci) return next();
    const proker = await Proker.findByPk(req.params.id, { attributes: ['id', 'jenis'] });
    if (!proker || String(proker.jenis || 'Reguler').toLowerCase() !== 'insidentil') {
      req.session.error_msg = 'Program Kerja & RAB Reguler tahun ini sudah dikunci oleh Superadmin. Perubahan hanya diizinkan untuk program Insidentil.';
      return res.redirect(req.get('Referer') || '/lembaga-admin');
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

async function guardLockedRabItem(req, res, next) {
  try {
    if (!req.isTahunTerkunci) return next();
    const item = await RincianBiaya.findByPk(req.params.idItem, { attributes: ['id', 'prokerId'] });
    if (item) {
      const proker = await Proker.findByPk(item.prokerId, { attributes: ['id', 'jenis'] });
      if (!proker || String(proker.jenis || 'Reguler').toLowerCase() !== 'insidentil') {
        req.session.error_msg = 'RAB Program Kerja Reguler sudah dikunci oleh Superadmin dan tidak dapat diubah/dihapus.';
        return res.redirect(req.get('Referer') || '/lembaga-admin');
      }
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

router.post('/proker/edit/:id', isLoggedIn, guardLockedProker, async (req, res) => {
    try {
        const prokerId = parsePositiveInt(req.params.id);
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const { nama_program, bidangId, deskripsi, status } = req.body;
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        const proker = await Proker.findOne({ where: { id: prokerId, lembagaId, tahun: tahunAktifInt } });
        if (!proker) {
            return res.status(404).send('Program kerja tidak ditemukan!');
        }

        if (!canManageProker(user, proker)) {
            return res.status(403).send('Akses ditolak!');
        }

        let targetBidangId = proker.bidangId;
        if (isAdminStrukturalUser(user) && bidangId) {
            const parsedBidangId = parsePositiveInt(bidangId);
            if (parsedBidangId) {
                const bidangValid = await Bidang.findOne({
                    where: { id: parsedBidangId, lembagaId, tahun: tahunAktifInt }
                });
                if (!bidangValid) {
                    req.session.error_msg = 'Bidang tujuan tidak valid!';
                    return res.redirect(`/lembaga-admin/proker/edit/${prokerId}`);
                }
                targetBidangId = parsedBidangId;
            }
        }

        let bulanPelaksanaan = req.body.bulan;
        if (Array.isArray(bulanPelaksanaan)) {
            bulanPelaksanaan = bulanPelaksanaan.map(b => String(b).trim()).filter(Boolean).join(',');
        } else if (!bulanPelaksanaan) {
            bulanPelaksanaan = proker.waktu_pelaksanaan;
        }

        await proker.update({
            nama_program: nama_program && nama_program.trim() !== '' ? nama_program.trim() : proker.nama_program,
            bidangId: targetBidangId,
            deskripsi: deskripsi ? deskripsi.trim() : null,
            waktu_pelaksanaan: bulanPelaksanaan,
            status: status || proker.status
        });

        req.session.success_msg = 'Program kerja berhasil diperbarui!';
        return res.redirect('/lembaga-admin/proker');
    } catch (err) {
        console.error('Gagal update proker:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.post('/proker/hapus/:id', isLoggedIn, guardLockedProker, async (req, res) => {
    try {
        const prokerId = parsePositiveInt(req.params.id);
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);

        if (!isAdminStrukturalUser(user)) {
            req.session.error_msg = 'Akses ditolak! Penghapusan program kerja hanya dapat dilakukan oleh Admin Lembaga.';
            return res.redirect('/lembaga-admin/proker');
        }

        if (!prokerId || !lembagaId) {
            req.session.error_msg = 'Data program kerja tidak valid.';
            return res.redirect('/lembaga-admin/proker');
        }

        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        const proker = await Proker.findOne({
            where: { id: prokerId, lembagaId, tahun: tahunAktifInt }
        });

        if (!proker) {
            req.session.error_msg = 'Program kerja tidak ditemukan pada lembaga dan tahun anggaran aktif.';
            return res.redirect('/lembaga-admin/proker');
        }

        const [jumlahRealisasi, proposals] = await Promise.all([
            RealisasiBiaya.count({ where: { prokerId: proker.id } }),
            Proposal.findAll({ where: { prokerId: proker.id }, attributes: ['id', 'status'] })
        ]);

        const statusTerkunci = ['disetujui', 'dana cair', 'dicairkan', 'menunggu verifikasi lpj', 'selesai', 'lpj disetujui'];
        const adaProposalBerjalan = proposals.some(pr =>
            statusTerkunci.includes(String(pr.status || '').trim().toLowerCase())
        );

        let adaLpj = false;
        if (RealisasiLpj && proposals.length > 0) {
            const propIds = proposals.map(pr => pr.id);
            const countLpj = await RealisasiLpj.count({ where: { proposalId: propIds } });
            adaLpj = countLpj > 0;
        }

        if (jumlahRealisasi > 0 || adaProposalBerjalan || adaLpj) {
            req.session.error_msg = `Program kerja "${proker.nama_program}" tidak dapat dihapus karena sudah memiliki pengajuan yang disetujui, dana cair, atau laporan realisasi/LPJ.`;
            return res.redirect('/lembaga-admin/proker');
        }

        const namaTerhapus = proker.nama_program;

        if (proposals.length > 0) {
            await Proposal.destroy({ where: { prokerId: proker.id } });
        }
        await RincianBiaya.destroy({ where: { prokerId: proker.id } });
        await proker.destroy();

        req.session.success_msg = `Program kerja "${namaTerhapus}" beserta rincian RAB-nya berhasil dihapus.`;
        return res.redirect('/lembaga-admin/proker');
    } catch (err) {
        console.error('Gagal menghapus proker:', err);
        req.session.error_msg = 'Terjadi kesalahan saat menghapus program kerja: ' + err.message;
        return res.redirect('/lembaga-admin/proker');
    }
});

router.get('/proker/rab/:id', isLoggedIn, async (req, res) => {
    try {
        const prokerId = parsePositiveInt(req.params.id);
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        if (!prokerId || !lembagaId) {
            return res.redirect('/lembaga-admin/proker');
        }

        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        const proker = await Proker.findOne({
            where: { id: prokerId, lembagaId, tahun: tahunAktifInt },
            include: [
                { model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'] },
                { model: Lembaga, as: 'Lembaga', attributes: LEMBAGA_LIGHT_ATTRIBUTES },
                { model: RincianBiaya, as: 'RincianBiayas', separate: true }
            ]
        });

        if (!proker) {
            req.session.error_msg = 'Program kerja tidak ditemukan!';
            return res.redirect('/lembaga-admin/proker');
        }

        return res.render('manajemen_rab', {
            pengaturan,
            userSession: user,
            proker
        });
    } catch (err) {
        console.error('Error halaman RAB:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.post('/proker/rab/tambah/:id', isLoggedIn, guardLockedProker, async (req, res) => {
    try {
        const prokerId = parsePositiveInt(req.params.id);
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const { nama_item, satuan, jumlah, harga_satuan } = req.body;

        const jml = parseNonNegativeNumber(jumlah);
        const harga = parseNonNegativeNumber(harga_satuan);

        if (!prokerId || !nama_item || nama_item.trim() === '' || jml === null || jml <= 0 || harga === null) {
            req.session.error_msg = 'Nama item, volume (> 0), dan harga satuan wajib diisi dengan valid!';
            return res.redirect(`/lembaga-admin/proker/rab/${req.params.id}`);
        }

        const proker = await Proker.findOne({ where: { id: prokerId, lembagaId } });
        if (!proker) {
            req.session.error_msg = 'Program kerja tidak ditemukan!';
            return res.redirect('/lembaga-admin/proker');
        }

        if (!canManageProker(user, proker)) {
            req.session.error_msg = 'Anda tidak memiliki akses untuk menambah RAB pada program kerja ini!';
            return res.redirect('/lembaga-admin/proker');
        }

        let jumlahBulan = 1;
        if (proker.waktu_pelaksanaan) {
            const bulanArr = proker.waktu_pelaksanaan.split(',').filter(Boolean);
            if (bulanArr.length > 0) {
                jumlahBulan = bulanArr.length;
            }
        }

        const totalBiaya = jml * harga * jumlahBulan;

        await RincianBiaya.create({
            prokerId,
            nama_item: nama_item.trim(),
            satuan: satuan && satuan.trim() !== '' ? satuan.trim() : 'Pcs',
            jumlah: jml,
            harga_satuan: harga,
            bulan: jumlahBulan,
            total: totalBiaya
        });

        await recalculateProkerAnggaran(prokerId);

        req.session.success_msg = 'Item rincian biaya berhasil ditambahkan!';
        return res.redirect(`/lembaga-admin/proker/rab/${prokerId}`);
    } catch (err) {
        console.error('Gagal menambah item RAB:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.get('/proker/rab/edit/:idItem', isLoggedIn, async (req, res) => {
    try {
        const idItem = parsePositiveInt(req.params.idItem);
        const user = req.session.user;
        if (!idItem) {
            return res.redirect('/lembaga-admin/proker');
        }

        const pengaturan = await getCachedPengaturan();

        const itemRAB = await RincianBiaya.findByPk(idItem, {
            include: [{ model: Proker, as: 'Proker' }]
        });

        if (!itemRAB || !itemRAB.Proker) {
            req.session.error_msg = 'Item RAB tidak ditemukan!';
            return res.redirect('/lembaga-admin/proker');
        }

        if (!canManageProker(user, itemRAB.Proker)) {
            req.session.error_msg = 'Akses ditolak! Item RAB berada di luar wewenang Anda.';
            return res.redirect('/lembaga-admin/proker');
        }

        return res.render('edit_rab', {
            pengaturan,
            userSession: user,
            itemRAB
        });
    } catch (err) {
        console.error('Error ambil form edit RAB:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.post('/proker/rab/edit/:idItem', isLoggedIn, guardLockedRabItem, async (req, res) => {
    try {
        const idItem = parsePositiveInt(req.params.idItem);
        const user = req.session.user;
        const { nama_item, satuan, jumlah, harga_satuan } = req.body;

        const jml = parseNonNegativeNumber(jumlah);
        const harga = parseNonNegativeNumber(harga_satuan);

        if (!idItem || !nama_item || nama_item.trim() === '' || jml === null || jml <= 0 || harga === null) {
            req.session.error_msg = 'Input rincian biaya tidak valid!';
            return res.redirect('/lembaga-admin/proker');
        }

        const itemRAB = await RincianBiaya.findByPk(idItem, {
            include: [{ model: Proker, as: 'Proker' }]
        });
        if (!itemRAB || !itemRAB.Proker) {
            return res.status(404).send('Item RAB tidak ditemukan!');
        }

        if (!canManageProker(user, itemRAB.Proker)) {
            return res.status(403).send('Akses ditolak!');
        }

        let jumlahBulan = 1;
        if (itemRAB.Proker.waktu_pelaksanaan) {
            const bulanArr = itemRAB.Proker.waktu_pelaksanaan.split(',').filter(Boolean);
            if (bulanArr.length > 0) jumlahBulan = bulanArr.length;
        }

        const totalBiaya = jml * harga * jumlahBulan;

        await itemRAB.update({
            nama_item: nama_item.trim(),
            satuan: satuan && satuan.trim() !== '' ? satuan.trim() : 'Pcs',
            jumlah: jml,
            harga_satuan: harga,
            bulan: jumlahBulan,
            total: totalBiaya
        });

        await recalculateProkerAnggaran(itemRAB.prokerId);

        req.session.success_msg = 'Item RAB berhasil diperbarui!';
        return res.redirect(`/lembaga-admin/proker/rab/${itemRAB.prokerId}`);
    } catch (err) {
        console.error('Gagal update item RAB:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.get('/proker/rab/hapus/:idItem', isLoggedIn, guardLockedRabItem, async (req, res) => {
    try {
        const idItem = parsePositiveInt(req.params.idItem);
        const user = req.session.user;
        if (!idItem) {
            return res.redirect('/lembaga-admin/proker');
        }

        const itemRAB = await RincianBiaya.findByPk(idItem, {
            include: [{ model: Proker, as: 'Proker' }]
        });

        if (!itemRAB || !itemRAB.Proker) {
            return res.status(404).send('Item rincian biaya tidak ditemukan!');
        }

        if (!canManageProker(user, itemRAB.Proker)) {
            return res.status(403).send('Akses ditolak!');
        }

        const prokerId = itemRAB.prokerId;
        await itemRAB.destroy();

        await recalculateProkerAnggaran(prokerId);

        req.session.success_msg = 'Item RAB berhasil dihapus.';
        return res.redirect(`/lembaga-admin/proker/rab/${prokerId}`);
    } catch (err) {
        console.error('Gagal menghapus item RAB:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

// ==========================================
// MODUL KEUANGAN & LAPORAN
// ==========================================
router.get('/anggaran', isLoggedIn, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);
        const hasFullAccess = isPimpinanAtauBendahara(user);

        const bidangWhere = hasFullAccess
            ? { lembagaId, tahun: tahunAktifInt }
            : { lembagaId, id: user.id_bidang || -1, tahun: tahunAktifInt };

        const prokerWhere = hasFullAccess
            ? { lembagaId, tahun: tahunAktifInt }
            : { lembagaId, bidangId: user.id_bidang || -1, tahun: tahunAktifInt };

        const [lembagaData, bidangs, prokers] = await Promise.all([
            res.locals.activeLembaga ? Promise.resolve(res.locals.activeLembaga) : Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES }),
            Bidang.findAll({ where: bidangWhere, order: [['id', 'ASC']] }),
            Proker.findAll({
                where: prokerWhere,
                include: [
                    { model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'] },
                    { model: RincianBiaya, as: 'RincianBiayas', separate: true }
                ],
                order: [['id', 'ASC']]
            })
        ]);

        if (!lembagaData) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin');
        }
        lembagaData.Bidangs = bidangs;
        lembagaData.Prokers = prokers;

        return res.render('rekap_anggaran', {
            pengaturan,
            userSession: user,
            lembagaData
        });
    } catch (err) {
        console.error('Error halaman rekap anggaran:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.get('/realisasi', isLoggedIn, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);
        const hasFullAccess = isPimpinanAtauBendahara(user);

        const bidangWhere = hasFullAccess
            ? { lembagaId, tahun: tahunAktifInt }
            : { lembagaId, id: user.id_bidang || -1, tahun: tahunAktifInt };

        const prokerWhere = hasFullAccess
            ? { lembagaId, tahun: tahunAktifInt }
            : { lembagaId, bidangId: user.id_bidang || -1, tahun: tahunAktifInt };

        const [lembagaData, bidangs, prokers] = await Promise.all([
            res.locals.activeLembaga ? Promise.resolve(res.locals.activeLembaga) : Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES }),
            Bidang.findAll({ where: bidangWhere, order: [['id', 'ASC']] }),
            Proker.findAll({
                where: prokerWhere,
                include: [
                    { model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'] },
                    { model: RincianBiaya, as: 'RincianBiayas', attributes: ['id', 'prokerId', 'total'], separate: true },
                    { model: RealisasiBiaya, as: 'Realisasis', attributes: ['id', 'prokerId', 'nominal_realisasi'], separate: true }
                ],
                order: [['id', 'ASC']]
            })
        ]);

        if (!lembagaData) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin');
        }
        lembagaData.Bidangs = bidangs;
        lembagaData.Prokers = prokers;

        return res.render('laporan_realisasi', {
            pengaturan,
            userSession: user,
            lembagaData
        });
    } catch (err) {
        console.error('Error halaman laporan realisasi:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.get('/proker/realisasi/:id', isLoggedIn, async (req, res) => {
    try {
        const prokerId = parsePositiveInt(req.params.id);
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        if (!prokerId || !lembagaId) {
            return res.redirect('/lembaga-admin/realisasi');
        }

        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        const proker = await Proker.findOne({
            where: { id: prokerId, lembagaId, tahun: tahunAktifInt },
            include: [
                { model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'] },
                { model: Lembaga, as: 'Lembaga', attributes: LEMBAGA_LIGHT_ATTRIBUTES },
                { model: RincianBiaya, as: 'RincianBiayas', separate: true },
                { model: RealisasiBiaya, as: 'Realisasis' },
                {
                    model: Proposal,
                    as: 'Proposal',
                    include: [{ model: RealisasiLpj, as: 'RealisasiLpj' }]
                }
            ]
        });

        if (!proker) {
            req.session.error_msg = 'Program kerja tidak ditemukan!';
            return res.redirect('/lembaga-admin/realisasi');
        }

        return res.render('manajemen_realisasi', {
            pengaturan,
            userSession: user,
            proker
        });
    } catch (err) {
        console.error('Error halaman kelola realisasi:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

// RUTE TAMBAH REALISASI DENGAN DUKUNGAN UPLOAD BUKTI NOTA (Maks. 512 KB)
router.post('/proker/realisasi/tambah/:id', isLoggedIn, (req, res, next) => {
    uploadRealisasi(req, res, function (err) {
        if (err instanceof multer.MulterError) {
            if (err.code === 'LIMIT_FILE_SIZE') {
                req.session.error_msg = 'Gagal menambah realisasi: Ukuran file bukti nota melebihi batas maksimal 512 KB!';
            } else {
                req.session.error_msg = 'Gagal mengunggah file: ' + err.message;
            }
            return res.redirect(`/lembaga-admin/proker/realisasi/${req.params.id}`);
        } else if (err) {
            req.session.error_msg = err.message;
            return res.redirect(`/lembaga-admin/proker/realisasi/${req.params.id}`);
        }
        next();
    });
}, async (req, res) => {
    try {
        const prokerId = parsePositiveInt(req.params.id);
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const { uraian_pengeluaran, nominal_realisasi, tanggal_transaksi, keterangan } = req.body;

        const nominal = parseNonNegativeNumber(nominal_realisasi);

        if (!prokerId || !uraian_pengeluaran || uraian_pengeluaran.trim() === '' || nominal === null || nominal <= 0 || !tanggal_transaksi) {
            if (req.file) {
                fs.unlink(path.join(uploadRealizDir, req.file.filename), () => {});
            }
            req.session.error_msg = 'Uraian pengeluaran, nominal (> 0), dan tanggal transaksi wajib diisi dengan valid!';
            return res.redirect(`/lembaga-admin/proker/realisasi/${req.params.id}`);
        }

        const proker = await Proker.findOne({ where: { id: prokerId, lembagaId } });
        if (!proker || !canManageProker(user, proker)) {
            if (req.file) {
                fs.unlink(path.join(uploadRealizDir, req.file.filename), () => {});
            }
            req.session.error_msg = 'Program kerja tidak ditemukan atau di luar wewenang Anda!';
            return res.redirect('/lembaga-admin/realisasi');
        }

        const buktiNotaFilename = req.file ? req.file.filename : null;

        await RealisasiBiaya.create({
            prokerId,
            userId: user.id,
            uraian_pengeluaran: uraian_pengeluaran.trim(),
            nominal_realisasi: nominal,
            tanggal_transaksi,
            keterangan: keterangan ? keterangan.trim() : null,
            bukti_nota: buktiNotaFilename
        });

        req.session.success_msg = 'Realisasi biaya dan bukti nota berhasil disimpan!';
        return res.redirect(`/lembaga-admin/proker/realisasi/${prokerId}`);
    } catch (err) {
        console.error('Gagal menambah realisasi biaya:', err);
        req.session.error_msg = 'Terjadi kesalahan pada server: ' + err.message;
        return res.redirect(`/lembaga-admin/proker/realisasi/${req.params.id}`);
    }
});

router.get('/proker/realisasi/hapus/:idItem', isLoggedIn, async (req, res) => {
    try {
        const idItem = parsePositiveInt(req.params.idItem);
        const user = req.session.user;
        if (!idItem) {
            return res.redirect('/lembaga-admin/realisasi');
        }

        const realisasi = await RealisasiBiaya.findByPk(idItem, {
            include: [{ model: Proker, as: 'Proker' }]
        });

        if (!realisasi || !realisasi.Proker) {
            return res.status(404).send('Data realisasi tidak ditemukan!');
        }

        if (!canManageProker(user, realisasi.Proker)) {
            return res.status(403).send('Akses ditolak! Realisasi berada di luar wewenang Anda.');
        }

        const prokerId = realisasi.prokerId;
        const oldNotaFile = realisasi.bukti_nota;

        await realisasi.destroy();

        if (oldNotaFile) {
            const safeFilename = path.basename(oldNotaFile);
            fs.unlink(path.join(uploadRealizDir, safeFilename), () => {});
        }

        req.session.success_msg = 'Data realisasi berhasil dihapus.';
        return res.redirect(`/lembaga-admin/proker/realisasi/${prokerId}`);
    } catch (err) {
        console.error('Gagal menghapus realisasi:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

// --- RUTE HALAMAN PRATINJAU / PILIHAN CETAK REKAP GLOBAL ---
router.get('/rekap-global', isLoggedIn, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const pengaturan = await getCachedPengaturan();

        const lembaga = await Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES });
        if (!lembaga) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin');
        }

        const { success_msg } = popFlashMessages(req);
        let pembinaAnggotaList = [];
        let pembinaSyncMap = {};
        try {
            const { getPembinaSyncInfo } = require('../utils/notifikasiHelper');
            const syncRes = await getPembinaSyncInfo(lembaga);
            pembinaAnggotaList = syncRes.anggotaList || [];
            pembinaSyncMap = syncRes.syncMap || {};
        } catch (syncErr) {
            console.error('[RekapGlobal] Gagal memuat sinkron pembina LDII:', syncErr.message);
        }

        return res.render('rekap_global_form', {
            pembinaAnggotaList,
            pembinaSyncMap,
            pengaturan,
            userSession: user,
            lembaga,
            success_msg
        });
    } catch (err) {
        console.error('Gagal membuka halaman rekap global:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

// --- RUTE SIMPAN PENGATURAN CETAK REKAP GLOBAL ---
router.post('/rekap-global/simpan', isLoggedIn, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const {
            nama_ketua, pembina_senkom,
            pembina_1, pembina_2, pembina_3, pembina_4, pembina_5, pembina_6,
            show_stempel, show_ketua, show_pengaju, show_pembina,
            show_ttd_ketua_img, show_ttd_pengaju_img, show_ttd_pembina_img, show_pembina_lembaga
        } = req.body;

        const lembaga = await Lembaga.findByPk(lembagaId);
        if (!lembaga) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin');
        }

        lembaga.nama_ketua = nama_ketua ? nama_ketua.trim() : lembaga.nama_ketua;
        lembaga.pembina_senkom = pembina_senkom ? pembina_senkom.trim() : null;
        lembaga.pembina_1 = pembina_1 ? pembina_1.trim() : null;
        lembaga.pembina_2 = pembina_2 ? pembina_2.trim() : null;
        lembaga.pembina_3 = pembina_3 ? pembina_3.trim() : null;
        lembaga.pembina_4 = pembina_4 ? pembina_4.trim() : null;
        lembaga.pembina_5 = pembina_5 ? pembina_5.trim() : null;
        lembaga.pembina_6 = pembina_6 ? pembina_6.trim() : null;

        lembaga.print_stempel = parseBooleanFlag(show_stempel);
        lembaga.print_ttd_ketua_img = parseBooleanFlag(show_ttd_ketua_img);
        lembaga.print_ttd_pengaju_img = parseBooleanFlag(show_ttd_pengaju_img);
        lembaga.print_ttd_pembina_img = parseBooleanFlag(show_ttd_pembina_img);
        lembaga.print_ketua = parseBooleanFlag(show_ketua);
        lembaga.print_pengaju = parseBooleanFlag(show_pengaju);
        lembaga.print_pembina_lembaga = parseBooleanFlag(show_pembina_lembaga);
        lembaga.print_pembina = parseBooleanFlag(show_pembina);

        await lembaga.save();

        req.session.success_msg = 'Pengaturan cetak berhasil disimpan! Silakan klik Buka Pratinjau & Cetak.';
        return res.redirect('/lembaga-admin/rekap-global');
    } catch (err) {
        console.error('Gagal menyimpan pengaturan rekap global:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

// --- RUTE EKSEKUSI CETAK REKAPITULASI GLOBAL TAHUNAN ---
router.get('/rekap-global/print', isLoggedIn, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        let prokerWhere = { lembagaId, tahun: tahunAktifInt };
        let scopedBidang = null;

        if (user && user.role === 'pengurus_bidang') {
            const rawBidangId = user.id_bidang ? parseInt(user.id_bidang, 10) : null;
            if (rawBidangId) {
                const bidangAsal = await Bidang.findByPk(rawBidangId, { attributes: ['id', 'nama_bidang', 'lembagaId', 'tahun'] });
                if (bidangAsal && parseInt(bidangAsal.tahun, 10) === tahunAktifInt && parseInt(bidangAsal.lembagaId, 10) === parseInt(lembagaId, 10)) {
                    scopedBidang = bidangAsal;
                } else if (bidangAsal && bidangAsal.nama_bidang) {
                    scopedBidang = await Bidang.findOne({
                        where: { lembagaId, tahun: tahunAktifInt, nama_bidang: bidangAsal.nama_bidang }
                    });
                }
            }
            prokerWhere.bidangId = scopedBidang ? scopedBidang.id : -1;
        }

        const [lembaga, listProker] = await Promise.all([
            Lembaga.findByPk(lembagaId),
            Proker.findAll({
                where: prokerWhere,
                include: [
                    { model: Bidang, as: 'Bidang' },
                    { model: RincianBiaya, as: 'RincianBiayas', separate: true }
                ],
                order: [['bidangId', 'ASC'], ['id', 'ASC']]
            })
        ]);

        if (!lembaga) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin');
        }

        return res.render('print_rekap_global', {
            lembaga,
            listProker,
            prokers: listProker,
            pengaturan,
            tahunAktif: tahunAktifInt,
            userSession: user
        });
    } catch (err) {
        console.error('Gagal mencetak rekap global:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

// --- RUTE HALAMAN PRATINJAU / KONFIGURASI CETAK LAPORAN REALISASI ---
router.get('/realisasi/print-config', isLoggedIn, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const pengaturan = await getCachedPengaturan();

        const lembaga = await Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES });
        if (!lembaga) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin/realisasi');
        }

        const { success_msg } = popFlashMessages(req);

        return res.render('realisasi_print_form', {
            pengaturan,
            userSession: user,
            lembaga,
            success_msg
        });
    } catch (err) {
        console.error('Gagal membuka konfigurasi cetak realisasi:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

// --- RUTE SIMPAN KONFIGURASI CETAK LAPORAN REALISASI ---
router.post('/realisasi/print-config/simpan', isLoggedIn, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const {
            nama_ketua, pembina_senkom,
            pembina_1, pembina_2, pembina_3, pembina_4, pembina_5, pembina_6,
            show_stempel, show_ketua, show_pengaju, show_pembina,
            show_ttd_ketua_img, show_ttd_pengaju_img, show_ttd_pembina_img, show_pembina_lembaga
        } = req.body;

        const lembaga = await Lembaga.findByPk(lembagaId);
        if (!lembaga) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin/realisasi');
        }

        lembaga.nama_ketua = nama_ketua ? nama_ketua.trim() : lembaga.nama_ketua;
        lembaga.pembina_senkom = pembina_senkom ? pembina_senkom.trim() : null;
        lembaga.pembina_1 = pembina_1 ? pembina_1.trim() : null;
        lembaga.pembina_2 = pembina_2 ? pembina_2.trim() : null;
        lembaga.pembina_3 = pembina_3 ? pembina_3.trim() : null;
        lembaga.pembina_4 = pembina_4 ? pembina_4.trim() : null;
        lembaga.pembina_5 = pembina_5 ? pembina_5.trim() : null;
        lembaga.pembina_6 = pembina_6 ? pembina_6.trim() : null;

        lembaga.print_stempel = parseBooleanFlag(show_stempel);
        lembaga.print_ttd_ketua_img = parseBooleanFlag(show_ttd_ketua_img);
        lembaga.print_ttd_pengaju_img = parseBooleanFlag(show_ttd_pengaju_img);
        lembaga.print_ttd_pembina_img = parseBooleanFlag(show_ttd_pembina_img);
        lembaga.print_ketua = parseBooleanFlag(show_ketua);
        lembaga.print_pengaju = parseBooleanFlag(show_pengaju);
        lembaga.print_pembina_lembaga = parseBooleanFlag(show_pembina_lembaga);
        lembaga.print_pembina = parseBooleanFlag(show_pembina);

        await lembaga.save();

        req.session.success_msg = 'Pengaturan cetak realisasi berhasil disimpan!';
        return res.redirect('/lembaga-admin/realisasi/print');
    } catch (err) {
        console.error('Gagal menyimpan pengaturan cetak realisasi:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

// --- RUTE EKSEKUSI CETAK LAPORAN REALISASI (DENGAN DUKUNGAN FILTER TANGGAL) ---
router.get('/realisasi/print', isLoggedIn, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        const startDate = req.query.start_date || req.query.tanggal_mulai;
        const endDate = req.query.end_date || req.query.tanggal_selesai;

        const realisasiWhere = {};
        if (startDate && endDate) {
            realisasiWhere.tanggal_transaksi = {
                [Op.between]: [startDate, endDate]
            };
        }

        const prokerWhere = { lembagaId, tahun: tahunAktifInt };
        if (!isPimpinanAtauBendahara(user) && user.id_bidang) {
            prokerWhere.bidangId = user.id_bidang;
        }

        const [lembaga, listProkerRaw] = await Promise.all([
            Lembaga.findByPk(lembagaId),
            Proker.findAll({
                where: prokerWhere,
                include: [
                    { model: Bidang, as: 'Bidang' },
                    { model: RincianBiaya, as: 'RincianBiayas', separate: true },
                    {
                        model: RealisasiBiaya,
                        as: 'Realisasis',
                        where: Object.keys(realisasiWhere).length > 0 ? realisasiWhere : undefined,
                        required: false
                    }
                ],
                order: [['bidangId', 'ASC'], ['id', 'ASC']]
            })
        ]);

        if (!lembaga) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin');
        }

        let listProker = listProkerRaw;
        if (startDate && endDate) {
            listProker = listProker.map(proker => {
                if (proker.Realisasis) {
                    proker.Realisasis = proker.Realisasis.filter(r => {
                        return r.tanggal_transaksi >= startDate && r.tanggal_transaksi <= endDate;
                    });
                }
                return proker;
            });
        }

        return res.render('print_realisasi', {
            lembaga,
            listProker,
            prokers: listProker,
            pengaturan,
            tahunAktif: tahunAktifInt,
            userSession: user,
            query: req.query
        });
    } catch (err) {
        console.error('Gagal mencetak laporan realisasi:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

// ==========================================
// MODUL PENGAJUAN (PROPOSAL / TANPA PROPOSAL) & APPROVAL
// ==========================================
router.get('/proker/proposal/:prokerId', isLoggedIn, async (req, res) => {
    try {
        const prokerId = parsePositiveInt(req.params.prokerId);
        const user = await hydrateUserSession(req);
        console.log('[DETAIL-PROPOSAL-USER]', { id: user && user.id, role: user && user.role, jabatan: user && user.jabatan, nama_bidang: user && user.nama_bidang });
        const lembagaId = getActiveLembagaId(user);
        if (!prokerId || !lembagaId) {
            return res.redirect('/lembaga-admin');
        }

        const [proker, lembaga] = await Promise.all([
            Proker.findOne({
                where: { id: prokerId, lembagaId },
                include: [{ model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'] }]
            }),
            Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES })
        ]);

        if (!proker) {
            req.session.error_msg = 'Program Kerja tidak ditemukan!';
            return res.redirect('/lembaga-admin');
        }

        const batasAnggaranProposal = Number(lembaga && lembaga.batas_anggaran_proposal ? lembaga.batas_anggaran_proposal : 2000000);
        const anggaranProker = Number(proker.anggaran || 0);

        let proposal = await Proposal.findOne({ where: { prokerId: proker.id, lembagaId } });

        if (!proposal) {
            proposal = await Proposal.create({
                prokerId: proker.id,
                lembagaId,
                userId: user.id,
                jenis_pengajuan: anggaranProker > batasAnggaranProposal ? 'dengan_proposal' : 'tanpa_proposal',
                latar_belakang: `Dalam rangka menunjang efektivitas dan pencapaian target kerja operasional pada ${proker.Bidang ? proker.Bidang.nama_bidang : 'lembaga'}, maka diselenggarakan program kerja "${proker.nama_program}". Kegiatan ini dirancang sebagai langkah strategis untuk merealisasikan sasaran program tahunan secara terstruktur.`,
                tujuan: `- Meningkatkan kualitas pelaksanaan program kerja bidang.\n- Memastikan pencapaian target operasional secara optimal.\n- Mempererat koordinasi dan sinergi antar pengurus.`,
                tema: `Optimalisasi Kinerja dan Sinergi Melalui ${proker.nama_program}`,
                status: 'Draft'
            });
        }

        const { success_msg, error_msg } = popFlashMessages(req);

        return res.render('detail_proposal', {
            userSession: user,
            proker,
            proposal,
            lembaga,
            batasAnggaranProposal,
            success_msg,
            error_msg
        });
    } catch (err) {
        console.error('Gagal membuat/membuka pengajuan:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.post('/proker/proposal/update/:id', isLoggedIn, async (req, res) => {
    try {
        const proposalId = parsePositiveInt(req.params.id);
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        if (!proposalId || !lembagaId) {
            return res.redirect('/lembaga-admin/proposal');
        }

        const {
            tema, latar_belakang, tujuan, tanggal_kegiatan, tempat_kegiatan, dresscode_kegiatan,
            action, jenis_pengajuan,
            pembina_1, pembina_2, pembina_3, pembina_4, pembina_5, pembina_6,
            show_stempel, show_ttd_ketua_img, show_ttd_pengaju_img, show_ttd_pembina_img,
            show_ketua, show_pengaju, show_pembina_lembaga, show_pembina
        } = req.body;

        const proposal = await Proposal.findOne({
            where: { id: proposalId, lembagaId },
            include: [{ model: Proker, as: 'Proker' }]
        });
        if (!proposal) {
            req.session.error_msg = 'Data pengajuan tidak ditemukan!';
            return res.redirect('/lembaga-admin/proposal');
        }

        if (proposal.Proker && !canManageProker(user, proposal.Proker)) {
            req.session.error_msg = 'Anda tidak memiliki wewenang mengubah pengajuan ini.';
            return res.redirect('/lembaga-admin/proposal');
        }

        proposal.jenis_pengajuan = jenis_pengajuan === 'tanpa_proposal' ? 'tanpa_proposal' : 'dengan_proposal';
        proposal.tema = tema;
        proposal.latar_belakang = latar_belakang;
        proposal.tujuan = tujuan;
        proposal.tanggal_kegiatan = tanggal_kegiatan ? tanggal_kegiatan.trim() : null;
        proposal.tempat_kegiatan = tempat_kegiatan ? tempat_kegiatan.trim() : null;
        proposal.dresscode_kegiatan = dresscode_kegiatan ? dresscode_kegiatan.trim() : null;
        proposal.pembina_1 = pembina_1 ? pembina_1.trim() : null;
        proposal.pembina_2 = pembina_2 ? pembina_2.trim() : null;
        proposal.pembina_3 = pembina_3 ? pembina_3.trim() : null;
        proposal.pembina_4 = pembina_4 ? pembina_4.trim() : null;
        proposal.pembina_5 = pembina_5 ? pembina_5.trim() : null;
        proposal.pembina_6 = pembina_6 ? pembina_6.trim() : null;

        if (action === 'submit') {
            proposal.status = 'Diajukan';
            req.session.success_msg = proposal.jenis_pengajuan === 'tanpa_proposal'
                ? 'Pengajuan (Tanpa Proposal) berhasil dikirim untuk persetujuan!'
                : 'Pengajuan (Dengan Proposal) berhasil dikirim untuk persetujuan!';
        } else {
            req.session.success_msg = 'Draf pengajuan dan konfigurasi tanda tangan berhasil disimpan!';
        }
        await proposal.save();

        const lembaga = await Lembaga.findByPk(lembagaId);
        if (lembaga) {
            lembaga.print_stempel = parseBooleanFlag(show_stempel);
            lembaga.print_ttd_ketua_img = parseBooleanFlag(show_ttd_ketua_img);
            lembaga.print_ttd_pengaju_img = parseBooleanFlag(show_ttd_pengaju_img);
            lembaga.print_ttd_pembina_img = parseBooleanFlag(show_ttd_pembina_img);
            lembaga.print_ketua = parseBooleanFlag(show_ketua);
            lembaga.print_pengaju = parseBooleanFlag(show_pengaju);
            lembaga.print_pembina_lembaga = parseBooleanFlag(show_pembina_lembaga);
            lembaga.print_pembina = parseBooleanFlag(show_pembina);
            await lembaga.save();
        }

        return res.redirect(`/lembaga-admin/proker/proposal/${proposal.prokerId}`);
    } catch (err) {
        console.error('Gagal mengupdate pengajuan:', err);
        req.session.error_msg = 'Terjadi kesalahan pada server.';
        return res.redirect('/lembaga-admin/proposal');
    }
});

// --- RUTE MODUL LPJ ---
router.get('/proker/proposal/lpj/:id', isLoggedIn, realisasiLpjController.formLpj);
const handleUploadLpjFiles = (req, res, next) => {
    uploadLpjFiles(req, res, (err) => {
        if (!err) {
            return next();
        }

        const fallbackUrl = req.params && req.params.id
            ? `/lembaga-admin/proker/proposal/lpj/${req.params.id}`
            : '/lembaga-admin/proposal';

        if (err.code === 'LIMIT_FILE_SIZE') {
            req.session.error_msg = 'Gagal mengunggah berkas LPJ: Ukuran setiap file maksimal 512 KB.';
        } else if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') {
            req.session.error_msg = 'Gagal mengunggah berkas LPJ: Jumlah atau field file tidak sesuai.';
        } else {
            req.session.error_msg = 'Gagal mengunggah berkas LPJ: ' + (err.message || 'Berkas tidak valid.');
        }

        return res.redirect(req.get('Referer') || fallbackUrl);
    });
};

router.post('/proker/proposal/lpj/update/:id', isLoggedIn, handleUploadLpjFiles, realisasiLpjController.storeOrUpdateLpj);
router.post('/proker/proposal/lpj/review/:id', isLoggedIn, realisasiLpjController.reviewLpj);

// --- RUTE APPROVAL & PENCAIRAN ---
router.post('/proker/proposal/ajukan/:id', isLoggedIn, prokerController.ajukanProposal);
router.post('/proker/proposal/delete/:id', isLoggedIn, async (req, res) => {
    try {
        const proposalId = parsePositiveInt(req.params.id);
        const user = await hydrateUserSession(req);
        const lembagaId = getActiveLembagaId(user);
        const roleNorm = String((user && user.role) || '').trim().toLowerCase();
        const isAdminOnly = ['admin_lembaga', 'admin', 'superadmin', 'super_admin'].includes(roleNorm);

        if (!proposalId || !lembagaId) {
            return res.redirect('/lembaga-admin/proposal');
        }
        if (!isAdminOnly) {
            req.session.error_msg = 'Hanya Admin Lembaga yang berwenang menghapus pengajuan.';
            return res.redirect('/lembaga-admin/proposal');
        }

        const proposal = await Proposal.findOne({ where: { id: proposalId, lembagaId } });
        if (!proposal) {
            req.session.error_msg = 'Data pengajuan tidak ditemukan.';
            return res.redirect('/lembaga-admin/proposal');
        }

        await proposal.destroy();
        req.session.success_msg = 'Pengajuan berhasil dihapus oleh Admin Lembaga.';
        return res.redirect('/lembaga-admin/proposal');
    } catch (err) {
        console.error('Gagal menghapus pengajuan oleh admin:', err);
        req.session.error_msg = 'Terjadi kesalahan saat menghapus pengajuan.';
        return res.redirect('/lembaga-admin/proposal');
    }
});
router.post('/proker/proposal/review/:id', isLoggedIn, prokerController.reviewApprovalKetua);
router.post('/proker/proposal/pencairan/:id', isLoggedIn, prokerController.prosesPencairanBendahara);
router.get('/proker/bidang/:bidangId/print', isLoggedIn, prokerController.cetakPerBidang);

router.get('/proposal', isLoggedIn, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        const whereCondition = {
            lembagaId,
            tahun: tahunAktifInt
        };

        if (!isPimpinanAtauBendahara(user) && user.id_bidang) {
            whereCondition.bidangId = user.id_bidang;
        }

        const [lembaga, prokers] = await Promise.all([
            Lembaga.findByPk(lembagaId, { attributes: ['id', 'batas_anggaran_proposal'] }),
            Proker.findAll({
                where: whereCondition,
                include: [
                    { model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'] },
                    { model: Proposal, as: 'Proposal' }
                ],
                order: [['id', 'ASC']]
            })
        ]);

        const batasAnggaranProposal = Number(lembaga && lembaga.batas_anggaran_proposal ? lembaga.batas_anggaran_proposal : 2000000);
        const { success_msg, error_msg } = popFlashMessages(req);

        return res.render('list_proposal', {
            userSession: user,
            pengaturan,
            prokers,
            batasAnggaranProposal,
            success_msg,
            error_msg,
            activeLembaga: res.locals.activeLembaga || lembaga || null,
            lembagaData: res.locals.activeLembaga || lembaga || null,
            lembaga: res.locals.activeLembaga || lembaga || null
        });
    } catch (err) {
        console.error('Gagal memuat daftar pengajuan:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.get('/proker/proposal/print/:id', isLoggedIn, async (req, res) => {
    try {
        const proposalId = parsePositiveInt(req.params.id);
        const lembagaId = getActiveLembagaId(req.session.user);
        if (!proposalId || !lembagaId) {
            return res.redirect('/lembaga-admin/proposal');
        }

        const proposal = await Proposal.findOne({
            where: { id: proposalId, lembagaId },
            include: [
                {
                    model: Proker,
                    as: 'Proker',
                    include: [
                        { model: Bidang, as: 'Bidang' },
                        { model: RincianBiaya, as: 'RincianBiayas', separate: true }
                    ]
                },
                { model: User, as: 'User', attributes: USER_SAFE_ATTRIBUTES }
            ]
        });

        if (!proposal || !proposal.Proker) {
            req.session.error_msg = 'Proposal tidak ditemukan!';
            return res.redirect('/lembaga-admin/proposal');
        }

        const lembaga = await Lembaga.findByPk(proposal.Proker.lembagaId);

        return res.render('print_proposal', {
            proposal,
            proker: proposal.Proker,
            rincianRab: proposal.Proker.RincianBiayas || [],
            lembaga,
            userSession: req.session.user,
            req
        });
    } catch (err) {
        console.error('Gagal membuka pratinjau cetak proposal:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.get('/proposal/approval', isLoggedIn, ensureApprovalAccess, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        const prokers = await Proker.findAll({
            where: { lembagaId, tahun: tahunAktifInt },
            include: [
                { model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'] },
                { model: Proposal, as: 'Proposal' }
            ],
            order: [['id', 'ASC']]
        });

        const { success_msg, error_msg } = popFlashMessages(req);

        return res.render('proposal_approval', {
            userSession: user,
            pengaturan,
            prokers,
            success_msg,
            error_msg,
            activeLembaga: res.locals.activeLembaga || null,
            lembagaData: res.locals.activeLembaga || null,
            lembaga: res.locals.activeLembaga || null
        });
    } catch (err) {
        console.error('Gagal memuat halaman approval proposal:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.post('/proker/proposal/approval/:id', isLoggedIn, ensureApprovalAccess, async (req, res) => {
    try {
        const proposalId = parsePositiveInt(req.params.id);
        const lembagaId = getActiveLembagaId(req.session.user);
        const { status, catatan_revisi } = req.body;

        const ALLOWED_STATUS = ['Diajukan', 'Disetujui', 'Perlu Revisi', 'Direvisi', 'Ditolak'];
        if (!proposalId || !ALLOWED_STATUS.includes(status)) {
            req.session.error_msg = 'Status persetujuan tidak valid!';
            return res.redirect('/lembaga-admin/proposal/approval');
        }

        const proposal = await Proposal.findOne({ where: { id: proposalId, lembagaId } });
        if (!proposal) {
            req.session.error_msg = 'Proposal tidak ditemukan!';
            return res.redirect('/lembaga-admin/proposal/approval');
        }

        proposal.status = status;

        if (status === 'Perlu Revisi' || status === 'Direvisi') {
            proposal.catatan_revisi = catatan_revisi ? catatan_revisi.trim() : 'Mohon perbaiki proposal sesuai arahan.';
        } else if (status === 'Disetujui') {
            proposal.catatan_revisi = null;
        }

        await proposal.save();

        req.session.success_msg = 'Proposal berhasil diperbarui!';
        return res.redirect('/lembaga-admin/proposal/approval');
    } catch (err) {
        console.error('Gagal approval:', err);
        req.session.error_msg = 'Terjadi kesalahan server.';
        return res.redirect('/lembaga-admin/proposal/approval');
    }
});

// ==========================================
// MODUL SETTING LEMBAGA (KHUSUS ADMIN STRUKTURAL)
// ==========================================
router.get('/setting', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const pengaturan = await getCachedPengaturan();

        const [lembaga, listLembaga] = await Promise.all([
            Lembaga.findByPk(lembagaId),
            getCachedLembagaList()
        ]);

        if (!lembaga) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin');
        }

        return res.render('setting_lembaga', {
            pengaturan,
            userSession: user,
            lembaga,
            listLembaga
        });
    } catch (err) {
        console.error('Error halaman setting lembaga:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.post('/setting/update', isLoggedIn, isAdminLembaga, (req, res, next) => {
    upload.fields([
        { name: 'logo', maxCount: 1 },
        { name: 'kop_surat', maxCount: 1 },
        { name: 'stempel', maxCount: 1 },
        { name: 'ttd_ketua', maxCount: 1 },
        { name: 'ttd_pembina_senkom', maxCount: 1 }
    ])(req, res, (err) => {
        if (err) {
            req.session.error_msg = err.code === 'LIMIT_FILE_SIZE'
                ? 'Ukuran salah satu file melebihi batas maksimal 512 KB!'
                : err.message;
            return res.redirect('/lembaga-admin/setting');
        }
        next();
    });
}, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const {
            nama_organisasi, nama_ketua, pembina_lembaga, pembina_senkom,
            nomor_hp, alamat, batas_anggaran_proposal,
            pembina_1, pembina_2, pembina_3, pembina_4, pembina_5, pembina_6
        } = req.body;

        const lembaga = await Lembaga.findByPk(lembagaId);
        if (!lembaga) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin/setting');
        }

        lembaga.nama_organisasi = nama_organisasi ? nama_organisasi.trim() : lembaga.nama_organisasi;
        lembaga.nama_ketua = nama_ketua ? nama_ketua.trim() : lembaga.nama_ketua;
        lembaga.pembina_lembaga = pembina_lembaga ? pembina_lembaga.trim() : null;
        lembaga.pembina_senkom = pembina_senkom ? pembina_senkom.trim() : null;
        lembaga.nomor_hp = nomor_hp ? nomor_hp.trim() : lembaga.nomor_hp;
        lembaga.alamat = alamat ? alamat.trim() : lembaga.alamat;

        const parsedBatas = Number(String(batas_anggaran_proposal || '').replace(/[^\d]/g, ''));
        lembaga.batas_anggaran_proposal = parsedBatas > 0 ? parsedBatas : 2000000;

        lembaga.pembina_1 = pembina_1 ? pembina_1.trim() : null;
        lembaga.pembina_2 = pembina_2 ? pembina_2.trim() : null;
        lembaga.pembina_3 = pembina_3 ? pembina_3.trim() : null;
        lembaga.pembina_4 = pembina_4 ? pembina_4.trim() : null;
        lembaga.pembina_5 = pembina_5 ? pembina_5.trim() : null;
        lembaga.pembina_6 = pembina_6 ? pembina_6.trim() : null;

        if (req.files && req.files.logo) {
            lembaga.logo = req.files.logo[0].filename;
        }
        if (req.files && req.files.kop_surat) {
            lembaga.kop_surat = req.files.kop_surat[0].filename;
        }
        if (req.files && req.files.stempel) {
            lembaga.stempel = req.files.stempel[0].filename;
        }
        if (req.files && req.files.ttd_ketua) {
            lembaga.ttd_ketua = req.files.ttd_ketua[0].filename;
        }
        if (req.files && req.files.ttd_pembina_senkom) {
            lembaga.ttd_pembina_senkom = req.files.ttd_pembina_senkom[0].filename;
        }

        await lembaga.save();
        invalidateLembagaListCache();

        req.session.success_msg = 'Profil, pengaturan lembaga, dan master pembina berhasil diperbarui!';
        return res.redirect('/lembaga-admin/setting');
    } catch (err) {
        console.error('Gagal memperbarui setting lembaga:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

// ==========================================
// MODUL UTILITAS (KHUSUS ADMIN STRUKTURAL)
// ==========================================
router.get('/utilitas/users', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan, req);

        const [lembagaData, users, bidangs, listLembaga] = await Promise.all([
            Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES }),
            User.findAll({
                where: { lembagaId },
                attributes: USER_SAFE_ATTRIBUTES,
                include: [{ model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'] }],
                order: [['id', 'ASC']]
            }),
            Bidang.findAll({
                where: { lembagaId, tahun: tahunAktifInt },
                order: [['id', 'ASC']]
            }),
            getCachedLembagaList()
        ]);

        if (!lembagaData) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin');
        }
        lembagaData.Users = users;
        lembagaData.Bidangs = bidangs;

        return res.render('utilitas_users', {
            pengaturan,
            userSession: user,
            lembaga: lembagaData,
            lembagaData,
            listLembaga
        });
    } catch (err) {
        console.error('Error halaman utilitas users:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.post('/utilitas/users/reset-password/:id', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const userId = parsePositiveInt(req.params.id);
        const lembagaId = getActiveLembagaId(req.session.user);
        const { password_baru } = req.body;

        if (!userId || !password_baru || password_baru.trim() === '') {
            req.session.error_msg = 'Password baru tidak boleh kosong!';
            return res.redirect('/lembaga-admin/utilitas/users');
        }

        const targetUser = await User.findOne({ where: { id: userId, lembagaId } });
        if (!targetUser) {
            req.session.error_msg = 'User tidak ditemukan atau di luar wewenang Anda!';
            return res.redirect('/lembaga-admin/utilitas/users');
        }

        targetUser.password = bcrypt.hashSync(password_baru.trim(), 10);
        await targetUser.save();

        req.session.success_msg = `Password untuk akun [${targetUser.username}] berhasil direset!`;
        return res.redirect('/lembaga-admin/utilitas/users');
    } catch (err) {
        console.error('Gagal reset password:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.get('/utilitas/users/hapus/:id', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const userId = parsePositiveInt(req.params.id);
        const lembagaId = getActiveLembagaId(req.session.user);
        if (!userId || !lembagaId) {
            return res.redirect('/lembaga-admin/utilitas/users');
        }

        if (userId === parsePositiveInt(req.session.user.id)) {
            req.session.error_msg = 'Anda tidak dapat menghapus akun yang sedang Anda gunakan!';
            return res.redirect('/lembaga-admin/utilitas/users');
        }

        await User.destroy({ where: { id: userId, lembagaId } });
        req.session.success_msg = 'Akun pengurus berhasil dihapus dari sistem.';
        return res.redirect('/lembaga-admin/utilitas/users');
    } catch (err) {
        console.error('Gagal menghapus user:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

// --- RUTE DIAGNOSTIK TEST MIGRASI 2027 (CLEAN & STRICT) ---
router.get('/diagnostik/test-migrasi-2027', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);

        const [lembaga, pengaturan, jumlahBidang2027, prokers2027] = await Promise.all([
            Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES }),
            Pengaturan.findOne(),
            Bidang.count({ where: { lembagaId, tahun: 2027 } }),
            Proker.findAll({
                where: { lembagaId, tahun: 2027 },
                include: [{ model: RincianBiaya, as: 'RincianBiayas', attributes: ['id', 'total', 'harga_satuan'] }]
            })
        ]);

        const isTahunAktifValid = pengaturan && parseInt(pengaturan.tahun_aktif, 10) === 2027;

        let rabStrictValid = true;
        prokers2027.forEach(p => {
            if (p.RincianBiayas) {
                p.RincianBiayas.forEach(item => {
                    if (parseFloat(item.total) > 0 || parseFloat(item.harga_satuan) > 0) {
                        rabStrictValid = false;
                    }
                });
            }
        });

        const prokerIds2027 = prokers2027.map(p => p.id);
        let proposalCleanState = true;
        if (prokerIds2027.length > 0) {
            const countProposalAktif = await Proposal.count({
                where: {
                    prokerId: prokerIds2027,
                    status: { [Op.ne]: 'Draft' }
                }
            });
            if (countProposalAktif > 0) proposalCleanState = false;
        }

        const isCleanAndStrict = isTahunAktifValid && jumlahBidang2027 > 0 && rabStrictValid && proposalCleanState;

        return res.status(200).json({
            status: isCleanAndStrict ? 'OK' : 'WARNING',
            pesan: isCleanAndStrict
                ? 'Sistem migrasi ke tahun 2027 terverifikasi CLEAN dan STRICT dengan sempurna.'
                : 'Ditemukan ketidaksesuaian pada aturan migrasi tahun 2027.',
            waktu_cek: new Date(),
            validasi_aturan: {
                tahun_aktif_2027: isTahunAktifValid,
                bidang_termigrasi: jumlahBidang2027 > 0,
                rab_nominal_nol_strict: rabStrictValid,
                proposal_clean_state: proposalCleanState
            },
            user_session: {
                id: user.id,
                username: user.username,
                role: user.role,
                lembagaId
            },
            data_lembaga: {
                id: lembaga ? lembaga.id : null,
                nama_organisasi: lembaga ? lembaga.nama_organisasi : 'Tidak ditemukan',
                tahun_aktif: pengaturan ? pengaturan.tahun_aktif : null,
                konfigurasi_print: {
                    stempel: lembaga ? lembaga.print_stempel : null,
                    ketua: lembaga ? lembaga.print_ketua : null,
                    pengaju: lembaga ? lembaga.print_pengaju : null,
                    pembina: lembaga ? lembaga.print_pembina : null
                }
            }
        });
    } catch (err) {
        console.error('Error pada diagnostik migrasi:', err);
        return res.status(500).json({
            status: 'ERROR',
            pesan: 'Terjadi kesalahan pada server saat pengujian migrasi.',
            error: err.message
        });
    }
});

router.get('/diagnostik/cek', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);

        const [lembaga, pengaturan] = await Promise.all([
            Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES }),
            getCachedPengaturan()
        ]);

        return res.status(200).json({
            status: 'OK',
            pesan: 'Sistem diagnostik berjalan normal.',
            waktu_cek: new Date(),
            user_session: {
                id: user.id,
                username: user.username,
                role: user.role,
                lembagaId
            },
            data_lembaga: {
                id: lembaga ? lembaga.id : null,
                nama_organisasi: lembaga ? lembaga.nama_organisasi : 'Tidak ditemukan',
                tahun_aktif: pengaturan.tahun_aktif,
                konfigurasi_print: {
                    stempel: lembaga ? lembaga.print_stempel : null,
                    ketua: lembaga ? lembaga.print_ketua : null,
                    pengaju: lembaga ? lembaga.print_pengaju : null,
                    pembina: lembaga ? lembaga.print_pembina : null
                }
            }
        });
    } catch (err) {
        console.error('Error pada diagnostik sistem:', err);
        return res.status(500).json({
            status: 'ERROR',
            pesan: 'Terjadi kesalahan pada server saat pengecekan diagnostik.',
            error: err.message
        });
    }
});


// --- MODUL SETORAN DAERAH ---
const { SetoranDaerah, sequelize: setoranSequelize } = require('../models');

function isLembagaLdii(lembaga) {
  if (!lembaga) return false;
  const nama = String(lembaga.nama_organisasi || lembaga.nama || '').trim().toLowerCase();
  const kode = String(lembaga.kode || '').trim().toLowerCase();
  return nama.includes('ldii') || kode.includes('ldii');
}

function isKetuaSetoranUser(user) {
  if (!user) return false;
  const role = String(user.role || '').trim().toLowerCase();
  const jabatan = String(user.jabatan || '').trim().toLowerCase();
  const username = String(user.username || '').trim().toLowerCase();
  return role === 'ketua' || jabatan === 'ketua' || username === 'ketua' || jabatan.includes('ketua');
}

function canAccessSetoranDaerah(user, lembaga) {
  if (!user || !isLembagaLdii(lembaga)) return false;
  return isAdminStrukturalUser(user)
    || isBendaharaUtamaUser(user)
    || isWakilBendaharaUser(user)
    || isKetuaSetoranUser(user);
}

function parseNominalRupiah(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.round(raw) : 0;
  const digits = String(raw || '').replace(/[^0-9-]/g, '');
  const parsed = parseInt(digits, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function terbilangId(n) {
  const num = Math.floor(Math.abs(Number(n) || 0));
  if (num === 0) return 'Nol Rupiah';
  const satuan = ['', 'Satu', 'Dua', 'Tiga', 'Empat', 'Lima', 'Enam', 'Tujuh', 'Delapan', 'Sembilan', 'Sepuluh', 'Sebelas'];
  function ubah(x) {
    if (x < 12) return satuan[x];
    if (x < 20) return ubah(x - 10) + ' Belas';
    if (x < 100) return ubah(Math.floor(x / 10)) + ' Puluh' + (x % 10 ? ' ' + ubah(x % 10) : '');
    if (x < 200) return 'Seratus' + (x % 100 ? ' ' + ubah(x % 100) : '');
    if (x < 1000) return ubah(Math.floor(x / 100)) + ' Ratus' + (x % 100 ? ' ' + ubah(x % 100) : '');
    if (x < 2000) return 'Seribu' + (x % 1000 ? ' ' + ubah(x % 1000) : '');
    if (x < 1000000) return ubah(Math.floor(x / 1000)) + ' Ribu' + (x % 1000 ? ' ' + ubah(x % 1000) : '');
    if (x < 1000000000) return ubah(Math.floor(x / 1000000)) + ' Juta' + (x % 1000000 ? ' ' + ubah(x % 1000000) : '');
    if (x < 1000000000000) return ubah(Math.floor(x / 1000000000)) + ' Miliar' + (x % 1000000000 ? ' ' + ubah(x % 1000000000) : '');
    return ubah(Math.floor(x / 1000000000000)) + ' Triliun' + (x % 1000000000000 ? ' ' + ubah(x % 1000000000000) : '');
  }
  return ubah(num).trim() + ' Rupiah';
}

async function resolvePembinaWilayahMap(lembagaId, lembagaObj = null) {
  const wilayahList = (SetoranDaerah && typeof SetoranDaerah.getWilayahList === 'function')
    ? SetoranDaerah.getWilayahList()
    : ['Jombang Kota', 'Jombang Barat', 'Jombang Timur', 'Jombang Utara', 'Jombang Selatan', 'Muhajir Gadingmangu'];
  const map = {};
  const kolomPembina = ['pembina_1', 'pembina_2', 'pembina_3', 'pembina_4', 'pembina_5', 'pembina_6'];
  wilayahList.forEach((w, idx) => {
    const dariLembaga = lembagaObj && kolomPembina[idx] ? String(lembagaObj[kolomPembina[idx]] || '').trim() : '';
    map[w] = dariLembaga;
  });

  try {
    const ModelInisial = typeof getSetoranInisialModel === 'function' ? getSetoranInisialModel() : null;
    if (!ModelInisial || !setoranSequelize) return map;
    await ModelInisial.sync();
    const rows = await ModelInisial.findAll({
      where: { lembagaId: Number(lembagaId), scope_type: 'pembina' },
      raw: true
    });
    rows.forEach(r => {
      if (r.inisial && Object.prototype.hasOwnProperty.call(map, r.inisial)) {
        const customNama = String(r.inisial_nama || '').trim();
        if (customNama) map[r.inisial] = customNama;
      }
    });
  } catch (err) {
    console.error('Warning resolvePembinaWilayahMap:', err.code || err.message);
  }
  return map;
}

async function ensureSetoranDaerahContext(req, res, next) {
  try {
    const user = await hydrateUserSession(req);
    if (!user) {
      return res.redirect('/login');
    }
    const lembagaId = getActiveLembagaId(user);
    let lembaga = (res.locals && res.locals.activeLembaga) || null;
    if (!lembaga && lembagaId && Lembaga) {
      lembaga = await Lembaga.findByPk(lembagaId);
    }
    const pengaturan = typeof getCachedPengaturan === 'function'
      ? await getCachedPengaturan()
      : (Pengaturan ? await Pengaturan.findOne() : null);

    if (!lembagaId || !isLembagaLdii(lembaga)) {
      req.session.error_msg = 'Modul Setoran Daerah hanya tersedia untuk lembaga LDII.';
      return res.redirect('/lembaga-admin');
    }
    if (!canAccessSetoranDaerah(user, lembaga)) {
      req.session.error_msg = 'Akses ditolak. Modul Setoran Daerah khusus Admin, Bendahara Utama, dan Wakil Bendahara LDII.';
      return res.redirect('/lembaga-admin');
    }
    if (!SetoranDaerah) {
      req.session.error_msg = 'Model SetoranDaerah belum tersedia.';
      return res.redirect('/lembaga-admin');
    }
    req.setoranCtx = {
      user,
      lembagaId,
      lembaga,
      pengaturan,
      isAdmin: isAdminStrukturalUser(user),
      inisialOtomatis: await resolveInisialAktif(lembagaId, user)
    };
    return next();
  } catch (err) {
    console.error('Error ensureSetoranDaerahContext:', err);
    req.session.error_msg = 'Gagal memuat konteks modul Setoran Daerah.';
    return res.redirect('/lembaga-admin');
  }
}

let SetoranDaerahInisial = null;
function getSetoranInisialModel() {
  if (SetoranDaerahInisial) return SetoranDaerahInisial;
  if (!setoranSequelize) return null;
  SetoranDaerahInisial = setoranSequelize.define('SetoranDaerahInisial', {
    id: { type: require('sequelize').DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    lembagaId: { type: require('sequelize').DataTypes.INTEGER, allowNull: false },
    scope_type: { type: require('sequelize').DataTypes.STRING(20), allowNull: false, defaultValue: 'lembaga' },
    userId: { type: require('sequelize').DataTypes.INTEGER, allowNull: true },
    inisial: { type: require('sequelize').DataTypes.STRING(50), allowNull: false },
    inisial_nama: { type: require('sequelize').DataTypes.STRING(120), allowNull: true }
  }, {
    tableName: 'SetoranDaerahInisials'
  });
  return SetoranDaerahInisial;
}

async function resolveInisialAktif(lembagaId, user) {
  const defaultDariNama = SetoranDaerah.buatInisial((user && (user.nama_lengkap || user.username)) || 'BDH');
  try {
    const ModelInisial = getSetoranInisialModel();
    if (!ModelInisial || !setoranSequelize) return defaultDariNama;

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await ModelInisial.sync();
        break;
      } catch (syncErr) {
        if (attempt === 2) throw syncErr;
        await new Promise(r => setTimeout(r, 800));
      }
    }

    const rows = await ModelInisial.findAll({
      where: { lembagaId: Number(lembagaId) },
      raw: true
    });

    if (user && user.id) {
      const perUser = rows.find(
        r => r.scope_type === 'user' && Number(r.userId) === Number(user.id) && r.inisial
      );
      if (perUser) {
        const cleanUserIni = String(perUser.inisial).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
        if (cleanUserIni) return cleanUserIni;
      }
    }

    const perLembaga = rows.find(
      r => r.scope_type === 'lembaga' && (!r.userId) && r.inisial
    );
    if (perLembaga) {
      const cleanLembagaIni = String(perLembaga.inisial).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      if (cleanLembagaIni) return cleanLembagaIni;
    }
  } catch (err) {
    console.error('Warning resolveInisialAktif:', err.code || err.message);
  }
  return defaultDariNama;
}

router.get('/setoran-daerah/inisial', ensureSetoranDaerahContext, async (req, res) => {
  try {
    const { user, lembagaId, lembaga, pengaturan, isAdmin } = req.setoranCtx;
    if (!isAdmin) {
      req.session.error_msg = 'Akses ditolak. Sub-menu Setting Inisial khusus untuk Admin LDII.';
      return res.redirect('/lembaga-admin/setoran-daerah/input');
    }

    const ModelInisial = getSetoranInisialModel();
    if (ModelInisial) await ModelInisial.sync();

    const lembagaSetting = ModelInisial
      ? await ModelInisial.findOne({ where: { lembagaId, scope_type: 'lembaga', userId: null } })
      : null;

    const daftarUser = User
      ? await User.findAll({
          where: { lembagaId },
          attributes: ['id', 'nama_lengkap', 'username', 'role', 'jabatan'],
          order: [['id', 'ASC']]
        })
      : [];

    const userSettings = ModelInisial
      ? await ModelInisial.findAll({ where: { lembagaId, scope_type: 'user' } })
      : [];

    const mapUserInisial = {};
    userSettings.forEach(s => {
      if (s.userId) mapUserInisial[Number(s.userId)] = s.inisial;
    });

    const { success_msg, error_msg } = popFlashMessages(req);
    return res.render('setoran_daerah_inisial', {
      title: 'Setting Inisial - Setoran Daerah',
      userSession: user,
      activeLembaga: lembaga,
      lembagaData: lembaga,
      lembaga,
      pengaturan,
      isAdminSetoran: isAdmin,
      inisialLembaga: (lembagaSetting && lembagaSetting.inisial) || SetoranDaerah.buatInisial(lembaga && (lembaga.nama_organisasi || lembaga.nama)),
      inisialDefaultUser: SetoranDaerah.buatInisial(user.nama_lengkap || user.username),
      daftarUser,
      mapUserInisial,
      pembinaWilayahMap: await resolvePembinaWilayahMap(lembagaId, lembaga),
      success_msg,
      error_msg
    });
  } catch (err) {
    console.error('Error GET /setoran-daerah/inisial:', err);
    req.session.error_msg = 'Gagal membuka halaman Setting Inisial.';
    return res.redirect('/lembaga-admin/setoran-daerah/input');
  }
});

router.post('/setoran-daerah/inisial', ensureSetoranDaerahContext, async (req, res) => {
  try {
    const { lembagaId, isAdmin } = req.setoranCtx;
    if (!isAdmin) {
      req.session.error_msg = 'Akses ditolak. Hanya Admin LDII yang dapat mengubah Setting Inisial.';
      return res.redirect('/lembaga-admin/setoran-daerah/input');
    }

    const ModelInisial = getSetoranInisialModel();
    if (!ModelInisial) {
      req.session.error_msg = 'Model pengaturan inisial belum siap.';
      return res.redirect('/lembaga-admin/setoran-daerah/inisial');
    }
    await ModelInisial.sync();

    const mode = String(req.body.mode || 'lembaga');
    if (mode === 'pembina') {
      const wilayahList = SetoranDaerah.getWilayahList();
      const inputMap = req.body.pembina_wilayah || {};
      for (const w of wilayahList) {
        const namaPembina = String(inputMap[w] || '').trim().slice(0, 120);
        const existingP = await ModelInisial.findOne({
          where: { lembagaId, scope_type: 'pembina', inisial: w }
        });
        if (!namaPembina) {
          if (existingP) await existingP.destroy();
        } else if (existingP) {
          await existingP.update({ inisial_nama: namaPembina });
        } else {
          await ModelInisial.create({
            lembagaId,
            scope_type: 'pembina',
            userId: null,
            inisial: w,
            inisial_nama: namaPembina
          });
        }
      }
      req.session.success_msg = 'Nama Pembina untuk 6 wilayah berhasil disimpan.';
      return res.redirect('/lembaga-admin/setoran-daerah/inisial');
    }

    if (mode === 'user') {
      const targetUserId = parseInt(req.body.target_user_id, 10);
      const rawInisial = String(req.body.inisial_user || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 10);
      if (!targetUserId) {
        req.session.error_msg = 'Pilih akun pengguna/bendahara terlebih dahulu.';
        return res.redirect('/lembaga-admin/setoran-daerah/inisial');
      }
      const existing = await ModelInisial.findOne({
        where: { lembagaId, scope_type: 'user', userId: targetUserId }
      });
      if (!rawInisial) {
        if (existing) await existing.destroy();
        req.session.success_msg = 'Inisial khusus user direset ke bawaan nama.';
      } else if (existing) {
        await existing.update({ inisial: rawInisial });
        req.session.success_msg = `Inisial user berhasil disimpan menjadi ${rawInisial}.`;
      } else {
        await ModelInisial.create({
          lembagaId,
          scope_type: 'user',
          userId: targetUserId,
          inisial: rawInisial
        });
        req.session.success_msg = `Inisial user berhasil disimpan menjadi ${rawInisial}.`;
      }
      return res.redirect('/lembaga-admin/setoran-daerah/inisial');
    }

    const inisialLembaga = String(req.body.inisial_lembaga || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 10);
    if (!inisialLembaga) {
      req.session.error_msg = 'Inisial default tidak boleh kosong.';
      return res.redirect('/lembaga-admin/setoran-daerah/inisial');
    }
    const existingLembaga = await ModelInisial.findOne({
      where: { lembagaId, scope_type: 'lembaga', userId: null }
    });
    if (existingLembaga) {
      await existingLembaga.update({ inisial: inisialLembaga });
    } else {
      await ModelInisial.create({
        lembagaId,
        scope_type: 'lembaga',
        userId: null,
        inisial: inisialLembaga
      });
    }
    req.session.success_msg = `Inisial default Setoran Daerah berhasil disimpan menjadi ${inisialLembaga}.`;
    return res.redirect('/lembaga-admin/setoran-daerah/inisial');
  } catch (err) {
    console.error('Error POST /setoran-daerah/inisial:', err);
    req.session.error_msg = 'Gagal menyimpan Setting Inisial.';
    return res.redirect('/lembaga-admin/setoran-daerah/inisial');
  }
});



async function hitungRabLembagaTahun(lembagaId, tahun) {
  let totalRab = 0;
  try {
    const dbModels = require('../models');
    const ProkerModel = dbModels && dbModels.Proker;
    const RincianModel = dbModels && dbModels.RincianBiaya;
    if (!ProkerModel) return 0;

    const prokers = await ProkerModel.findAll({
      where: { lembagaId: Number(lembagaId), tahun: Number(tahun) },
      attributes: ['id', 'anggaran'],
      raw: true
    });
    if (!Array.isArray(prokers) || prokers.length === 0) return 0;

    const prokerIds = prokers.map(p => p.id).filter(Boolean);
    const totalAnggaranProker = prokers.reduce((acc, p) => acc + Math.max(0, Number(p.anggaran || 0)), 0);

    let totalRincian = 0;
    if (RincianModel && prokerIds.length > 0) {
      const rincianRows = await RincianModel.findAll({
        where: { prokerId: prokerIds },
        attributes: ['total', 'jumlah', 'harga_satuan'],
        raw: true
      });
      totalRincian = rincianRows.reduce((acc, r) => {
        const lineTotal = (r.total !== null && r.total !== undefined && Number(r.total) > 0)
          ? Number(r.total)
          : (Number(r.jumlah || 0) * Number(r.harga_satuan || 0));
        return acc + Math.max(0, lineTotal);
      }, 0);
    }

    totalRab = totalRincian > 0 ? totalRincian : totalAnggaranProker;
  } catch (err) {
    console.error('Warning hitungRabLembagaTahun:', err.code || err.message);
  }
  return Math.round(totalRab);
}


function getWilayahKodePendek(wilayahList, namaWilayah) {
  const idx = Array.isArray(wilayahList) ? wilayahList.indexOf(namaWilayah) : -1;
  if (idx >= 0) return `WIL_${idx + 1}`;
  const clean = String(namaWilayah || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return ('W_' + clean).slice(0, 14);
}

async function resolvePemorsianTahunData(lembagaId, tahun) {
  const wilayahList = (SetoranDaerah && typeof SetoranDaerah.getWilayahList === 'function')
    ? SetoranDaerah.getWilayahList()
    : ['Jombang Kota', 'Jombang Barat', 'Jombang Timur', 'Jombang Utara', 'Jombang Selatan', 'Muhajir Gadingmangu'];
  const nominalMap = {};
  wilayahList.forEach(w => { nominalMap[w] = 0; });
  let totalPemorsian = 0;
  let saldoTahunLalu = 0;
  let modePemorsian = 'manual';

  try {
    const ModelInisial = typeof getSetoranInisialModel === 'function' ? getSetoranInisialModel() : null;
    if (!ModelInisial || !setoranSequelize) {
      return { totalPemorsian: 0, saldoTahunLalu: 0, nominalMap, persenMap: {}, modePemorsian: 'manual' };
    }
    await ModelInisial.sync();

    const scopeWilayah = `pw_${Number(tahun)}`;
    const scopeTotal = `pt_${Number(tahun)}`;
    const scopeMode = `pmd_${Number(tahun)}`;
    const scopeSaldoLalu = `psl_${Number(tahun)}`;

    const rows = await ModelInisial.findAll({
      where: { lembagaId: Number(lembagaId), scope_type: [scopeWilayah, scopeTotal, scopeMode, scopeSaldoLalu, `porsi_${Number(tahun)}`, `porsi_total_${Number(tahun)}`, `porsi_mode_${Number(tahun)}`] },
      raw: true
    });

    const modeRow = rows.find(r => r.scope_type === scopeMode);
    if (modeRow && modeRow.inisial_nama === 'rab') {
      modePemorsian = 'rab';
    }

    const saldoRow = rows.find(r => r.scope_type === scopeSaldoLalu);
    if (saldoRow && saldoRow.inisial_nama) {
      saldoTahunLalu = Math.max(0, parseNominalRupiah(saldoRow.inisial_nama));
    }

    const totalRow = rows.find(r => r.scope_type === scopeTotal);
    if (totalRow && totalRow.inisial_nama) {
      totalPemorsian = Math.max(0, parseNominalRupiah(totalRow.inisial_nama));
    }

    const kodeToWilayah = {};
    wilayahList.forEach(w => {
      kodeToWilayah[getWilayahKodePendek(wilayahList, w)] = w;
    });

    let sumWilayah = 0;
    rows.forEach(r => {
      if (r.scope_type === scopeWilayah && r.inisial) {
        const namaW = Object.prototype.hasOwnProperty.call(nominalMap, r.inisial)
          ? r.inisial
          : kodeToWilayah[r.inisial];
        if (namaW && Object.prototype.hasOwnProperty.call(nominalMap, namaW)) {
          const nom = Math.max(0, parseNominalRupiah(r.inisial_nama));
          nominalMap[namaW] = nom;
          sumWilayah += nom;
        }
      }
    });

    if (!totalPemorsian && sumWilayah > 0) {
      totalPemorsian = sumWilayah;
    }
  } catch (err) {
    console.error('Warning resolvePemorsianTahunData:', err.code || err.message);
  }

  const persenMap = {};
  wilayahList.forEach(w => {
    const nom = Number(nominalMap[w] || 0);
    persenMap[w] = totalPemorsian > 0 ? Number(((nom / totalPemorsian) * 100).toFixed(2)) : 0;
  });

  return { totalPemorsian, saldoTahunLalu, nominalMap, persenMap, modePemorsian };
}

router.get('/setoran-daerah/pemorsian', ensureSetoranDaerahContext, async (req, res) => {
  try {
    const { user, lembagaId, lembaga, pengaturan, isAdmin } = req.setoranCtx;
    const canEditPorsi = isAdmin;
    const now = new Date();
    const tahunDipilih = parseInt(req.query.tahun, 10) || getTahunAktifInt(pengaturan, req) || now.getFullYear();
    const wilayahList = SetoranDaerah.getWilayahList();

    const { totalPemorsian, saldoTahunLalu, nominalMap, persenMap, modePemorsian } = await resolvePemorsianTahunData(lembagaId, tahunDipilih);

    const semuaLembaga = Lembaga
      ? await Lembaga.findAll({ order: [['id', 'ASC']], raw: true })
      : [];

    const ModelInisial = typeof getSetoranInisialModel === 'function' ? getSetoranInisialModel() : null;
    const scopeLembagaDipilih = `pll_${Number(tahunDipilih)}`;
    let selectedLembagaIds = null;

    if (ModelInisial && setoranSequelize) {
      try {
        await ModelInisial.sync();
        const savedRows = await ModelInisial.findAll({
          where: { lembagaId: Number(lembagaId), scope_type: [scopeLembagaDipilih, `porsi_lembaga_${Number(tahunDipilih)}`] },
          raw: true
        });
        if (Array.isArray(savedRows) && savedRows.length > 0) {
          selectedLembagaIds = savedRows
            .map(r => Number(String(r.inisial || '').replace(/^LMB_/, '')))
            .filter(n => Number.isFinite(n) && n > 0);
        }
      } catch (e) {
        console.error('Warning baca porsi_lembaga:', e.code || e.message);
      }
    }

    if (!Array.isArray(selectedLembagaIds)) {
      selectedLembagaIds = semuaLembaga.map(l => Number(l.id));
    }

    const daftarLembagaRab = [];
    let totalRabEmpatLembaga = 0;
    let jumlahLembagaTerpilih = 0;

    const scopeManualLembaga = `plm_${Number(tahunDipilih)}`;
    const manualLembagaMap = {};
    if (ModelInisial && setoranSequelize) {
      try {
        const nomRows = await ModelInisial.findAll({
          where: { lembagaId: Number(lembagaId), scope_type: [scopeManualLembaga, `porsi_lembaga_nom_${Number(tahunDipilih)}`] },
          raw: true
        });
        (nomRows || []).forEach(r => {
          const idNum = Number(String(r.inisial || '').replace(/^LMB_/, ''));
          if (Number.isFinite(idNum) && idNum > 0) {
            manualLembagaMap[idNum] = Math.max(0, parseNominalRupiah(r.inisial_nama));
          }
        });
      } catch (e) {
        console.error('Warning baca porsi_lembaga_nom:', e.code || e.message);
      }
    }

    for (const lmb of semuaLembaga) {
      const lmbIdNum = Number(lmb.id);
      const ikutPemorsian = selectedLembagaIds.includes(lmbIdNum);
      const rabNilai = await hitungRabLembagaTahun(lmb.id, tahunDipilih);
      if (ikutPemorsian) {
        totalRabEmpatLembaga += rabNilai;
        jumlahLembagaTerpilih += 1;
      }
      daftarLembagaRab.push({
        id: lmb.id,
        nama: lmb.nama_organisasi || lmb.nama || `Lembaga #${lmb.id}`,
        rabNilai,
        nominalManual: Number(manualLembagaMap[lmbIdNum] || 0),
        ikutPemorsian
      });
    }

    daftarLembagaRab.forEach(item => {
      item.persenRab = (item.ikutPemorsian && totalRabEmpatLembaga > 0)
        ? Number(((item.rabNilai / totalRabEmpatLembaga) * 100).toFixed(2))
        : 0;
    });

    const setoranTahun = await SetoranDaerah.findAll({
      where: { lembagaId, tahun: tahunDipilih, status: 'Aktif' },
      raw: true
    });
    const totalPemasukanTahun = setoranTahun.reduce((acc, item) => acc + Number(item.nominal || 0), 0);

    const daftarPorsi = wilayahList.map(w => {
      const nominalJatah = Number(nominalMap[w] || 0);
      const persen = Number(persenMap[w] || 0);
      const pemasukanWilayah = setoranTahun
        .filter(d => d.wilayah === w)
        .reduce((acc, item) => acc + Number(item.nominal || 0), 0);
      return {
        wilayah: w,
        nominalJatah,
        persen,
        pemasukanWilayah
      };
    });

    const totalNominalWilayah = daftarPorsi.reduce((acc, r) => acc + Number(r.nominalJatah || 0), 0);
    const totalPersen = daftarPorsi.reduce((acc, r) => acc + Number(r.persen || 0), 0);
    const { success_msg, error_msg } = popFlashMessages(req);

    return res.render('setoran_daerah_pemorsian', {
      title: 'Pemorsian Awal Tahun - Setoran Daerah',
      userSession: user,
      activeLembaga: lembaga,
      lembagaData: lembaga,
      lembaga,
      pengaturan,
      isAdminSetoran: isAdmin,
      canEditPorsi,
      tahunDipilih,
      modePemorsian,
      daftarLembagaRab,
      jumlahLembagaTerpilih,
      totalRabEmpatLembaga,
      saldoTahunLalu,
      totalPemorsian,
      totalNominalWilayah,
      daftarPorsi,
      totalPersen,
      totalPemasukanTahun,
      success_msg,
      error_msg
    });
  } catch (err) {
    console.error('Error GET /setoran-daerah/pemorsian:', err);
    req.session.error_msg = 'Gagal membuka halaman Pemorsian Awal Tahun.';
    return res.redirect('/lembaga-admin/setoran-daerah/rekap');
  }
});

router.post('/setoran-daerah/pemorsian', ensureSetoranDaerahContext, async (req, res) => {
  const fallbackTahun = parseInt(req.body && req.body.tahun, 10) || new Date().getFullYear();
  try {
    const { user, lembagaId, pengaturan, isAdmin } = req.setoranCtx;
    const canEditPorsi = isAdmin;
    if (!canEditPorsi) {
      req.session.error_msg = 'Akses ditolak. Perubahan pemorsian awal tahun khusus Admin.';
      return res.redirect('/lembaga-admin/setoran-daerah/pemorsian');
    }

    const tahun = parseInt(req.body.tahun, 10) || getTahunAktifInt(pengaturan, req) || new Date().getFullYear();
    const aksiSimpan = String((req.body && req.body.aksi_simpan) || '').trim();
    if (req.isTahunTerkunci) {
      req.session.error_msg = 'Pemorsian Awal Tahun ini sudah dikunci oleh Superadmin dan tidak dapat diubah lagi.';
      return res.redirect('/lembaga-admin/setoran-daerah/pemorsian');
    }
    const modeDipilih = String(req.body.mode_pemorsian || 'manual').trim().toLowerCase() === 'rab' ? 'rab' : 'manual';
    const wilayahList = SetoranDaerah.getWilayahList();
    const inputNominal = (req.body && typeof req.body.nominal_wilayah === 'object' && req.body.nominal_wilayah !== null)
      ? req.body.nominal_wilayah
      : {};

    const inputManualLembaga = {};
    if (req.body && typeof req.body === 'object') {
      if (req.body.manual_lembaga && typeof req.body.manual_lembaga === 'object') {
        Object.keys(req.body.manual_lembaga).forEach((k) => {
          const cleanKey = String(k).replace(/^manual_lembaga\[|\]$/g, '').replace(/^id_/, '').trim();
          if (cleanKey) inputManualLembaga[cleanKey] = req.body.manual_lembaga[k];
        });
      }
      Object.keys(req.body).forEach((k) => {
        const match = String(k).match(/^manual_lembaga\[(?:id_)?(\d+)\]$/);
        if (match) {
          inputManualLembaga[String(match[1])] = req.body[k];
        }
      });
    }

    console.log('[PEMORSIAN POST]', { tahun, lembagaId: Number(lembagaId), aksiSimpan, modeDipilih, inputManualLembaga });

    const parseAngkaAman = (val) => {
      if (typeof val === 'number') {
        return Number.isFinite(val) && val > 0 ? Math.round(val) : 0;
      }
      const digits = String(val ?? '').replace(/\D+/g, '');
      if (!digits) return 0;
      const num = parseInt(digits, 10);
      return Number.isFinite(num) && num > 0 ? num : 0;
    };

    let totalPemorsian = Math.max(0, parseAngkaAman(req.body.total_pemorsian));
    const saldoTahunLalu = Math.max(0, parseAngkaAman(req.body.saldo_tahun_lalu));

    const ModelInisial = getSetoranInisialModel();
    if (!ModelInisial) {
      req.session.error_msg = 'Model penyimpanan pemorsian belum siap.';
      return res.redirect(`/lembaga-admin/setoran-daerah/pemorsian?tahun=${tahun}`);
    }
    await ModelInisial.sync();

    const scopeWilayah = `pw_${tahun}`;
    const scopeTotal = `pt_${tahun}`;
    const scopeMode = `pmd_${tahun}`;
    const scopeLembagaDipilih = `pll_${tahun}`;
    const scopeManualLembaga = `plm_${tahun}`;
    const scopeSaldoLalu = `psl_${tahun}`;

    const existingSaldo = await ModelInisial.findOne({
      where: { lembagaId: Number(lembagaId), scope_type: scopeSaldoLalu, inisial: 'SALDO_LALU' }
    });
    if (saldoTahunLalu <= 0) {
      if (existingSaldo) await existingSaldo.destroy();
    } else if (existingSaldo) {
      await existingSaldo.update({ inisial_nama: String(saldoTahunLalu) });
    } else {
      await ModelInisial.create({
        lembagaId: Number(lembagaId),
        scope_type: scopeSaldoLalu,
        userId: null,
        inisial: 'SALDO_LALU',
        inisial_nama: String(saldoTahunLalu)
      });
    }

    const rawDipilih = Array.isArray(req.body.lembaga_terpilih)
      ? req.body.lembaga_terpilih
      : (req.body.lembaga_terpilih ? [req.body.lembaga_terpilih] : []);
    const dipilihIds = Array.from(new Set(
      rawDipilih.map(v => Number(String(v).trim())).filter(n => Number.isFinite(n) && n > 0)
    ));

    if (aksiSimpan !== 'simpan_wilayah') {
      await ModelInisial.destroy({
        where: { lembagaId: Number(lembagaId), scope_type: scopeLembagaDipilih }
      });
      for (const idLmb of dipilihIds) {
        await ModelInisial.create({
          lembagaId: Number(lembagaId),
          scope_type: scopeLembagaDipilih,
          userId: null,
          inisial: String(`LMB_${idLmb}`).slice(0, 14),
          inisial_nama: '1'
        });
      }
    }

    let sumManualLembaga = 0;
    if (aksiSimpan !== 'simpan_wilayah' && (aksiSimpan === 'simpan_manual_lembaga' || Object.keys(inputManualLembaga).length > 0)) {
      await ModelInisial.destroy({
        where: { lembagaId: Number(lembagaId), scope_type: scopeManualLembaga }
      });
      const keysToSave = Array.from(new Set(dipilihIds.map(String))).filter(k => /^\d+$/.test(k));

      for (const idStr of keysToSave) {
        const nomManual = Math.max(0, parseAngkaAman(inputManualLembaga[idStr] ?? 0));
        sumManualLembaga += nomManual;
        if (nomManual > 0) {
          await ModelInisial.create({
            lembagaId: Number(lembagaId),
            scope_type: scopeManualLembaga,
            userId: null,
            inisial: String(`LMB_${idStr}`).slice(0, 14),
            inisial_nama: String(nomManual)
          });
        }
      }
    }

    if ((aksiSimpan === 'simpan_manual_lembaga' || modeDipilih === 'manual') && (sumManualLembaga > 0 || saldoTahunLalu > 0) && totalPemorsian <= 0) {
      totalPemorsian = sumManualLembaga + saldoTahunLalu;
    }

    const nilaiWilayah = {};
    let sumWilayah = 0;
    for (const w of wilayahList) {
      const hasKey = Object.prototype.hasOwnProperty.call(inputNominal, w);
      const nom = hasKey ? Math.max(0, parseAngkaAman(inputNominal[w] ?? 0)) : null;
      if (nom !== null) {
        nilaiWilayah[w] = nom;
        sumWilayah += nom;
      }
    }

    if (totalPemorsian <= 0 && sumWilayah > 0) {
      totalPemorsian = sumWilayah;
    }

    const existingMode = await ModelInisial.findOne({
      where: { lembagaId: Number(lembagaId), scope_type: scopeMode, inisial: 'MODE' }
    });
    if (existingMode) {
      await existingMode.update({ inisial_nama: modeDipilih });
    } else {
      await ModelInisial.create({
        lembagaId: Number(lembagaId),
        scope_type: scopeMode,
        userId: null,
        inisial: 'MODE',
        inisial_nama: modeDipilih
      });
    }

    const existingTotal = await ModelInisial.findOne({
      where: { lembagaId: Number(lembagaId), scope_type: scopeTotal, inisial: 'TOTAL' }
    });
    if (totalPemorsian <= 0 && aksiSimpan !== 'simpan_wilayah') {
      if (existingTotal) await existingTotal.destroy();
    } else if (totalPemorsian > 0) {
      if (existingTotal) {
        await existingTotal.update({ inisial_nama: String(totalPemorsian) });
      } else {
        await ModelInisial.create({
          lembagaId: Number(lembagaId),
          scope_type: scopeTotal,
          userId: null,
          inisial: 'TOTAL',
          inisial_nama: String(totalPemorsian)
        });
      }
    }

    if (aksiSimpan === 'simpan_wilayah') {
      await ModelInisial.destroy({
        where: { lembagaId: Number(lembagaId), scope_type: scopeWilayah }
      });
      for (const w of wilayahList) {
        const nom = Math.max(0, parseAngkaAman(inputNominal[w] ?? 0));
        if (nom > 0) {
          await ModelInisial.create({
            lembagaId: Number(lembagaId),
            scope_type: scopeWilayah,
            userId: null,
            inisial: getWilayahKodePendek(wilayahList, w),
            inisial_nama: String(nom)
          });
        }
      }
    }

    const labelMode = modeDipilih === 'rab' ? 'Auto' : 'Manual';
    const totalPersen = totalPemorsian > 0 ? ((sumWilayah / totalPemorsian) * 100).toFixed(2) : '0.00';
    if (aksiSimpan === 'simpan_acuan') {
      req.session.success_msg = `Langkah 1–3 berhasil disimpan (Mode ${labelMode}, Total Pemorsian: Rp ${totalPemorsian.toLocaleString('id-ID')}). Silakan lanjutkan pembagian jatah daerah pada Langkah 4.`;
    } else if (aksiSimpan === 'simpan_wilayah') {
      req.session.success_msg = `Langkah 4 (Pembagian Daerah Tahun ${tahun}) berhasil disimpan (Terbagi: Rp ${sumWilayah.toLocaleString('id-ID')} / ${totalPersen}% dari Rp ${totalPemorsian.toLocaleString('id-ID')}).`;
    } else {
      req.session.success_msg = `Pemorsian awal tahun ${tahun} (${labelMode}) berhasil disimpan (Total: Rp ${totalPemorsian.toLocaleString('id-ID')}, Terbagi ke Daerah: ${totalPersen}%).`;
    }
    return res.redirect(`/lembaga-admin/setoran-daerah/pemorsian?tahun=${tahun}`);
  } catch (err) {
    console.error('Error POST /setoran-daerah/pemorsian:', err);
    const detail = (err && err.parent && err.parent.message) || (err && err.message) || 'Terjadi kesalahan saat menyimpan';
    req.session.error_msg = `Gagal menyimpan pemorsian awal tahun: ${detail}`;
    return res.redirect(`/lembaga-admin/setoran-daerah/pemorsian?tahun=${fallbackTahun}`);
  }
});

router.get('/setoran-daerah/input', ensureSetoranDaerahContext, async (req, res) => {
  try {
    const { user, lembagaId, lembaga, pengaturan, isAdmin, inisialOtomatis } = req.setoranCtx;
    const now = new Date();
    const bulanDefault = parseInt(req.query.bulan, 10) || (now.getMonth() + 1);
    const tahunDefault = parseInt(req.query.tahun, 10) || now.getFullYear();
    const tanggalDefault = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const nextUrut = await SetoranDaerah.ambilNomorUrutBerikutnya(lembagaId, bulanDefault, tahunDefault);
    const previewNomor = SetoranDaerah.susunNomorKwitansi(nextUrut, inisialOtomatis, bulanDefault, tahunDefault);

    const recentSetoran = await SetoranDaerah.findAll({
      where: { lembagaId },
      order: [['id', 'DESC']],
      limit: 10
    });

    const { success_msg, error_msg } = popFlashMessages(req);
    return res.render('setoran_daerah_input', {
      title: 'Input Setoran & Kwitansi - Setoran Daerah',
      userSession: user,
      activeLembaga: lembaga,
      lembagaData: lembaga,
      lembaga,
      pengaturan,
      isAdminSetoran: isAdmin,
      wilayahList: SetoranDaerah.getWilayahList(),
      inisialOtomatis,
      previewNomor,
      bulanDefault,
      tahunDefault,
      tanggalDefault,
      recentSetoran,
      success_msg,
      error_msg
    });
  } catch (err) {
    console.error('Error GET /setoran-daerah/input:', err);
    req.session.error_msg = 'Terjadi kesalahan saat membuka halaman Input Setoran & Kwitansi.';
    return res.redirect('/lembaga-admin');
  }
});

router.post('/setoran-daerah/input', ensureSetoranDaerahContext, async (req, res) => {
  const t = setoranSequelize ? await setoranSequelize.transaction() : null;
  try {
    const { user, lembagaId, isAdmin, inisialOtomatis } = req.setoranCtx;
    const wilayah = String(req.body.wilayah || '').trim();
    const nama_penyetor = String(req.body.nama_penyetor || '').trim();
    const nominal = parseNominalRupiah(req.body.nominal);
    const bulan = parseInt(req.body.bulan, 10);
    const tahun = parseInt(req.body.tahun, 10);
    const tanggal_terima = String(req.body.tanggal_terima || '').trim();
    const keterangan = String(req.body.keterangan || '').trim() || null;

    const validWilayah = SetoranDaerah.getWilayahList();
    if (!validWilayah.includes(wilayah)) {
      if (t) await t.rollback();
      req.session.error_msg = 'Pilih salah satu dari 6 wilayah yang valid.';
      return res.redirect('/lembaga-admin/setoran-daerah/input');
    }
    if (!nama_penyetor) {
      if (t) await t.rollback();
      req.session.error_msg = 'Nama penyetor wajib diisi.';
      return res.redirect('/lembaga-admin/setoran-daerah/input');
    }
    if (!nominal || nominal <= 0) {
      if (t) await t.rollback();
      req.session.error_msg = 'Nominal setoran harus lebih dari 0.';
      return res.redirect('/lembaga-admin/setoran-daerah/input');
    }
    if (!Number.isInteger(bulan) || bulan < 1 || bulan > 12) {
      if (t) await t.rollback();
      req.session.error_msg = 'Bulan setoran tidak valid.';
      return res.redirect('/lembaga-admin/setoran-daerah/input');
    }
    if (!Number.isInteger(tahun) || tahun < 2000 || tahun > 2100) {
      if (t) await t.rollback();
      req.session.error_msg = 'Tahun setoran tidak valid.';
      return res.redirect('/lembaga-admin/setoran-daerah/input');
    }
    if (!tanggal_terima) {
      if (t) await t.rollback();
      req.session.error_msg = 'Tanggal terima wajib diisi.';
      return res.redirect('/lembaga-admin/setoran-daerah/input');
    }

    const inisialDipakai = inisialOtomatis;

    let nomor_urut = await SetoranDaerah.ambilNomorUrutBerikutnya(lembagaId, bulan, tahun, t);
    if (isAdmin && req.body.nomor_urut_custom) {
      const customUrut = parseInt(String(req.body.nomor_urut_custom).replace(/[^0-9]/g, ''), 10);
      if (Number.isInteger(customUrut) && customUrut > 0) {
        const bentrok = await SetoranDaerah.findOne({
          where: { lembagaId, bulan, tahun, nomor_urut: customUrut },
          transaction: t
        });
        if (bentrok) {
          if (t) await t.rollback();
          req.session.error_msg = `Nomor urut ${String(customUrut).padStart(3, '0')} sudah dipakai pada periode ${String(bulan).padStart(2, '0')}/${tahun}.`;
          return res.redirect('/lembaga-admin/setoran-daerah/input');
        }
        nomor_urut = customUrut;
      }
    }
    const nomor_kwitansi = SetoranDaerah.susunNomorKwitansi(nomor_urut, inisialDipakai, bulan, tahun);

    const created = await SetoranDaerah.create({
      lembagaId,
      wilayah,
      nama_penyetor,
      nominal,
      bulan,
      tahun,
      tanggal_terima,
      keterangan,
      inisial_bendahara: inisialDipakai,
      nomor_urut,
      nomor_kwitansi,
      status: 'Aktif',
      dicatat_oleh: user.id || null
    }, t ? { transaction: t } : undefined);

    if (t) await t.commit();
    req.session.success_msg = `Setoran tersimpan dengan nomor kwitansi ${created.nomor_kwitansi}.`;
    return res.redirect(`/lembaga-admin/setoran-daerah/kwitansi/${created.id}?autoPrint=1`);
  } catch (err) {
    if (t) {
      try { await t.rollback(); } catch (_) {}
    }
    console.error('Error POST /setoran-daerah/input:', err);
    req.session.error_msg = 'Gagal menyimpan setoran daerah: ' + (err.message || 'kesalahan server');
    return res.redirect('/lembaga-admin/setoran-daerah/input');
  }
});

router.get('/setoran-daerah/rekap', ensureSetoranDaerahContext, async (req, res) => {
  try {
    const { user, lembagaId, lembaga, pengaturan, isAdmin } = req.setoranCtx;
    const tahunAktif = getTahunAktifInt(pengaturan, req);
    const now = new Date();
    const bulanFilter = req.query.bulan === 'all' ? 'all' : (parseInt(req.query.bulan, 10) || (now.getMonth() + 1));
    const tahunFilter = parseInt(req.query.tahun, 10) || tahunAktif;
    const wilayahFilter = String(req.query.wilayah || 'all').trim();

    const whereClause = { lembagaId, tahun: tahunFilter };
    if (bulanFilter !== 'all') whereClause.bulan = bulanFilter;
    if (wilayahFilter && wilayahFilter !== 'all') whereClause.wilayah = wilayahFilter;

    const daftarSetoran = await SetoranDaerah.findAll({
      where: whereClause,
      order: [['bulan', 'ASC'], ['nomor_urut', 'ASC'], ['id', 'ASC']]
    });

    const wilayahList = SetoranDaerah.getWilayahList();
    const porsiData = await resolvePemorsianTahunData(lembagaId, tahunFilter);
    const ringkasanWilayah = wilayahList.map(w => {
      const itemsAktif = daftarSetoran.filter(d => d.wilayah === w && d.status === 'Aktif');
      const totalNominal = itemsAktif.reduce((acc, item) => acc + Number(item.nominal || 0), 0);
      const nominalJatah = Number((porsiData.nominalMap && porsiData.nominalMap[w]) || 0);
      const persenPorsi = Number((porsiData.persenMap && porsiData.persenMap[w]) || 0);
      return {
        wilayah: w,
        jumlahTransaksi: itemsAktif.length,
        totalNominal,
        persenPorsi,
        nominalJatah
      };
    });
    const ringkasanPemorsian = porsiData;
    const totalJatahRekap = ringkasanWilayah.reduce((acc, r) => acc + Number(r.nominalJatah || 0), 0);

    const totalAktif = daftarSetoran
      .filter(d => d.status === 'Aktif')
      .reduce((acc, item) => acc + Number(item.nominal || 0), 0);
    const totalVoid = daftarSetoran
      .filter(d => d.status === 'Void')
      .reduce((acc, item) => acc + Number(item.nominal || 0), 0);

    const { success_msg, error_msg } = popFlashMessages(req);
    return res.render('setoran_daerah_rekap', {
      title: 'Rekap & Buku Setoran - Setoran Daerah',
      userSession: user,
      activeLembaga: lembaga,
      lembagaData: lembaga,
      lembaga,
      pengaturan,
      isAdminSetoran: isAdmin,
      wilayahList,
      bulanFilter,
      tahunFilter,
      wilayahFilter,
      daftarSetoran,
      ringkasanWilayah,
      ringkasanPemorsian,
      totalJatahRekap,
      totalAktif,
      totalVoid,
      namaKetua: (lembaga && (lembaga.nama_ketua || lembaga.ketua || lembaga.print_ketua)) || '',
      pembinaWilayahMap: await resolvePembinaWilayahMap(lembagaId),
      success_msg,
      error_msg
    });
  } catch (err) {
    console.error('Error GET /setoran-daerah/rekap:', err);
    req.session.error_msg = 'Terjadi kesalahan saat memuat Rekap & Buku Setoran.';
    return res.redirect('/lembaga-admin');
  }
});

router.get('/setoran-daerah/cetak-rekap', ensureSetoranDaerahContext, async (req, res) => {
  try {
    const { user, lembagaId, lembaga: ctxLembaga, pengaturan, isAdmin } = req.setoranCtx;
    const lembagaFresh = (Lembaga && lembagaId)
      ? await Lembaga.findByPk(lembagaId, { raw: true })
      : null;
    const lembaga = lembagaFresh || (ctxLembaga && (ctxLembaga.get ? ctxLembaga.get({ plain: true }) : ctxLembaga)) || null;

    const tahunAktif = getTahunAktifInt(pengaturan, req);
    const now = new Date();
    const bulanFilter = req.query.bulan === 'all' ? 'all' : (parseInt(req.query.bulan, 10) || (now.getMonth() + 1));
    const tahunFilter = parseInt(req.query.tahun, 10) || tahunAktif;
    const wilayahFilter = String(req.query.wilayah || 'all').trim();

    const whereClause = { lembagaId, tahun: tahunFilter };
    if (bulanFilter !== 'all') whereClause.bulan = bulanFilter;
    if (wilayahFilter && wilayahFilter !== 'all') whereClause.wilayah = wilayahFilter;

    const daftarSetoran = await SetoranDaerah.findAll({
      where: whereClause,
      order: [['bulan', 'ASC'], ['nomor_urut', 'ASC'], ['id', 'ASC']]
    });

    const wilayahList = SetoranDaerah.getWilayahList();
    const porsiData = await resolvePemorsianTahunData(lembagaId, tahunFilter);
    const ringkasanWilayah = wilayahList.map(w => {
      const itemsAktif = daftarSetoran.filter(d => d.wilayah === w && d.status === 'Aktif');
      const itemsVoid = daftarSetoran.filter(d => d.wilayah === w && d.status === 'Void');
      const totalNominal = itemsAktif.reduce((acc, item) => acc + Number(item.nominal || 0), 0);
      const totalVoidWilayah = itemsVoid.reduce((acc, item) => acc + Number(item.nominal || 0), 0);
      const nominalJatah = Number((porsiData.nominalMap && porsiData.nominalMap[w]) || 0);
      const persenPorsi = Number((porsiData.persenMap && porsiData.persenMap[w]) || 0);
      return {
        wilayah: w,
        jumlahAktif: itemsAktif.length,
        jumlahVoid: itemsVoid.length,
        totalNominal,
        totalVoidWilayah,
        persenPorsi,
        nominalJatah
      };
    });

    const totalAktif = daftarSetoran
      .filter(d => d.status === 'Aktif')
      .reduce((acc, item) => acc + Number(item.nominal || 0), 0);
    const totalVoid = daftarSetoran
      .filter(d => d.status === 'Void')
      .reduce((acc, item) => acc + Number(item.nominal || 0), 0);

    const namaBulan = ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];
    const labelPeriode = bulanFilter === 'all'
      ? `Tahun ${tahunFilter}`
      : `${namaBulan[(Number(bulanFilter) || 1) - 1] || bulanFilter} ${tahunFilter}`;

    const porsiDataCetak = await resolvePemorsianTahunData(lembagaId, tahunFilter);
    const ringkasanPemorsianCetak = ringkasanWilayah.map(rw => {
      const persen = Number((porsiDataCetak.persenMap && porsiDataCetak.persenMap[rw.wilayah]) || 0);
      const jatahWilayah = Number((porsiDataCetak.nominalMap && porsiDataCetak.nominalMap[rw.wilayah]) || 0);
      return {
        ...rw,
        persen,
        jatahWilayah
      };
    });
    const totalJatahCetak = ringkasanPemorsianCetak.reduce((acc, r) => acc + Number(r.jatahWilayah || 0), 0);
    const namaKetua = (lembaga && (lembaga.nama_ketua || lembaga.ketua || lembaga.print_ketua)) || '';
    const pembinaWilayahMap = await resolvePembinaWilayahMap(lembagaId, lembaga);

    return res.render('setoran_daerah_cetak_rekap', {
      title: `Rekapitulasi Pemasukan Setoran Daerah - ${labelPeriode}`,
      userSession: user,
      activeLembaga: lembaga,
      lembagaData: lembaga,
      lembaga,
      pengaturan,
      isAdminSetoran: isAdmin,
      porsiDataCetak,
      totalJatahCetak,
      wilayahList,
      bulanFilter,
      tahunFilter,
      wilayahFilter,
      labelPeriode,
      daftarSetoran,
      ringkasanWilayah,
      ringkasanPemorsianCetak,
      totalJatahCetak,
      totalAktif,
      totalVoid,
      namaKetua,
      pembinaWilayahMap,
      tanggalCetak: new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' })
    });
  } catch (err) {
    console.error('Error GET /setoran-daerah/cetak-rekap:', err);
    req.session.error_msg = 'Gagal menyiapkan halaman Cetak Rekapitulasi Pemasukan.';
    return res.redirect('/lembaga-admin/setoran-daerah/rekap');
  }
});

router.get('/setoran-daerah/kwitansi/:id', ensureSetoranDaerahContext, async (req, res) => {
  try {
    const { user, lembagaId, lembaga, pengaturan, isAdmin } = req.setoranCtx;
    const item = await SetoranDaerah.findOne({
      where: { id: req.params.id, lembagaId }
    });
    if (!item) {
      req.session.error_msg = 'Data kwitansi tidak ditemukan.';
      return res.redirect('/lembaga-admin/setoran-daerah/rekap');
    }

    const namaBulan = ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];
    const labelPeriode = `${namaBulan[(Number(item.bulan) || 1) - 1] || item.bulan} ${item.tahun}`;
    const autoPrint = req.query.autoPrint === '1';

    return res.render('setoran_daerah_kwitansi', {
      title: `Kwitansi ${item.nomor_kwitansi}`,
      userSession: user,
      activeLembaga: lembaga,
      lembagaData: lembaga,
      lembaga,
      pengaturan,
      isAdminSetoran: isAdmin,
      item,
      labelPeriode,
      nominalTerbilang: terbilangId(item.nominal),
      autoPrint
    });
  } catch (err) {
    console.error('Error GET /setoran-daerah/kwitansi/:id:', err);
    req.session.error_msg = 'Gagal membuka bukti kwitansi.';
    return res.redirect('/lembaga-admin/setoran-daerah/rekap');
  }
});

router.post('/setoran-daerah/:id/edit', ensureSetoranDaerahContext, async (req, res) => {
  try {
    const { lembagaId, isAdmin } = req.setoranCtx;
    if (!isAdmin) {
      req.session.error_msg = 'Akses ditolak. Perubahan data setoran hanya dapat dilakukan oleh Admin LDII.';
      return res.redirect('/lembaga-admin/setoran-daerah/rekap');
    }

    const item = await SetoranDaerah.findOne({
      where: { id: req.params.id, lembagaId }
    });
    if (!item) {
      req.session.error_msg = 'Data setoran tidak ditemukan.';
      return res.redirect('/lembaga-admin/setoran-daerah/rekap');
    }
    if (item.status === 'Void') {
      req.session.error_msg = 'Kwitansi berstatus Void tidak dapat diedit.';
      return res.redirect('/lembaga-admin/setoran-daerah/rekap');
    }

    const wilayah = String(req.body.wilayah || item.wilayah).trim();
    const nama_penyetor = String(req.body.nama_penyetor || '').trim();
    const nominal = parseNominalRupiah(req.body.nominal);
    const tanggal_terima = String(req.body.tanggal_terima || item.tanggal_terima).trim();
    const keterangan = String(req.body.keterangan || '').trim() || null;

    if (!SetoranDaerah.getWilayahList().includes(wilayah) || !nama_penyetor || nominal <= 0) {
      req.session.error_msg = 'Pastikan wilayah, nama penyetor, dan nominal valid.';
      return res.redirect('/lembaga-admin/setoran-daerah/rekap');
    }

    await item.update({
      wilayah,
      nama_penyetor,
      nominal,
      tanggal_terima,
      keterangan
    });

    req.session.success_msg = `Data kwitansi ${item.nomor_kwitansi} berhasil diperbarui.`;
    return res.redirect(`/lembaga-admin/setoran-daerah/rekap?bulan=${item.bulan}&tahun=${item.tahun}`);
  } catch (err) {
    console.error('Error POST /setoran-daerah/:id/edit:', err);
    req.session.error_msg = 'Gagal memperbarui data setoran.';
    return res.redirect('/lembaga-admin/setoran-daerah/rekap');
  }
});

router.post('/setoran-daerah/:id/void', ensureSetoranDaerahContext, async (req, res) => {
  try {
    const { user, lembagaId, isAdmin } = req.setoranCtx;
    if (!isAdmin) {
      req.session.error_msg = 'Akses ditolak. Pembatalan (Void) kwitansi hanya dapat dilakukan oleh Admin LDII.';
      return res.redirect('/lembaga-admin/setoran-daerah/rekap');
    }

    const item = await SetoranDaerah.findOne({
      where: { id: req.params.id, lembagaId }
    });
    if (!item) {
      req.session.error_msg = 'Data kwitansi tidak ditemukan.';
      return res.redirect('/lembaga-admin/setoran-daerah/rekap');
    }

    const alasan_void = String(req.body.alasan_void || '').trim() || 'Dibatalkan oleh Admin LDII';
    await item.update({
      status: 'Void',
      alasan_void,
      void_at: new Date(),
      void_oleh: user.id || null
    });

    req.session.success_msg = `Kwitansi ${item.nomor_kwitansi} telah ditandai Void.`;
    return res.redirect(`/lembaga-admin/setoran-daerah/rekap?bulan=${item.bulan}&tahun=${item.tahun}`);
  } catch (err) {
    console.error('Error POST /setoran-daerah/:id/void:', err);
    req.session.error_msg = 'Gagal melakukan Void kwitansi.';
    return res.redirect('/lembaga-admin/setoran-daerah/rekap');
  }
});


// =========================================================================
// MODUL DAFTAR ANGGOTA (TERPUSAT DI ADMIN & SEKRETARIS, ISOLASI PER BIDANG)
// =========================================================================
let anggotaStatusColReady = false;
async function ensureAnggotaStatusColumn() {
  if (anggotaStatusColReady || !Anggota) return;
  try {
    const qi = Anggota.sequelize ? Anggota.sequelize.getQueryInterface() : null;
    if (!qi) return;
    const cols = await qi.describeTable("Anggotas");
    if (!cols.status_aktif) {
      await qi.addColumn("Anggotas", "status_aktif", {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true
      });
    }
    anggotaStatusColReady = true;
  } catch (e) {
    console.warn("Info kolom status_aktif Anggotas:", e.message);
  }
}

let anggotaTableReady = false;
async function ensureAnggotaTable() {
  if (anggotaTableReady || !Anggota) return;
  await Anggota.sync();
  try {
    const qi = Anggota.sequelize.getQueryInterface();
    const { DataTypes } = require('sequelize');
    const cols = await qi.describeTable('Anggotas');
    if (!cols.tingkat_struktur) {
      await qi.addColumn('Anggotas', 'tingkat_struktur', { type: DataTypes.STRING, allowNull: false, defaultValue: 'DPD' });
    }
    if (!cols.nama_pc) {
      await qi.addColumn('Anggotas', 'nama_pc', { type: DataTypes.STRING, allowNull: true });
    }
    if (!cols.nama_pac) {
      await qi.addColumn('Anggotas', 'nama_pac', { type: DataTypes.STRING, allowNull: true });
    }
    if (!cols.urutan_pac) {
      await qi.addColumn('Anggotas', 'urutan_pac', { type: DataTypes.INTEGER, allowNull: true, defaultValue: 0 });
    }
  } catch (e) {
    console.warn('Info kolom PC/PAC Anggotas:', e.message);
  }
  anggotaTableReady = true;
}

const SENKOM_LEMBAGA_ID = 4;

function isSenkomLembaga(lembaga) {
  const idVal = typeof lembaga === "number" || typeof lembaga === "string"
    ? Number(lembaga)
    : Number(lembaga && lembaga.id);
  return idVal === SENKOM_LEMBAGA_ID;
}

function isKordaUser(user, lembagaId) {
  if (!user || Number(lembagaId) !== SENKOM_LEMBAGA_ID) return false;
  const role = String(user.role || "").trim().toLowerCase();
  const jabatan = String(user.jabatan || "").trim().toLowerCase();
  return role === "korda" || jabatan.includes("korda") || jabatan.includes("koordinator daerah");
}

function resolveWilayahKordaUser(user) {
  if (!user) return "";
  const candidates = [
    user.wilayah_korda,
    user.korda,
    user.jabatan,
    user.nama_lengkap,
    user.username
  ].map(v => String(v || "").trim().toUpperCase()).filter(Boolean);

  for (const raw of candidates) {
    for (const opt of DAERAH_STANDAR_OPTIONS) {
      const escaped = opt.split("").map(ch => ("[.*+?^$()|[]-".includes(ch) ? "\\" + ch : ch)).join("");
      const re = new RegExp("(^|[^A-Z0-9])" + escaped + "([^A-Z0-9]|$)");
      if (re.test(raw)) return opt;
    }
    const matchKorda = raw.match(/KORDA\s+([A-Z0-9_-]+)/);
    if (matchKorda && matchKorda[1]) return matchKorda[1].trim();
  }
  return "";
}

function isLdiiLembaga(lembaga) {
  const nama = String((lembaga && (lembaga.nama_organisasi || lembaga.nama)) || '').trim().toLowerCase();
  return nama.includes('ldii');
}

function normalisasiNamaWilayahLdii(raw, prefixRegex) {
  return String(raw || '')
    .replace(prefixRegex, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function urutkanAnggotaDenganPcPac(rows, isLdii) {
  if (!Array.isArray(rows)) return [];
  if (!isLdii) return rows;

  const unsurRank = {
    'Pembina': 1,
    'Ketua': 2,
    'Wakil Ketua': 3,
    'Sekretaris': 4,
    'Bendahara': 5,
    'Bidang': 6,
    'Anggota': 7
  };
  const jabatanPcPacRank = (item) => {
    const j = String(item.jabatan || item.unsur || '').toLowerCase();
    if (j.includes('wakil ketua')) return 2;
    if (j.includes('ketua')) return 1;
    if (j.includes('sekretaris 1') || j.includes('sek 1')) return 4;
    if (j.includes('sekretaris 2') || j.includes('sek 2')) return 5;
    if (j.includes('wakil sekretaris')) return 6;
    if (j.includes('sekretaris')) return 3;
    if (j.includes('wakil bendahara')) return 8;
    if (j.includes('bendahara')) return 7;
    if (j.includes('bidang')) return 9;
    return 10;
  };

  return [...rows].sort((a, b) => {
    const tA = String(a.tingkat_struktur || 'DPD').toUpperCase();
    const tB = String(b.tingkat_struktur || 'DPD').toUpperCase();
    const isDpdA = tA === 'DPD';
    const isDpdB = tB === 'DPD';
    if (isDpdA !== isDpdB) return isDpdA ? -1 : 1;

    if (isDpdA && isDpdB) {
      const rA = unsurRank[a.unsur] || 99;
      const rB = unsurRank[b.unsur] || 99;
      if (rA !== rB) return rA - rB;
      return Number(a.id) - Number(b.id);
    }

    const pcA = String(a.nama_pc || 'ZZZ').toUpperCase();
    const pcB = String(b.nama_pc || 'ZZZ').toUpperCase();
    if (pcA !== pcB) return pcA.localeCompare(pcB, 'id');

    const levelA = tA === 'PC' ? 0 : 1;
    const levelB = tB === 'PC' ? 0 : 1;
    if (levelA !== levelB) return levelA - levelB;

    if (levelA === 1 && levelB === 1) {
      const uA = Number(a.urutan_pac || 0);
      const uB = Number(b.urutan_pac || 0);
      if (uA !== uB) return uA - uB;
      const pacA = String(a.nama_pac || '').toUpperCase();
      const pacB = String(b.nama_pac || '').toUpperCase();
      if (pacA !== pacB) return pacA.localeCompare(pacB, 'id');
    }

    const jRankA = jabatanPcPacRank(a);
    const jRankB = jabatanPcPacRank(b);
    if (jRankA !== jRankB) return jRankA - jRankB;

    return Number(a.id) - Number(b.id);
  });
}

function normalizeNfcUid(raw) {
  return String(raw || '')
    .replace(/[:\s-]+/g, '')
    .trim()
    .toUpperCase();
}

const anggotaFotoDir = path.join(__dirname, '../public/uploads/anggota');
if (!fs.existsSync(anggotaFotoDir)) {
  fs.mkdirSync(anggotaFotoDir, { recursive: true });
}

const MAX_FOTO_ANGGOTA_BYTES = 100 * 1024; // 100 KB (102.40 Kb)

const uploadFotoAnggota = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, anggotaFotoDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase() || '.jpg';
      cb(null, 'anggota-' + Date.now() + '-' + Math.round(Math.random() * 1e9) + ext);
    }
  }),
  limits: { fileSize: MAX_FOTO_ANGGOTA_BYTES },
  fileFilter: (_req, file, cb) => {
    const allowedExt = /\.(jpe?g|png|webp)$/i;
    const allowedMime = /^image\/(jpeg|png|webp)$/i;
    if (allowedExt.test(path.extname(file.originalname || '')) && allowedMime.test(file.mimetype || '')) {
      return cb(null, true);
    }
    return cb(new Error('Format foto tidak didukung! Gunakan JPG, PNG, atau WEBP maksimal 100 KB (102.40 Kb).'));
  }
}).single('foto_anggota');

function hapusFileFotoAnggota(namaFile) {
  if (!namaFile) return;
  try {
    const safeName = path.basename(String(namaFile));
    const fullPath = path.join(anggotaFotoDir, safeName);
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch (e) {
    console.error('Warning hapusFileFotoAnggota:', e.message);
  }
}

const uploadExcelAnggota = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ext === '.xlsx' || ext === '.xls') {
      return cb(null, true);
    }
    return cb(new Error('Format file tidak didukung! Unggah file Excel (.xlsx).'));
  }
}).single('file_excel');

const UNSUR_ANGGOTA_OPTIONS = [
  'Pembina',
  'Ketua',
  'Wakil Ketua',
  'Sekretaris',
  'Bendahara',
  'Bidang',
  'Anggota'
];

const DAERAH_STANDAR_OPTIONS = [
  'KOTA',
  'BARAT',
  'TIMUR',
  'UTARA',
  'SELATAN',
  'KESAMBEN',
  'MUHAJIR'
];

function resolveAnggotaAccess(user) {
  if (!user) return { isCentral: false, isReadOnly: true, lockedBidangId: -1 };
  const role = String(user.role || '').trim().toLowerCase();
  const jabatan = String(user.jabatan || '').trim().toLowerCase();
  const bidang = String(user.nama_bidang || '').trim().toLowerCase();

  const isSekretaris = role === 'sekretaris' || jabatan.includes('sekretaris') || bidang === 'sekretaris';
  const isCentral = isAdminStrukturalUser(user) || isSekretaris;
  if (isCentral) {
    return { isCentral: true, isReadOnly: false, lockedBidangId: null };
  }

  const userBidangId = parsePositiveInt(user.id_bidang);
  return {
    isCentral: false,
    isReadOnly: false,
    lockedBidangId: userBidangId || -1
  };
}

function parseTanggalKeDate(tglStr) {
  const raw = String(tglStr || '').trim();
  if (!raw) return null;

  const isoMatch = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoMatch) {
    const dt = new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
    return isNaN(dt.getTime()) ? null : dt;
  }

  const slashMatch = raw.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (slashMatch) {
    const part1 = Number(slashMatch[1]);
    const part2 = Number(slashMatch[2]);
    const year = Number(slashMatch[3]);
    const dt = part1 > 12
      ? new Date(year, part2 - 1, part1)
      : (part2 > 12 ? new Date(year, part1 - 1, part2) : new Date(year, part2 - 1, part1));
    return isNaN(dt.getTime()) ? null : dt;
  }
  return null;
}

function hitungUmurDariTanggalLahir(tglStr) {
  const birthDate = parseTanggalKeDate(tglStr);
  if (!birthDate) return null;
  const today = new Date();
  let age = today.getFullYear() - birthDate.getFullYear();
  const mDiff = today.getMonth() - birthDate.getMonth();
  if (mDiff < 0 || (mDiff === 0 && today.getDate() < birthDate.getDate())) {
    age--;
  }
  return age >= 0 && age <= 130 ? age : null;
}

function formatTanggalLahirTampil(tglStr) {
  const raw = String(tglStr || '').trim();
  if (!raw) return '';
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
  }
  return raw;
}

function evaluasiStatusKta(noKta, tglMulai, tglBerakhir) {
  const mulaiTampil = formatTanggalLahirTampil(tglMulai);
  const berakhirTampil = formatTanggalLahirTampil(tglBerakhir);
  const endDt = parseTanggalKeDate(tglBerakhir);

  if (!noKta && !mulaiTampil && !berakhirTampil) {
    return { code: 'kosong', label: 'Belum Diisi', badgeClass: 'bg-secondary', mulaiTampil, berakhirTampil };
  }
  if (!endDt) {
    return { code: 'tanpa_batas', label: 'Tanpa Batas Waktu', badgeClass: 'bg-info text-dark', mulaiTampil, berakhirTampil };
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  endDt.setHours(0, 0, 0, 0);

  const diffDays = Math.floor((endDt.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays < 0) {
    return { code: 'kedaluwarsa', label: 'Kedaluwarsa', badgeClass: 'bg-danger', mulaiTampil, berakhirTampil };
  }
  if (diffDays <= 30) {
    return { code: 'segera_habis', label: `Segera Habis (${diffDays} hr)`, badgeClass: 'bg-warning text-dark', mulaiTampil, berakhirTampil };
  }
  return { code: 'aktif', label: 'Aktif', badgeClass: 'bg-success', mulaiTampil, berakhirTampil };
}

function klasifikasiUnsurJabatan(jabatanText, unsurInput) {
  const cleanUnsur = String(unsurInput || '').trim();
  if (UNSUR_ANGGOTA_OPTIONS.includes(cleanUnsur)) {
    return cleanUnsur;
  }
  const j = String(jabatanText || '').trim().toLowerCase();
  if (!j || j === 'anggota') return 'Anggota';
  if (j.includes('pembina')) return 'Pembina';
  if (j.includes('wakil ketua')) return 'Wakil Ketua';
  if (j.includes('ketua bidang') || j.includes('bidang') || j.includes('bagian')) return 'Bidang';
  if (j.includes('ketua')) return 'Ketua';
  if (j.includes('sekretaris')) return 'Sekretaris';
  if (j.includes('bendahara')) return 'Bendahara';
  return 'Anggota';
}

function normalisasiTeksBidang(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[()[\]{}.,/\-]/g, ' ')
    .replace(/\b(ketua|wakil|sekretaris|bendahara|anggota|pengurus|bidang|dan|serta|urusan|seksi|divisi|pemeliharaan|pemelihara|penegak|ketertiban|keamanan)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function ekstrakSingkatanBidang(namaBidang) {
  const raw = String(namaBidang || '');
  const parenMatches = [];
  const re = /\(([^)]+)\)/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const inside = String(m[1] || '').trim().toLowerCase();
    if (inside) parenMatches.push(inside);
  }
  return parenMatches;
}

function cocokkanBidangDariTeks(bidangList, bidangInput, jabatanInput) {
  if (!Array.isArray(bidangList) || bidangList.length === 0) return null;

  const rawBidang = String(bidangInput || '').trim();
  const rawJabatan = String(jabatanInput || '').trim();

  const matchSetelahBidang = rawJabatan.match(/(?:ketua|wakil|anggota|pengurus)?\s*bidang\s+(.+)$/i);
  const frasaBidangDariJabatan = matchSetelahBidang ? String(matchSetelahBidang[1] || '').trim() : '';

  const kandidatTeks = [];
  if (rawBidang) kandidatTeks.push(rawBidang);
  if (frasaBidangDariJabatan) kandidatTeks.push(frasaBidangDariJabatan);
  if (rawJabatan && !frasaBidangDariJabatan) kandidatTeks.push(rawJabatan);

  for (const kandidat of kandidatTeks) {
    const asId = parsePositiveInt(kandidat);
    if (asId) {
      const byId = bidangList.find(b => Number(b.id) === asId);
      if (byId) return byId.id;
    }

    const lowK = kandidat.toLowerCase().trim();
    if (!lowK) continue;

    const exactB = bidangList.find(b => String(b.nama_bidang || '').trim().toLowerCase() === lowK);
    if (exactB) return exactB.id;

    const cleanCode = lowK.replace(/^(ketua\s+bidang|wakil\s+bidang|anggota\s+bidang|bidang)\s+/i, '').trim();
    const byCode = bidangList.find(b => {
      const codes = ekstrakSingkatanBidang(b.nama_bidang);
      return codes.includes(lowK) || codes.includes(cleanCode);
    });
    if (byCode) return byCode.id;

    const normK = normalisasiTeksBidang(lowK);
    const tokensK = normK ? normK.split(' ').filter(t => t.length >= 3) : [];
    let bestMatch = null;
    let bestScore = 0;

    for (const b of bidangList) {
      const nb = String(b.nama_bidang || '').trim().toLowerCase();
      if (!nb) continue;
      const isRoleLikeBidang = /^(ketua|wakil ketua|sekretaris|bendahara)$/i.test(nb.trim());
      if (frasaBidangDariJabatan && isRoleLikeBidang) continue;

      const codes = ekstrakSingkatanBidang(nb);
      const normDb = normalisasiTeksBidang(nb);

      let score = 0;
      if (nb.includes(lowK) || lowK.includes(nb)) score += 10;
      if (codes.some(c => c.length >= 2 && (lowK.includes(c) || cleanCode.includes(c)))) {
        score += 11;
      }
      if (normK.length >= 3 && normDb && (normDb.includes(normK) || normK.includes(normDb))) {
        score += 9;
      }
      if (tokensK.length > 0 && normDb) {
        const matched = tokensK.filter(tk => normDb.includes(tk) || codes.some(c => c.includes(tk)));
        if (matched.length === tokensK.length) score += 8 + matched.length;
        else if (matched.length > 0) score += matched.length * 3;
      }

      if (score > bestScore) {
        bestScore = score;
        bestMatch = b;
      }
    }

    if (bestMatch && bestScore >= 4) return bestMatch.id;
  }

  return null;
}

function ekstrakTeksSelExcel(cellValue) {
  if (cellValue === null || cellValue === undefined) return '';
  if (cellValue instanceof Date && !isNaN(cellValue.getTime())) {
    const d = String(cellValue.getDate()).padStart(2, '0');
    const m = String(cellValue.getMonth() + 1).padStart(2, '0');
    const y = cellValue.getFullYear();
    return `${y}-${m}-${d}`;
  }
  if (typeof cellValue === 'object') {
    if (Array.isArray(cellValue.richText)) {
      return cellValue.richText.map(t => t.text || '').join('').trim();
    }
    if (cellValue.result !== undefined && cellValue.result !== null) {
      return ekstrakTeksSelExcel(cellValue.result);
    }
    if (cellValue.text !== undefined) {
      return String(cellValue.text).trim();
    }
  }
  return String(cellValue).trim();
}

function formatTanggalExcel(cellValue) {
  if (cellValue === null || cellValue === undefined || cellValue === '') return '';
  if (cellValue instanceof Date && !isNaN(cellValue.getTime())) {
    const d = String(cellValue.getDate()).padStart(2, '0');
    const m = String(cellValue.getMonth() + 1).padStart(2, '0');
    const y = cellValue.getFullYear();
    return `${y}-${m}-${d}`;
  }
  if (typeof cellValue === 'number' && cellValue > 1000 && cellValue < 100000) {
    const utcDays = Math.floor(cellValue - 25569);
    const dt = new Date(utcDays * 86400 * 1000);
    if (!isNaN(dt.getTime())) {
      const d = String(dt.getUTCDate()).padStart(2, '0');
      const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
      const y = dt.getUTCFullYear();
      return `${y}-${m}-${d}`;
    }
  }
  const str = ekstrakTeksSelExcel(cellValue);
  const slashMatch = str.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (slashMatch) {
    const p1 = Number(slashMatch[1]);
    const p2 = Number(slashMatch[2]);
    const y = slashMatch[3];
    let day = p1;
    let month = p2;
    if (p2 > 12 && p1 <= 12) {
      month = p1;
      day = p2;
    }
    return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  return str;
}

async function ambilDaftarBidangLembaga(lembagaId, tahunAktifInt) {
  let bidangs = await Bidang.findAll({
    where: { lembagaId, tahun: tahunAktifInt },
    order: [['id', 'ASC']],
    raw: true
  });
  if (!bidangs || bidangs.length === 0) {
    bidangs = await Bidang.findAll({
      where: { lembagaId },
      order: [['tahun', 'DESC'], ['id', 'ASC']],
      raw: true
    });
  }
  return bidangs || [];
}

router.get('/anggota', isLoggedIn, async (req, res) => {
  try {
    await ensureAnggotaTable();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    if (!lembagaId) {
      return res.redirect('/lembaga-admin');
    }

    const access = resolveAnggotaAccess(user);
    if (access.lockedBidangId === -1) {
      req.session.error_msg = 'Akun bidang Anda belum terhubung ke unit bidang mana pun.';
      return res.redirect('/lembaga-admin');
    }
    const pengaturan = await getCachedPengaturan();
    const tahunAktifInt = getTahunAktifInt(pengaturan, req);
    const lembagaData = await Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES });
    const isSenkom = isSenkomLembaga(lembagaData);
    const isLdii = isLdiiLembaga(lembagaData) && access.isCentral;

    const semuaBidang = await ambilDaftarBidangLembaga(lembagaId, tahunAktifInt);
    const baseWhere = { lembagaId };
    const kordaMode = isKordaUser(user, lembagaId);
    const wilayahKordaAktif = kordaMode ? resolveWilayahKordaUser(user) : "";
    if (kordaMode) {
      if (wilayahKordaAktif) {
        baseWhere.korda = wilayahKordaAktif;
      }
    } else if (access.lockedBidangId !== null) {
      baseWhere.bidangId = access.lockedBidangId;
    }

    const qFilter = String(req.query.q || '').trim();
    const daerahFilter = String(req.query.daerah || req.query.korda || 'all').trim();
    const unsurFilter = String(req.query.unsur || 'all').trim();
    const bidangFilter = String(req.query.bidangId || 'all').trim();
    const tingkatFilter = isLdii ? String(req.query.tingkat || 'all').trim() : 'all';
    const pcFilter = isLdii ? String(req.query.pc || 'all').trim().toUpperCase() : 'all';
    const ktaStatusFilter = isSenkom ? String(req.query.ktaStatus || 'all').trim() : 'all';

    const filteredWhere = { ...baseWhere };
    if (daerahFilter && daerahFilter !== 'all') {
      filteredWhere.korda = daerahFilter;
    }
    if (unsurFilter && unsurFilter !== 'all') {
      if (isLdii && unsurFilter === 'PC_PAC') {
        filteredWhere.tingkat_struktur = { [Op.in]: ['PC', 'PAC'] };
      } else {
        filteredWhere.unsur = unsurFilter;
      }
    }
    if (isLdii && tingkatFilter && tingkatFilter !== 'all') {
      if (tingkatFilter === 'PC_PAC') {
        filteredWhere.tingkat_struktur = { [Op.in]: ['PC', 'PAC'] };
      } else {
        filteredWhere.tingkat_struktur = tingkatFilter;
      }
    }
    if (isLdii && pcFilter && pcFilter !== 'ALL') {
      filteredWhere.nama_pc = pcFilter;
    }
    if (access.lockedBidangId === null && bidangFilter && bidangFilter !== 'all') {
      if (bidangFilter === 'none') {
        filteredWhere.bidangId = null;
      } else {
        const bId = parsePositiveInt(bidangFilter);
        if (bId) filteredWhere.bidangId = bId;
      }
    }
    if (qFilter) {
      const searchClauses = [
        { nama_lengkap: { [Op.iLike]: `%${qFilter}%` } },
        { nfc_id: { [Op.iLike]: `%${qFilter}%` } },
        { nik: { [Op.iLike]: `%${qFilter}%` } },
        { jabatan: { [Op.iLike]: `%${qFilter}%` } },
        { no_hp: { [Op.iLike]: `%${qFilter}%` } },
        { no_anggota: { [Op.iLike]: `%${qFilter}%` } },
          { no_kta: { [Op.iLike]: `%${qFilter}%` } },
        { alamat: { [Op.iLike]: `%${qFilter}%` } }
      ];
      if (isSenkom) {
        searchClauses.push(
          { no_kta: { [Op.iLike]: `%${qFilter}%` } },
          { callsign: { [Op.iLike]: `%${qFilter}%` } },
          { callsign_nas: { [Op.iLike]: `%${qFilter}%` } }
        );
      }
      if (isLdii) {
        searchClauses.push(
          { nama_pc: { [Op.iLike]: `%${qFilter}%` } },
          { nama_pac: { [Op.iLike]: `%${qFilter}%` } }
        );
      }
      filteredWhere[Op.or] = searchClauses;
    }

    const [semuaAnggotaScope, daftarAnggotaRaw] = await Promise.all([
      Anggota.findAll({
        where: baseWhere,
        attributes: ['id', 'unsur', 'korda', 'bidangId', 'tingkat_struktur', 'nama_pc', 'nama_pac', 'no_kta', 'kta_tanggal_mulai', 'kta_tanggal_berakhir'],
        raw: true
      }),
      Anggota.findAll({
        where: filteredWhere,
        include: [{ model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'], required: false }],
        order: [['id', 'ASC']]
      })
    ]);

    let daftarAnggota = urutkanAnggotaDenganPcPac(
      daftarAnggotaRaw.map(row => {
        const plain = row.get ? row.get({ plain: true }) : row;
        plain.umurHitung = hitungUmurDariTanggalLahir(plain.tanggal_lahir);
        plain.tanggalLahirTampil = formatTanggalLahirTampil(plain.tanggal_lahir);
        plain.ktaInfo = isSenkom
          ? evaluasiStatusKta(plain.no_kta, plain.kta_tanggal_mulai, plain.kta_tanggal_berakhir)
          : null;
        return plain;
      }),
      isLdii
    );

    if (isSenkom && ktaStatusFilter && ktaStatusFilter !== 'all') {
      daftarAnggota = daftarAnggota.filter(item => item.ktaInfo && item.ktaInfo.code === ktaStatusFilter);
    }

    const ringkasan = {
      total: semuaAnggotaScope.length,
      pembina: semuaAnggotaScope.filter(a => a.unsur === 'Pembina').length,
      pimpinan: semuaAnggotaScope.filter(a => a.unsur === 'Ketua' || a.unsur === 'Wakil Ketua').length,
      sekben: semuaAnggotaScope.filter(a => a.unsur === 'Sekretaris' || a.unsur === 'Bendahara').length,
      bidang: semuaAnggotaScope.filter(a => a.unsur === 'Bidang').length,
      anggota: semuaAnggotaScope.filter(a => a.unsur === 'Anggota').length
    };

    const daerahSet = new Set(DAERAH_STANDAR_OPTIONS);
    const pcSet = new Set();
    semuaAnggotaScope.forEach(a => {
      const d = String(a.korda || '').trim().toUpperCase();
      if (d) daerahSet.add(d);
      const p = String(a.nama_pc || '').trim().toUpperCase();
      if (p) pcSet.add(p);
    });

    const success_msg = req.session.success_msg || null;
    const error_msg = req.session.error_msg || null;
    delete req.session.success_msg;
    delete req.session.error_msg;

    return res.render('daftar_anggota', {
      pengaturan,
      userSession: user,
      lembagaData,
      isSenkom,
      isLdii,
      access,
      semuaBidang,
      daftarAnggota,
      ringkasan,
      daftarDaerah: Array.from(daerahSet),
      daftarPc: Array.from(pcSet).sort((x, y) => x.localeCompare(y, 'id')),
      unsurOptions: UNSUR_ANGGOTA_OPTIONS,
      qFilter,
      daerahFilter,
      unsurFilter,
      bidangFilter,
      tingkatFilter,
      pcFilter,
      ktaStatusFilter,
      success_msg,
      error_msg
    });
  } catch (err) {
    console.error('Error GET /lembaga-admin/anggota:', err);
    return res.status(500).send('Terjadi kesalahan saat memuat Daftar Anggota: ' + err.message);
  }
});

router.post('/anggota/tambah', isLoggedIn, (req, res) => {
  uploadFotoAnggota(req, res, async (uploadErr) => {
    try {
      if (uploadErr) {
        req.session.error_msg = uploadErr.code === 'LIMIT_FILE_SIZE'
          ? 'Ukuran foto melebihi batas maksimal 100 KB (102.40 Kb).'
          : uploadErr.message;
        return res.redirect('/lembaga-admin/anggota');
      }

      await ensureAnggotaTable();
      const user = req.session.user;
      const lembagaId = getActiveLembagaId(user);
      const access = resolveAnggotaAccess(user);

      if (!lembagaId || access.isReadOnly || access.lockedBidangId === -1) {
        if (req.file) hapusFileFotoAnggota(req.file.filename);
        req.session.error_msg = 'Akses ditolak. Akun Anda tidak memiliki izin menambah data anggota.';
        return res.redirect('/lembaga-admin/anggota');
      }

      const lembagaData = await Lembaga.findByPk(lembagaId, { attributes: ['id', 'nama_organisasi'] });
      const isSenkom = isSenkomLembaga(lembagaData);
      const isLdii = isLdiiLembaga(lembagaData);

      const nama_lengkap = String(req.body.nama_lengkap || '').trim();
      if (!nama_lengkap) {
        if (req.file) hapusFileFotoAnggota(req.file.filename);
        req.session.error_msg = 'Nama lengkap anggota wajib diisi!';
        return res.redirect('/lembaga-admin/anggota');
      }

      let targetBidangId = null;
      if (access.lockedBidangId !== null) {
        targetBidangId = access.lockedBidangId;
      } else if (req.body.bidangId) {
        const parsedB = parsePositiveInt(req.body.bidangId);
        if (parsedB) {
          const cekB = await Bidang.findOne({ where: { id: parsedB, lembagaId } });
          if (cekB) targetBidangId = cekB.id;
        }
      }

      const jabatanInput = String(req.body.jabatan || '').trim();
      const unsur = access.lockedBidangId !== null
        ? 'Bidang'
        : klasifikasiUnsurJabatan(jabatanInput, req.body.unsur);

      const daerahVal = String(req.body.daerah || req.body.korda || '').trim().toUpperCase() || null;
      const nfcIdClean = normalizeNfcUid(req.body.nfc_id);

      if (nfcIdClean) {
        const dupNfc = await Anggota.findOne({
          where: { lembagaId, nfc_id: nfcIdClean }
        });
        if (dupNfc) {
          if (req.file) hapusFileFotoAnggota(req.file.filename);
          req.session.error_msg = `ID NFC "${nfcIdClean}" sudah terdaftar pada anggota "${dupNfc.nama_lengkap}".`;
          return res.redirect('/lembaga-admin/anggota');
        }
      }

      const tingkatStruktur = (isLdii && access.isCentral)
        ? (['DPD', 'PC', 'PAC'].includes(String(req.body.tingkat_struktur || '').toUpperCase()) ? String(req.body.tingkat_struktur).toUpperCase() : 'DPD')
        : 'DPD';
      const namaPcVal = (isLdii && (tingkatStruktur === 'PC' || tingkatStruktur === 'PAC'))
        ? (normalisasiNamaWilayahLdii(req.body.nama_pc, /^PC\s+/i) || null)
        : null;
      const namaPacVal = (isLdii && tingkatStruktur === 'PAC')
        ? (normalisasiNamaWilayahLdii(req.body.nama_pac, /^PAC\s+/i) || null)
        : null;
      const urutanPacVal = (isLdii && tingkatStruktur === 'PAC')
        ? (parseInt(req.body.urutan_pac || '0', 10) || 0)
        : 0;

      await Anggota.create({
        lembagaId,
        bidangId: targetBidangId,
        unsur,
        tingkat_struktur: tingkatStruktur,
        nama_pc: namaPcVal,
        nama_pac: namaPacVal,
        urutan_pac: urutanPacVal,
        no_anggota: String(req.body.no_anggota || '').trim() || null,
        nfc_id: nfcIdClean || null,
        nfc_updated_at: nfcIdClean ? new Date() : null,
        no_kta: isSenkom ? (String(req.body.no_kta || '').trim().toUpperCase() || null) : null,
        kta_tanggal_mulai: isSenkom ? (String(req.body.kta_tanggal_mulai || '').trim() || null) : null,
        kta_tanggal_berakhir: isSenkom ? (String(req.body.kta_tanggal_berakhir || '').trim() || null) : null,
        nama_lengkap,
        foto: req.file ? req.file.filename : null,
        korda: daerahVal,
        nik: String(req.body.nik || '').replace(/\s+/g, '').trim() || null,
        tempat_lahir: String(req.body.tempat_lahir || '').trim() || null,
        tanggal_lahir: String(req.body.tanggal_lahir || '').trim() || null,
        golongan_darah: String(req.body.golongan_darah || '').trim().toUpperCase() || null,
        jabatan: jabatanInput || unsur,
        callsign: isSenkom ? (String(req.body.callsign || '').trim() || null) : null,
        callsign_nas: isSenkom ? (String(req.body.callsign_nas || '').trim().toUpperCase() || null) : null,
        no_hp: String(req.body.no_hp || '').trim() || null,
        alamat: String(req.body.alamat || '').trim() || null
      });

      req.session.success_msg = `Data anggota "${nama_lengkap}" berhasil ditambahkan.`;
      return res.redirect('/lembaga-admin/anggota');
    } catch (err) {
      if (req.file) hapusFileFotoAnggota(req.file.filename);
      console.error('Error POST /lembaga-admin/anggota/tambah:', err);
      req.session.error_msg = 'Gagal menyimpan data anggota: ' + err.message;
      return res.redirect('/lembaga-admin/anggota');
    }
  });
});

router.post('/anggota/edit/:id', isLoggedIn, (req, res) => {
  uploadFotoAnggota(req, res, async (uploadErr) => {
    try {
      if (uploadErr) {
        req.session.error_msg = uploadErr.code === 'LIMIT_FILE_SIZE'
          ? 'Ukuran foto melebihi batas maksimal 100 KB (102.40 Kb).'
          : uploadErr.message;
        return res.redirect('/lembaga-admin/anggota');
      }

      await ensureAnggotaTable();
      const user = req.session.user;
      const lembagaId = getActiveLembagaId(user);
      const access = resolveAnggotaAccess(user);
      const anggotaId = parsePositiveInt(req.params.id);

      if (!lembagaId || !anggotaId || access.isReadOnly || access.lockedBidangId === -1) {
        if (req.file) hapusFileFotoAnggota(req.file.filename);
        req.session.error_msg = 'Akses ditolak.';
        return res.redirect('/lembaga-admin/anggota');
      }

      const lembagaData = await Lembaga.findByPk(lembagaId, { attributes: ['id', 'nama_organisasi'] });
      const isSenkom = isSenkomLembaga(lembagaData);
      const isLdii = isLdiiLembaga(lembagaData);

      const whereFind = { id: anggotaId, lembagaId };
      if (access.lockedBidangId !== null) {
        whereFind.bidangId = access.lockedBidangId;
      }

      const item = await Anggota.findOne({ where: whereFind });
      if (!item) {
        if (req.file) hapusFileFotoAnggota(req.file.filename);
        req.session.error_msg = 'Data anggota tidak ditemukan atau berada di luar wewenang bidang Anda.';
        return res.redirect('/lembaga-admin/anggota');
      }

      const nama_lengkap = String(req.body.nama_lengkap || '').trim();
      if (!nama_lengkap) {
        if (req.file) hapusFileFotoAnggota(req.file.filename);
        req.session.error_msg = 'Nama lengkap wajib diisi.';
        return res.redirect('/lembaga-admin/anggota');
      }

      let targetBidangId = item.bidangId;
      if (access.lockedBidangId !== null) {
        targetBidangId = access.lockedBidangId;
      } else if (req.body.bidangId === '' || req.body.bidangId === 'none') {
        targetBidangId = null;
      } else if (req.body.bidangId) {
        const parsedB = parsePositiveInt(req.body.bidangId);
        if (parsedB) {
          const cekB = await Bidang.findOne({ where: { id: parsedB, lembagaId } });
          if (cekB) targetBidangId = cekB.id;
        }
      }

      const jabatanInput = String(req.body.jabatan || '').trim();
      const unsur = access.lockedBidangId !== null
        ? 'Bidang'
        : klasifikasiUnsurJabatan(jabatanInput, req.body.unsur);

      let fotoBaru = item.foto;
      if (req.file) {
        if (item.foto) hapusFileFotoAnggota(item.foto);
        fotoBaru = req.file.filename;
      } else if (req.body.hapus_foto === '1') {
        if (item.foto) hapusFileFotoAnggota(item.foto);
        fotoBaru = null;
      }

      const daerahVal = String(req.body.daerah || req.body.korda || '').trim().toUpperCase() || null;
      const nfcIdClean = normalizeNfcUid(req.body.nfc_id);

      if (nfcIdClean) {
        const dupNfc = await Anggota.findOne({
          where: { lembagaId, nfc_id: nfcIdClean, id: { [Op.ne]: item.id } }
        });
        if (dupNfc) {
          if (req.file) hapusFileFotoAnggota(req.file.filename);
          req.session.error_msg = `ID NFC "${nfcIdClean}" sudah digunakan oleh anggota "${dupNfc.nama_lengkap}".`;
          return res.redirect('/lembaga-admin/anggota');
        }
      }

      const nfcBerubah = (nfcIdClean || null) !== (item.nfc_id || null);

      const tingkatStruktur = isLdii
        ? (['DPD', 'PC', 'PAC'].includes(String(req.body.tingkat_struktur || '').toUpperCase()) ? String(req.body.tingkat_struktur).toUpperCase() : (item.tingkat_struktur || 'DPD'))
        : (item.tingkat_struktur || 'DPD');
      const namaPcVal = (isLdii && (tingkatStruktur === 'PC' || tingkatStruktur === 'PAC'))
        ? (normalisasiNamaWilayahLdii(req.body.nama_pc, /^PC\s+/i) || null)
        : null;
      const namaPacVal = (isLdii && tingkatStruktur === 'PAC')
        ? (normalisasiNamaWilayahLdii(req.body.nama_pac, /^PAC\s+/i) || null)
        : null;
      const urutanPacVal = (isLdii && tingkatStruktur === 'PAC')
        ? (parseInt(req.body.urutan_pac || '0', 10) || 0)
        : 0;

      await item.update({
        bidangId: targetBidangId,
        unsur,
        tingkat_struktur: tingkatStruktur,
        nama_pc: namaPcVal,
        nama_pac: namaPacVal,
        urutan_pac: urutanPacVal,
        no_anggota: String(req.body.no_anggota || '').trim() || null,
        nfc_id: nfcIdClean || null,
        nfc_updated_at: nfcBerubah ? (nfcIdClean ? new Date() : null) : item.nfc_updated_at,
        no_kta: isSenkom ? (String(req.body.no_kta || '').trim().toUpperCase() || null) : null,
        kta_tanggal_mulai: isSenkom ? (String(req.body.kta_tanggal_mulai || '').trim() || null) : null,
        kta_tanggal_berakhir: isSenkom ? (String(req.body.kta_tanggal_berakhir || '').trim() || null) : null,
        nama_lengkap,
        foto: fotoBaru,
        korda: daerahVal,
        nik: String(req.body.nik || '').replace(/\s+/g, '').trim() || null,
        tempat_lahir: String(req.body.tempat_lahir || '').trim() || null,
        tanggal_lahir: String(req.body.tanggal_lahir || '').trim() || null,
        golongan_darah: String(req.body.golongan_darah || '').trim().toUpperCase() || null,
        jabatan: jabatanInput || unsur,
        callsign: isSenkom ? (String(req.body.callsign || '').trim() || null) : null,
        callsign_nas: isSenkom ? (String(req.body.callsign_nas || '').trim().toUpperCase() || null) : null,
        no_hp: String(req.body.no_hp || '').trim() || null,
        alamat: String(req.body.alamat || '').trim() || null
      });

      req.session.success_msg = `Data anggota "${nama_lengkap}" berhasil diperbarui.`;
      return res.redirect('/lembaga-admin/anggota');
    } catch (err) {
      if (req.file) hapusFileFotoAnggota(req.file.filename);
      console.error('Error POST /lembaga-admin/anggota/edit:', err);
      req.session.error_msg = 'Gagal memperbarui data anggota: ' + err.message;
      return res.redirect('/lembaga-admin/anggota');
    }
  });
});

router.post('/anggota/hapus/:id', isLoggedIn, async (req, res) => {
  try {
    await ensureAnggotaTable();
    await ensureAnggotaStatusColumn();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);
    const anggotaId = parsePositiveInt(req.params.id);
    const roleLower = String((user && user.role) || "").toLowerCase();
    const isKordaUser = roleLower === "korda";
    const canPermanentDelete = Boolean(access && access.isCentral) && !isKordaUser;

    if (!lembagaId || !anggotaId || access.isReadOnly || access.lockedBidangId === -1) {
      req.session.error_msg = 'Akses ditolak.';
      return res.redirect('/lembaga-admin/anggota');
    }

    const whereFind = { id: anggotaId, lembagaId };
    if (access.lockedBidangId !== null) {
      whereFind.bidangId = access.lockedBidangId;
    }

    const item = await Anggota.findOne({ where: whereFind });
    if (!item) {
      req.session.error_msg = 'Data anggota tidak ditemukan.';
      return res.redirect('/lembaga-admin/anggota');
    }

    const nama = item.nama_lengkap;
    if (isKordaUser) {
      await item.update({ status_aktif: false });
      req.session.success_msg = `Data anggota "${nama}" berhasil dinonaktifkan.`;
      return res.redirect('/lembaga-admin/anggota');
    }

    if (!canPermanentDelete) {
      req.session.error_msg = 'Penghapusan permanen hanya diizinkan untuk Admin Lembaga atau Sekretaris.';
      return res.redirect('/lembaga-admin/anggota');
    }

    if (item.foto) hapusFileFotoAnggota(item.foto);
    await item.destroy();
    req.session.success_msg = `Data anggota "${nama}" berhasil dihapus permanen.`;
    return res.redirect('/lembaga-admin/anggota');
  } catch (err) {
    console.error('Error POST /lembaga-admin/anggota/hapus:', err);
    req.session.error_msg = 'Gagal memproses data anggota: ' + err.message;
    return res.redirect('/lembaga-admin/anggota');
  }
});

router.post('/anggota/bulk-action', isLoggedIn, async (req, res) => {
  try {
    await ensureAnggotaTable();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);

    await ensureAnggotaStatusColumn();
    const roleLowerBulk = String((user && user.role) || "").toLowerCase();
    const isKordaBulk = roleLowerBulk === "korda";
    if (!lembagaId || (!access.isCentral && !isKordaBulk)) {
      req.session.error_msg = 'Akses ditolak. Pengelolaan kesatuan PC & PAC hanya tersedia untuk Admin dan Sekretaris.';
      return res.redirect('/lembaga-admin/anggota');
    }

    const rawIds = Array.isArray(req.body.selected_ids)
      ? req.body.selected_ids
      : (req.body.selected_ids ? String(req.body.selected_ids).split(',') : []);
    const ids = Array.from(new Set(rawIds.map(v => parsePositiveInt(v)).filter(Boolean)));

    if (ids.length === 0) {
      req.session.error_msg = 'Pilih minimal satu anggota melalui checklist terlebih dahulu.';
      return res.redirect('/lembaga-admin/anggota');
    }

    const whereTarget = { id: ids, lembagaId };
    if (access.lockedBidangId !== null) {
      whereTarget.bidangId = access.lockedBidangId;
    }

    const bulkType = String(req.body.bulk_type || '').trim();
    if (bulkType === 'hapus') {
      const itemsToDelete = await Anggota.findAll({ where: whereTarget, attributes: ['id', 'foto'], raw: true });
      itemsToDelete.forEach(it => { if (it.foto) hapusFileFotoAnggota(it.foto); });
      const deleted = await Anggota.destroy({ where: whereTarget });
      req.session.success_msg = `${deleted} data anggota tercentang berhasil dihapus.`;
    } else if (bulkType === 'set_bidang' && access.lockedBidangId === null) {
      const valBidang = String(req.body.bulk_bidangId || '').trim();
      let newBidangId = null;
      if (valBidang && valBidang !== 'none') {
        const parsedB = parsePositiveInt(valBidang);
        if (parsedB) {
          const cekB = await Bidang.findOne({ where: { id: parsedB, lembagaId } });
          if (cekB) newBidangId = cekB.id;
        }
      }
      const [updated] = await Anggota.update({ bidangId: newBidangId }, { where: whereTarget });
      req.session.success_msg = `Penugasan bidang untuk ${updated} anggota tercentang berhasil diperbarui.`;
    } else if (bulkType === 'set_daerah' || bulkType === 'set_korda') {
      const newDaerah = String(req.body.bulk_daerah || req.body.bulk_korda || '').trim().toUpperCase() || null;
      const [updated] = await Anggota.update({ korda: newDaerah }, { where: whereTarget });
      req.session.success_msg = `Daerah untuk ${updated} anggota tercentang berhasil diubah menjadi "${newDaerah || '-'}".`;
    } else if (bulkType === 'set_unsur' && access.lockedBidangId === null) {
      const newUnsur = klasifikasiUnsurJabatan('', req.body.bulk_unsur);
      const [updated] = await Anggota.update({ unsur: newUnsur }, { where: whereTarget });
      req.session.success_msg = `Unsur jabatan untuk ${updated} anggota tercentang berhasil diubah menjadi "${newUnsur}".`;
    } else {
      req.session.error_msg = 'Aksi checklist tidak dikenali atau tidak diizinkan.';
    }

    return res.redirect('/lembaga-admin/anggota');
  } catch (err) {
    console.error('Error POST /lembaga-admin/anggota/bulk-action:', err);
    req.session.error_msg = 'Gagal memproses aksi checklist: ' + err.message;
    return res.redirect('/lembaga-admin/anggota');
  }
});

router.get('/anggota/template-excel', isLoggedIn, async (req, res) => {
  try {
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);
    if (!lembagaId || !access.isCentral) {
      req.session.error_msg = 'Akses ditolak. Template dan Import/Export Excel hanya tersedia untuk Admin dan Sekretaris.';
      return res.redirect('/lembaga-admin/anggota');
    }
    const lembaga = await Lembaga.findByPk(lembagaId, { attributes: ['nama_organisasi'] });
    const isSenkom = isSenkomLembaga(lembaga);
    const isLdii = isLdiiLembaga(lembaga);

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Template Anggota');

    const headers = isSenkom
      ? [
          'NO', 'NAMA', 'ID NFC', 'NO. KTA', 'TANGGAL MULAI KTA', 'TANGGAL BERAKHIR KTA',
          'DAERAH', 'NIK', 'TEMPAT LAHIR', 'TANGGAL LAHIR', 'GOL DARAH',
          'JABATAN', 'BIDANG', 'Callsign', 'Callsignnas', 'NO. TELP/HP', 'ALAMAT'
        ]
      : (isLdii
          ? [
              'NO', 'NAMA', 'TINGKAT', 'PC (KECAMATAN)', 'PAC (DESA)', 'DAERAH', 'NIK',
              'TEMPAT LAHIR', 'TANGGAL LAHIR', 'GOL DARAH',
              'JABATAN', 'BIDANG', 'NO. TELP/HP', 'ALAMAT'
            ]
          : [
              'NO', 'NAMA', 'ID NFC', 'DAERAH', 'NIK',
              'TEMPAT LAHIR', 'TANGGAL LAHIR', 'GOL DARAH',
              'JABATAN', 'BIDANG', 'NO. TELP/HP', 'ALAMAT'
            ]);

    const headerRow = ws.addRow(headers);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
    headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
    headerRow.height = 24;

    if (isSenkom) {
      ws.addRow([
        '001', 'Contoh Nama Pengurus', '04A1B2C3D4', 'KTA-00234-16', '11/06/2024', '11/06/2027',
        'KOTA', '3517010101800001', 'Jombang', '20/10/1977', 'O',
        'Wakil Ketua', '', '03.02 C', 'S16AKB', '081252414414', 'Ds. Glagahan Kec. Perak Kab. Jombang'
      ]);
      ws.columns = [
        { width: 9 }, { width: 32 }, { width: 16 }, { width: 18 }, { width: 18 }, { width: 20 },
        { width: 14 }, { width: 20 }, { width: 16 }, { width: 15 }, { width: 11 },
        { width: 38 }, { width: 28 }, { width: 12 }, { width: 14 }, { width: 17 }, { width: 42 }
      ];
    } else if (isLdii) {
      ws.addRow([
        '001', 'Drs. Contoh Pengurus DPD', 'DPD', '', '', 'KOTA', '3517010101800001',
        'Jombang', '20/10/1977', 'O', 'Ketua', '', '081252414414', 'Jombang'
      ]);
      ws.addRow([
        '002', 'Contoh Ketua PC Perak', 'PC', 'PERAK', '', 'BARAT', '',
        '', '', '', 'Ketua PC PERAK', '', '085700000001', 'Kec. Perak'
      ]);
      ws.addRow([
        '003', 'Contoh Sekretaris PC Perak', 'PC', 'PERAK', '', 'BARAT', '',
        '', '', '', 'Sekretaris PC PERAK', '', '085700000002', 'Kec. Perak'
      ]);
      ws.addRow([
        '004', 'Contoh Ketua PAC Glagahan', 'PAC', 'PERAK', 'GLAGAHAN', 'BARAT', '',
        '', '', '', 'Ketua PAC GLAGAHAN', '', '085700000003', 'Ds. Glagahan Kec. Perak'
      ]);
      ws.columns = [
        { width: 8 }, { width: 30 }, { width: 12 }, { width: 18 }, { width: 18 }, { width: 14 }, { width: 20 },
        { width: 16 }, { width: 15 }, { width: 11 }, { width: 28 }, { width: 24 }, { width: 17 }, { width: 36 }
      ];
    } else {
      ws.addRow([
        '001', 'Contoh Nama Pengurus', '04A1B2C3D4', 'KOTA', '3517010101800001',
        'Jombang', '20/10/1977', 'O',
        'Wakil Ketua', '', '081252414414', 'Ds. Glagahan Kec. Perak Kab. Jombang'
      ]);
      ws.columns = [
        { width: 9 }, { width: 32 }, { width: 16 }, { width: 14 }, { width: 20 },
        { width: 16 }, { width: 15 }, { width: 11 }, { width: 38 }, { width: 28 },
        { width: 17 }, { width: 42 }
      ];
    }

    const namaFile = `Template_Import_Anggota_${String((lembaga && lembaga.nama_organisasi) || 'Lembaga').replace(/[^a-zA-Z0-9]+/g, '_')}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${namaFile}"`);
    await wb.xlsx.write(res);
    return res.end();
  } catch (err) {
    console.error('Error GET /lembaga-admin/anggota/template-excel:', err);
    return res.status(500).send('Gagal membuat template Excel: ' + err.message);
  }
});

router.get('/anggota/export-excel', isLoggedIn, async (req, res) => {
  try {
    await ensureAnggotaTable();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    if (!lembagaId) return res.redirect('/lembaga-admin/anggota');

    const access = resolveAnggotaAccess(user);
    if (!access.isCentral) {
      req.session.error_msg = 'Akses ditolak. Fitur Export Excel hanya tersedia untuk Admin dan Sekretaris.';
      return res.redirect('/lembaga-admin/anggota');
    }
    const lembaga = await Lembaga.findByPk(lembagaId, { attributes: ['nama_organisasi'] });
    const isSenkom = isSenkomLembaga(lembaga);

    const whereExport = { lembagaId };
    const idsRaw = String(req.query.ids || '').trim();
    if (idsRaw) {
      const selectedIds = idsRaw.split(',').map(v => parsePositiveInt(v)).filter(Boolean);
      if (selectedIds.length > 0) {
        whereExport.id = selectedIds;
      }
    } else {
      const daerahFilter = String(req.query.daerah || req.query.korda || 'all').trim();
      const unsurFilter = String(req.query.unsur || 'all').trim();
      const bidangFilter = String(req.query.bidangId || 'all').trim();
      const qFilter = String(req.query.q || '').trim();

      if (daerahFilter && daerahFilter !== 'all') whereExport.korda = daerahFilter;
      if (unsurFilter && unsurFilter !== 'all') whereExport.unsur = unsurFilter;
      if (bidangFilter && bidangFilter !== 'all') {
        if (bidangFilter === 'none') whereExport.bidangId = null;
        else {
          const bId = parsePositiveInt(bidangFilter);
          if (bId) whereExport.bidangId = bId;
        }
      }
      if (qFilter) {
        const searchClauses = [
          { nama_lengkap: { [Op.iLike]: `%${qFilter}%` } },
          { nik: { [Op.iLike]: `%${qFilter}%` } },
          { jabatan: { [Op.iLike]: `%${qFilter}%` } },
          { no_hp: { [Op.iLike]: `%${qFilter}%` } }
        ];
        if (isSenkom) {
          searchClauses.push(
            { no_kta: { [Op.iLike]: `%${qFilter}%` } },
            { callsign: { [Op.iLike]: `%${qFilter}%` } },
            { callsign_nas: { [Op.iLike]: `%${qFilter}%` } }
          );
        }
        whereExport[Op.or] = searchClauses;
      }
    }

    const rows = await Anggota.findAll({
      where: whereExport,
      include: [{ model: Bidang, as: 'Bidang', attributes: ['nama_bidang'], required: false }],
      order: [['id', 'ASC']]
    });

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Daftar Anggota');

    const headers = isSenkom
      ? [
          'NO', 'NAMA', 'ID NFC', 'NO. KTA', 'TANGGAL MULAI KTA', 'TANGGAL BERAKHIR KTA', 'STATUS KTA',
          'DAERAH', 'NIK', 'TEMPAT LAHIR', 'TANGGAL LAHIR', 'UMUR (THN)', 'GOL DARAH',
          'JABATAN', 'BIDANG', 'Callsign', 'Callsignnas', 'NO. TELP/HP', 'ALAMAT'
        ]
      : [
          'NO', 'NAMA', 'ID NFC', 'DAERAH', 'NIK',
          'TEMPAT LAHIR', 'TANGGAL LAHIR', 'UMUR (THN)', 'GOL DARAH',
          'JABATAN', 'BIDANG', 'NO. TELP/HP', 'ALAMAT'
        ];

    const headerRow = ws.addRow(headers);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF334155' } };
    headerRow.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    headerRow.height = 26;

    const daerahColorMap = {
      MUHAJIR: 'FFF472B6',
      KOTA: 'FF38BDF8',
      TIMUR: 'FF4ADE80',
      BARAT: 'FFE7D3B0',
      SELATAN: 'FFFB923C',
      KESAMBEN: 'FFFACC15',
      UTARA: 'FFA78BFA'
    };

    const daerahColIdx = isSenkom ? 8 : 4;

    rows.forEach((item, idx) => {
      const umur = hitungUmurDariTanggalLahir(item.tanggal_lahir);
      const ktaStatus = isSenkom
        ? evaluasiStatusKta(item.no_kta, item.kta_tanggal_mulai, item.kta_tanggal_berakhir)
        : null;

      const rowValues = isSenkom
        ? [
            item.no_anggota || String(idx + 1),
            item.nama_lengkap || '',
            item.nfc_id || '',
            item.no_kta || '',
            formatTanggalLahirTampil(item.kta_tanggal_mulai) || '',
            formatTanggalLahirTampil(item.kta_tanggal_berakhir) || '',
            ktaStatus ? ktaStatus.label : '',
            item.korda || '',
            item.nik || '',
            item.tempat_lahir || '',
            formatTanggalLahirTampil(item.tanggal_lahir) || '',
            umur !== null ? umur : '',
            item.golongan_darah || '',
            item.jabatan || item.unsur || '',
            item.Bidang ? item.Bidang.nama_bidang : '',
            item.callsign || '',
            item.callsign_nas || '',
            item.no_hp || '',
            item.alamat || ''
          ]
        : [
            item.no_anggota || String(idx + 1),
            item.nama_lengkap || '',
            item.nfc_id || '',
            item.korda || '',
            item.nik || '',
            item.tempat_lahir || '',
            formatTanggalLahirTampil(item.tanggal_lahir) || '',
            umur !== null ? umur : '',
            item.golongan_darah || '',
            item.jabatan || item.unsur || '',
            item.Bidang ? item.Bidang.nama_bidang : '',
            item.no_hp || '',
            item.alamat || ''
          ];

      const r = ws.addRow(rowValues);
      r.eachCell((cell) => {
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
        };
        cell.alignment = { vertical: 'middle' };
      });
      const daerahUpper = String(item.korda || '').trim().toUpperCase();
      if (daerahColorMap[daerahUpper]) {
        const dCell = r.getCell(daerahColIdx);
        dCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: daerahColorMap[daerahUpper] } };
        dCell.font = { bold: true };
      }
    });

    ws.columns = isSenkom
      ? [
          { width: 9 }, { width: 32 }, { width: 16 }, { width: 18 }, { width: 18 }, { width: 20 }, { width: 18 },
          { width: 14 }, { width: 20 }, { width: 16 }, { width: 15 }, { width: 12 }, { width: 11 },
          { width: 38 }, { width: 28 }, { width: 12 }, { width: 14 }, { width: 17 }, { width: 44 }
        ]
      : [
          { width: 9 }, { width: 32 }, { width: 16 }, { width: 14 }, { width: 20 },
          { width: 16 }, { width: 15 }, { width: 12 }, { width: 11 }, { width: 38 },
          { width: 28 }, { width: 17 }, { width: 44 }
        ];

    const namaFile = `Daftar_Anggota_${String((lembaga && lembaga.nama_organisasi) || 'Lembaga').replace(/[^a-zA-Z0-9]+/g, '_')}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${namaFile}"`);
    await wb.xlsx.write(res);
    return res.end();
  } catch (err) {
    console.error('Error GET /lembaga-admin/anggota/export-excel:', err);
    return res.status(500).send('Gagal mengekspor data ke Excel: ' + err.message);
  }
});

router.post('/anggota/import-excel', isLoggedIn, (req, res) => {
  uploadExcelAnggota(req, res, async (uploadErr) => {
    try {
      if (uploadErr) {
        req.session.error_msg = uploadErr.message;
        return res.redirect('/lembaga-admin/anggota');
      }

      await ensureAnggotaTable();
      const user = req.session.user;
      const lembagaId = getActiveLembagaId(user);
      const access = resolveAnggotaAccess(user);

      if (!lembagaId || !access.isCentral) {
        req.session.error_msg = 'Akses ditolak. Fitur Import Excel hanya tersedia untuk Admin dan Sekretaris.';
        return res.redirect('/lembaga-admin/anggota');
      }

      if (!req.file || !req.file.buffer) {
        req.session.error_msg = 'Pilih file Excel (.xlsx) terlebih dahulu sebelum mengimpor.';
        return res.redirect('/lembaga-admin/anggota');
      }

      const lembagaData = await Lembaga.findByPk(lembagaId, { attributes: ['id', 'nama_organisasi'] });
      const isSenkom = isSenkomLembaga(lembagaData);

      const pengaturan = await getCachedPengaturan();
      const tahunAktifInt = getTahunAktifInt(pengaturan, req);
      const semuaBidang = await ambilDaftarBidangLembaga(lembagaId, tahunAktifInt);
      const modeUpdateDuplikat = String(req.body.mode_duplikat || 'update').trim() === 'update';

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(req.file.buffer);
      const ws = wb.worksheets[0];
      if (!ws) {
        req.session.error_msg = 'Sheet pertama pada file Excel kosong.';
        return res.redirect('/lembaga-admin/anggota');
      }

      let headerRowNum = 1;
      const colMap = {};
      ws.eachRow((row, rowNumber) => {
        if (Object.keys(colMap).length > 0) return;
        const tempMap = {};
        row.eachCell((cell, colNumber) => {
          const h = ekstrakTeksSelExcel(cell.value).toLowerCase().replace(/\s+/g, ' ').trim();
          if (h === 'no' || h === 'no anggota' || h === 'no.') tempMap.no = colNumber;
          else if (h === 'nama' || h === 'nama lengkap') tempMap.nama = colNumber;
          else if (h.includes('nfc')) tempMap.nfc_id = colNumber;
          else if (h.includes('kta') && !h.includes('mulai') && !h.includes('berakhir') && !h.includes('status')) tempMap.no_kta = colNumber;
          else if (h.includes('mulai')) tempMap.kta_mulai = colNumber;
          else if (h.includes('berakhir')) tempMap.kta_berakhir = colNumber;
          else if (h === 'daerah' || h === 'korda') tempMap.daerah = colNumber;
          else if (h === 'nik') tempMap.nik = colNumber;
          else if (h.includes('tempat') && h.includes('lahir')) tempMap.tempat_lahir = colNumber;
          else if (h.includes('tanggal') && h.includes('lahir')) tempMap.tanggal_lahir = colNumber;
          else if (h === 'tempat') tempMap.tempat_lahir = colNumber;
          else if (h.includes('gol') && h.includes('darah')) tempMap.gol_darah = colNumber;
          else if (h === 'jabatan') tempMap.jabatan = colNumber;
          else if (h === 'bidang') tempMap.bidang = colNumber;
          else if (h === 'callsign') tempMap.callsign = colNumber;
          else if (h.includes('callsignnas') || h.includes('callsign nas')) tempMap.callsign_nas = colNumber;
          else if (h.includes('telp') || h.includes('hp')) tempMap.no_hp = colNumber;
          else if (h === 'alamat') tempMap.alamat = colNumber;
        });
        if (tempMap.nama) {
          headerRowNum = rowNumber;
          Object.assign(colMap, tempMap);
        }
      });

      if (!colMap.nama) {
        req.session.error_msg = 'Kolom "NAMA" tidak ditemukan di file Excel. Pastikan menggunakan format kolom yang sesuai.';
        return res.redirect('/lembaga-admin/anggota');
      }

      let jumlahBaru = 0;
      let jumlahUpdate = 0;

      for (let rIdx = headerRowNum + 1; rIdx <= ws.rowCount; rIdx++) {
        const row = ws.getRow(rIdx);
        const nama = ekstrakTeksSelExcel(row.getCell(colMap.nama).value);
        if (!nama || nama.toLowerCase() === 'nama') continue;

        const noAnggota = colMap.no ? ekstrakTeksSelExcel(row.getCell(colMap.no).value) : '';
        const nfcIdExcel = colMap.nfc_id ? normalizeNfcUid(ekstrakTeksSelExcel(row.getCell(colMap.nfc_id).value)) : '';
        const noKta = (isSenkom && colMap.no_kta) ? ekstrakTeksSelExcel(row.getCell(colMap.no_kta).value).toUpperCase() : '';
        const ktaMulai = (isSenkom && colMap.kta_mulai) ? formatTanggalExcel(row.getCell(colMap.kta_mulai).value) : '';
        const ktaBerakhir = (isSenkom && colMap.kta_berakhir) ? formatTanggalExcel(row.getCell(colMap.kta_berakhir).value) : '';
        const daerahVal = colMap.daerah ? ekstrakTeksSelExcel(row.getCell(colMap.daerah).value).toUpperCase() : '';
        const nikRaw = colMap.nik ? ekstrakTeksSelExcel(row.getCell(colMap.nik).value).replace(/\s+/g, '') : '';
        const tempatLahir = colMap.tempat_lahir ? ekstrakTeksSelExcel(row.getCell(colMap.tempat_lahir).value) : '';
        const tanggalLahir = colMap.tanggal_lahir ? formatTanggalExcel(row.getCell(colMap.tanggal_lahir).value) : '';
        const golDarah = colMap.gol_darah ? ekstrakTeksSelExcel(row.getCell(colMap.gol_darah).value).toUpperCase() : '';
        const jabatanVal = colMap.jabatan ? ekstrakTeksSelExcel(row.getCell(colMap.jabatan).value) : '';
        const bidangExcelVal = colMap.bidang ? ekstrakTeksSelExcel(row.getCell(colMap.bidang).value) : '';
        const callsignVal = (isSenkom && colMap.callsign) ? ekstrakTeksSelExcel(row.getCell(colMap.callsign).value) : '';
        const callsignNasVal = (isSenkom && colMap.callsign_nas) ? ekstrakTeksSelExcel(row.getCell(colMap.callsign_nas).value).toUpperCase() : '';
        const noHpVal = colMap.no_hp ? ekstrakTeksSelExcel(row.getCell(colMap.no_hp).value) : '';
        const alamatVal = colMap.alamat ? ekstrakTeksSelExcel(row.getCell(colMap.alamat).value) : '';

        const targetBidangId = cocokkanBidangDariTeks(semuaBidang, bidangExcelVal, jabatanVal);
        const unsurVal = klasifikasiUnsurJabatan(jabatanVal, '');

        const payload = {
          lembagaId,
          bidangId: targetBidangId,
          unsur: unsurVal,
          no_anggota: noAnggota || null,
          ...(nfcIdExcel ? { nfc_id: nfcIdExcel, nfc_updated_at: new Date() } : {}),
          no_kta: isSenkom ? (noKta || null) : null,
          kta_tanggal_mulai: isSenkom ? (ktaMulai || null) : null,
          kta_tanggal_berakhir: isSenkom ? (ktaBerakhir || null) : null,
          nama_lengkap: nama,
          korda: daerahVal || null,
          nik: nikRaw || null,
          tempat_lahir: tempatLahir || null,
          tanggal_lahir: tanggalLahir || null,
          golongan_darah: golDarah || null,
          jabatan: jabatanVal || unsurVal,
          callsign: isSenkom ? (callsignVal || null) : null,
          callsign_nas: isSenkom ? (callsignNasVal || null) : null,
          no_hp: noHpVal || null,
          alamat: alamatVal || null
        };

        let existing = null;
        if (modeUpdateDuplikat) {
          const normalizedNama = String(nama || "").trim().toLowerCase().replace(/\s+/g, " ");
          const normalizedJabatan = String(jabatanVal || "").trim().toLowerCase().replace(/\s+/g, " ");

          if (nikRaw) {
            existing = await Anggota.findOne({
              where: { lembagaId, nik: nikRaw },
              order: [["id", "ASC"]]
            });
          }

          if (!existing && isSenkom && noKta) {
            existing = await Anggota.findOne({
              where: { lembagaId, no_kta: noKta },
              order: [["id", "ASC"]]
            });
          }

          if (!existing && normalizedNama) {
            const kandidatNama = await Anggota.findAll({
              where: {
                lembagaId,
                [Op.and]: [
                  Sequelize.where(
                    Sequelize.fn("LOWER", Sequelize.fn("TRIM", Sequelize.col("nama_lengkap"))),
                    normalizedNama
                  )
                ]
              },
              order: [["id", "ASC"]]
            });

            if (kandidatNama.length === 1) {
              existing = kandidatNama[0];
            } else if (kandidatNama.length > 1) {
              existing =
                kandidatNama.find(item => {
                  const jDb = String(item.jabatan || "").trim().toLowerCase().replace(/\s+/g, " ");
                  return normalizedJabatan && jDb === normalizedJabatan;
                }) || kandidatNama[0];
            }
          }
        }

        if (existing) {
          const updatePayload = {
            nama_lengkap: nama,
            korda: daerahVal ? daerahVal : existing.korda,
            nik: nikRaw ? nikRaw : existing.nik,
            tempat_lahir: tempatLahir ? tempatLahir : existing.tempat_lahir,
            tanggal_lahir: tanggalLahir ? tanggalLahir : existing.tanggal_lahir,
            golongan_darah: golDarah ? golDarah : existing.golongan_darah,
            no_hp: noHpVal ? noHpVal : existing.no_hp,
            alamat: alamatVal ? alamatVal : existing.alamat,
            bidangId: bidangExcelVal ? targetBidangId : existing.bidangId,
            unsur: jabatanVal ? unsurVal : existing.unsur,
            jabatan: jabatanVal ? jabatanVal : existing.jabatan
          };
          if (noAnggota && existing.no_anggota) {
            updatePayload.no_anggota = noAnggota;
          }
          if (nfcIdExcel) {
            updatePayload.nfc_id = nfcIdExcel;
            updatePayload.nfc_updated_at = new Date();
          }
          if (isSenkom) {
            if (noKta) updatePayload.no_kta = noKta;
            if (ktaMulai) updatePayload.kta_tanggal_mulai = ktaMulai;
            if (ktaBerakhir) updatePayload.kta_tanggal_berakhir = ktaBerakhir;
            if (callsignVal) updatePayload.callsign = callsignVal;
            if (callsignNasVal) updatePayload.callsign_nas = callsignNasVal;
          }
          await existing.update(updatePayload);
          jumlahUpdate += 1;
        } else {
          await Anggota.create(payload);
          jumlahBaru += 1;
        }
      }

      req.session.success_msg = `Import Excel selesai: ${jumlahBaru} data baru ditambahkan, ${jumlahUpdate} data diperbarui.`;
      return res.redirect('/lembaga-admin/anggota');
    } catch (err) {
      console.error('Error POST /lembaga-admin/anggota/import-excel:', err);
      req.session.error_msg = 'Gagal mengimpor file Excel: ' + err.message;
      return res.redirect('/lembaga-admin/anggota');
    }
  });
});

// =========================================================================
// SUB-MENU MANAJEMEN ANGGOTA: PRESENSI KEGIATAN, SMARTCARD & LAPORAN REKAP
// =========================================================================
let presensiTablesReady = false;
async function ensurePresensiTables() {
  if (presensiTablesReady) return;
  await ensureAnggotaTable();
  const qi = Lembaga.sequelize.getQueryInterface();
  const { DataTypes } = require('sequelize');

  try {
    const lembagaCols = await qi.describeTable('Lembagas');
    if (!lembagaCols.smartcard_bg_depan) await qi.addColumn('Lembagas', 'smartcard_bg_depan', { type: DataTypes.STRING, allowNull: true });
    if (!lembagaCols.smartcard_bg_belakang) await qi.addColumn('Lembagas', 'smartcard_bg_belakang', { type: DataTypes.STRING, allowNull: true });
    if (!lembagaCols.smartcard_orientasi) await qi.addColumn('Lembagas', 'smartcard_orientasi', { type: DataTypes.STRING, allowNull: false, defaultValue: 'portrait' });
    if (!lembagaCols.smartcard_kode_tipe) await qi.addColumn('Lembagas', 'smartcard_kode_tipe', { type: DataTypes.STRING, allowNull: false, defaultValue: 'qr' });
    if (!lembagaCols.smartcard_warna_utama) await qi.addColumn('Lembagas', 'smartcard_warna_utama', { type: DataTypes.STRING, allowNull: false, defaultValue: '#1e3a8a' });
    if (!lembagaCols.smartcard_warna_teks) await qi.addColumn('Lembagas', 'smartcard_warna_teks', { type: DataTypes.STRING, allowNull: false, defaultValue: '#0f172a' });
  } catch (e) {
    console.warn('Info kolom Lembagas:', e.message);
  }

  if (KegiatanPresensi) await KegiatanPresensi.sync();
  if (PresensiDetail) {
    await PresensiDetail.sync();
    try {
      const detCols = await qi.describeTable('PresensiDetails');
      if (!detCols.mesin_kode) {
        await qi.addColumn('PresensiDetails', 'mesin_kode', { type: DataTypes.STRING, allowNull: true });
      }
    } catch (e) {
      console.warn('Info kolom PresensiDetails:', e.message);
    }
  }
  if (MesinPresensi) await MesinPresensi.sync();
  presensiTablesReady = true;
}

const smartcardTemplateDir = path.join(__dirname, '../public/uploads/smartcard');
if (!fs.existsSync(smartcardTemplateDir)) {
  fs.mkdirSync(smartcardTemplateDir, { recursive: true });
}

const uploadSmartcardDesain = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, smartcardTemplateDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase() || '.png';
      cb(null, 'sc-tpl-' + Date.now() + '-' + Math.round(Math.random() * 1e9) + ext);
    }
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const okExt = /\.(jpe?g|png|webp)$/i.test(path.extname(file.originalname || ''));
    const okMime = /^image\/(jpeg|png|webp)$/i.test(file.mimetype || '');
    if (okExt && okMime) return cb(null, true);
    return cb(new Error('Format template desain tidak valid! Gunakan PNG, JPG, atau WEBP maksimal 2 MB.'));
  }
}).fields([
  { name: 'bg_depan', maxCount: 1 },
  { name: 'bg_belakang', maxCount: 1 }
]);

function hapusFileTemplateSmartcard(namaFile) {
  if (!namaFile) return;
  try {
    const p = path.join(smartcardTemplateDir, path.basename(String(namaFile)));
    if (fs.existsSync(p)) fs.unlinkSync(p);
  } catch (e) {
    console.warn('Warning hapusFileTemplateSmartcard:', e.message);
  }
}

const JENIS_KEGIATAN_OPTIONS = [
  'Musyawarah',
  'Konsolidasi',
  'Rapat Pengurus',
  'Pelatihan / Diklat',
  'Kegiatan Rutin',
  'Lainnya'
];

function buatKodeQrAnggota(lembagaId, anggotaId) {
  return `ANG-${Number(lembagaId)}-${Number(anggotaId)}`;
}

function formatJamWib(dateObj) {
  if (!dateObj) return '-';
  const d = new Date(dateObj);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function bangunFilterPesertaKegiatan(lembagaId, access, kegiatan) {
  const wherePeserta = { lembagaId };
  if (access.lockedBidangId !== null) {
    wherePeserta.bidangId = access.lockedBidangId;
  } else if (kegiatan && kegiatan.bidangId) {
    wherePeserta.bidangId = kegiatan.bidangId;
  }

  if (kegiatan) {
    const tUnsur = String(kegiatan.target_unsur || 'Semua').trim();
    if (tUnsur && tUnsur !== 'Semua') {
      if (tUnsur === 'Pimpinan') {
        wherePeserta.unsur = { [Op.in]: ['Ketua', 'Wakil Ketua', 'Sekretaris', 'Bendahara', 'Wakil Sekretaris', 'Wakil Bendahara'] };
      } else if (tUnsur === 'Pengurus Inti & Bidang') {
        wherePeserta.unsur = { [Op.in]: ['Pembina', 'Ketua', 'Wakil Ketua', 'Sekretaris', 'Bendahara', 'Wakil Sekretaris', 'Wakil Bendahara', 'Bidang'] };
      } else {
        wherePeserta.unsur = tUnsur;
      }
    }

    const tDaerah = String(kegiatan.target_daerah || 'Semua').trim();
    if (tDaerah && tDaerah !== 'Semua') {
      wherePeserta.korda = tDaerah.toUpperCase();
    }
  }
  return wherePeserta;
}

// --- ENDPOINT KESATUAN ENTRI & UPDATE PC + PAC (KHUSUS LDII) ---
router.get('/anggota/pc-pac/detail', isLoggedIn, async (req, res) => {
  try {
    await ensureAnggotaTable();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    if (!lembagaId) return res.status(401).json({ ok: false, message: 'Sesi tidak valid.' });

    const namaPc = normalisasiNamaWilayahLdii(req.query.pc, /^PC\s+/i);
    if (!namaPc) {
      return res.json({ ok: true, pc: null, pacs: [] });
    }

    const rows = await Anggota.findAll({
      where: {
        lembagaId,
        nama_pc: namaPc,
        tingkat_struktur: { [Op.in]: ['PC', 'PAC'] }
      },
      order: [['id', 'ASC']],
      raw: true
    });

    const sorted = urutkanAnggotaDenganPcPac(rows, true);
    const pcRows = sorted.filter(r => String(r.tingkat_struktur).toUpperCase() === 'PC');
    const pacRows = sorted.filter(r => String(r.tingkat_struktur).toUpperCase() === 'PAC');

    const pcKetua = pcRows.find(r => String(r.jabatan || r.unsur).toLowerCase().includes('ketua') && !String(r.jabatan || '').toLowerCase().includes('wakil')) || pcRows[0] || null;
    const pcSekretaris = pcRows.find(r => {
      const s = String(r.jabatan || r.unsur).toLowerCase();
      return s.includes('sekretaris') && !s.includes('1') && !s.includes('2') && !s.includes('wakil');
    }) || null;
    const pcSekretaris1 = pcRows.find(r => {
      const s = String(r.jabatan || r.unsur).toLowerCase();
      return s.includes('sekretaris 1') || s.includes('sek 1');
    }) || null;
    const pcSekretaris2 = pcRows.find(r => {
      const s = String(r.jabatan || r.unsur).toLowerCase();
      return s.includes('sekretaris 2') || s.includes('sek 2');
    }) || null;
    const pcBendahara = pcRows.find(r => {
      const s = String(r.jabatan || r.unsur).toLowerCase();
      return s.includes('bendahara') && !s.includes('wakil');
    }) || null;
    const pcBidangs = pcRows.filter(r => String(r.jabatan || r.unsur).toLowerCase().includes('bidang')).map(r => {
      const rawJab = String(r.jabatan || '');
      const matchBidang = rawJab.match(/^Bidangs+(.+?)s+PCs+/i);
      return {
        ...r,
        nama_bidang_pc: matchBidang ? matchBidang[1].trim() : rawJab
      };
    });

    const pacGroupedMap = new Map();
    pacRows.forEach(r => {
      const pacKey = normalisasiNamaWilayahLdii(r.nama_pac, /^PAC\s+/i) || 'TANPA_NAMA';
      if (!pacGroupedMap.has(pacKey)) {
        pacGroupedMap.set(pacKey, {
          nama_pac: pacKey,
          urutan_pac: Number(r.urutan_pac || 0),
          ketua: null,
          sekretaris: null,
          bendahara: null,
          bidangs: []
        });
      }
      const grp = pacGroupedMap.get(pacKey);
      const jabLow = String(r.jabatan || r.unsur || '').toLowerCase();
      if (jabLow.includes('bidang')) {
        const rawJab = String(r.jabatan || '');
        const matchBidang = rawJab.match(/^Bidang\s+(.+?)\s+PAC\s+/i);
        grp.bidangs.push({
          ...r,
          nama_bidang_pac: matchBidang ? matchBidang[1].trim() : rawJab
        });
      } else if (jabLow.includes('bendahara')) {
        if (!grp.bendahara) grp.bendahara = r;
      } else if (jabLow.includes('sekretaris')) {
        if (!grp.sekretaris) grp.sekretaris = r;
      } else if (jabLow.includes('ketua')) {
        if (!grp.ketua) grp.ketua = r;
      } else if (!grp.ketua) {
        grp.ketua = r;
      } else if (!grp.sekretaris) {
        grp.sekretaris = r;
      }
    });

    const pacs = Array.from(pacGroupedMap.values()).sort((a, b) => (a.urutan_pac - b.urutan_pac));
    const daerahPc = (pcKetua && pcKetua.korda) || (pcSekretaris && pcSekretaris.korda) || (pacRows[0] && pacRows[0].korda) || '';

    return res.json({
      ok: true,
      nama_pc: namaPc,
      daerah: daerahPc,
      pc: {
        ketua: pcKetua,
        sekretaris: pcSekretaris,
        sekretaris1: pcSekretaris1,
        sekretaris2: pcSekretaris2,
        bendahara: pcBendahara,
        bidangs: pcBidangs
      },
      pacs
    });
  } catch (err) {
    console.error('Error GET /anggota/pc-pac/detail:', err);
    return res.status(500).json({ ok: false, message: err.message });
  }
});

router.post('/anggota/pc-pac/simpan', isLoggedIn, async (req, res) => {
  try {
    await ensureAnggotaTable();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);

    if (!lembagaId || access.isReadOnly || access.lockedBidangId === -1) {
      req.session.error_msg = 'Akses ditolak.';
      return res.redirect('/lembaga-admin/anggota');
    }

    const lembagaData = await Lembaga.findByPk(lembagaId, { attributes: ['id', 'nama_organisasi'] });
    if (!isLdiiLembaga(lembagaData)) {
      req.session.error_msg = 'Fitur kesatuan PC & PAC hanya berlaku untuk lembaga LDII.';
      return res.redirect('/lembaga-admin/anggota');
    }

    const namaPc = normalisasiNamaWilayahLdii(req.body.nama_pc, /^PC\s+/i);
    if (!namaPc) {
      req.session.error_msg = 'Nama PC (Kecamatan) wajib diisi!';
      return res.redirect('/lembaga-admin/anggota');
    }

    const daerahVal = String(req.body.daerah || '').trim().toUpperCase() || null;
    const targetBidangId = access.lockedBidangId !== null ? access.lockedBidangId : null;

    async function upsertPengurusWilayah({ existingId, unsur, jabatan, nama, noHp, nik, tingkat, namaPac, urutanPac }) {
      const cleanNama = String(nama || '').trim();
      const cleanHp = String(noHp || '').trim() || null;
      const cleanNik = String(nik || '').replace(/\s+/g, '').trim() || null;
      const parsedExistingId = parsePositiveInt(existingId);

      if (!cleanNama) {
        if (parsedExistingId) {
          await Anggota.destroy({ where: { id: parsedExistingId, lembagaId } });
        }
        return 0;
      }

      const payload = {
        lembagaId,
        bidangId: targetBidangId,
        unsur,
        tingkat_struktur: tingkat,
        nama_pc: namaPc,
        nama_pac: namaPac || null,
        urutan_pac: urutanPac || 0,
        nama_lengkap: cleanNama,
        korda: daerahVal,
        nik: cleanNik,
        jabatan,
        no_hp: cleanHp
      };

      if (parsedExistingId) {
        const found = await Anggota.findOne({ where: { id: parsedExistingId, lembagaId } });
        if (found) {
          await found.update(payload);
          return 1;
        }
      }

      const existingSameRole = await Anggota.findOne({
        where: {
          lembagaId,
          tingkat_struktur: tingkat,
          nama_pc: namaPc,
          nama_pac: namaPac || null,
          unsur
        }
      });
      if (existingSameRole) {
        await existingSameRole.update(payload);
        return 1;
      }

      await Anggota.create(payload);
      return 1;
    }

    let totalSaved = 0;

    // 1. Simpan Pengurus PC (1. Ketua & 2. Sekretaris)
    totalSaved += await upsertPengurusWilayah({
      existingId: req.body.pc_ketua_id,
      unsur: 'Ketua',
      jabatan: `Ketua PC ${namaPc}`,
      nama: req.body.pc_ketua_nama,
      noHp: req.body.pc_ketua_hp,
      nik: req.body.pc_ketua_nik,
      tingkat: 'PC',
      namaPac: null,
      urutanPac: 0
    });

    totalSaved += await upsertPengurusWilayah({
      existingId: req.body.pc_sekretaris_id,
      unsur: 'Sekretaris',
      jabatan: `Sekretaris PC ${namaPc}`,
      nama: req.body.pc_sekretaris_nama,
      noHp: req.body.pc_sekretaris_hp,
      nik: req.body.pc_sekretaris_nik,
      tingkat: 'PC',
      namaPac: null,
      urutanPac: 0
    });

    totalSaved += await upsertPengurusWilayah({
      existingId: req.body.pc_sekretaris1_id,
      unsur: 'Sekretaris',
      jabatan: `Sekretaris 1 PC ${namaPc}`,
      nama: req.body.pc_sekretaris1_nama,
      noHp: req.body.pc_sekretaris1_hp,
      nik: null,
      tingkat: 'PC',
      namaPac: null,
      urutanPac: 0
    });

    totalSaved += await upsertPengurusWilayah({
      existingId: req.body.pc_sekretaris2_id,
      unsur: 'Sekretaris',
      jabatan: `Sekretaris 2 PC ${namaPc}`,
      nama: req.body.pc_sekretaris2_nama,
      noHp: req.body.pc_sekretaris2_hp,
      nik: null,
      tingkat: 'PC',
      namaPac: null,
      urutanPac: 0
    });

    totalSaved += await upsertPengurusWilayah({
      existingId: req.body.pc_bendahara_id,
      unsur: 'Bendahara',
      jabatan: `Bendahara PC ${namaPc}`,
      nama: req.body.pc_bendahara_nama,
      noHp: req.body.pc_bendahara_hp,
      nik: null,
      tingkat: 'PC',
      namaPac: null,
      urutanPac: 0
    });

    const pcBidangIdList = Array.isArray(req.body.pc_bidang_id) ? req.body.pc_bidang_id : (req.body.pc_bidang_id ? [req.body.pc_bidang_id] : []);
    const pcBidangNamaList = Array.isArray(req.body.pc_bidang_nama) ? req.body.pc_bidang_nama : (req.body.pc_bidang_nama ? [req.body.pc_bidang_nama] : []);
    const pcBidangPengurusList = Array.isArray(req.body.pc_bidang_pengurus) ? req.body.pc_bidang_pengurus : (req.body.pc_bidang_pengurus ? [req.body.pc_bidang_pengurus] : []);
    const pcBidangHpList = Array.isArray(req.body.pc_bidang_hp) ? req.body.pc_bidang_hp : (req.body.pc_bidang_hp ? [req.body.pc_bidang_hp] : []);

    for (let b = 0; b < pcBidangPengurusList.length; b++) {
      const namaBidangPc = String(pcBidangNamaList[b] || '').trim();
      const namaPengurusBidang = String(pcBidangPengurusList[b] || '').trim();
      const bidExistingId = parsePositiveInt(pcBidangIdList[b]);

      if (!namaPengurusBidang) {
        if (bidExistingId) {
          await Anggota.destroy({ where: { id: bidExistingId, lembagaId } });
        }
        continue;
      }

      const labelBidang = namaBidangPc || 'Umum';
      const payloadBidangPc = {
        lembagaId,
        bidangId: targetBidangId,
        unsur: 'Bidang',
        tingkat_struktur: 'PC',
        nama_pc: namaPc,
        nama_pac: null,
        urutan_pac: 0,
        nama_lengkap: namaPengurusBidang,
        korda: daerahVal,
        jabatan: `Bidang ${labelBidang} PC ${namaPc}`,
        no_hp: String(pcBidangHpList[b] || '').trim() || null
      };

      if (bidExistingId) {
        const foundB = await Anggota.findOne({ where: { id: bidExistingId, lembagaId } });
        if (foundB) {
          await foundB.update(payloadBidangPc);
          totalSaved += 1;
          continue;
        }
      }
      await Anggota.create(payloadBidangPc);
      totalSaved += 1;
    }

    // 2. Simpan Berurutan Seluruh PAC di Bawah PC Tersebut (1. Ketua & 2. Sekretaris per PAC)
    const pacNamaList = Array.isArray(req.body.pac_nama) ? req.body.pac_nama : (req.body.pac_nama ? [req.body.pac_nama] : []);
    const pacKetuaIdList = Array.isArray(req.body.pac_ketua_id) ? req.body.pac_ketua_id : [req.body.pac_ketua_id];
    const pacKetuaNamaList = Array.isArray(req.body.pac_ketua_nama) ? req.body.pac_ketua_nama : [req.body.pac_ketua_nama];
    const pacKetuaHpList = Array.isArray(req.body.pac_ketua_hp) ? req.body.pac_ketua_hp : [req.body.pac_ketua_hp];
    const pacSekIdList = Array.isArray(req.body.pac_sekretaris_id) ? req.body.pac_sekretaris_id : [req.body.pac_sekretaris_id];
    const pacSekNamaList = Array.isArray(req.body.pac_sekretaris_nama) ? req.body.pac_sekretaris_nama : [req.body.pac_sekretaris_nama];
    const pacSekHpList = Array.isArray(req.body.pac_sekretaris_hp) ? req.body.pac_sekretaris_hp : [req.body.pac_sekretaris_hp];

    let urutanCounter = 0;
    for (let i = 0; i < pacNamaList.length; i++) {
      const pacNama = normalisasiNamaWilayahLdii(pacNamaList[i], /^PAC\s+/i);
      if (!pacNama) continue;
      urutanCounter += 1;

      totalSaved += await upsertPengurusWilayah({
        existingId: pacKetuaIdList[i],
        unsur: 'Ketua',
        jabatan: `Ketua PAC ${pacNama}`,
        nama: pacKetuaNamaList[i],
        noHp: pacKetuaHpList[i],
        nik: null,
        tingkat: 'PAC',
        namaPac: pacNama,
        urutanPac: urutanCounter
      });

      totalSaved += await upsertPengurusWilayah({
        existingId: pacSekIdList[i],
        unsur: 'Sekretaris',
        jabatan: `Sekretaris PAC ${pacNama}`,
        nama: pacSekNamaList[i],
        noHp: pacSekHpList[i],
        nik: null,
        tingkat: 'PAC',
        namaPac: pacNama,
        urutanPac: urutanCounter
      });

      const pacBendIdVal = Array.isArray(req.body.pac_bendahara_id) ? req.body.pac_bendahara_id[i] : req.body.pac_bendahara_id;
      const pacBendNamaVal = Array.isArray(req.body.pac_bendahara_nama) ? req.body.pac_bendahara_nama[i] : req.body.pac_bendahara_nama;
      const pacBendHpVal = Array.isArray(req.body.pac_bendahara_hp) ? req.body.pac_bendahara_hp[i] : req.body.pac_bendahara_hp;

      totalSaved += await upsertPengurusWilayah({
        existingId: pacBendIdVal,
        unsur: 'Bendahara',
        jabatan: `Bendahara PAC ${pacNama}`,
        nama: pacBendNamaVal,
        noHp: pacBendHpVal,
        nik: null,
        tingkat: 'PAC',
        namaPac: pacNama,
        urutanPac: urutanCounter
      });

      const rawBidangJsonList = Array.isArray(req.body.pac_bidangs_json) ? req.body.pac_bidangs_json : (req.body.pac_bidangs_json ? [req.body.pac_bidangs_json] : []);
      let parsedBidangsPac = [];
      try {
        const rawJsonStr = rawBidangJsonList[i] || '[]';
        const arr = JSON.parse(rawJsonStr);
        if (Array.isArray(arr)) parsedBidangsPac = arr;
      } catch (_e) {
        parsedBidangsPac = [];
      }

      for (let pb = 0; pb < parsedBidangsPac.length; pb++) {
        const bItem = parsedBidangsPac[pb] || {};
        const namaBidangPac = String(bItem.nama_bidang || '').trim();
        const namaPengurusPac = String(bItem.nama_pengurus || '').trim();
        const hpPengurusPac = String(bItem.no_hp || '').trim() || null;
        const pbExistingId = parsePositiveInt(bItem.id);

        if (!namaPengurusPac) {
          if (pbExistingId) {
            await Anggota.destroy({ where: { id: pbExistingId, lembagaId } });
          }
          continue;
        }

        const labelBidangPac = namaBidangPac || 'Umum';
        const payloadBidangPac = {
          lembagaId,
          bidangId: targetBidangId,
          unsur: 'Bidang',
          tingkat_struktur: 'PAC',
          nama_pc: namaPc,
          nama_pac: pacNama,
          urutan_pac: urutanCounter,
          nama_lengkap: namaPengurusPac,
          korda: daerahVal,
          jabatan: `Bidang ${labelBidangPac} PAC ${pacNama}`,
          no_hp: hpPengurusPac
        };

        if (pbExistingId) {
          const foundPb = await Anggota.findOne({ where: { id: pbExistingId, lembagaId } });
          if (foundPb) {
            await foundPb.update(payloadBidangPac);
            totalSaved += 1;
            continue;
          }
        }
        await Anggota.create(payloadBidangPac);
        totalSaved += 1;
      }
    }

    req.session.success_msg = `Kesatuan PC ${namaPc} beserta ${urutanCounter} PAC di bawahnya (${totalSaved} pengurus) berhasil disimpan secara berurutan.`;
    return res.redirect(`/lembaga-admin/anggota?pc=${encodeURIComponent(namaPc)}`);
  } catch (err) {
    console.error('Error POST /anggota/pc-pac/simpan:', err);
    req.session.error_msg = 'Gagal menyimpan kesatuan PC & PAC: ' + err.message;
    return res.redirect('/lembaga-admin/anggota');
  }
});

// --- ENDPOINT DAFTAR / UPDATE ID NFC (TERMASUK SAAT CETAK ULANG KARTU) ---
router.post('/anggota/:id/update-nfc', isLoggedIn, async (req, res) => {
  try {
    await ensureAnggotaTable();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);
    const anggotaId = parsePositiveInt(req.params.id);

    if (!lembagaId || !anggotaId || access.isReadOnly || access.lockedBidangId === -1) {
      return res.status(403).json({ ok: false, message: 'Akses ditolak.' });
    }

    const whereFind = { id: anggotaId, lembagaId };
    if (access.lockedBidangId !== null) {
      whereFind.bidangId = access.lockedBidangId;
    }

    const item = await Anggota.findOne({ where: whereFind });
    if (!item) {
      return res.status(404).json({ ok: false, message: 'Data anggota tidak ditemukan.' });
    }

    const aksi = String(req.body.aksi || 'simpan').trim();
    if (aksi === 'hapus') {
      await item.update({ nfc_id: null, nfc_updated_at: new Date() });
      return res.json({
        ok: true,
        message: `ID NFC untuk ${item.nama_lengkap} berhasil dilepas.`,
        nfc_id: '',
        jumlah_cetak_kartu: Number(item.jumlah_cetak_kartu || 0)
      });
    }

    const nfcIdClean = normalizeNfcUid(req.body.nfc_id);
    if (!nfcIdClean || nfcIdClean.length < 4) {
      return res.status(400).json({ ok: false, message: 'ID NFC tidak valid. Tempelkan kartu NFC ke reader atau masukkan minimal 4 karakter UID.' });
    }

    const dupNfc = await Anggota.findOne({
      where: { lembagaId, nfc_id: nfcIdClean, id: { [Op.ne]: item.id } }
    });
    if (dupNfc) {
      return res.status(409).json({
        ok: false,
        message: `Kartu NFC (${nfcIdClean}) sudah terdaftar atas nama "${dupNfc.nama_lengkap}".`
      });
    }

    const isReprint = req.body.is_reprint === true || req.body.is_reprint === 'true' || req.body.is_reprint === '1';
    const nextCetakCount = Number(item.jumlah_cetak_kartu || 0) + (isReprint ? 1 : (item.jumlah_cetak_kartu ? 0 : 1));
    const nfcLama = item.nfc_id || null;

    await item.update({
      nfc_id: nfcIdClean,
      nfc_updated_at: new Date(),
      jumlah_cetak_kartu: nextCetakCount
    });

    const ketAksi = nfcLama && nfcLama !== nfcIdClean
      ? `ID NFC diperbarui dari ${nfcLama} menjadi ${nfcIdClean}`
      : `ID NFC ${nfcIdClean} berhasil didaftarkan`;

    return res.json({
      ok: true,
      message: `${ketAksi} untuk ${item.nama_lengkap}.`,
      nfc_id: nfcIdClean,
      jumlah_cetak_kartu: nextCetakCount
    });
  } catch (err) {
    console.error('Error POST /anggota/:id/update-nfc:', err);
    return res.status(500).json({ ok: false, message: 'Gagal menyimpan ID NFC: ' + err.message });
  }
});

// --- A. SUB-MENU: KARTU ANGGOTA / SMARTCARD ---
router.get('/anggota/smartcard', isLoggedIn, async (req, res) => {
  try {
    await ensurePresensiTables();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    if (!lembagaId) return res.redirect('/lembaga-admin');

    const pengaturan = await getCachedPengaturan();
    const tahunAktifInt = getTahunAktifInt(pengaturan, req);
    const lembagaData = await Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES });
    const isSenkom = isSenkomLembaga(lembagaData);
    const access = resolveAnggotaAccess(user);

    const semuaBidang = await ambilDaftarBidangLembaga(lembagaId, tahunAktifInt);
    const baseWhere = { lembagaId };
    const kordaMode = isKordaUser(user, lembagaId);
    const wilayahKordaAktif = kordaMode ? resolveWilayahKordaUser(user) : "";
    if (kordaMode) {
      if (wilayahKordaAktif) {
        baseWhere.korda = wilayahKordaAktif;
      }
    } else if (access.lockedBidangId !== null) {
      baseWhere.bidangId = access.lockedBidangId;
    }

    const qFilter = String(req.query.q || '').trim();
    const daerahFilter = String(req.query.daerah || 'all').trim();
    const unsurFilter = String(req.query.unsur || 'all').trim();
    const bidangFilter = String(req.query.bidangId || 'all').trim();
    const idsRaw = String(req.query.ids || '').trim();

    const filteredWhere = { ...baseWhere };
    if (idsRaw) {
      const parsedIds = idsRaw.split(',').map(v => parsePositiveInt(v)).filter(Boolean);
      if (parsedIds.length > 0) filteredWhere.id = parsedIds;
    } else {
      if (daerahFilter && daerahFilter !== 'all') filteredWhere.korda = daerahFilter;
      if (unsurFilter && unsurFilter !== 'all') filteredWhere.unsur = unsurFilter;
      if (access.lockedBidangId === null && bidangFilter && bidangFilter !== 'all') {
        if (bidangFilter === 'none') filteredWhere.bidangId = null;
        else {
          const bId = parsePositiveInt(bidangFilter);
          if (bId) filteredWhere.bidangId = bId;
        }
      }
      if (qFilter) {
        const searchClauses = [
          { nama_lengkap: { [Op.iLike]: `%${qFilter}%` } },
          { nfc_id: { [Op.iLike]: `%${qFilter}%` } },
          { nik: { [Op.iLike]: `%${qFilter}%` } },
          { no_anggota: { [Op.iLike]: `%${qFilter}%` } },
          { jabatan: { [Op.iLike]: `%${qFilter}%` } }
        ];
        if (isSenkom) {
          searchClauses.push(
            { no_kta: { [Op.iLike]: `%${qFilter}%` } },
            { callsign: { [Op.iLike]: `%${qFilter}%` } },
            { callsign_nas: { [Op.iLike]: `%${qFilter}%` } }
          );
        }
        filteredWhere[Op.or] = searchClauses;
      }
    }

    const [scopeRows, anggotaRows] = await Promise.all([
      Anggota.findAll({ where: baseWhere, attributes: ['korda'], raw: true }),
      Anggota.findAll({
        where: filteredWhere,
        include: [{ model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'], required: false }],
        order: [['id', 'ASC']]
      })
    ]);

    const daftarAnggota = anggotaRows.map((row, idx) => {
      const plain = row.get ? row.get({ plain: true }) : row;
      plain.nomorUrutTampil = plain.no_anggota || String(idx + 1).padStart(3, '0');
      plain.kodeQr = buatKodeQrAnggota(lembagaId, plain.id);
      plain.tanggalLahirTampil = formatTanggalLahirTampil(plain.tanggal_lahir);
      plain.ktaInfo = isSenkom
        ? evaluasiStatusKta(plain.no_kta, plain.kta_tanggal_mulai, plain.kta_tanggal_berakhir)
        : null;
      return plain;
    });

    const daerahSet = new Set(DAERAH_STANDAR_OPTIONS);
    scopeRows.forEach(r => {
      const d = String(r.korda || '').trim().toUpperCase();
      if (d) daerahSet.add(d);
    });

    const success_msg = req.session.success_msg || null;
    const error_msg = req.session.error_msg || null;
    delete req.session.success_msg;
    delete req.session.error_msg;

    return res.render('anggota_smartcard', {
      pengaturan,
      userSession: user,
      lembagaData,
      isSenkom,
      access,
      semuaBidang,
      daftarAnggota,
      daftarDaerah: Array.from(daerahSet),
      unsurOptions: UNSUR_ANGGOTA_OPTIONS,
      qFilter,
      daerahFilter,
      unsurFilter,
      bidangFilter,
      success_msg,
      error_msg
    });
  } catch (err) {
    console.error('Error GET /lembaga-admin/anggota/smartcard:', err);
    return res.status(500).send('Terjadi kesalahan saat memuat Smartcard Anggota: ' + err.message);
  }
});

// Simpan Desain Template Smartcard per Lembaga (Depan & Belakang, Portrait / Landscape, QR / Barcode)
router.post('/anggota/smartcard/desain', isLoggedIn, (req, res) => {
  uploadSmartcardDesain(req, res, async (uploadErr) => {
    try {
      if (uploadErr) {
        req.session.error_msg = uploadErr.message;
        return res.redirect('/lembaga-admin/anggota/smartcard');
      }
      await ensurePresensiTables();
      const user = req.session.user;
      const lembagaId = getActiveLembagaId(user);
      const access = resolveAnggotaAccess(user);

      if (!lembagaId || !access.isCentral) {
        req.session.error_msg = 'Akses ditolak. Pengaturan desain Smartcard lembaga hanya dapat diubah oleh Admin atau Sekretaris.';
        return res.redirect('/lembaga-admin/anggota/smartcard');
      }

      const lembaga = await Lembaga.findByPk(lembagaId);
      if (!lembaga) {
        req.session.error_msg = 'Data lembaga tidak ditemukan.';
        return res.redirect('/lembaga-admin/anggota/smartcard');
      }

      const files = req.files || {};
      const fileDepan = Array.isArray(files.bg_depan) ? files.bg_depan[0] : null;
      const fileBelakang = Array.isArray(files.bg_belakang) ? files.bg_belakang[0] : null;

      let bgDepan = lembaga.smartcard_bg_depan || null;
      let bgBelakang = lembaga.smartcard_bg_belakang || null;

      if (fileDepan) {
        if (bgDepan) hapusFileTemplateSmartcard(bgDepan);
        bgDepan = fileDepan.filename;
      } else if (req.body.hapus_bg_depan === '1') {
        if (bgDepan) hapusFileTemplateSmartcard(bgDepan);
        bgDepan = null;
      }

      if (fileBelakang) {
        if (bgBelakang) hapusFileTemplateSmartcard(bgBelakang);
        bgBelakang = fileBelakang.filename;
      } else if (req.body.hapus_bg_belakang === '1') {
        if (bgBelakang) hapusFileTemplateSmartcard(bgBelakang);
        bgBelakang = null;
      }

      const orientasi = req.body.smartcard_orientasi === 'landscape' ? 'landscape' : 'portrait';
      const kodeTipe = req.body.smartcard_kode_tipe === 'barcode' ? 'barcode' : 'qr';
      const warnaUtama = String(req.body.smartcard_warna_utama || '#1e3a8a').trim() || '#1e3a8a';
      const warnaTeks = String(req.body.smartcard_warna_teks || '#0f172a').trim() || '#0f172a';

      await lembaga.update({
        smartcard_bg_depan: bgDepan,
        smartcard_bg_belakang: bgBelakang,
        smartcard_orientasi: orientasi,
        smartcard_kode_tipe: kodeTipe,
        smartcard_warna_utama: warnaUtama,
        smartcard_warna_teks: warnaTeks
      });

      req.session.success_msg = `Desain template Smartcard untuk "${lembaga.nama_organisasi}" berhasil disimpan.`;
      return res.redirect('/lembaga-admin/anggota/smartcard');
    } catch (err) {
      console.error('Error POST /anggota/smartcard/desain:', err);
      req.session.error_msg = 'Gagal menyimpan desain Smartcard: ' + err.message;
      return res.redirect('/lembaga-admin/anggota/smartcard');
    }
  });
});

// Update Massal Nama & ID NFC langsung dari tabel Smartcard (termasuk cetak ulang)
router.post('/anggota/smartcard/bulk-update', isLoggedIn, async (req, res) => {
  try {
    await ensurePresensiTables();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);

    if (!lembagaId || access.isReadOnly || access.lockedBidangId === -1) {
      req.session.error_msg = 'Akses ditolak.';
      return res.redirect('/lembaga-admin/anggota/smartcard');
    }

    const namaMap = req.body.nama_anggota || {};
    const nfcMap = req.body.nfc_anggota || {};
    const incrementCetak = req.body.increment_cetak === '1';

    const rawChecked = Array.isArray(req.body.checked_ids)
      ? req.body.checked_ids
      : (req.body.checked_ids ? [req.body.checked_ids] : []);
    const targetIds = rawChecked.length > 0
      ? Array.from(new Set(rawChecked.map(v => parsePositiveInt(v)).filter(Boolean)))
      : Array.from(new Set(Object.keys(nfcMap).map(v => parsePositiveInt(v)).filter(Boolean)));

    if (targetIds.length === 0) {
      req.session.error_msg = 'Centang minimal satu baris anggota yang ingin diperbarui.';
      return res.redirect('/lembaga-admin/anggota/smartcard');
    }

    const whereScope = { lembagaId, id: { [Op.in]: targetIds } };
    if (access.lockedBidangId !== null) {
      whereScope.bidangId = access.lockedBidangId;
    }

    const anggotaRows = await Anggota.findAll({ where: whereScope });
    const seenUidsInBatch = new Map();

    for (const row of anggotaRows) {
      const idStr = String(row.id);
      if (Object.prototype.hasOwnProperty.call(nfcMap, idStr)) {
        const uidClean = normalizeNfcUid(nfcMap[idStr]);
        if (uidClean) {
          if (seenUidsInBatch.has(uidClean)) {
            req.session.error_msg = `Duplikat ID NFC "${uidClean}" terdeteksi pada "${seenUidsInBatch.get(uidClean)}" dan "${row.nama_lengkap}".`;
            return res.redirect('/lembaga-admin/anggota/smartcard');
          }
          seenUidsInBatch.set(uidClean, row.nama_lengkap);

          const dupDb = await Anggota.findOne({
            where: { lembagaId, nfc_id: uidClean, id: { [Op.ne]: row.id } }
          });
          if (dupDb) {
            req.session.error_msg = `ID NFC "${uidClean}" sudah terdaftar pada anggota "${dupDb.nama_lengkap}".`;
            return res.redirect('/lembaga-admin/anggota/smartcard');
          }
        }
      }
    }

    let updatedCount = 0;
    const now = new Date();
    for (const row of anggotaRows) {
      const idStr = String(row.id);
      const nextNama = Object.prototype.hasOwnProperty.call(namaMap, idStr)
        ? (String(namaMap[idStr] || '').trim() || row.nama_lengkap)
        : row.nama_lengkap;
      const nextNfc = Object.prototype.hasOwnProperty.call(nfcMap, idStr)
        ? (normalizeNfcUid(nfcMap[idStr]) || null)
        : row.nfc_id;

      const nfcChanged = nextNfc !== (row.nfc_id || null);
      const nextCetak = Number(row.jumlah_cetak_kartu || 0) + ((incrementCetak || (nfcChanged && nextNfc)) ? 1 : 0);

      await row.update({
        nama_lengkap: nextNama,
        nfc_id: nextNfc,
        nfc_updated_at: nfcChanged ? (nextNfc ? now : null) : row.nfc_updated_at,
        jumlah_cetak_kartu: nextCetak
      });
      updatedCount++;
    }

    req.session.success_msg = `Berhasil memperbarui Nama & ID NFC untuk ${updatedCount} anggota.`;
    return res.redirect('/lembaga-admin/anggota/smartcard');
  } catch (err) {
    console.error('Error POST /anggota/smartcard/bulk-update:', err);
    req.session.error_msg = 'Gagal menyimpan perubahan massal: ' + err.message;
    return res.redirect('/lembaga-admin/anggota/smartcard');
  }
});

// --- B. SUB-MENU: PRESENSI KEGIATAN ---
router.get('/anggota/presensi', isLoggedIn, async (req, res) => {
  try {
    await ensurePresensiTables();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    if (!lembagaId) return res.redirect('/lembaga-admin');

    const pengaturan = await getCachedPengaturan();
    const tahunAktifInt = getTahunAktifInt(pengaturan, req);
    const lembagaData = await Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES });
    const isSenkom = isSenkomLembaga(lembagaData);
    const access = resolveAnggotaAccess(user);

    const semuaBidang = await ambilDaftarBidangLembaga(lembagaId, tahunAktifInt);
    const whereKegiatan = {
      lembagaId,
      tanggal: { [Op.like]: `${tahunAktifInt}%` }
    };
    if (access.lockedBidangId !== null) {
      whereKegiatan.bidangId = access.lockedBidangId;
    }

    const whereMesin = { lembagaId };
    if (access.lockedBidangId !== null) {
      whereMesin[Op.or] = [{ bidangId: access.lockedBidangId }, { bidangId: null }];
    }

    const [daftarKegiatan, daftarMesin] = await Promise.all([
      KegiatanPresensi.findAll({
        where: whereKegiatan,
        include: [{ model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'], required: false }],
        order: [['tanggal', 'DESC'], ['id', 'DESC']]
      }),
      MesinPresensi.findAll({
        where: whereMesin,
        include: [
          { model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'], required: false },
          { model: KegiatanPresensi, as: 'KegiatanAktif', attributes: ['id', 'nama_kegiatan'], required: false }
        ],
        order: [['id', 'ASC']]
      })
    ]);

    const selectedKegiatanId = parsePositiveInt(req.query.kegiatanId) || (daftarKegiatan[0] ? daftarKegiatan[0].id : null);
    const kegiatanAktif = selectedKegiatanId
      ? daftarKegiatan.find(k => Number(k.id) === Number(selectedKegiatanId)) || null
      : null;

    let daftarPeserta = [];
    let statistikSesi = { total: 0, hadir: 0, izin: 0, sakit: 0, alpa: 0 };

    if (kegiatanAktif) {
      const wherePeserta = bangunFilterPesertaKegiatan(lembagaId, access, kegiatanAktif);
      const [pesertaRows, detailRows] = await Promise.all([
        Anggota.findAll({
          where: wherePeserta,
          include: [{ model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'], required: false }],
          order: [['nama_lengkap', 'ASC']]
        }),
        PresensiDetail.findAll({
          where: { kegiatanId: kegiatanAktif.id, lembagaId },
          raw: true
        })
      ]);

      const detailMap = new Map();
      detailRows.forEach(d => detailMap.set(Number(d.anggotaId), d));

      daftarPeserta = pesertaRows.map((row, idx) => {
        const plain = row.get ? row.get({ plain: true }) : row;
        const det = detailMap.get(Number(plain.id)) || null;
        plain.nomorUrutTampil = plain.no_anggota || String(idx + 1);
        plain.kodeQr = buatKodeQrAnggota(lembagaId, plain.id);
        plain.statusKehadiran = det ? det.status_kehadiran : 'Belum Absen';
        plain.metodeAbsen = det ? (det.metode_absen || '-') : '-';
        plain.mesinKode = det ? (det.mesin_kode || '') : '';
        plain.waktuHadirTampil = det && det.waktu_hadir ? formatJamWib(det.waktu_hadir) : '-';
        plain.catatanAbsen = det ? (det.catatan || '') : '';
        return plain;
      });

      statistikSesi.total = daftarPeserta.length;
      statistikSesi.hadir = daftarPeserta.filter(p => p.statusKehadiran === 'Hadir').length;
      statistikSesi.izin = daftarPeserta.filter(p => p.statusKehadiran === 'Izin').length;
      statistikSesi.sakit = daftarPeserta.filter(p => p.statusKehadiran === 'Sakit').length;
      statistikSesi.alpa = daftarPeserta.filter(p => p.statusKehadiran === 'Alpa').length;
    }

    const daerahRows = await Anggota.findAll({
      where: { lembagaId },
      attributes: ['korda'],
      raw: true
    });
    const daerahSet = new Set(DAERAH_STANDAR_OPTIONS);
    daerahRows.forEach(r => {
      const d = String(r.korda || '').trim().toUpperCase();
      if (d) daerahSet.add(d);
    });

    const success_msg = req.session.success_msg || null;
    const error_msg = req.session.error_msg || null;
    delete req.session.success_msg;
    delete req.session.error_msg;

    return res.render('anggota_presensi', {
      pengaturan,
      userSession: user,
      lembagaData,
      isSenkom,
      access,
      semuaBidang,
      daftarKegiatan,
      daftarMesin,
      kegiatanAktif,
      daftarPeserta,
      statistikSesi,
      jenisKegiatanOptions: JENIS_KEGIATAN_OPTIONS,
      daftarDaerah: Array.from(daerahSet),
      unsurOptions: UNSUR_ANGGOTA_OPTIONS,
      hariIniIso: new Date().toISOString().slice(0, 10),
      success_msg,
      error_msg
    });
  } catch (err) {
    console.error('Error GET /lembaga-admin/anggota/presensi:', err);
    return res.status(500).send('Terjadi kesalahan saat memuat Presensi Kegiatan: ' + err.message);
  }
});

router.post('/anggota/presensi/kegiatan/tambah', isLoggedIn, async (req, res) => {
  try {
    await ensurePresensiTables();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);

    if (!lembagaId || access.isReadOnly || access.lockedBidangId === -1) {
      req.session.error_msg = 'Akses ditolak. Anda tidak memiliki wewenang membuat kegiatan presensi.';
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    const nama_kegiatan = String(req.body.nama_kegiatan || '').trim();
    const tanggal = String(req.body.tanggal || '').trim() || new Date().toISOString().slice(0, 10);
    if (!nama_kegiatan) {
      req.session.error_msg = 'Nama kegiatan wajib diisi!';
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    let targetBidangId = null;
    if (access.lockedBidangId !== null) {
      targetBidangId = access.lockedBidangId;
    } else if (req.body.bidangId && req.body.bidangId !== 'all') {
      const parsedB = parsePositiveInt(req.body.bidangId);
      if (parsedB) targetBidangId = parsedB;
    }

    const created = await KegiatanPresensi.create({
      lembagaId,
      bidangId: targetBidangId,
      nama_kegiatan,
      jenis_kegiatan: String(req.body.jenis_kegiatan || 'Musyawarah').trim(),
      tanggal,
      waktu_mulai: String(req.body.waktu_mulai || '').trim() || null,
      waktu_selesai: String(req.body.waktu_selesai || '').trim() || null,
      lokasi: String(req.body.lokasi || '').trim() || null,
      target_unsur: access.lockedBidangId !== null ? 'Bidang' : (String(req.body.target_unsur || 'Semua').trim() || 'Semua'),
      target_daerah: String(req.body.target_daerah || 'Semua').trim() || 'Semua',
      keterangan: String(req.body.keterangan || '').trim() || null,
      status: 'Dibuka',
      dibuat_oleh: user.nama_lengkap || user.username || 'Pengurus'
    });

    req.session.success_msg = `Kegiatan "${nama_kegiatan}" berhasil dibuat dan sesi presensi dibuka.`;
    return res.redirect(`/lembaga-admin/anggota/presensi?kegiatanId=${created.id}`);
  } catch (err) {
    console.error('Error POST /anggota/presensi/kegiatan/tambah:', err);
    req.session.error_msg = 'Gagal membuat kegiatan presensi: ' + err.message;
    return res.redirect('/lembaga-admin/anggota/presensi');
  }
});

router.post('/anggota/presensi/kegiatan/:id/status', isLoggedIn, async (req, res) => {
  try {
    await ensurePresensiTables();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);
    const kegiatanId = parsePositiveInt(req.params.id);

    if (!lembagaId || !kegiatanId || access.isReadOnly || access.lockedBidangId === -1) {
      req.session.error_msg = 'Akses ditolak.';
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    const keg = await KegiatanPresensi.findOne({ where: { id: kegiatanId, lembagaId } });
    if (!keg) {
      req.session.error_msg = 'Kegiatan tidak ditemukan.';
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    if (access.lockedBidangId !== null && Number(keg.bidangId) !== Number(access.lockedBidangId)) {
      req.session.error_msg = 'Anda hanya dapat mengubah status kegiatan milik bidang Anda.';
      return res.redirect(`/lembaga-admin/anggota/presensi?kegiatanId=${kegiatanId}`);
    }

    const nextStatus = keg.status === 'Dibuka' ? 'Ditutup' : 'Dibuka';
    await keg.update({ status: nextStatus });

    req.session.success_msg = `Status presensi "${keg.nama_kegiatan}" diubah menjadi ${nextStatus}.`;
    return res.redirect(`/lembaga-admin/anggota/presensi?kegiatanId=${kegiatanId}`);
  } catch (err) {
    console.error('Error POST /anggota/presensi/kegiatan/:id/status:', err);
    req.session.error_msg = 'Gagal mengubah status kegiatan.';
    return res.redirect('/lembaga-admin/anggota/presensi');
  }
});

router.post('/anggota/presensi/kegiatan/:id/hapus', isLoggedIn, async (req, res) => {
  try {
    await ensurePresensiTables();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);
    const kegiatanId = parsePositiveInt(req.params.id);

    if (!lembagaId || !kegiatanId || access.isReadOnly || access.lockedBidangId === -1) {
      req.session.error_msg = 'Akses ditolak.';
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    const keg = await KegiatanPresensi.findOne({ where: { id: kegiatanId, lembagaId } });
    if (!keg) {
      req.session.error_msg = 'Kegiatan tidak ditemukan.';
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    if (access.lockedBidangId !== null && Number(keg.bidangId) !== Number(access.lockedBidangId)) {
      req.session.error_msg = 'Akses ditolak untuk menghapus kegiatan di luar bidang Anda.';
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    const nama = keg.nama_kegiatan;
    await PresensiDetail.destroy({ where: { kegiatanId: keg.id, lembagaId } });
    await keg.destroy();

    req.session.success_msg = `Kegiatan "${nama}" beserta data kehadirannya berhasil dihapus.`;
    return res.redirect('/lembaga-admin/anggota/presensi');
  } catch (err) {
    console.error('Error POST /anggota/presensi/kegiatan/:id/hapus:', err);
    req.session.error_msg = 'Gagal menghapus kegiatan: ' + err.message;
    return res.redirect('/lembaga-admin/anggota/presensi');
  }
});

router.post('/anggota/presensi/:id/scan', isLoggedIn, async (req, res) => {
  try {
    await ensurePresensiTables();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);
    const kegiatanId = parsePositiveInt(req.params.id);

    if (!lembagaId || !kegiatanId || access.isReadOnly || access.lockedBidangId === -1) {
      return res.status(403).json({ ok: false, message: 'Akses ditolak.' });
    }

    const keg = await KegiatanPresensi.findOne({ where: { id: kegiatanId, lembagaId } });
    if (!keg) {
      return res.status(404).json({ ok: false, message: 'Kegiatan presensi tidak ditemukan.' });
    }
    if (keg.status !== 'Dibuka') {
      return res.status(400).json({ ok: false, message: 'Sesi presensi kegiatan ini sudah ditutup.' });
    }

    const rawCode = String(req.body.kode || '').trim();
    const metode = String(req.body.metode || 'QR Smartcard').trim();
    const kodeMesinInput = String(req.body.kode_mesin || '').trim().toUpperCase() || null;
    if (!rawCode) {
      return res.status(400).json({ ok: false, message: 'Kode QR / Nomor Anggota kosong.' });
    }

    const whereMember = { lembagaId };
    if (access.lockedBidangId !== null) {
      whereMember.bidangId = access.lockedBidangId;
    }

    let anggota = null;
    let terdeteksiViaNfc = false;
    const upperCode = rawCode.toUpperCase();
    const nfcCandidate = normalizeNfcUid(rawCode);

    if (!upperCode.startsWith('ANG-') && nfcCandidate.length >= 4) {
      anggota = await Anggota.findOne({
        where: { ...whereMember, nfc_id: nfcCandidate }
      });
      if (anggota) {
        terdeteksiViaNfc = true;
      }
    }

    if (!anggota && upperCode.startsWith('ANG-')) {
      const parts = upperCode.split('-');
      const qrLembagaId = parsePositiveInt(parts[1]);
      const qrAnggotaId = parsePositiveInt(parts[2]);
      if (qrLembagaId && qrLembagaId !== Number(lembagaId)) {
        return res.status(400).json({ ok: false, message: 'Smartcard berasal dari lembaga lain!' });
      }
      if (qrAnggotaId) {
        anggota = await Anggota.findOne({ where: { ...whereMember, id: qrAnggotaId } });
      }
    }

    if (!anggota) {
      anggota = await Anggota.findOne({
        where: {
          ...whereMember,
          [Op.or]: [
            { no_anggota: rawCode },
            { no_kta: upperCode },
            { nik: rawCode },
            { callsign_nas: upperCode },
            { nama_lengkap: { [Op.iLike]: rawCode } }
          ]
        }
      });
    }

    if (!anggota) {
      return res.status(404).json({ ok: false, message: `Kartu NFC / Kode "${rawCode}" belum terdaftar pada anggota di lingkup akses Anda.` });
    }

    const metodeFinal = terdeteksiViaNfc ? 'Tap NFC Smartcard' : metode;
    const now = new Date();
    const existing = await PresensiDetail.findOne({
      where: { kegiatanId: keg.id, anggotaId: anggota.id, lembagaId }
    });

    if (existing) {
      await existing.update({
        status_kehadiran: 'Hadir',
        metode_absen: metodeFinal,
        mesin_kode: kodeMesinInput || existing.mesin_kode || null,
        waktu_hadir: existing.waktu_hadir || now
      });
    } else {
      await PresensiDetail.create({
        kegiatanId: keg.id,
        anggotaId: anggota.id,
        lembagaId,
        status_kehadiran: 'Hadir',
        metode_absen: metodeFinal,
        mesin_kode: kodeMesinInput,
        waktu_hadir: now
      });
    }

    if (kodeMesinInput && MesinPresensi) {
      await MesinPresensi.update(
        { last_ping_at: now },
        { where: { lembagaId, kode_mesin: kodeMesinInput } }
      );
    }

    return res.json({
      ok: true,
      message: `Hadir tercatat (${terdeteksiViaNfc ? 'NFC' : 'QR/ID'}): ${anggota.nama_lengkap}`,
      anggota: {
        id: anggota.id,
        nama_lengkap: anggota.nama_lengkap,
        daerah: anggota.korda || '-',
        jabatan: anggota.jabatan || anggota.unsur || '-',
        waktu: formatJamWib(now),
        metode: metodeFinal,
        mesin_kode: kodeMesinInput || ''
      }
    });
  } catch (err) {
    console.error('Error POST /anggota/presensi/:id/scan:', err);
    return res.status(500).json({ ok: false, message: 'Terjadi kesalahan server: ' + err.message });
  }
});

router.post('/anggota/presensi/:id/simpan-checklist', isLoggedIn, async (req, res) => {
  try {
    await ensurePresensiTables();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);
    const kegiatanId = parsePositiveInt(req.params.id);

    if (!lembagaId || !kegiatanId || access.isReadOnly || access.lockedBidangId === -1) {
      req.session.error_msg = 'Akses ditolak.';
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    const keg = await KegiatanPresensi.findOne({ where: { id: kegiatanId, lembagaId } });
    if (!keg) {
      req.session.error_msg = 'Kegiatan tidak ditemukan.';
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    const statusObj = req.body.status_anggota || {};
    const catatanObj = req.body.catatan_anggota || {};
    const rawChecked = Array.isArray(req.body.checked_ids)
      ? req.body.checked_ids
      : (req.body.checked_ids ? [req.body.checked_ids] : []);
    const checkedSet = new Set(rawChecked.map(v => String(v)));
    const bulkStatus = String(req.body.bulk_status || '').trim();

    const allowedIdsRows = await Anggota.findAll({
      where: access.lockedBidangId !== null ? { lembagaId, bidangId: access.lockedBidangId } : { lembagaId },
      attributes: ['id'],
      raw: true
    });
    const allowedIdSet = new Set(allowedIdsRows.map(r => String(r.id)));

    const targetIds = bulkStatus && checkedSet.size > 0
      ? Array.from(checkedSet).filter(idStr => allowedIdSet.has(idStr))
      : Object.keys(statusObj).filter(idStr => allowedIdSet.has(idStr));

    let jumlahDiproses = 0;
    const now = new Date();

    for (const idStr of targetIds) {
      const anggotaId = parsePositiveInt(idStr);
      if (!anggotaId) continue;

      const statusDipilih = bulkStatus && checkedSet.has(idStr)
        ? bulkStatus
        : String(statusObj[idStr] || '').trim();

      if (!['Hadir', 'Izin', 'Sakit', 'Alpa', 'Belum Absen'].includes(statusDipilih)) continue;

      const catatanVal = String(catatanObj[idStr] || '').trim() || null;
      const existing = await PresensiDetail.findOne({
        where: { kegiatanId: keg.id, anggotaId, lembagaId }
      });

      if (statusDipilih === 'Belum Absen') {
        if (existing) {
          await existing.destroy();
          jumlahDiproses++;
        }
        continue;
      }

      if (existing) {
        await existing.update({
          status_kehadiran: statusDipilih,
          waktu_hadir: statusDipilih === 'Hadir' ? (existing.waktu_hadir || now) : existing.waktu_hadir,
          catatan: catatanVal
        });
      } else {
        await PresensiDetail.create({
          kegiatanId: keg.id,
          anggotaId,
          lembagaId,
          status_kehadiran: statusDipilih,
          metode_absen: 'Manual',
          waktu_hadir: statusDipilih === 'Hadir' ? now : null,
          catatan: catatanVal
        });
      }
      jumlahDiproses++;
    }

    req.session.success_msg = `Presensi untuk ${jumlahDiproses} peserta pada kegiatan "${keg.nama_kegiatan}" berhasil disimpan.`;
    return res.redirect(`/lembaga-admin/anggota/presensi?kegiatanId=${keg.id}`);
  } catch (err) {
    console.error('Error POST /anggota/presensi/:id/simpan-checklist:', err);
    req.session.error_msg = 'Gagal menyimpan presensi: ' + err.message;
    return res.redirect(`/lembaga-admin/anggota/presensi?kegiatanId=${req.params.id}`);
  }
});

// --- MANAJEMEN ID MESIN PRESENSI (USB READER, HP ANDROID, MESIN MANDIRI / ESP32) ---
router.post('/anggota/presensi/mesin/tambah', isLoggedIn, async (req, res) => {
  try {
    await ensurePresensiTables();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);

    if (!lembagaId || !access.isCentral) {
      req.session.error_msg = 'Akses ditolak. Pendaftaran ID Mesin Presensi hanya tersedia untuk Admin dan Sekretaris.';
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    const kode_mesin = String(req.body.kode_mesin || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    const nama_mesin = String(req.body.nama_mesin || '').trim();
    if (!kode_mesin || !nama_mesin) {
      req.session.error_msg = 'ID / Kode Mesin dan Nama Mesin wajib diisi!';
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    const exists = await MesinPresensi.findOne({ where: { lembagaId, kode_mesin } });
    if (exists) {
      req.session.error_msg = `Kode Mesin "${kode_mesin}" sudah terdaftar pada lembaga ini.`;
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    let targetBidangId = null;
    if (access.lockedBidangId !== null) {
      targetBidangId = access.lockedBidangId;
    } else if (req.body.bidangId && req.body.bidangId !== 'all') {
      targetBidangId = parsePositiveInt(req.body.bidangId);
    }

    const kegiatanAktifId = req.body.kegiatanId_aktif && req.body.kegiatanId_aktif !== 'auto'
      ? parsePositiveInt(req.body.kegiatanId_aktif)
      : null;

    const token_api = 'MSN-' + crypto.randomBytes(12).toString('hex').toUpperCase();

    await MesinPresensi.create({
      lembagaId,
      bidangId: targetBidangId,
      kode_mesin,
      nama_mesin,
      lokasi: String(req.body.lokasi || '').trim() || null,
      tipe_perangkat: String(req.body.tipe_perangkat || 'Multi-Perangkat').trim(),
      token_api,
      kegiatanId_aktif: kegiatanAktifId,
      aktif: true
    });

    req.session.success_msg = `Mesin presensi "${nama_mesin}" (${kode_mesin}) berhasil didaftarkan.`;
    return res.redirect('/lembaga-admin/anggota/presensi');
  } catch (err) {
    console.error('Error POST /anggota/presensi/mesin/tambah:', err);
    req.session.error_msg = 'Gagal mendaftarkan mesin presensi: ' + err.message;
    return res.redirect('/lembaga-admin/anggota/presensi');
  }
});

router.post('/anggota/presensi/mesin/:id/toggle', isLoggedIn, async (req, res) => {
  try {
    await ensurePresensiTables();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);
    const mesinId = parsePositiveInt(req.params.id);

    if (!lembagaId || !mesinId || access.isReadOnly || access.lockedBidangId === -1) {
      req.session.error_msg = 'Akses ditolak.';
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    const mesin = await MesinPresensi.findOne({ where: { id: mesinId, lembagaId } });
    if (!mesin) {
      req.session.error_msg = 'Mesin presensi tidak ditemukan.';
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    if (req.body.mode === 'kegiatan') {
      const kegId = req.body.kegiatanId_aktif && req.body.kegiatanId_aktif !== 'auto'
        ? parsePositiveInt(req.body.kegiatanId_aktif)
        : null;
      await mesin.update({ kegiatanId_aktif: kegId });
      req.session.success_msg = `Target sesi kegiatan untuk mesin ${mesin.kode_mesin} diperbarui.`;
    } else {
      await mesin.update({ aktif: !mesin.aktif });
      req.session.success_msg = `Status mesin ${mesin.kode_mesin} diubah menjadi ${!mesin.aktif ? 'Nonaktif' : 'Aktif'}.`;
    }
    return res.redirect('/lembaga-admin/anggota/presensi');
  } catch (err) {
    console.error('Error POST /anggota/presensi/mesin/:id/toggle:', err);
    req.session.error_msg = 'Gagal memperbarui mesin presensi.';
    return res.redirect('/lembaga-admin/anggota/presensi');
  }
});

router.post('/anggota/presensi/mesin/:id/hapus', isLoggedIn, async (req, res) => {
  try {
    await ensurePresensiTables();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);
    const mesinId = parsePositiveInt(req.params.id);

    if (!lembagaId || !mesinId || access.isReadOnly || access.lockedBidangId === -1) {
      req.session.error_msg = 'Akses ditolak.';
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    const mesin = await MesinPresensi.findOne({ where: { id: mesinId, lembagaId } });
    if (!mesin) {
      req.session.error_msg = 'Mesin tidak ditemukan.';
      return res.redirect('/lembaga-admin/anggota/presensi');
    }

    const kode = mesin.kode_mesin;
    await mesin.destroy();
    req.session.success_msg = `Mesin presensi "${kode}" berhasil dihapus.`;
    return res.redirect('/lembaga-admin/anggota/presensi');
  } catch (err) {
    console.error('Error POST /anggota/presensi/mesin/:id/hapus:', err);
    req.session.error_msg = 'Gagal menghapus mesin presensi.';
    return res.redirect('/lembaga-admin/anggota/presensi');
  }
});

// --- C. SUB-MENU: LAPORAN & REKAP KEHADIRAN ---
router.get('/anggota/rekap', isLoggedIn, async (req, res) => {
  try {
    await ensurePresensiTables();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    if (!lembagaId) return res.redirect('/lembaga-admin');

    const pengaturan = await getCachedPengaturan();
    const tahunAktifInt = getTahunAktifInt(pengaturan, req);
    const lembagaData = await Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES });
    const access = resolveAnggotaAccess(user);

    const semuaBidang = await ambilDaftarBidangLembaga(lembagaId, tahunAktifInt);
    const tahunFilter = String(req.query.tahun || tahunAktifInt).trim();
    const jenisFilter = String(req.query.jenis || 'all').trim();
    const daerahFilter = String(req.query.daerah || 'all').trim();
    const unsurFilter = String(req.query.unsur || 'all').trim();
    const bidangFilter = String(req.query.bidangId || 'all').trim();

    let matchedBidangIds = null;
    if (access.lockedBidangId !== null) {
      const lockedObj = await Bidang.findByPk(access.lockedBidangId, { attributes: ["id", "nama_bidang"], raw: true });
      if (lockedObj && lockedObj.nama_bidang) {
        const sameRows = await Bidang.findAll({
          where: { lembagaId, nama_bidang: lockedObj.nama_bidang },
          attributes: ["id"],
          raw: true
        });
        matchedBidangIds = sameRows.map(r => r.id);
      } else {
        matchedBidangIds = [access.lockedBidangId];
      }
    } else if (bidangFilter && bidangFilter !== 'all' && bidangFilter !== 'none') {
      const bId = parsePositiveInt(bidangFilter);
      if (bId) {
        const bidangObj = await Bidang.findByPk(bId, { attributes: ["id", "nama_bidang"], raw: true });
        if (bidangObj && bidangObj.nama_bidang) {
          const sameRows = await Bidang.findAll({
            where: { lembagaId, nama_bidang: bidangObj.nama_bidang },
            attributes: ["id"],
            raw: true
          });
          matchedBidangIds = sameRows.length > 0 ? sameRows.map(r => r.id) : [bId];
        } else {
          matchedBidangIds = [bId];
        }
      }
    }

    const whereKeg = { lembagaId };
    if (tahunFilter && tahunFilter !== 'all') {
      whereKeg.tanggal = { [Op.like]: `${tahunFilter}-%` };
    }
    if (jenisFilter && jenisFilter !== 'all') {
      whereKeg.jenis_kegiatan = jenisFilter;
    }
    if (access.lockedBidangId !== null) {
      whereKeg.bidangId = matchedBidangIds && matchedBidangIds.length > 1 ? { [Op.in]: matchedBidangIds } : access.lockedBidangId;
    } else if (bidangFilter && bidangFilter !== 'all') {
      if (bidangFilter === 'none') whereKeg.bidangId = null;
      else if (matchedBidangIds && matchedBidangIds.length > 0) {
        whereKeg.bidangId = matchedBidangIds.length === 1 ? matchedBidangIds[0] : { [Op.in]: matchedBidangIds };
      }
    }

    const whereAnggota = { lembagaId };
    if (access.lockedBidangId !== null) {
      whereAnggota.bidangId = matchedBidangIds && matchedBidangIds.length > 1 ? { [Op.in]: matchedBidangIds } : access.lockedBidangId;
    } else if (bidangFilter && bidangFilter !== 'all') {
      if (bidangFilter === 'none') whereAnggota.bidangId = null;
      else if (matchedBidangIds && matchedBidangIds.length > 0) {
        whereAnggota.bidangId = matchedBidangIds.length === 1 ? matchedBidangIds[0] : { [Op.in]: matchedBidangIds };
      }
    }
    if (daerahFilter && daerahFilter !== 'all') whereAnggota.korda = daerahFilter;
    if (unsurFilter && unsurFilter !== 'all') whereAnggota.unsur = unsurFilter;

    const [kegiatanList, anggotaList] = await Promise.all([
      KegiatanPresensi.findAll({
        where: whereKeg,
        include: [{ model: Bidang, as: 'Bidang', attributes: ['nama_bidang'], required: false }],
        order: [['tanggal', 'ASC'], ['id', 'ASC']]
      }),
      Anggota.findAll({
        where: whereAnggota,
        include: [{ model: Bidang, as: 'Bidang', attributes: ['nama_bidang'], required: false }],
        order: [['nama_lengkap', 'ASC']]
      })
    ]);

    const kegIds = kegiatanList.map(k => k.id);
    const anggotaIds = anggotaList.map(a => a.id);

    const detailRows = (kegIds.length > 0 && anggotaIds.length > 0)
      ? await PresensiDetail.findAll({
          where: {
            lembagaId,
            kegiatanId: { [Op.in]: kegIds },
            anggotaId: { [Op.in]: anggotaIds }
          },
          raw: true
        })
      : [];

    const rekapPerKegiatan = kegiatanList.map(k => {
      const detKeg = detailRows.filter(d => Number(d.kegiatanId) === Number(k.id));
      const hadir = detKeg.filter(d => d.status_kehadiran === 'Hadir').length;
      const izin = detKeg.filter(d => d.status_kehadiran === 'Izin').length;
      const sakit = detKeg.filter(d => d.status_kehadiran === 'Sakit').length;
      const alpa = detKeg.filter(d => d.status_kehadiran === 'Alpa').length;
      const totalPeserta = anggotaList.length;
      const persenHadir = totalPeserta > 0 ? Number(((hadir / totalPeserta) * 100).toFixed(1)) : 0;
      return {
        id: k.id,
        nama_kegiatan: k.nama_kegiatan,
        jenis_kegiatan: k.jenis_kegiatan,
        tanggal: k.tanggal,
        lokasi: k.lokasi || '-',
        bidangNama: k.Bidang ? k.Bidang.nama_bidang : 'Umum / Lembaga',
        status: k.status,
        hadir,
        izin,
        sakit,
        alpa,
        totalPeserta,
        persenHadir
      };
    });

    const rekapPerAnggota = anggotaList.map((a, idx) => {
      const detAng = detailRows.filter(d => Number(d.anggotaId) === Number(a.id));
      const hadir = detAng.filter(d => d.status_kehadiran === 'Hadir').length;
      const izin = detAng.filter(d => d.status_kehadiran === 'Izin').length;
      const sakit = detAng.filter(d => d.status_kehadiran === 'Sakit').length;
      const alpa = detAng.filter(d => d.status_kehadiran === 'Alpa').length;
      const totalSesi = kegiatanList.length;
      const persen = totalSesi > 0 ? Number(((hadir / totalSesi) * 100).toFixed(1)) : 0;
      return {
        id: a.id,
        no_anggota: a.no_anggota || String(idx + 1),
        nama_lengkap: a.nama_lengkap,
        daerah: a.korda || '-',
        unsur: a.unsur || 'Anggota',
        jabatan: a.jabatan || a.unsur || '-',
        bidangNama: a.Bidang ? a.Bidang.nama_bidang : '-',
        hadir,
        izin,
        sakit,
        alpa,
        totalSesi,
        persen
      };
    }).sort((x, y) => y.hadir - x.hadir || x.nama_lengkap.localeCompare(y.nama_lengkap));

    const daerahMap = new Map();
    DAERAH_STANDAR_OPTIONS.forEach(d => daerahMap.set(d, { daerah: d, hadir: 0, izin: 0, sakit: 0, alpa: 0 }));
    const anggotaDaerahLookup = new Map();
    anggotaList.forEach(a => {
      const d = String(a.korda || 'LAINNYA').trim().toUpperCase() || 'LAINNYA';
      anggotaDaerahLookup.set(Number(a.id), d);
      if (!daerahMap.has(d)) daerahMap.set(d, { daerah: d, hadir: 0, izin: 0, sakit: 0, alpa: 0 });
    });
    detailRows.forEach(det => {
      const d = anggotaDaerahLookup.get(Number(det.anggotaId));
      if (!d || !daerahMap.has(d)) return;
      const bucket = daerahMap.get(d);
      if (det.status_kehadiran === 'Hadir') bucket.hadir++;
      else if (det.status_kehadiran === 'Izin') bucket.izin++;
      else if (det.status_kehadiran === 'Sakit') bucket.sakit++;
      else if (det.status_kehadiran === 'Alpa') bucket.alpa++;
    });

    const rekapPerDaerah = Array.from(daerahMap.values()).filter(
      item => DAERAH_STANDAR_OPTIONS.includes(item.daerah) || (item.hadir + item.izin + item.sakit + item.alpa) > 0
    );

    const totalHadirAll = rekapPerKegiatan.reduce((s, r) => s + r.hadir, 0);
    const totalSlotAll = kegiatanList.length * anggotaList.length;
    const rataRataKehadiran = totalSlotAll > 0 ? ((totalHadirAll / totalSlotAll) * 100).toFixed(1) : '0.0';

    const ringkasan = {
      totalKegiatan: kegiatanList.length,
      totalAnggota: anggotaList.length,
      totalHadir: totalHadirAll,
      rataRataKehadiran
    };

    const daerahSet = new Set(DAERAH_STANDAR_OPTIONS);
    anggotaList.forEach(a => {
      const d = String(a.korda || '').trim().toUpperCase();
      if (d) daerahSet.add(d);
    });

    return res.render('anggota_rekap', {
      pengaturan,
      userSession: user,
      lembagaData,
      access,
      semuaBidang,
      ringkasan,
      rekapPerKegiatan,
      rekapPerAnggota,
      rekapPerDaerah,
      jenisKegiatanOptions: JENIS_KEGIATAN_OPTIONS,
      daftarDaerah: Array.from(daerahSet),
      unsurOptions: UNSUR_ANGGOTA_OPTIONS,
      tahunFilter,
      jenisFilter,
      daerahFilter,
      unsurFilter,
      bidangFilter
    });
  } catch (err) {
    console.error('Error GET /lembaga-admin/anggota/rekap:', err);
    return res.status(500).send('Terjadi kesalahan saat memuat Laporan & Rekap Kehadiran: ' + err.message);
  }
});

router.get('/anggota/rekap/export-excel', isLoggedIn, async (req, res) => {
  try {
    await ensurePresensiTables();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);

    if (!lembagaId || !access.isCentral) {
      req.session.error_msg = 'Akses ditolak. Export Excel Rekap Kehadiran hanya tersedia untuk Admin dan Sekretaris.';
      return res.redirect('/lembaga-admin/anggota/rekap');
    }

    const pengaturan = await getCachedPengaturan();
    const tahunAktifInt = getTahunAktifInt(pengaturan, req);
    const lembaga = await Lembaga.findByPk(lembagaId, { attributes: ['nama_organisasi'] });
    const tahunFilter = String(req.query.tahun || tahunAktifInt).trim();

    const whereKeg = { lembagaId };
    if (tahunFilter && tahunFilter !== 'all') {
      whereKeg.tanggal = { [Op.like]: `${tahunFilter}-%` };
    }

    const [kegiatanList, anggotaList] = await Promise.all([
      KegiatanPresensi.findAll({ where: whereKeg, order: [['tanggal', 'ASC'], ['id', 'ASC']] }),
      Anggota.findAll({
        where: { lembagaId },
        include: [{ model: Bidang, as: 'Bidang', attributes: ['nama_bidang'], required: false }],
        order: [['nama_lengkap', 'ASC']]
      })
    ]);

    const kegIds = kegiatanList.map(k => k.id);
    const detailRows = kegIds.length > 0
      ? await PresensiDetail.findAll({ where: { lembagaId, kegiatanId: { [Op.in]: kegIds } }, raw: true })
      : [];

    const wb = new ExcelJS.Workbook();
    const wsKeg = wb.addWorksheet('Rekap Per Kegiatan');
    const hdrKeg = wsKeg.addRow(['No', 'Tanggal', 'Jenis Kegiatan', 'Nama Kegiatan', 'Lokasi', 'Hadir', 'Izin', 'Sakit', 'Alpa', 'Total Anggota', 'Persentase Hadir (%)']);
    hdrKeg.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    hdrKeg.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };

    kegiatanList.forEach((k, idx) => {
      const detKeg = detailRows.filter(d => Number(d.kegiatanId) === Number(k.id));
      const hadir = detKeg.filter(d => d.status_kehadiran === 'Hadir').length;
      const izin = detKeg.filter(d => d.status_kehadiran === 'Izin').length;
      const sakit = detKeg.filter(d => d.status_kehadiran === 'Sakit').length;
      const alpa = detKeg.filter(d => d.status_kehadiran === 'Alpa').length;
      const pct = anggotaList.length > 0 ? Number(((hadir / anggotaList.length) * 100).toFixed(1)) : 0;
      wsKeg.addRow([idx + 1, k.tanggal, k.jenis_kegiatan, k.nama_kegiatan, k.lokasi || '-', hadir, izin, sakit, alpa, anggotaList.length, pct]);
    });
    wsKeg.columns = [{ width: 6 }, { width: 14 }, { width: 18 }, { width: 34 }, { width: 22 }, { width: 10 }, { width: 10 }, { width: 10 }, { width: 10 }, { width: 14 }, { width: 18 }];

    const wsAng = wb.addWorksheet('Keaktifan Per Anggota');
    const hdrAng = wsAng.addRow(['No', 'Nama Anggota', 'Daerah', 'Unsur', 'Jabatan', 'Bidang', 'Total Kegiatan', 'Hadir', 'Izin', 'Sakit', 'Alpa', 'Keaktifan (%)']);
    hdrAng.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    hdrAng.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };

    anggotaList.forEach((a, idx) => {
      const detAng = detailRows.filter(d => Number(d.anggotaId) === Number(a.id));
      const hadir = detAng.filter(d => d.status_kehadiran === 'Hadir').length;
      const izin = detAng.filter(d => d.status_kehadiran === 'Izin').length;
      const sakit = detAng.filter(d => d.status_kehadiran === 'Sakit').length;
      const alpa = detAng.filter(d => d.status_kehadiran === 'Alpa').length;
      const pct = kegiatanList.length > 0 ? Number(((hadir / kegiatanList.length) * 100).toFixed(1)) : 0;
      wsAng.addRow([
        idx + 1,
        a.nama_lengkap,
        a.korda || '-',
        a.unsur || 'Anggota',
        a.jabatan || a.unsur || '-',
        a.Bidang ? a.Bidang.nama_bidang : '-',
        kegiatanList.length,
        hadir,
        izin,
        sakit,
        alpa,
        pct
      ]);
    });
    wsAng.columns = [{ width: 6 }, { width: 30 }, { width: 14 }, { width: 15 }, { width: 28 }, { width: 24 }, { width: 14 }, { width: 9 }, { width: 9 }, { width: 9 }, { width: 9 }, { width: 15 }];

    const namaFile = `Laporan_Kehadiran_${String((lembaga && lembaga.nama_organisasi) || 'Lembaga').replace(/[^a-zA-Z0-9]+/g, '_')}_${tahunFilter}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${namaFile}"`);
    await wb.xlsx.write(res);
    return res.end();
  } catch (err) {
    console.error('Error GET /lembaga-admin/anggota/rekap/export-excel:', err);
    return res.status(500).send('Gagal mengekspor laporan kehadiran: ' + err.message);
  }
});


// =========================================================================
// SUB-MENU MANAJEMEN ANGGOTA: CETAK DAFTAR HADIR MANUAL (SEMUA LEMBAGA)
// =========================================================================
const URUTAN_UNSUR_STRUKTUR = {
  'Pembina': 1,
  'Ketua': 2,
  'Wakil Ketua': 3,
  'Sekretaris': 4,
  'Bendahara': 5,
  'Bidang': 6,
  'Anggota': 7
};

function formatHariTanggalIndo(isoDateStr) {
  const hariNames = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const bulanNames = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  let dt = new Date();
  const raw = String(isoDateStr || '').trim();
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const parsed = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (!isNaN(parsed.getTime())) dt = parsed;
  }
  return `${hariNames[dt.getDay()]}, ${dt.getDate()} ${bulanNames[dt.getMonth()]} ${dt.getFullYear()}`;
}

function getNamaBulanIndo(isoDateStr) {
  const bulanNames = ['JANUARI', 'FEBRUARI', 'MARET', 'APRIL', 'MEI', 'JUNI', 'JULI', 'AGUSTUS', 'SEPTEMBER', 'OKTOBER', 'NOVEMBER', 'DESEMBER'];
  let dt = new Date();
  const raw = String(isoDateStr || '').trim();
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const parsed = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (!isNaN(parsed.getTime())) dt = parsed;
  }
  return bulanNames[dt.getMonth()];
}

function terapkanFilterKelompokDaftarHadir(whereClause, kelompok) {
  const k = String(kelompok || 'all').trim();
  if (!k || k === 'all') return;
  if (k === 'Pengurus Harian') {
    whereClause.unsur = { [Op.in]: ['Ketua', 'Wakil Ketua', 'Sekretaris', 'Bendahara'] };
  } else if (k === 'Pengurus Pleno') {
    whereClause.unsur = { [Op.in]: ['Pembina', 'Ketua', 'Wakil Ketua', 'Sekretaris', 'Bendahara', 'Bidang'] };
  } else {
    whereClause.unsur = k;
  }
}

router.get('/anggota/cetak-daftar-hadir', isLoggedIn, async (req, res) => {
  try {
    await ensurePresensiTables();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    if (!lembagaId) return res.redirect('/lembaga-admin');

    const access = resolveAnggotaAccess(user);
    if (!access.isCentral) {
      req.session.error_msg = 'Akses ditolak. Sub-menu Cetak Daftar Hadir hanya tersedia untuk Admin dan Sekretaris.';
      return res.redirect('/lembaga-admin/anggota');
    }

    const pengaturan = await getCachedPengaturan();
    const tahunAktifInt = getTahunAktifInt(pengaturan, req);
    const lembagaData = await Lembaga.findByPk(lembagaId);
    const isSenkom = isSenkomLembaga(lembagaData);
    const isLdii = isLdiiLembaga(lembagaData) && access.isCentral;

    const semuaBidang = await ambilDaftarBidangLembaga(lembagaId, tahunAktifInt);
    const whereKegiatan = { lembagaId };
    if (access.lockedBidangId !== null) {
      whereKegiatan[Op.or] = [{ bidangId: access.lockedBidangId }, { bidangId: null }];
    }
    const daftarKegiatan = await KegiatanPresensi.findAll({
      where: whereKegiatan,
      order: [['tanggal', 'DESC'], ['id', 'DESC']],
      raw: true
    });

    const kegiatanIdParam = parsePositiveInt(req.query.kegiatanId);
    const kegiatanTerpilih = kegiatanIdParam
      ? daftarKegiatan.find(k => Number(k.id) === Number(kegiatanIdParam)) || null
      : null;

    let kelompokFilter = String(req.query.kelompok || 'all').trim();
    let daerahFilter = String(req.query.daerah || 'all').trim();
    let bidangFilter = String(req.query.bidangId || 'all').trim();
    const pcFilter = isLdii ? String(req.query.pc || 'all').trim().toUpperCase() : 'all';
    const qFilter = String(req.query.q || '').trim();

    if (kegiatanTerpilih && !req.query.kelompok && kegiatanTerpilih.target_unsur && kegiatanTerpilih.target_unsur !== 'Semua') {
      kelompokFilter = kegiatanTerpilih.target_unsur === 'Pengurus Inti & Bidang'
        ? 'Pengurus Pleno'
        : (kegiatanTerpilih.target_unsur === 'Pimpinan' ? 'Pengurus Harian' : kegiatanTerpilih.target_unsur);
    }
    if (kegiatanTerpilih && !req.query.daerah && kegiatanTerpilih.target_daerah && kegiatanTerpilih.target_daerah !== 'Semua') {
      daerahFilter = kegiatanTerpilih.target_daerah;
    }

    const baseWhere = { lembagaId };
    const kordaMode = isKordaUser(user, lembagaId);
    const wilayahKordaAktif = kordaMode ? resolveWilayahKordaUser(user) : "";
    if (kordaMode) {
      if (wilayahKordaAktif) {
        baseWhere.korda = wilayahKordaAktif;
      }
    } else if (access.lockedBidangId !== null) {
      baseWhere.bidangId = access.lockedBidangId;
    }

    const filteredWhere = { ...baseWhere };
    if (isLdii && pcFilter && pcFilter !== 'ALL') {
      filteredWhere.nama_pc = pcFilter;
      filteredWhere.tingkat_struktur = { [Op.in]: ['PC', 'PAC'] };
    } else if (isLdii && kelompokFilter === 'PC_PAC') {
      filteredWhere.tingkat_struktur = { [Op.in]: ['PC', 'PAC'] };
    } else {
      terapkanFilterKelompokDaftarHadir(filteredWhere, kelompokFilter);
    }

    if (daerahFilter && daerahFilter !== 'all') {
      filteredWhere.korda = daerahFilter;
    }
    if (access.lockedBidangId === null && bidangFilter && bidangFilter !== 'all') {
      if (bidangFilter === 'none') filteredWhere.bidangId = null;
      else {
        const bId = parsePositiveInt(bidangFilter);
        if (bId) filteredWhere.bidangId = bId;
      }
    }
    if (qFilter) {
      filteredWhere[Op.or] = [
        { nama_lengkap: { [Op.iLike]: `%${qFilter}%` } },
        { jabatan: { [Op.iLike]: `%${qFilter}%` } },
        { nik: { [Op.iLike]: `%${qFilter}%` } },
        { no_kta: { [Op.iLike]: `%${qFilter}%` } },
        { callsign: { [Op.iLike]: `%${qFilter}%` } },
        { callsign_nas: { [Op.iLike]: `%${qFilter}%` } },
        { nama_pc: { [Op.iLike]: `%${qFilter}%` } },
        { nama_pac: { [Op.iLike]: `%${qFilter}%` } }
      ];
    }

    const [scopeDaerahRows, anggotaRows] = await Promise.all([
      Anggota.findAll({ where: baseWhere, attributes: ['korda', 'nama_pc'], raw: true }),
      Anggota.findAll({
        where: filteredWhere,
        include: [{ model: Bidang, as: 'Bidang', attributes: ['id', 'nama_bidang'], required: false }],
        order: [['id', 'ASC']]
      })
    ]);

    const plainList = anggotaRows.map(r => (r.get ? r.get({ plain: true }) : r));
    const daftarAnggota = isLdii
      ? urutkanAnggotaDenganPcPac(plainList, true)
      : plainList.sort((a, b) => {
          const rankA = URUTAN_UNSUR_STRUKTUR[a.unsur] || 99;
          const rankB = URUTAN_UNSUR_STRUKTUR[b.unsur] || 99;
          if (rankA !== rankB) return rankA - rankB;
          const noA = parsePositiveInt(a.no_anggota) || 999999;
          const noB = parsePositiveInt(b.no_anggota) || 999999;
          if (noA !== noB) return noA - noB;
          return Number(a.id) - Number(b.id);
        });

    // Susun blok kesatuan PC & PAC berurutan untuk format cetak khusus LDII
    const pcPacBlocks = [];
    if (isLdii) {
      const pcPacOnly = daftarAnggota.filter(a => ['PC', 'PAC'].includes(String(a.tingkat_struktur || '').toUpperCase()));
      const pcGroupMap = new Map();
      pcPacOnly.forEach(item => {
        const pcName = normalisasiNamaWilayahLdii(item.nama_pc, /^PC\s+/i) || 'LAINNYA';
        if (!pcGroupMap.has(pcName)) {
          pcGroupMap.set(pcName, { nama_pc: pcName, pcMembers: [], pacMap: new Map() });
        }
        const grp = pcGroupMap.get(pcName);
        if (String(item.tingkat_struktur).toUpperCase() === 'PC') {
          grp.pcMembers.push(item);
        } else {
          const pacName = normalisasiNamaWilayahLdii(item.nama_pac, /^PAC\s+/i) || 'PAC';
          if (!grp.pacMap.has(pacName)) {
            grp.pacMap.set(pacName, { nama_pac: pacName, urutan_pac: Number(item.urutan_pac || 0), members: [] });
          }
          grp.pacMap.get(pacName).members.push(item);
        }
      });

      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      let pcIdx = 0;
      pcGroupMap.forEach((grp) => {
        const hurufPc = alphabet[pcIdx] || String(pcIdx + 1);
        pcIdx++;
        const kPc = grp.pcMembers.find(m => String(m.jabatan || m.unsur).toLowerCase().includes('ketua')) || grp.pcMembers[0] || null;
        const sPc = grp.pcMembers.find(m => String(m.jabatan || m.unsur).toLowerCase().includes('sekretaris')) || (grp.pcMembers[1] !== kPc ? grp.pcMembers[1] : null) || null;
        pcPacBlocks.push({
          kodeUrut: hurufPc,
          tipe: 'PC',
          labelWilayah: `PC ${grp.nama_pc}`,
          ketua: kPc,
          sekretaris: sPc
        });

        const sortedPacs = Array.from(grp.pacMap.values()).sort((a, b) => a.urutan_pac - b.urutan_pac);
        sortedPacs.forEach((pItem, pIdx) => {
          const kPac = pItem.members.find(m => String(m.jabatan || m.unsur).toLowerCase().includes('ketua')) || pItem.members[0] || null;
          const sPac = pItem.members.find(m => String(m.jabatan || m.unsur).toLowerCase().includes('sekretaris')) || (pItem.members[1] !== kPac ? pItem.members[1] : null) || null;
          pcPacBlocks.push({
            kodeUrut: String(pIdx + 1),
            tipe: 'PAC',
            labelWilayah: `PAC ${pItem.nama_pac}`,
            ketua: kPac,
            sekretaris: sPac
          });
        });
      });
    }

    const daerahSet = new Set(DAERAH_STANDAR_OPTIONS);
    const pcSet = new Set();
    scopeDaerahRows.forEach(r => {
      const d = String(r.korda || '').trim().toUpperCase();
      if (d) daerahSet.add(d);
      const p = String(r.nama_pc || '').trim().toUpperCase();
      if (p) pcSet.add(p);
    });

    const tglRef = kegiatanTerpilih ? kegiatanTerpilih.tanggal : new Date().toISOString().slice(0, 10);
    const hariTanggalDefault = formatHariTanggalIndo(tglRef);
    const bulanDefault = getNamaBulanIndo(tglRef);

    const modePcPacDefault = isLdii && ((pcFilter && pcFilter !== 'ALL') || kelompokFilter === 'PC_PAC');

    let subJudulDefault = 'DAFTAR ANGGOTA & PENGURUS';
    if (access.lockedBidangId !== null) {
      const bObj = semuaBidang.find(b => Number(b.id) === Number(access.lockedBidangId));
      subJudulDefault = String((user && user.nama_bidang) || (bObj && bObj.nama_bidang) || 'PENGURUS BIDANG').toUpperCase();
    } else if (isLdii && pcFilter && pcFilter !== 'ALL') {
      subJudulDefault = `PC DAN PAC LDII KECAMATAN ${pcFilter}`;
    } else if (isLdii && kelompokFilter === 'PC_PAC') {
      subJudulDefault = `PC DAN PAC ${String((lembagaData && lembagaData.nama_organisasi) || 'LDII').toUpperCase()}`;
    } else if (kegiatanTerpilih) {
      subJudulDefault = String(kegiatanTerpilih.nama_kegiatan || '').toUpperCase();
    } else if (kelompokFilter !== 'all') {
      subJudulDefault = `${kelompokFilter.toUpperCase()} ${String((lembagaData && lembagaData.nama_organisasi) || '').toUpperCase()}`.trim();
    } else if (daerahFilter !== 'all') {
      subJudulDefault = `DAERAH ${daerahFilter.toUpperCase()}`;
    } else if (lembagaData && lembagaData.nama_organisasi) {
      subJudulDefault = String(lembagaData.nama_organisasi).toUpperCase();
    }

    return res.render('anggota_cetak_daftar_hadir', {
      pengaturan,
      userSession: user,
      lembagaData,
      isSenkom,
      isLdii,
      access,
      semuaBidang,
      daftarKegiatan,
      kegiatanTerpilih,
      daftarAnggota,
      pcPacBlocks,
      modePcPacDefault,
      daftarDaerah: Array.from(daerahSet),
      daftarPc: Array.from(pcSet).sort((x, y) => x.localeCompare(y, 'id')),
      kelompokFilter,
      daerahFilter,
      bidangFilter,
      pcFilter,
      qFilter,
      tahunAktifInt,
      hariTanggalDefault,
      bulanDefault,
      subJudulDefault
    });
  } catch (err) {
    console.error('Error GET /lembaga-admin/anggota/cetak-daftar-hadir:', err);
    return res.status(500).send('Terjadi kesalahan saat memuat Cetak Daftar Hadir: ' + err.message);
  }
});

router.get('/anggota/cetak-daftar-hadir/export-excel', isLoggedIn, async (req, res) => {
  try {
    await ensurePresensiTables();
    const user = req.session.user;
    const lembagaId = getActiveLembagaId(user);
    const access = resolveAnggotaAccess(user);

    if (!lembagaId || !access.isCentral) {
      req.session.error_msg = 'Akses ditolak. Export Excel Daftar Hadir hanya tersedia untuk Admin dan Sekretaris.';
      return res.redirect('/lembaga-admin/anggota/cetak-daftar-hadir');
    }

    const pengaturan = await getCachedPengaturan();
    const tahunAktifInt = getTahunAktifInt(pengaturan, req);
    const lembagaData = await Lembaga.findByPk(lembagaId);
    const isSenkom = isSenkomLembaga(lembagaData);
    const isLdii = isLdiiLembaga(lembagaData);

    const kelompokFilter = String(req.query.kelompok || 'all').trim();
    const daerahFilter = String(req.query.daerah || 'all').trim();
    const bidangFilter = String(req.query.bidangId || 'all').trim();
    const pcFilter = isLdii ? String(req.query.pc || 'all').trim().toUpperCase() : 'all';
    const formatTabel = String(req.query.format_tabel || '').trim();
    const qFilter = String(req.query.q || '').trim();
    const judulDokumen = String(req.query.judul || (isSenkom ? 'DAFTAR HADIR MUSYAWAROH' : 'DAFTAR HADIR')).trim();
    const subJudulDokumen = String(req.query.subjudul || (lembagaData ? lembagaData.nama_organisasi : '')).trim();
    const hariTanggalDokumen = String(req.query.haritanggal || formatHariTanggalIndo()).trim();
    const barisKosong = Math.min(Math.max(parseInt(req.query.baris_kosong || '0', 10) || 0, 0), 50);

    const whereClause = { lembagaId };
    if (isLdii && pcFilter && pcFilter !== 'ALL') {
      whereClause.nama_pc = pcFilter;
      whereClause.tingkat_struktur = { [Op.in]: ['PC', 'PAC'] };
    } else if (isLdii && kelompokFilter === 'PC_PAC') {
      whereClause.tingkat_struktur = { [Op.in]: ['PC', 'PAC'] };
    } else {
      terapkanFilterKelompokDaftarHadir(whereClause, kelompokFilter);
    }
    if (daerahFilter && daerahFilter !== 'all') whereClause.korda = daerahFilter;
    if (bidangFilter && bidangFilter !== 'all') {
      if (bidangFilter === 'none') whereClause.bidangId = null;
      else {
        const bId = parsePositiveInt(bidangFilter);
        if (bId) whereClause.bidangId = bId;
      }
    }
    if (qFilter) {
      whereClause[Op.or] = [
        { nama_lengkap: { [Op.iLike]: `%${qFilter}%` } },
        { jabatan: { [Op.iLike]: `%${qFilter}%` } },
        { nik: { [Op.iLike]: `%${qFilter}%` } },
        { no_kta: { [Op.iLike]: `%${qFilter}%` } }
      ];
    }

    const anggotaRows = await Anggota.findAll({
      where: whereClause,
      include: [{ model: Bidang, as: 'Bidang', attributes: ['nama_bidang'], required: false }],
      order: [['id', 'ASC']]
    });

    const daftarAnggota = anggotaRows
      .map(r => (r.get ? r.get({ plain: true }) : r))
      .sort((a, b) => {
        const rankA = URUTAN_UNSUR_STRUKTUR[a.unsur] || 99;
        const rankB = URUTAN_UNSUR_STRUKTUR[b.unsur] || 99;
        if (rankA !== rankB) return rankA - rankB;
        const noA = parsePositiveInt(a.no_anggota) || 999999;
        const noB = parsePositiveInt(b.no_anggota) || 999999;
        if (noA !== noB) return noA - noB;
        return Number(a.id) - Number(b.id);
      });

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Daftar Hadir');

    if (isLdii && formatTabel === 'pc_pac') {
      const sortedPcPac = urutkanAnggotaDenganPcPac(
        daftarAnggota.filter(a => ['PC', 'PAC'].includes(String(a.tingkat_struktur || '').toUpperCase())),
        true
      );
      const pcGroupMap = new Map();
      sortedPcPac.forEach(item => {
        const pcName = normalisasiNamaWilayahLdii(item.nama_pc, /^PC\s+/i) || 'LAINNYA';
        if (!pcGroupMap.has(pcName)) {
          pcGroupMap.set(pcName, { nama_pc: pcName, pcMembers: [], pacMap: new Map() });
        }
        const grp = pcGroupMap.get(pcName);
        if (String(item.tingkat_struktur).toUpperCase() === 'PC') {
          grp.pcMembers.push(item);
        } else {
          const pacName = normalisasiNamaWilayahLdii(item.nama_pac, /^PAC\s+/i) || 'PAC';
          if (!grp.pacMap.has(pacName)) {
            grp.pacMap.set(pacName, { nama_pac: pacName, urutan_pac: Number(item.urutan_pac || 0), members: [] });
          }
          grp.pacMap.get(pacName).members.push(item);
        }
      });

      const blocks = [];
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      let pcIdx = 0;
      pcGroupMap.forEach((grp) => {
        const kPc = grp.pcMembers.find(m => String(m.jabatan || m.unsur).toLowerCase().includes('ketua')) || grp.pcMembers[0] || null;
        const sPc = grp.pcMembers.find(m => String(m.jabatan || m.unsur).toLowerCase().includes('sekretaris')) || (grp.pcMembers[1] !== kPc ? grp.pcMembers[1] : null) || null;
        blocks.push({ kodeUrut: alphabet[pcIdx++] || String(pcIdx), labelWilayah: `PC ${grp.nama_pc}`, ketua: kPc, sekretaris: sPc });

        Array.from(grp.pacMap.values()).sort((a, b) => a.urutan_pac - b.urutan_pac).forEach((pItem, pIdx) => {
          const kPac = pItem.members.find(m => String(m.jabatan || m.unsur).toLowerCase().includes('ketua')) || pItem.members[0] || null;
          const sPac = pItem.members.find(m => String(m.jabatan || m.unsur).toLowerCase().includes('sekretaris')) || (pItem.members[1] !== kPac ? pItem.members[1] : null) || null;
          blocks.push({ kodeUrut: String(pIdx + 1), labelWilayah: `PAC ${pItem.nama_pac}`, ketua: kPac, sekretaris: sPac });
        });
      });

      for (let b = 0; b < barisKosong; b++) {
        blocks.push({ kodeUrut: String(blocks.length + 1), labelWilayah: 'PAC ........................', ketua: null, sekretaris: null });
      }

      ws.mergeCells('A1:I1');
      ws.getCell('A1').value = judulDokumen;
      ws.getCell('A1').font = { bold: true, size: 14 };
      ws.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };

      ws.mergeCells('A2:I2');
      ws.getCell('A2').value = subJudulDokumen;
      ws.getCell('A2').font = { bold: true, size: 12 };
      ws.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle' };

      ws.mergeCells('A3:I3');
      ws.getCell('A3').value = `TAHUN ${tahunAktifInt}`;
      ws.getCell('A3').font = { bold: true, size: 12 };
      ws.getCell('A3').alignment = { horizontal: 'center', vertical: 'middle' };

      ws.getCell('A4').value = `HARI, TANGGAL : ${hariTanggalDokumen}`;
      ws.getCell('A4').font = { bold: true, size: 10 };
      ws.getCell('H4').value = daerahFilter !== 'all' ? `DAERAH : ${daerahFilter}` : 'DAERAH :';
      ws.getCell('H4').font = { bold: true, size: 10 };

      const hdr = ws.addRow(['NO', 'PC/PAC', 'Nama', '', '', '', 'No. HP', 'TTD', '']);
      hdr.height = 24;
      hdr.font = { bold: true, size: 11 };
      ws.mergeCells('C5:F5');
      ws.mergeCells('H5:I5');
      hdr.eachCell(c => {
        c.alignment = { horizontal: 'center', vertical: 'middle' };
        c.border = { top: { style: 'medium' }, bottom: { style: 'medium' }, left: { style: 'thin' }, right: { style: 'thin' } };
      });

      let curRow = 6;
      blocks.forEach(blk => {
        const r1 = ws.addRow([
          blk.kodeUrut,
          blk.labelWilayah,
          'Ketua',
          ':',
          1,
          blk.ketua ? blk.ketua.nama_lengkap : '',
          blk.ketua ? (blk.ketua.no_hp || '') : '',
          1,
          ''
        ]);
        const r2 = ws.addRow([
          '',
          '',
          'Sekretaris',
          ':',
          2,
          blk.sekretaris ? blk.sekretaris.nama_lengkap : '',
          blk.sekretaris ? (blk.sekretaris.no_hp || '') : '',
          '',
          2
        ]);
        r1.height = 22;
        r2.height = 22;

        ws.mergeCells(`A${curRow}:A${curRow + 1}`);
        ws.mergeCells(`B${curRow}:B${curRow + 1}`);
        ws.mergeCells(`H${curRow}:H${curRow + 1}`);
        ws.mergeCells(`I${curRow}:I${curRow + 1}`);

        [r1, r2].forEach(rowObj => {
          rowObj.eachCell((cell, colIdx) => {
            cell.font = { size: 10, bold: colIdx <= 2 };
            cell.alignment = {
              vertical: colIdx >= 8 ? 'top' : 'middle',
              horizontal: [1, 2, 4, 5].includes(colIdx) ? 'center' : 'left'
            };
            cell.border = { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } };
          });
        });
        curRow += 2;
      });

      ws.columns = [
        { width: 6 }, { width: 22 }, { width: 12 }, { width: 3 }, { width: 4 },
        { width: 28 }, { width: 16 }, { width: 13 }, { width: 13 }
      ];

      const namaFilePcPac = `Daftar_Hadir_PC_PAC_${pcFilter !== 'ALL' ? pcFilter : 'LDII'}.xlsx`;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${namaFilePcPac}"`);
      await wb.xlsx.write(res);
      return res.end();
    }

    const lastColLetter = isSenkom ? 'H' : 'E';

    ws.mergeCells(`A1:${lastColLetter}1`);
    ws.getCell('A1').value = judulDokumen;
    ws.getCell('A1').font = { bold: true, size: 14 };
    ws.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };

    ws.mergeCells(`A2:${lastColLetter}2`);
    ws.getCell('A2').value = subJudulDokumen || (lembagaData ? lembagaData.nama_organisasi : '');
    ws.getCell('A2').font = { bold: true, size: 12 };
    ws.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle' };

    ws.mergeCells(`A3:${lastColLetter}3`);
    ws.getCell('A3').value = (lembagaData && lembagaData.alamat) ? `Sekretariat : ${lembagaData.alamat}` : `TAHUN ${tahunAktifInt}`;
    ws.getCell('A3').font = { size: 10 };
    ws.getCell('A3').alignment = { horizontal: 'center', vertical: 'middle' };

    ws.getCell('A4').value = `Hari, Tanggal : ${hariTanggalDokumen}`;
    ws.getCell('A4').font = { bold: true, size: 10 };
    ws.getCell(`${lastColLetter}4`).value = daerahFilter !== 'all' ? `DAERAH : ${daerahFilter}` : `TAHUN ${tahunAktifInt}`;
    ws.getCell(`${lastColLetter}4`).font = { bold: true, size: 10 };
    ws.getCell(`${lastColLetter}4`).alignment = { horizontal: 'right' };

    const headerValues = isSenkom
      ? ['NO', 'NAMA', 'JABATAN', 'Call Sign', 'Call Signnas', 'NO. TELP/HP', 'TANDA TANGAN', '']
      : ['NO', 'NAMA', 'JABATAN', 'TTD', ''];

    const hdrRow = ws.addRow(headerValues);
    hdrRow.height = 24;
    hdrRow.font = { bold: true, size: 11 };
    if (isSenkom) {
      ws.mergeCells('G5:H5');
    } else {
      ws.mergeCells('D5:E5');
    }
    hdrRow.eachCell((cell) => {
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = {
        top: { style: 'medium' },
        bottom: { style: 'medium' },
        left: { style: 'thin' },
        right: { style: 'thin' }
      };
    });

    const totalBaris = daftarAnggota.length + barisKosong;
    for (let i = 0; i < totalBaris; i++) {
      const noUrut = i + 1;
      const item = daftarAnggota[i] || null;
      const isOdd = noUrut % 2 === 1;
      const vals = isSenkom
        ? [
            noUrut,
            item ? item.nama_lengkap : '',
            item ? (item.jabatan || item.unsur || '') : '',
            item ? (item.callsign || '') : '',
            item ? (item.callsign_nas || '') : '',
            item ? (item.no_hp || '') : '',
            isOdd ? `${noUrut}.` : '',
            !isOdd ? `${noUrut}.` : ''
          ]
        : [
            noUrut,
            item ? item.nama_lengkap : '',
            item ? (item.jabatan || item.unsur || '') : '',
            isOdd ? `${noUrut}.` : '',
            !isOdd ? `${noUrut}.` : ''
          ];

      const r = ws.addRow(vals);
      r.height = 24;
      r.eachCell((cell, colNum) => {
        cell.font = { size: 10, bold: colNum === 1 };
        cell.alignment = {
          vertical: 'middle',
          horizontal: colNum === 1 ? 'center' : 'left'
        };
        cell.border = {
          top: { style: 'thin' },
          bottom: { style: 'thin' },
          left: { style: 'thin' },
          right: { style: 'thin' }
        };
      });
    }

    ws.columns = isSenkom
      ? [
          { width: 6 }, { width: 32 }, { width: 24 }, { width: 12 }, { width: 14 }, { width: 16 }, { width: 14 }, { width: 14 }
        ]
      : [
          { width: 6 }, { width: 34 }, { width: 26 }, { width: 16 }, { width: 16 }
        ];

    const namaFile = `Daftar_Hadir_${String((lembagaData && lembagaData.nama_organisasi) || 'Lembaga').replace(/[^a-zA-Z0-9]+/g, '_')}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${namaFile}"`);
    await wb.xlsx.write(res);
    return res.end();
  } catch (err) {
    console.error('Error GET /anggota/cetak-daftar-hadir/export-excel:', err);
    return res.status(500).send('Gagal mengekspor Excel Daftar Hadir: ' + err.message);
  }
});

const persuratanRoutes = require("./persuratan");
router.use("/persuratan", isLoggedIn, persuratanRoutes);

module.exports = router;
