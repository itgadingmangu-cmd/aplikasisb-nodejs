'use strict';
const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class KoorbidBidang extends Model {
    static associate(models) {
      if (models.Lembaga) {
        KoorbidBidang.belongsTo(models.Lembaga, { foreignKey: 'lembagaId', as: 'Lembaga' });
      }
      if (models.Anggota) {
        KoorbidBidang.belongsTo(models.Anggota, { foreignKey: 'anggotaId', as: 'Anggota' });
      }
      if (models.Bidang) {
        KoorbidBidang.belongsTo(models.Bidang, { foreignKey: 'bidangId', as: 'Bidang' });
      }
      if (models.SuratDokumen) {
        KoorbidBidang.belongsTo(models.SuratDokumen, { foreignKey: 'skId', as: 'SkDokumen' });
      }
    }
  }

  KoorbidBidang.init({
    lembagaId: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    skId: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    periode: {
      type: DataTypes.STRING,
      allowNull: true
    },
    anggotaId: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    bidangId: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    urutan: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0
    }
  }, {
    sequelize,
    modelName: 'KoorbidBidang',
    tableName: 'KoorbidBidangs',
    indexes: [
      {
        fields: ['lembagaId', 'anggotaId', 'bidangId']
      }
    ]
  });

  return KoorbidBidang;
};
