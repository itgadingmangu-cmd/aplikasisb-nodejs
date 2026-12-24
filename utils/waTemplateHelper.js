'use strict';

const DEFAULT_TEMPLATES = [
  {
    key: 'pengajuan_baru_pengaju',
    label: '1. Pengajuan Baru (Untuk Pengaju)',
    description: 'Dikirim otomatis ke pengaju saat proposal berhasil diajukan.',
    placeholders: ['nama_lembaga', 'nama_penerima', 'nama_proker', 'bidang', 'tanggal_kegiatan', 'anggaran', 'link_website'],
    body: [
      '{{nama_lembaga}}',
      'السلام عليكم ورحمة الله وبركاته',
      'Yth. {{nama_penerima}},',
      'Pengajuan program kerja Anda telah berhasil masuk ke dalam sistem kami dengan rincian berikut:',
      '- Nama Proker: {{nama_proker}}',
      '- Bidang/Divisi: {{bidang}}',
      '- Tanggal Pelaksanaan: {{tanggal_kegiatan}}',
      '- Estimasi Anggaran: {{anggaran}}',
      '- Status Saat Ini: Menunggu Verifikasi / Review',
      'Kami akan menginformasikan kembali melalui WhatsApp setelah pengajuan ini ditinjau oleh pimpinan/pengurus terkait. Atas perhatian dan kerja samanya, kami ucapkan terima kasih.',
      'الحمد لله جزاكم الله خيرا',
      'والسلام عليكم ورحمة الله وبركاته',
      '🌐 {{link_website}}',
      'Pesan ini dikirim secara otomatis oleh sistem. Mohon tidak membalas pesan ini.'
    ].join('\n')
  },
  {
    key: 'pengajuan_baru_approver',
    label: '2. Pengajuan Baru (Untuk Pimpinan / Ketua)',
    description: 'Dikirim ke Ketua & Admin Lembaga saat ada pengajuan proposal baru (Sekretaris tidak termasuk).',
    placeholders: ['nama_lembaga', 'nama_penerima', 'nama_pengaju', 'bidang', 'nama_proker', 'tanggal_kegiatan', 'anggaran', 'waktu', 'link_sistem', 'link_website'],
    body: [
      '{{nama_lembaga}}',
      'السلام عليكم ورحمة الله وبركاته',
      'Yth. {{nama_penerima}},',
      'Terdapat pengajuan program kerja baru yang membutuhkan peninjauan dan persetujuan Anda dengan rincian sebagai berikut:',
      '- Diajukan oleh: {{nama_pengaju}} ({{bidang}})',
      '- Nama Proker: {{nama_proker}}',
      '- Tanggal Kegiatan: {{tanggal_kegiatan}}',
      '- Pengajuan Dana: {{anggaran}}',
      '- Waktu Pengajuan: {{waktu}}',
      'Silakan tinjau detail proposal dan berikan keputusan melalui tautan sistem berikut:',
      '{{link_sistem}}',
      'Demikian informasi ini kami sampaikan. Atas perhatian dan perkenannya, kami ucapkan terima kasih.',
      'الحمد لله جزاكم الله خيرا',
      'والسلام عليكم ورحمة الله وبركاته',
      '🌐 {{link_website}}',
      'Pesan ini dikirim secara otomatis oleh sistem.'
    ].join('\n')
  },
  {
    key: 'proposal_disetujui_pengaju',
    label: '3. Status Disetujui (Untuk Pengaju / Bidang)',
    description: 'Dikirim ke bidang/pengaju saat proposal disetujui Ketua.',
    placeholders: ['nama_lembaga', 'nama_penerima', 'nama_proker', 'tanggal_kegiatan', 'anggaran', 'catatan', 'link_sistem', 'link_website'],
    body: [
      '{{nama_lembaga}}',
      'السلام عليكم ورحمة الله وبركاته',
      'Yth. {{nama_penerima}},',
      'Alhamdulillah, pengajuan program kerja Anda telah DISETUJUI oleh pimpinan/pengurus dengan rincian:',
      '- Nama Proker: {{nama_proker}}',
      '- Tanggal Pelaksanaan: {{tanggal_kegiatan}}',
      '- Anggaran Disetujui: {{anggaran}}',
      '- Catatan Pimpinan: {{catatan}}',
      'Silakan melanjutkan ke tahap persiapan pelaksanaan sesuai jadwal yang telah ditetapkan. Semoga kegiatan berjalan lancar, sukses, dan barokah. Atas kerja samanya, kami ucapkan terima kasih.',
      'الحمد لله جزاكم الله خيرا',
      'والسلام عليكم ورحمة الله وبركاته',
      '🌐 {{link_website}}',
      'Pesan ini dikirim secara otomatis oleh sistem.'
    ].join('\n')
  },
  {
    key: 'proposal_revisi_ditolak',
    label: '4. Perlu Revisi / Ditolak (Untuk Pengaju / Bidang)',
    description: 'Dikirim ke bidang/pengaju saat proposal memerlukan revisi atau ditolak.',
    placeholders: ['nama_lembaga', 'nama_penerima', 'nama_proker', 'status', 'catatan', 'link_sistem', 'link_website'],
    body: [
      '{{nama_lembaga}}',
      'السلام عليكم ورحمة الله وبركاته',
      'Yth. {{nama_penerima}},',
      'Terdapat pembaruan status terkait pengajuan program kerja Anda dengan detail berikut:',
      '- Nama Proker: {{nama_proker}}',
      '- Status: {{status}}',
      '- Catatan / Alasan: {{catatan}}',
      'Silakan periksa kembali detail pengajuan melalui sistem untuk melakukan perbaikan dan pengajuan ulang. Atas perhatian dan kerja samanya, kami ucapkan terima kasih.',
      'الحمد لله جزاكم الله خيرا',
      'والسلام عليكم ورحمة الله وبركاته',
      '🌐 {{link_website}}',
      'Pesan ini dikirim secara otomatis oleh sistem.'
    ].join('\n')
  },
  {
    key: 'pengesahan_proker',
    label: '5. Pengesahan Proker & RAB Tahunan (Semua Pengurus + Pembina)',
    description: 'Dikirim saat tahun anggaran dikunci/disahkan oleh Pusat, termasuk ke Pembina LDII yang terhubung di Daftar Anggota.',
    placeholders: ['nama_lembaga', 'nama_penerima', 'tahun', 'status', 'waktu', 'link_sistem', 'link_website'],
    body: [
      '{{nama_lembaga}}',
      'السلام عليكم ورحمة الله وبركاته',
      'Yth. {{nama_penerima}},',
      'Alhamdulillah, Program Kerja dan Rencana Anggaran Biaya (RAB) Tahun Anggaran {{tahun}} telah resmi DIKUNCI / DISAHKAN oleh Pimpinan Pusat dengan rincian sebagai berikut:',
      '- Tahun Anggaran: {{tahun}}',
      '- Status Sistem: {{status}}',
      '- Waktu Pengesahan: {{waktu}}',
      'Dengan disahkannya proker dan RAB tersebut, masing-masing bidang kini dapat mulai mengajukan proposal kegiatan sesuai jadwal yang telah ditetapkan. Silakan mengakses sistem melalui tautan berikut:',
      '{{link_sistem}}',
      'Demikian informasi ini kami sampaikan. Semoga seluruh program kerja dapat berjalan lancar, sukses, dan barokah. Atas perhatian dan kerja samanya, kami ucapkan terima kasih.',
      'الحمد لله جزاكم الله خيرا',
      'والسلام عليكم ورحمة الله وبركاته',
      '🌐 {{link_website}}',
      'Pesan ini dikirim secara otomatis oleh sistem. Mohon tidak membalas pesan ini.'
    ].join('\n')
  },
  {
    key: 'proposal_disetujui_bendahara',
    label: '6. Proposal Disetujui (Untuk Bendahara & Wakil Bendahara)',
    description: 'Dikirim ke Bendahara Utama & Wakil Bendahara untuk proses pencairan dana.',
    placeholders: ['nama_lembaga', 'nama_penerima', 'nama_pengaju', 'bidang', 'nama_proker', 'tanggal_kegiatan', 'anggaran', 'catatan', 'link_sistem', 'link_website'],
    body: [
      '{{nama_lembaga}}',
      'السلام عليكم ورحمة الله وبركاته',
      'Yth. {{nama_penerima}},',
      'Terdapat pengajuan program kerja yang telah DISETUJUI oleh Ketua dan menunggu proses pencairan dana dengan rincian sebagai berikut:',
      '- Diajukan oleh: {{nama_pengaju}} ({{bidang}})',
      '- Nama Proker: {{nama_proker}}',
      '- Tanggal Pelaksanaan: {{tanggal_kegiatan}}',
      '- Anggaran Disetujui: {{anggaran}}',
      '- Catatan Pimpinan: {{catatan}}',
      'Silakan proses pencairan dana melalui tautan sistem berikut:',
      '{{link_sistem}}',
      'Demikian informasi ini kami sampaikan. Atas perhatian dan kerja samanya, kami ucapkan terima kasih.',
      'الحمد لله جزاكم الله خيرا',
      'والسلام عليكم ورحمة الله وبركاته',
      '🌐 {{link_website}}',
      'Pesan ini dikirim secara otomatis oleh sistem.'
    ].join('\n')
  },
  {
    key: 'pencairan_dicairkan',
    label: '7. Dana Proposal Dicairkan (Ketua & Pengaju)',
    description: 'Dikirim saat Bendahara mencairkan dana proposal.',
    placeholders: ['nama_lembaga', 'nama_penerima', 'nama_proker', 'anggaran', 'catatan', 'link_sistem', 'link_website'],
    body: [
      '{{nama_lembaga}}',
      'السلام عليكم ورحمة الله وبركاته',
      'Yth. {{nama_penerima}},',
      'Alhamdulillah, dana untuk program kerja berikut telah DICAIRKAN oleh Bendahara:',
      '- Nama Proker: {{nama_proker}}',
      '- Anggaran: {{anggaran}}',
      '- Status: DANA DICAIRKAN',
      '- Catatan Bendahara: {{catatan}}',
      'Silakan melanjutkan pelaksanaan kegiatan serta mengunggah bukti nota dan LPJ melalui tautan berikut:',
      '{{link_sistem}}',
      'Semoga kegiatan berjalan lancar, sukses, dan barokah. Atas perhatian dan kerja samanya, kami ucapkan terima kasih.',
      'الحمد لله جزاكم الله خيرا',
      'والسلام عليكم ورحمة الله وبركاته',
      '🌐 {{link_website}}',
      'Pesan ini dikirim secara otomatis oleh sistem.'
    ].join('\n')
  },
  {
    key: 'pencairan_ditolak',
    label: '8. Pencairan Dana Ditolak (Ketua & Pengaju)',
    description: 'Dikirim saat Bendahara menolak pencairan dana proposal.',
    placeholders: ['nama_lembaga', 'nama_penerima', 'nama_proker', 'catatan', 'link_sistem', 'link_website'],
    body: [
      '{{nama_lembaga}}',
      'السلام عليكم ورحمة الله وبركاته',
      'Yth. {{nama_penerima}},',
      'Terdapat pembaruan status pencairan dana program kerja Anda dengan rincian sebagai berikut:',
      '- Nama Proker: {{nama_proker}}',
      '- Status: PENCAIRAN DITOLAK',
      '- Catatan / Alasan: {{catatan}}',
      'Silakan periksa detail pengajuan melalui tautan sistem berikut:',
      '{{link_sistem}}',
      'Atas perhatian dan kerja samanya, kami ucapkan terima kasih.',
      'الحمد لله جزاكم الله خيرا',
      'والسلام عليكم ورحمة الله وبركاته',
      '🌐 {{link_website}}',
      'Pesan ini dikirim secara otomatis oleh sistem.'
    ].join('\n')
  },
  {
    key: 'lpj_baru_review',
    label: '9. LPJ Baru Menunggu Review (Bendahara, Wakil Bendahara & Ketua)',
    description: 'Dikirim saat bidang mengunggah nota & LPJ untuk direview.',
    placeholders: ['nama_lembaga', 'nama_penerima', 'nama_proker', 'bidang', 'waktu', 'link_sistem', 'link_website'],
    body: [
      '{{nama_lembaga}}',
      'السلام عليكم ورحمة الله وبركاته',
      'Yth. {{nama_penerima}},',
      'Laporan Pertanggungjawaban (LPJ) dan bukti nota kegiatan telah diunggah dan menunggu peninjauan Anda dengan rincian sebagai berikut:',
      '- Nama Proker: {{nama_proker}}',
      '- Bidang/Divisi: {{bidang}}',
      '- Waktu Unggah: {{waktu}}',
      'Silakan tinjau detail LPJ melalui tautan sistem berikut:',
      '{{link_sistem}}',
      'Atas perhatian dan kerja samanya, kami ucapkan terima kasih.',
      'الحمد لله جزاكم الله خيرا',
      'والسلام عليكم ورحمة الله وبركاته',
      '🌐 {{link_website}}',
      'Pesan ini dikirim secara otomatis oleh sistem.'
    ].join('\n')
  },
  {
    key: 'lpj_review_hasil',
    label: '10. Hasil Review LPJ (Untuk Pengaju / Bidang)',
    description: 'Dikirim saat LPJ disetujui atau diminta revisi oleh reviewer.',
    placeholders: ['nama_lembaga', 'nama_penerima', 'nama_proker', 'status', 'reviewer', 'catatan', 'link_sistem', 'link_website'],
    body: [
      '{{nama_lembaga}}',
      'السلام عليكم ورحمة الله وبركاته',
      'Yth. {{nama_penerima}},',
      'Terdapat pembaruan status review LPJ program kerja Anda dengan rincian sebagai berikut:',
      '- Nama Proker: {{nama_proker}}',
      '- Status: {{status}}',
      '- Reviewer: {{reviewer}}',
      '- Catatan: {{catatan}}',
      'Silakan periksa detail LPJ melalui tautan sistem berikut:',
      '{{link_sistem}}',
      'Atas perhatian dan kerja samanya, kami ucapkan terima kasih.',
      'الحمد لله جزاكم الله خيرا',
      'والسلام عليكم ورحمة الله وبركاته',
      '🌐 {{link_website}}',
      'Pesan ini dikirim secara otomatis oleh sistem.'
    ].join('\n')
  }
];

