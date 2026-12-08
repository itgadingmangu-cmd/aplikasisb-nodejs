'use strict';
const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class MesinPresensi extends Model {
    static associate(models) {
      if (models.Lembaga) {
        MesinPresensi.belongsTo(models.Lembaga, { foreignKey: 'lembagaId', as: 'Lembaga' });
      }
      if (models.Bidang) {
        MesinPresensi.belongsTo(models.Bidang, { foreignKey: 'bidangId', as: 'Bidang' });
      }
      if (models.KegiatanPresensi) {
        MesinPresensi.belongsTo(models.KegiatanPresensi, { foreignKey: 'kegiatanId_aktif', as: 'KegiatanAktif' });
      }
    }
  }

  MesinPresensi.init({
    lembagaId: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    bidangId: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    kode_mesin: {
      type: DataTypes.STRING,
      allowNull: false
    },
    nama_mesin: {
      type: DataTypes.STRING,
      allowNull: false
    },
    lokasi: {
      type: DataTypes.STRING,
      allowNull: true
    },
    tipe_perangkat: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'Multi-Perangkat'
    },
    token_api: {
      type: DataTypes.STRING,
      allowNull: false
    },
    kegiatanId_aktif: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    aktif: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true
    },
    last_ping_at: {
      type: DataTypes.DATE,
      allowNull: true
    }
  }, {
    sequelize,
    modelName: 'MesinPresensi',
    tableName: 'MesinPresensis'
  });

  return MesinPresensi;
};
