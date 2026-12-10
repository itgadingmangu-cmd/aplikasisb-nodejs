'use strict';
const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class SuratPeserta extends Model {
    static associate(models) {
      if (models.SuratDokumen) {
        SuratPeserta.belongsTo(models.SuratDokumen, { foreignKey: 'suratId', as: 'Surat' });
      }
      if (models.Anggota) {
        SuratPeserta.belongsTo(models.Anggota, { foreignKey: 'anggotaId', as: 'Anggota' });
      }
      if (models.Bidang) {
        SuratPeserta.belongsTo(models.Bidang, { foreignKey: 'bidangId', as: 'Bidang' });
      }
    }
  }

  SuratPeserta.init({
    suratId: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    anggotaId: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    bidangId: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    nama_penerima: {
      type: DataTypes.STRING,
      allowNull: false
    },
    jabatan_penerima: {
      type: DataTypes.STRING,
      allowNull: true
    },
    no_hp_penerima: {
      type: DataTypes.STRING,
      allowNull: true
    },
    korda_atau_wilayah: {
      type: DataTypes.STRING,
      allowNull: true
    },
    blok_struktur: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'Umum'
    },
    status_penugasan: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'Aktif'
    },
    urutan: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0
    }
  }, {
    sequelize,
    modelName: 'SuratPeserta',
    tableName: 'SuratPesertas'
  });

  return SuratPeserta;
};
