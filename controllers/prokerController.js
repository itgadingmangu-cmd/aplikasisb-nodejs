const { kirimNotif } = require('../utils/notifikasiHelper');
'use strict';
const { Proker, Bidang, RincianBiaya, Proposal, Lembaga, User, Realisasi } = require('../models');
const { Op } = require('sequelize');

const prokerController = {
    index: async (req, res) => {
        try {
            const lembagaId = req.session.user.lembagaId;
            const tahunAktif = req.tahunAktif || 2026;

            const bidangLembaga = await Bidang.findAll({ 
                where: { 
                    lembagaId: lembagaId, 
                    tahun: tahunAktif 
                } 
            });
            const bidangIds = bidangLembaga.map(b => b.id);

            const prokers = await Proker.findAll({
                where: { 
                    bidangId: bidangIds,
                    tahun: tahunAktif 
                },
                include: [{ model: Bidang, as: 'Bidang', attributes: ['nama_bidang'] }],
                order: [['createdAt', 'DESC']]
            });

            res.render('proker/index', {
                title: 'Manajemen Program Kerja',
                user: req.session.user,
                prokers,
                bidangs: bidangLembaga
            });
        } catch (error) {
            console.error(error);
            res.status(500).send('Terjadi kesalahan pada server');
        }
    },

    create: async (req, res) => {
        try {
            const lembagaId = req.session.user.lembagaId;
            const tahunAktif = req.tahunAktif || 2026;

            const bidangs = await Bidang.findAll({ 
                where: { 
                    lembagaId: lembagaId,
                    tahun: tahunAktif 
                } 
            });
            
            res.render('proker/tambah', {
                title: 'Tambah Program Kerja Baru',
                user: req.session.user,
                bidangs
            });
        } catch (error) {
            console.error(error);
            res.status(500).send('Terjadi kesalahan saat memuat form');
        }
    },

    store: async (req, res) => {
        try {
            const { nama_program, bidangId, status, deskripsi, jenis } = req.body;
            const tahunAktif = req.tahunAktif || 2026;
            
            let bulanPelaksanaan = req.body.waktu_pelaksanaan || req.body.bulan;
            if (Array.isArray(bulanPelaksanaan)) {
                bulanPelaksanaan = bulanPelaksanaan.join(',');
            } else if (!bulanPelaksanaan) {
                bulanPelaksanaan = ''; 
            }

            await Proker.create({
                nama_program,
                bidangId,
                waktu_pelaksanaan: bulanPelaksanaan,
                status: status || 'Direncanakan',
                deskripsi,
                anggaran: 0,
                jenis: req.isTahunTerkunci ? 'Insidentil' : (jenis || 'Reguler'),
                tahun: tahunAktif
            });

            req.session.success_msg = 'Program Kerja / Kegiatan berhasil ditambahkan!';
            res.redirect('/proker');
        } catch (error) {
            console.error("ERROR STORE PROKER:", error);
            req.session.error_msg = 'Gagal menambahkan Program Kerja: ' + error.message;
            res.redirect('/proker');
        }
    },

    storeRAB: async (req, res) => {
        try {
            const { prokerId, nama_item, satuan } = req.body;
            
            const volume = parseInt(req.body.volume || req.body.jumlah) || 0;
            const harga_satuan = parseInt(req.body.harga_satuan) || 0;
            const total = volume * harga_satuan;

            await RincianBiaya.create({
                prokerId,
                nama_item,
                satuan: satuan || '',
                volume,
                harga_satuan,
                total
            });

            req.session.success_msg = 'Rincian biaya (RAB) berhasil ditambahkan!';
            res.redirect('back');
        } catch (error) {
            console.error("ERROR STORE RAB:", error);
            req.session.error_msg = 'Gagal menambahkan rincian biaya: ' + error.message;
            res.redirect('back');
        }
    },

   ajukanProposal: async (req, res) => {
        try {
            const { id } = req.params; 
            const proposal = await Proposal.findByPk(id); 

            if (!proposal) {
                req.session.error_msg = 'Program kerja atau proposal tidak ditemukan.';
                return res.redirect('/lembaga-admin/proker');
            }

            proposal.status = 'Diajukan';
            if ('status_pencairan' in proposal) {
                proposal.status_pencairan = null;
            }
            if ('catatan_pencairan' in proposal) {
                proposal.catatan_pencairan = null;
            }
            await proposal.save();

            // /* NOTIF_AJUKAN_PROPOSAL */
            const { buildProkerTemplateVars } = require('../utils/notifikasiHelper');
            const prokerAjukan = await Proker.findByPk(proposal.prokerId, { attributes: ['id', 'nama_program', 'bidangId', 'tahun', 'anggaran', 'waktu_pelaksanaan'] });
            const namaProgAjukan = (prokerAjukan && prokerAjukan.nama_program) || 'Program Kerja';
            const thnAjukan = (prokerAjukan && prokerAjukan.tahun) || new Date().getFullYear();
            const linkAjukan = `/lembaga-admin/proker/proposal/${proposal.prokerId}`;
            const actorAjukan = req.session.user ? req.session.user.id : null;
            const pengajuId = proposal.userId || actorAjukan;
            const pengajuUserAjukan = (!proposal.userId || (actorAjukan && Number(proposal.userId) === Number(actorAjukan))) ? (req.session.user || null) : null;
            const varsAjukan = await buildProkerTemplateVars({ proposal, proker: prokerAjukan, pengajuUser: pengajuUserAjukan });

            if (pengajuId) {
                kirimNotif({
                    lembagaId: proposal.lembagaId,
                    userIds: [pengajuId],
                    excludeUserId: null,
                    judul: 'Pengajuan Proposal Berhasil Masuk',
                    pesan: `Pengajuan proposal "${namaProgAjukan}" telah masuk dan menunggu verifikasi/review pimpinan.`,
                    link_url: linkAjukan,
                    kategori: 'proposal',
                    tahun: thnAjukan,
                    templateKey: 'pengajuan_baru_pengaju',
                    templateVars: varsAjukan
                });
            }

            kirimNotif({
                lembagaId: proposal.lembagaId,
                targetRoles: ['ketua', 'admin_lembaga'],
                excludeUserId: actorAjukan,
                judul: 'Pengajuan Proposal Baru',
                pesan: `Proposal "${namaProgAjukan}" telah diajukan dan menunggu persetujuan Ketua.`,
                link_url: linkAjukan,
                kategori: 'proposal',
                tahun: thnAjukan,
                templateKey: 'pengajuan_baru_approver',
                templateVars: varsAjukan
            });

            req.session.success_msg = 'Proposal berhasil diajukan kepada Ketua/Pimpinan!';
            res.redirect(`/lembaga-admin/proker/proposal/${proposal.prokerId}`);
        } catch (error) {
            console.error("ERROR AJUKAN PROPOSAL:", error);
            req.session.error_msg = 'Gagal mengajukan proposal: ' + error.message;
            res.redirect('/lembaga-admin/proker');
        }
    },

    reviewApprovalKetua: async (req, res) => {
        try {
            const { id } = req.params;
            const { 
                aksi, 
                catatan_revisi, 
                status,
                show_stempel,
                show_ttd_ketua_img,
                show_ttd_pengaju_img,
                show_ttd_pembina_img,
                show_ketua,
                show_pengaju,
                show_pembina_lembaga,
                show_pembina 
            } = req.body; 

            const proposal = await Proposal.findByPk(id); 
            if (!proposal) {
                req.session.error_msg = 'Proposal tidak ditemukan.';
                return res.redirect('/lembaga-admin/proposal');
            }

            const rawKeputusan = aksi || status || '';
            const keputusan = rawKeputusan.trim().toLowerCase();
            
            let statusBaru = 'Diajukan';
            let catatanBaru = null;

            if (keputusan === 'disetujui') {
                statusBaru = 'Disetujui'; 
                catatanBaru = null;
            } else if (keputusan === 'revisi' || keputusan === 'perlu revisi') {
                statusBaru = 'Perlu Revisi';
                catatanBaru = catatan_revisi && catatan_revisi.trim() !== '' 
                    ? catatan_revisi.trim() 
                    : 'Mohon perbaiki proposal kegiatan ini sesuai arahan pimpinan.';
            } else {
                statusBaru = 'Perlu Revisi';
                catatanBaru = catatan_revisi || 'Mohon perbaiki proposal.';
            }

            await Proposal.update({
                status: statusBaru,
                catatan_revisi: catatanBaru
            }, {
                where: { id: id }
            });

            if (proposal.lembagaId) {
                await Lembaga.update({
                    print_stempel: show_stempel ? true : false,
                    print_ttd_ketua_img: show_ttd_ketua_img ? true : false,
                    print_ttd_pengaju_img: show_ttd_pengaju_img ? true : false,
                    print_ttd_pembina_img: show_ttd_pembina_img ? true : false,
                    print_ketua: show_ketua ? true : false,
                    print_pengaju: show_pengaju ? true : false,
                    print_pembina_lembaga: show_pembina_lembaga ? true : false,
                    print_pembina: show_pembina ? true : false
                }, { 
                    where: { id: proposal.lembagaId } 
                });
            }

            // /* NOTIF_REVIEW_KETUA */
            const { buildProkerTemplateVars: buildVarsRev } = require('../utils/notifikasiHelper');
            const prokerRev = await Proker.findByPk(proposal.prokerId, { attributes: ['id', 'nama_program', 'bidangId', 'tahun', 'anggaran', 'waktu_pelaksanaan'] });
            const namaProgRev = (prokerRev && prokerRev.nama_program) || 'Program Kerja';
            const thnRev = (prokerRev && prokerRev.tahun) || new Date().getFullYear();
            const linkRev = `/lembaga-admin/proker/proposal/${proposal.prokerId}`;
            const actorRev = req.session.user ? req.session.user.id : null;
            const varsRev = await buildVarsRev({
                proposal,
                proker: prokerRev,
                extra: {
                    status: String(statusBaru || 'Perlu Revisi').toUpperCase(),
                    catatan: catatanBaru || '-'
                }
            });

            if (statusBaru === 'Disetujui') {
                kirimNotif({
                    lembagaId: proposal.lembagaId,
                    targetRoles: ['bendahara'],
                    excludeUserId: actorRev,
                    judul: 'Proposal Disetujui — Siap Dicairkan',
                    pesan: `Ketua menyetujui proposal "${namaProgRev}". Menunggu proses pencairan dana oleh Bendahara.`,
                    link_url: linkRev,
                    kategori: 'proposal',
                    tahun: thnRev,
                    templateKey: 'proposal_disetujui_bendahara',
                    templateVars: varsRev
                });
                kirimNotif({
                    lembagaId: proposal.lembagaId,
                    bidangId: prokerRev ? prokerRev.bidangId : null,
                    userIds: proposal.userId ? [proposal.userId] : [],
                    excludeUserId: actorRev,
                    judul: 'Proposal Anda Disetujui Ketua',
                    pesan: `Proposal "${namaProgRev}" telah disetujui Ketua dan diteruskan ke Bendahara untuk pencairan.`,
                    link_url: linkRev,
                    kategori: 'proposal',
                    tahun: thnRev,
                    templateKey: 'proposal_disetujui_pengaju',
                    templateVars: varsRev
                });
            } else {
                kirimNotif({
                    lembagaId: proposal.lembagaId,
                    bidangId: prokerRev ? prokerRev.bidangId : null,
                    userIds: proposal.userId ? [proposal.userId] : [],
                    excludeUserId: actorRev,
                    judul: 'Proposal Perlu Revisi',
                    pesan: `Proposal "${namaProgRev}" memerlukan revisi. Catatan Ketua: ${catatanBaru || '-'}`,
                    link_url: linkRev,
                    kategori: 'proposal',
                    tahun: thnRev,
                    templateKey: 'proposal_revisi_ditolak',
                    templateVars: varsRev
                });
            }

            req.session.success_msg = statusBaru === 'Disetujui'
                ? 'Proposal disetujui & Konfigurasi TTD disimpan!'
                : `Proposal dikembalikan dengan status: ${statusBaru} & catatan telah dikirim.`;
            return res.redirect(`/lembaga-admin/proker/proposal/${proposal.prokerId}`);
        } catch (error) {
            console.error("ERROR REVIEW KETUA:", error);
            req.session.error_msg = 'Gagal memproses approval ketua: ' + error.message;
            return res.redirect('/lembaga-admin/proposal');
        }
    },

    prosesPencairanBendahara: async (req, res) => {
        try {
            const user = req.session.user;
            const jabatanUser = String((user && user.jabatan) || '').trim().toLowerCase();
            const bidangUser = String((user && user.nama_bidang) || '').trim().toLowerCase();
            const usernameUser = String((user && user.username) || '').trim().toLowerCase();
            const roleUser = String((user && user.role) || '').trim().toLowerCase();
            const isWakilUser =
                roleUser === 'wakil_bendahara' ||
                jabatanUser.includes('wakil') ||
                bidangUser.includes('wakil') ||
                usernameUser.includes('wakil');
            const isBendaharaUtama =
                Boolean(user) &&
                !isWakilUser &&
                (roleUser === 'bendahara_utama' || jabatanUser === 'bendahara' || jabatanUser === 'bendahara utama' || bidangUser === 'bendahara');

            if (!isBendaharaUtama) {
                req.session.error_msg = 'Akses ditolak! Hanya Bendahara Utama yang berhak memproses eksekusi pencairan.';
                return res.redirect('/lembaga-admin/proposal');
            }

            const { id } = req.params;
            const { keputusan_bendahara, alasan_penolakan } = req.body; 

            const proposal = await Proposal.findByPk(id); 
            if (!proposal) {
                req.session.error_msg = 'Proposal tidak ditemukan di dalam database.';
                return res.redirect('/lembaga-admin/proposal');
            }

            if (proposal.userId && Number(proposal.userId) === Number(user.id)) {
                req.session.error_msg = 'Pencairan atas pengajuan kegiatan sendiri tidak dapat dieksekusi langsung oleh pengaju. Mohon koordinasikan dengan pimpinan/otoritas terkait.';
                return res.redirect(`/lembaga-admin/proker/proposal/${proposal.prokerId}`);
            }

            const keputusan = (keputusan_bendahara || '').trim().toLowerCase();
            let statusBaru = 'Disetujui';
            let catatanBaru = null;

            if (keputusan === 'cairkan') {
                statusBaru = 'Dana Dicairkan'; 
                catatanBaru = null; 
            } else if (keputusan === 'tolak') {
                statusBaru = 'Dana Ditolak'; 
                catatanBaru = alasan_penolakan && alasan_penolakan.trim() !== '' 
                    ? alasan_penolakan.trim() 
                    : 'Pencairan dana ditolak oleh bagian keuangan.';
            } else {
                req.session.error_msg = 'Pilihan eksekusi bendahara tidak valid.';
                return res.redirect(`/lembaga-admin/proker/proposal/${proposal.prokerId}`);
            }

            await Proposal.update({
                status: statusBaru,
                catatan_revisi: catatanBaru
            }, {
                where: { id: id }
            });

            // /* NOTIF_PENCAIRAN_BENDAHARA */
            const { buildProkerTemplateVars: buildVarsCair } = require('../utils/notifikasiHelper');
            const prokerCair = await Proker.findByPk(proposal.prokerId, { attributes: ['id', 'nama_program', 'bidangId', 'tahun', 'anggaran', 'waktu_pelaksanaan'] });
            const namaProgCair = (prokerCair && prokerCair.nama_program) || 'Program Kerja';
            const thnCair = (prokerCair && prokerCair.tahun) || new Date().getFullYear();
            const linkCair = `/lembaga-admin/proker/proposal/${proposal.prokerId}`;
            const isCair = statusBaru === 'Dana Dicairkan';
            const varsCair = await buildVarsCair({
                proposal,
                proker: prokerCair,
                extra: {
                    status: isCair ? 'DANA DICAIRKAN' : 'PENCAIRAN DITOLAK',
                    catatan: catatanBaru || '-'
                }
            });

            kirimNotif({
                lembagaId: proposal.lembagaId,
                targetRoles: ['ketua'],
                bidangId: prokerCair ? prokerCair.bidangId : null,
                userIds: proposal.userId ? [proposal.userId] : [],
                excludeUserId: user ? user.id : null,
                judul: isCair ? 'Dana Proposal Telah Dicairkan' : 'Pencairan Dana Ditolak',
                pesan: isCair
                    ? `Dana untuk "${namaProgCair}" telah dicairkan oleh Bendahara. Silakan laksanakan kegiatan & unggah LPJ.`
                    : `Pencairan dana untuk "${namaProgCair}" ditolak Bendahara. Catatan: ${catatanBaru || '-'}`,
                link_url: linkCair,
                kategori: 'pencairan',
                tahun: thnCair,
                templateKey: isCair ? 'pencairan_dicairkan' : 'pencairan_ditolak',
                templateVars: varsCair
            });

            req.session.success_msg = `Keputusan keuangan berhasil dieksekusi dengan status: ${statusBaru}`;
            return res.redirect(`/lembaga-admin/proker/proposal/${proposal.prokerId}`);
        } catch (error) {
            console.error("ERROR CRITICAL PENCAIRAN BENDAHARA:", error);
            req.session.error_msg = 'Terjadi kesalahan sistem saat memproses dana: ' + error.message;
            return res.redirect('/lembaga-admin/proposal');
        }
    },

    // Cetak Dokumen Proposal (Disempurnakan agar mengambil TTD Pengaju/User secara akurat)
    printProposal: async (req, res) => {
        try {
            const { id } = req.params; 
            const proposal = await Proposal.findByPk(id, {
                include: [
                    { 
                        model: Proker, 
                        as: 'Proker', 
                        include: [{ model: Bidang, as: 'Bidang' }] 
                    },
                    { model: User, as: 'User' }, 
                    { model: Lembaga, as: 'Lembaga' }
                ]
            });

            if (!proposal) {
                req.session.error_msg = 'Dokumen proposal tidak ditemukan.';
                return res.redirect('/lembaga-admin/proker');
            }

            // Fallback pengaman jika relasi proposal.User belum tersimpan di database, ambil dari session login aktif
            if (!proposal.User && req.session.user) {
                proposal.User = {
                    nama_lengkap: req.session.user.nama_lengkap,
                    jabatan: req.session.user.jabatan,
                    ttd: req.session.user.ttd
                };
            }

            const lembaga = await Lembaga.findByPk(proposal.lembagaId || req.session.user.lembagaId);

            return res.render('proker/print_proposal', {
                title: 'Cetak Proposal Kegiatan',
                proposal,
                lembaga: lembaga || {},
                userSession: req.session.user
            });
        } catch (error) {
            console.error("ERROR PRINT PROPOSAL:", error);
            return res.status(500).send('Terjadi kesalahan saat memuat cetak proposal: ' + error.message);
        }
    },

    cetakPerBidang: async (req, res) => {
        try {
            const { bidangId } = req.params;
            const lembagaId = req.session.user.lembagaId;

            const bidang = await Bidang.findOne({
                where: { id: bidangId, lembagaId: lembagaId },
                include: [{
                    model: Proker,
                    as: 'Prokers', 
                    include: [{ model: RincianBiaya, as: 'RincianBiayas' }]
                }]
            });

            if (!bidang) {
                req.session.error_msg = 'Data bidang tidak ditemukan.';
                return res.redirect('/proker');
            }

            const lembaga = await Lembaga.findByPk(lembagaId);

            res.render('proker/print_bidang', {
                title: `Cetak Laporan Bidang - ${bidang.nama_bidang}`,
                bidang,
                lembaga: lembaga || {},
                userSession: req.session.user
            });
        } catch (error) {
            console.error("ERROR CETAK PER BIDANG:", error);
            res.status(500).send('Terjadi kesalahan saat memuat cetak bidang: ' + error.message);
        }
    },

    printRealisasi: async (req, res) => {
        try {
            const lembagaId = req.session.user.lembagaId;
            const tahunAktif = req.tahunAktif || 2026;
            const { start_date, end_date } = req.query;

            let realisasiWhere = {};
            if (start_date && end_date) {
                realisasiWhere.tanggal = {
                    [Op.between]: [start_date, end_date]
                };
            }

            const bidangLembaga = await Bidang.findAll({ 
                where: { lembagaId: lembagaId, tahun: tahunAktif } 
            });
            const bidangIds = bidangLembaga.map(b => b.id);

            const listProker = await Proker.findAll({
                where: { 
                    bidangId: bidangIds,
                    tahun: tahunAktif 
                },
                include: [
                    { model: RincianBiaya, as: 'RincianBiayas' },
                    { 
                        model: Realisasi, 
                        as: 'Realisasis',
                        where: realisasiWhere,
                        required: false 
                    },
                    { model: Bidang, as: 'Bidang', attributes: ['nama_bidang'] }
                ],
                order: [['createdAt', 'DESC']]
            });

            const lembaga = await Lembaga.findByPk(lembagaId);

            return res.render('print_realisasi', {
                title: 'Cetak Laporan Realisasi Anggaran',
                tahunAktif,
                listProker,
                lembaga: lembaga || {},
                userSession: req.session.user,
                query: req.query
            });
        } catch (error) {
            console.error("ERROR PRINT REALISASI:", error);
            return res.status(500).send('Terjadi kesalahan saat memuat pratinjau cetak: ' + error.message);
        }
    }
};

module.exports = prokerController;
