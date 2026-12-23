'use strict';
const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class Anggota extends Model {
    static associate(models) {
      if (models.Lembaga) {
        Anggota.belongsTo(models.Lembaga, { foreignKey: 'lembagaId', as: 'Lembaga' });
      }
      if (models.Bidang) {
        Anggota.belongsTo(models.Bidang, { foreignKey: 'bidangId', as: 'Bidang' });
      }
    }
  }

  Anggota.init({
    lembagaId: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    bidangId: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    unsur: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'Anggota'
    },
    tingkat_struktur: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'DPD'
    },
    nama_pc: {
      type: DataTypes.STRING,
      allowNull: true
    },
    nama_pac: {
      type: DataTypes.STRING,
      allowNull: true
    },
    urutan_pac: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: 0
    },
    no_anggota: {
      type: DataTypes.STRING,
      allowNull: true
    },
    nfc_id: {
      type: DataTypes.STRING,
      allowNull: true
    },
    nfc_updated_at: {
      type: DataTypes.DATE,
      allowNull: true
    },
    jumlah_cetak_kartu: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0
    },
    no_kta: {
      type: DataTypes.STRING,
      allowNull: true
    },
    kta_tanggal_mulai: {
      type: DataTypes.STRING,
      allowNull: true
    },
    kta_tanggal_berakhir: {
      type: DataTypes.STRING,
      allowNull: true
    },
    nama_lengkap: {
      type: DataTypes.STRING,
      allowNull: false
    },
    foto: {
      type: DataTypes.STRING,
      allowNull: true
    },
    korda: {
      type: DataTypes.STRING,
      allowNull: true
    },
    nik: {
      type: DataTypes.STRING,
      allowNull: true
    },
    tempat_lahir: {
      type: DataTypes.STRING,
      allowNull: true
    },
    tanggal_lahir: {
      type: DataTypes.STRING,
      allowNull: true
    },
    golongan_darah: {
      type: DataTypes.STRING,
      allowNull: true
    },
    jabatan: {
      type: DataTypes.STRING,
      allowNull: true
    },
    callsign: {
      type: DataTypes.STRING,
      allowNull: true
    },
    callsign_nas: {
      type: DataTypes.STRING,
      allowNull: true
    },
    no_hp: {
      type: DataTypes.STRING,
      allowNull: true
    },
    alamat: {
      type: DataTypes.TEXT,
      allowNull: true
    }
  }, {
    sequelize,
    modelName: 'Anggota',
    tableName: 'Anggotas',
    hooks: {
      async afterCreate(anggota) {
        await Anggota.syncNoWaToUser(anggota);
      },
      async afterUpdate(anggota) {
        await Anggota.syncNoWaToUser(anggota);
      }
    }
  });

  Anggota.syncNoWaToUser = async function(anggota) {
    try {
      if (!anggota || !anggota.lembagaId) return;
      const hp = anggota.no_hp ? String(anggota.no_hp).trim() : '';
      if (!hp) return;
      const User = sequelize.models.User;
      if (!User) return;

      const users = await User.findAll({
        where: { lembagaId: anggota.lembagaId }
      });

      const targetNama = String(anggota.nama_lengkap || '').replace(/\s+/g, ' ').trim().toLowerCase();
      for (const u of users) {
        const uNama = String(u.nama_lengkap || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const isMatch = (u.anggotaId && Number(u.anggotaId) === Number(anggota.id)) || (targetNama && uNama === targetNama);
        if (isMatch) {
          let changed = false;
          if (!u.anggotaId) { u.anggotaId = anggota.id; changed = true; }
          if (u.no_wa !== hp) { u.no_wa = hp; changed = true; }
          if (changed) await u.save();
        }
      }
    } catch (err) {
      console.error('[Anggota.syncNoWaToUser] Error:', err.message);
    }
  };

  return Anggota;
};