const DEFAULT_MAP = new Map(DEFAULT_TEMPLATES.map(t => [t.key, t]));

const SAMPLE_VARS = {
  nama_lembaga: 'LDII KABUPATEN JOMBANG',
  nama_penerima: 'H. Ahmad Fauzi',
  nama_pengaju: 'Budi Santoso',
  bidang: 'Pendidikan & Dakwah',
  nama_proker: 'Pengajian Rutin & Pembinaan Generasi',
  tanggal_kegiatan: '15 Januari 2027',
  anggaran: 'Rp 2.500.000',
  waktu: '24 Desember 2026 pukul 14.00 WIB',
  tahun: '2027',
  status: 'PERLU REVISI',
  catatan: 'Mohon sesuaikan rincian konsumsi pada RAB.',
  reviewer: 'Bendahara Utama',
  link_sistem: 'https://ldii.sisprojbg.online/lembaga-admin/proker/proposal/12',
  link_website: 'https://ldii.sisprojbg.online'
};

let tableReadyPromise = null;
let cacheData = { ts: 0, map: new Map() };
const CACHE_TTL_MS = 60000;

async function ensureTable() {
  const db = require('../models');
  if (!db.WaTemplate) return null;
  if (!tableReadyPromise) {
    tableReadyPromise = db.WaTemplate.sync().catch(err => {
      tableReadyPromise = null;
      throw err;
    });
  }
  await tableReadyPromise;
  return db.WaTemplate;
}

