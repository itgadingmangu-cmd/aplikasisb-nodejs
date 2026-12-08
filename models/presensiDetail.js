'use strict';
const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class PresensiDetail extends Model {
    static associate(models) {
      if (models.KegiatanPresensi) {
        PresensiDetail.belongsTo(models.KegiatanPresensi, { foreignKey: 'kegiatanId', as: 'Kegiatan' });
      }
      if (models.Anggota) {
        PresensiDetail.belongsTo(models.Anggota, { foreignKey: 'anggotaId', as: 'Anggota' });
      }
    }
  }

  PresensiDetail.init({
    kegiatanId: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    anggotaId: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    lembagaId: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    status_kehadiran: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'Hadir'
    },
    metode_absen: {
      type: DataTypes.STRING,
      allowNull: true,
      defaultValue: 'Manual'
    },
    mesin_kode: {
      type: DataTypes.STRING,
      allowNull: true
    },
    waktu_hadir: {
      type: DataTypes.DATE,
      allowNull: true
    },
    catatan: {
      type: DataTypes.STRING,
      allowNull: true
    }
  }, {
    sequelize,
    modelName: 'PresensiDetail',
    tableName: 'PresensiDetails'
  });

  return PresensiDetail;
};
