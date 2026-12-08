'use strict';
const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class KegiatanPresensi extends Model {
    static associate(models) {
      if (models.Lembaga) {
        KegiatanPresensi.belongsTo(models.Lembaga, { foreignKey: 'lembagaId', as: 'Lembaga' });
      }
      if (models.Bidang) {
        KegiatanPresensi.belongsTo(models.Bidang, { foreignKey: 'bidangId', as: 'Bidang' });
      }
      if (models.PresensiDetail) {
        KegiatanPresensi.hasMany(models.PresensiDetail, { foreignKey: 'kegiatanId', as: 'Details', onDelete: 'CASCADE' });
      }
    }
  }

  KegiatanPresensi.init({
    lembagaId: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    bidangId: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    nama_kegiatan: {
      type: DataTypes.STRING,
      allowNull: false
    },
    jenis_kegiatan: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'Musyawarah'
    },
    tanggal: {
      type: DataTypes.STRING,
      allowNull: false
    },
    waktu_mulai: {
      type: DataTypes.STRING,
      allowNull: true
    },
    waktu_selesai: {
      type: DataTypes.STRING,
      allowNull: true
    },
    lokasi: {
      type: DataTypes.STRING,
      allowNull: true
    },
    target_unsur: {
      type: DataTypes.STRING,
      allowNull: true,
      defaultValue: 'Semua'
    },
    target_daerah: {
      type: DataTypes.STRING,
      allowNull: true,
      defaultValue: 'Semua'
    },
    keterangan: {
      type: DataTypes.TEXT,
      allowNull: true
    },
    status: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'Dibuka'
    },
    dibuat_oleh: {
      type: DataTypes.STRING,
      allowNull: true
    }
  }, {
    sequelize,
    modelName: 'KegiatanPresensi',
    tableName: 'KegiatanPresensis'
  });

  return KegiatanPresensi;
};