function invalidateCache() {
  cacheData = { ts: 0, map: new Map() };
}

async function loadCustomMap(force = false) {
  if (!force && cacheData.ts && (Date.now() - cacheData.ts < CACHE_TTL_MS)) {
    return cacheData.map;
  }
  try {
    const WaTemplate = await ensureTable();
    if (!WaTemplate) return new Map();
    const rows = await WaTemplate.findAll({ raw: true });
    const map = new Map();
    for (const row of rows) {
      if (row && row.key && row.body && String(row.body).trim()) {
        map.set(row.key, row);
      }
    }
    cacheData = { ts: Date.now(), map };
    return map;
  } catch (err) {
    console.error('[WaTemplateHelper] Gagal memuat template DB, memakai default:', err.message);
    return new Map();
  }
}

async function getAllTemplates() {
  const customMap = await loadCustomMap(true);
  return DEFAULT_TEMPLATES.map(def => {
    const row = customMap.get(def.key);
    return {
      key: def.key,
      label: def.label,
      description: def.description,
      placeholders: def.placeholders,
      defaultBody: def.body,
      body: row ? String(row.body) : def.body,
      isCustom: !!row,
      updatedAt: row && row.updatedAt ? row.updatedAt : null,
      updatedBy: row && row.updated_by ? row.updated_by : null
    };
  });
}

