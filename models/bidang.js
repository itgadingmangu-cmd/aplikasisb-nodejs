'use strict';
const { Model } = require('sequelize');


function getPrioritasBidang(nama) {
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
  class Bidang extends Model {
    static associate(models) {
      // Relasi Bidang ke Lembaga
      Bidang.belongsTo(models.Lembaga, { foreignKey: 'lembagaId', as: 'Lembaga' });
      
      // Relasi Bidang ke Proker
      Bidang.hasMany(models.Proker, { foreignKey: 'bidangId', as: 'Prokers', onDelete: 'CASCADE' });

      // Relasi Bidang ke User (Pengurus Bidang)
      Bidang.hasMany(models.User, { foreignKey: 'id_bidang', as: 'Users', onDelete: 'SET NULL' });
    }
  }

  Bidang.init({
    nama_bidang: {
      type: DataTypes.STRING,
      allowNull: false
    },
    deskripsi_tugas: {
      type: DataTypes.TEXT, // <-- Kolom untuk menyimpan uraian tugas/jobdesk bidang
      allowNull: true
    },
    lembagaId: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    tahun: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 2026 // <-- Kolom baru untuk isolasi data per Tahun Anggaran
    },
    ttd_bidang: {
      type: DataTypes.STRING, // <-- Kolom untuk menyimpan nama file TTD khusus bidang
      allowNull: true
    }
  }, {
    sequelize,
    modelName: 'Bidang',
    hooks: {
      afterFind: (result) => {
        if (!Array.isArray(result) || result.length <= 1) return;
        if (!result.some(item => item && typeof item.nama_bidang === 'string')) return;
        result.sort((a, b) => {
          const pa = getPrioritasBidang(a && a.nama_bidang);
          const pb = getPrioritasBidang(b && b.nama_bidang);
          if (pa !== pb) return pa - pb;
          const na = String((a && a.nama_bidang) || '').trim().toLowerCase();
          const nb = String((b && b.nama_bidang) || '').trim().toLowerCase();
          const cmp = na.localeCompare(nb, 'id');
          if (cmp !== 0) return cmp;
          return (Number(a && a.id) || 0) - (Number(b && b.id) || 0);
        });
      }
    }
  });

  return Bidang;
};
