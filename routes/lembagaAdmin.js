const express = require('express');
const router = express.Router();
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
    Pengaturan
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
    'print_ttd_ketua_img', 'print_ttd_pengaju_img', 'print_ttd_pembina_img'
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

function getTahunAktifInt(pengaturan) {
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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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
        const tahunAktifInt = getTahunAktifInt(pengaturan);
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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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
router.get('/pengurus', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const lembagaId = getActiveLembagaId(req.session.user);
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan);

        const [lembagaData, users, bidangs] = await Promise.all([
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
            })
        ]);

        if (!lembagaData) {
            req.session.error_msg = 'Data lembaga tidak ditemukan!';
            return res.redirect('/lembaga-admin');
        }
        lembagaData.Users = users;
        lembagaData.Bidangs = bidangs;

        return res.render('kelola_pengurus', {
            pengaturan,
            userSession: req.session.user,
            lembagaData
        });
    } catch (err) {
        console.error('Error halaman pengurus:', err);
        return res.status(500).send('Terjadi kesalahan pada server: ' + err.message);
    }
});

router.post('/pengurus/tambah', isLoggedIn, isAdminLembaga, async (req, res) => {
    try {
        const { nama_lengkap, username, password, role, jabatan, id_bidang } = req.body;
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
        const lembagaAktifObj = await Lembaga.findByPk(lembagaId, { attributes: ['id', 'nama_organisasi', 'nama'] });
        let safeRole = role || 'pengurus_bidang';
        if (safeRole === 'wakil_bendahara' && !isLembagaLdii(lembagaAktifObj)) {
            safeRole = 'pengurus_bidang';
        }

        await User.create({
            nama_lengkap: nama_lengkap.trim(),
            username: cleanUsername,
            password: hashedPassword,
            role: safeRole,
            jabatan: jabatan ? jabatan.trim() : null,
            id_bidang: validBidangId,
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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

        const [targetUser, lembagaData, bidangs] = await Promise.all([
            User.findOne({
                where: { id: userId, lembagaId },
                attributes: USER_SAFE_ATTRIBUTES
            }),
            Lembaga.findByPk(lembagaId, { attributes: LEMBAGA_LIGHT_ATTRIBUTES }),
            Bidang.findAll({
                where: { lembagaId, tahun: tahunAktifInt },
                order: [['id', 'ASC']]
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
            lembagaData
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
        const { nama_lengkap, username, password, role, jabatan, id_bidang } = req.body;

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

        const lembagaAktifEdit = await Lembaga.findByPk(lembagaId, { attributes: ['id', 'nama_organisasi', 'nama'] });
        let safeEditRole = role || targetUser.role;
        if (safeEditRole === 'wakil_bendahara' && !isLembagaLdii(lembagaAktifEdit)) {
            safeEditRole = 'pengurus_bidang';
        }

        targetUser.nama_lengkap = nama_lengkap && nama_lengkap.trim() !== '' ? nama_lengkap.trim() : targetUser.nama_lengkap;
        targetUser.role = safeEditRole;
        targetUser.jabatan = jabatan ? jabatan.trim() : targetUser.jabatan;
        targetUser.id_bidang = validBidangId;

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
        const tahunAktifInt = getTahunAktifInt(pengaturan);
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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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

router.post('/proker/edit/:id', isLoggedIn, async (req, res) => {
    try {
        const prokerId = parsePositiveInt(req.params.id);
        const user = req.session.user;
        const lembagaId = getActiveLembagaId(user);
        const { nama_program, bidangId, deskripsi, status } = req.body;
        const pengaturan = await getCachedPengaturan();
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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

router.post('/proker/hapus/:id', isLoggedIn, async (req, res) => {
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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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

router.post('/proker/rab/tambah/:id', isLoggedIn, async (req, res) => {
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

router.post('/proker/rab/edit/:idItem', isLoggedIn, async (req, res) => {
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

router.get('/proker/rab/hapus/:idItem', isLoggedIn, async (req, res) => {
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
        const tahunAktifInt = getTahunAktifInt(pengaturan);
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
        const tahunAktifInt = getTahunAktifInt(pengaturan);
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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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

        return res.render('rekap_global_form', {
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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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
        const tahunAktifInt = getTahunAktifInt(pengaturan);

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
    const tahunDipilih = parseInt(req.query.tahun, 10) || getTahunAktifInt(pengaturan) || now.getFullYear();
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

    const tahun = parseInt(req.body.tahun, 10) || getTahunAktifInt(pengaturan) || new Date().getFullYear();
    const aksiSimpan = String((req.body && req.body.aksi_simpan) || '').trim();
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
    const tahunAktif = getTahunAktifInt(pengaturan);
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

    const tahunAktif = getTahunAktifInt(pengaturan);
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

module.exports = router;