async function getTemplateBody(key) {
  const def = DEFAULT_MAP.get(key);
  if (!def) return null;
  const customMap = await loadCustomMap(false);
  const row = customMap.get(key);
  return row ? String(row.body) : def.body;
}

async function saveTemplateBody(key, body, updatedBy = null) {
  if (!DEFAULT_MAP.has(key)) {
    return { ok: false, message: 'Key template tidak dikenal.' };
  }
  const cleanBody = String(body || '').replace(/\r\n/g, '\n').trim();
  if (!cleanBody) {
    return { ok: false, message: 'Isi redaksi template tidak boleh kosong.' };
  }
  if (cleanBody.length > 4000) {
    return { ok: false, message: 'Isi template maksimal 4000 karakter.' };
  }
  const WaTemplate = await ensureTable();
  if (!WaTemplate) {
    return { ok: false, message: 'Model WaTemplate belum terdaftar di Sequelize.' };
  }
  await WaTemplate.upsert({
    key,
    body: cleanBody,
    updated_by: updatedBy ? String(updatedBy).slice(0, 100) : null
  });
  invalidateCache();
  return { ok: true, key, body: cleanBody };
}

async function resetTemplateBody(key) {
  const def = DEFAULT_MAP.get(key);
  if (!def) {
    return { ok: false, message: 'Key template tidak dikenal.' };
  }
  const WaTemplate = await ensureTable();
  if (!WaTemplate) {
    return { ok: false, message: 'Model WaTemplate belum terdaftar di Sequelize.' };
  }
  await WaTemplate.destroy({ where: { key } });
  invalidateCache();
  return { ok: true, key, body: def.body };
}

function renderTemplate(templateStr, vars = {}) {
  if (!templateStr) return '';
  return String(templateStr).replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k) => {
    const val = vars[k];
    if (val === undefined || val === null || String(val).trim() === '') return '-';
    return String(val);
  });
}

module.exports = {
  DEFAULT_TEMPLATES,
  SAMPLE_VARS,
  getAllTemplates,
  getTemplateBody,
  saveTemplateBody,
  resetTemplateBody,
  renderTemplate
};
