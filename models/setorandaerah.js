'use strict';
const { Model } = require('sequelize');

const WILAYAH_DAERAH = [
  'Jombang Kota',
  'Jombang Barat',
  'Jombang Timur',
  'Jombang Utara',
  'Jombang Selatan',
  'Muhajir Gadingmangu'
];

function ekstrakInisialNama(namaLengkap) {
  if (!namaLengkap) return 'BDH';
  const bersih = String(namaLengkap)
    .replace(/\b(H\.|Hj\.|KH\.|Dr\.|Drs\.|Ir\.|S\.T\.|S\.H\.|S\.Pd\.|M\.Pd\.|M\.Si\.|M\.M\.)/gi, ' ')
    .replace(/[^A-Za-z\s]/g, ' ')
    .trim();
  const bagian = bersih.split(/\s+/).filter(Boolean);
  if (bagian.length === 0) return 'BDH';
  if (bagian.length === 1) {
    return bagian[0].slice(0, 3).toUpperCase();
  }
  return bagian.slice(0, 3).map(kata => kata[0].toUpperCase()).join('');
}

function formatNomorKwitansi(nomorUrut, inisialBendahara, bulan, tahun) {
  const noStr = String(Number(nomorUrut || 1)).padStart(3, '0');
  const inisialStr = String(inisialBendahara || 'BDH')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase() || 'BDH';
  const bulanStr = String(Number(bulan)).padStart(2, '0');
  const tahunStr = String(tahun);
  return `${noStr}-${inisialStr}-${bulanStr}${tahunStr}`;
}

module.exports = (sequelize, DataTypes) => {
  class SetoranDaerah extends Model {
    static associate(models) {
      if (models.Lembaga) {
        SetoranDaerah.belongsTo(models.Lembaga, { foreignKey: 'lembagaId', as: 'Lembaga' });
      }
      if (models.User) {
        SetoranDaerah.belongsTo(models.User, { foreignKey: 'dicatat_oleh', as: 'Pencatat' });
        SetoranDaerah.belongsTo(models.User, { foreignKey: 'void_oleh', as: 'Pembatal' });
      }
    }

    static getWilayahList() {
      return WILAYAH_DAERAH;
    }

    static buatInisial(namaLengkap) {
      return ekstrakInisialNama(namaLengkap);
    }

    static susunNomorKwitansi(nomorUrut, inisialBendahara, bulan, tahun) {
      return formatNomorKwitansi(nomorUrut, inisialBendahara, bulan, tahun);
    }

    static async ambilNomorUrutBerikutnya(lembagaId, bulan, tahun, transaction = null) {
      const maxUrut = await SetoranDaerah.max('nomor_urut', {
        where: {
          lembagaId: Number(lembagaId),
          bulan: Number(bulan),
          tahun: Number(tahun)
        },
        transaction
      });
      return (Number(maxUrut) || 0) + 1;
    }
  }

  SetoranDaerah.init({
    lembagaId: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    wilayah: {
      type: DataTypes.STRING,
      allowNull: false
    },
    nama_penyetor: {
      type: DataTypes.STRING,
      allowNull: false
    },
    nominal: {
      type: DataTypes.BIGINT,
      allowNull: false,
      defaultValue: 0
    },
    bulan: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    tahun: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    tanggal_terima: {
      type: DataTypes.DATEONLY,
      allowNull: false
    },
    keterangan: {
      type: DataTypes.TEXT,
      allowNull: true
    },
    inisial_bendahara: {
      type: DataTypes.STRING(15),
      allowNull: false
    },
    nomor_urut: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    nomor_kwitansi: {
      type: DataTypes.STRING(50),
      allowNull: false
    },
    status: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'Aktif'
    },
    alasan_void: {
      type: DataTypes.TEXT,
      allowNull: true
    },
    void_at: {
      type: DataTypes.DATE,
      allowNull: true
    },
    void_oleh: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    dicatat_oleh: {
      type: DataTypes.INTEGER,
      allowNull: true
    }
  }, {
    sequelize,
    modelName: 'SetoranDaerah',
    tableName: 'SetoranDaerahs',
    indexes: [
      {
        unique: true,
        fields: ['lembagaId', 'tahun', 'bulan', 'nomor_urut'],
        name: 'uq_setoran_daerah_periode_urut'
      }
    ]
  });

  return SetoranDaerah;
};
