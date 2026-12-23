'use strict';
module.exports = (sequelize, DataTypes) => {
  const Notifikasi = sequelize.define('Notifikasi', {
    lembagaId: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    judul: {
      type: DataTypes.STRING(150),
      allowNull: false
    },
    pesan: {
      type: DataTypes.TEXT,
      allowNull: false
    },
    link_url: {
      type: DataTypes.STRING(255),
      allowNull: true,
      defaultValue: '/lembaga-admin'
    },
    kategori: {
      type: DataTypes.STRING(50),
      allowNull: false,
      defaultValue: 'umum' // proker | proposal | pencairan | lpj | umum
    },
    is_read: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false
    },
    tahun: {
      type: DataTypes.INTEGER,
      allowNull: true
    }
  }, {
    tableName: 'Notifikasis',
    timestamps: true
  });

  Notifikasi.associate = function(models) {
    if (models.User) {
      Notifikasi.belongsTo(models.User, { foreignKey: 'userId', as: 'User' });
    }
    if (models.Lembaga) {
      Notifikasi.belongsTo(models.Lembaga, { foreignKey: 'lembagaId', as: 'Lembaga' });
    }
  };

  return Notifikasi;
};
