'use strict';
const { Model } = require('sequelize');


function getPrioritasBidangProker(nama) {
  const n = String(nama || '').trim().toLowerCase();
  if (!n) return 999;
  if (n === 'ketua' || (n.includes('ketua') && !n.includes('wakil'))) return 10;
  if (n.includes('wakil') && n.includes('ketua')) return 15;
  if (n === 'sekretaris' || (n.includes('sekretaris') && !n.includes('wakil'))) return 20;
  if (n.includes('wakil') && n.includes('sekretaris')) return 25;
  if (n === 'bendahara' || (n.includes('bendahara') && !n.includes('wakil'))) return 30;
  if (n.includes('wakil') && n.includes('bendahara')) return 35;
  return 50;
}

module.exports = (sequelize, DataTypes) => {
  class Proker extends Model {
    static associate(models) {
      // Relasi Proker ke Bidang
      Proker.belongsTo(models.Bidang, { foreignKey: 'bidangId', as: 'Bidang' });
      
      // Relasi Proker ke Lembaga (PENTING: agar query include Lembaga/Prokers tidak error)
      Proker.belongsTo(models.Lembaga, { foreignKey: 'lembagaId', as: 'Lembaga' });
      
      // Relasi Proker ke RincianBiaya (RAB)
      Proker.hasMany(models.RincianBiaya, { foreignKey: 'prokerId', as: 'RincianBiayas', onDelete: 'CASCADE' });

      // Relasi Proker ke RealisasiBiaya (Pengeluaran Riil)
      Proker.hasMany(models.RealisasiBiaya, { foreignKey: 'prokerId', as: 'Realisasis', onDelete: 'CASCADE' });

      // TAMBAHAN UTAMA: Relasi Proker ke Proposal (1 Program Kerja memiliki 1 Dokumen Proposal)
      Proker.hasOne(models.Proposal, { foreignKey: 'prokerId', as: 'Proposal', onDelete: 'CASCADE' });
    }
  }
  Proker.init({
    nama_program: DataTypes.STRING,
    deskripsi: DataTypes.TEXT,
    waktu_pelaksanaan: DataTypes.STRING,
    status: DataTypes.STRING,
    bidangId: DataTypes.INTEGER,
    lembagaId: DataTypes.INTEGER, // <-- KUNCI UTAMA: Ditambahkan agar tersambung ke Lembaga
    anggaran: DataTypes.DECIMAL(12, 2), // <-- Ditambahkan untuk menyimpan nominal total RAB
    jenis: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'Reguler' // <-- KOLOM BARU: Membedakan 'Reguler' (dalam RAB) atau 'Insidentil' (di luar RAB)
    },
    tahun: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 2026 // <-- Kolom untuk isolasi data per Tahun Anggaran
    }
  }, {
    sequelize,
    modelName: 'Proker',
    hooks: {
      afterFind: (result) => {
        if (!Array.isArray(result) || result.length <= 1) return;
        if (!result.some(item => item && item.Bidang && typeof item.Bidang.nama_bidang === 'string')) return;
        result.sort((a, b) => {
          const namaA = (a && a.Bidang && a.Bidang.nama_bidang) || '';
          const namaB = (b && b.Bidang && b.Bidang.nama_bidang) || '';
          const pa = getPrioritasBidangProker(namaA);
          const pb = getPrioritasBidangProker(namaB);
          if (pa !== pb) return pa - pb;
          const cmp = namaA.trim().toLowerCase().localeCompare(namaB.trim().toLowerCase(), 'id');
          if (cmp !== 0) return cmp;
          const bidA = Number(a && a.bidangId) || 0;
          const bidB = Number(b && b.bidangId) || 0;
          if (bidA !== bidB) return bidA - bidB;
          return (Number(a && a.id) || 0) - (Number(b && b.id) || 0);
        });
      }
    }
  });
  return Proker;
};
