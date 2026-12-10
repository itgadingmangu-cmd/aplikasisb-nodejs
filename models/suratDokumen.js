'use strict';
const { Model } = require('sequelize');

function getDefaultTemplateSk(options = {}) {
  const subJenis = String(options.subJenis || 'SK_UTAMA').toUpperCase();
  const namaUnit = String(options.namaUnit || 'Organisasi').trim();
  const masaBakti = String(options.masaBakti || '2025 - 2030').trim();
  const tempatDitetapkan = String(options.tempatDitetapkan || 'Jombang').trim();
  const tanggalDitetapkan = String(options.tanggalDitetapkan || '').trim();

  const menimbang = [
    `Bahwa untuk kelancaran pelaksanaan tugas organisasi dan program kerja ${namaUnit} Masa Bakti ${masaBakti}, perlu ditetapkan susunan kepengurusan yang sah.`,
    `Bahwa berdasarkan hasil musyawarah/rapat pengurus dan pertimbangan organisasi, susunan kepengurusan sebagaimana terlampir dipandang cakap dan memenuhi syarat untuk ditetapkan dalam suatu Keputusan.`
  ];

  const mengingat = [
    'Undang-Undang Nomor 17 Tahun 2013 tentang Organisasi Kemasyarakatan sebagaimana telah diubah dengan Undang-Undang Nomor 16 Tahun 2017.',
    'Anggaran Dasar dan Anggaran Rumah Tangga (AD/ART) organisasi.',
    'Peraturan organisasi dan keputusan musyawarah/rapat kerja yang berlaku.'
  ];

  const memperhatikan = [
    `Usulan penyusunan/pengesahan kepengurusan ${namaUnit} Masa Bakti ${masaBakti}.`,
    'Hasil rapat pengurus harian terkait penetapan susunan kepengurusan.'
  ];

  const diktum = {
    kesatu: `Mengesahkan Susunan Kepengurusan ${namaUnit} Masa Bakti ${masaBakti} sebagaimana tercantum dalam lampiran Keputusan ini.`,
    kedua: 'Lampiran sebagaimana dimaksud pada diktum KESATU merupakan bagian yang tidak terpisahkan dari Keputusan ini.',
    ketiga: `Masa bakti kepengurusan sebagaimana dimaksud pada diktum KESATU berlaku selama 5 (lima) tahun (${masaBakti}) terhitung sejak ditetapkan.`,
    keempat: 'Keputusan ini mulai berlaku sejak tanggal ditetapkan, dan apabila terdapat kekeliruan di kemudian hari akan diperbaiki sebagaimana mestinya.'
  };

  return {
    sub_jenis: subJenis,
    menimbang,
    mengingat,
    memperhatikan,
    diktum,
    tempat_ditetapkan: tempatDitetapkan,
    tanggal_ditetapkan: tanggalDitetapkan,
    penandatangan: {
      jabatan_kiri: 'Ketua',
      nama_kiri: options.namaKetua || '',
      jabatan_kanan: 'Sekretaris',
      nama_kanan: options.namaSekretaris || ''
    }
  };
}

module.exports = (sequelize, DataTypes) => {
  class SuratDokumen extends Model {
    static associate(models) {
      if (models.Lembaga) {
        SuratDokumen.belongsTo(models.Lembaga, { foreignKey: 'lembagaId', as: 'Lembaga' });
      }
      if (models.Bidang) {
        SuratDokumen.belongsTo(models.Bidang, { foreignKey: 'bidangId', as: 'Bidang' });
      }
      if (models.SuratPeserta) {
        SuratDokumen.hasMany(models.SuratPeserta, {
          foreignKey: 'suratId',
          as: 'Pesertas',
          onDelete: 'CASCADE'
        });
      }
      if (models.User) {
        SuratDokumen.belongsTo(models.User, { foreignKey: 'dibuatOlehId', as: 'Pembuat' });
      }
    }
  }

  SuratDokumen.init({
    lembagaId: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    bidangId: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    dibuatOlehId: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    jenis_surat: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'SK'
    },
    sub_jenis: {
      type: DataTypes.STRING,
      allowNull: true
    },
    nomor_surat: {
      type: DataTypes.STRING,
      allowNull: false
    },
    nomor_urut: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    tahun_surat: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: new Date().getFullYear()
    },
    tanggal_surat: {
      type: DataTypes.DATEONLY,
      allowNull: true
    },
    tanggal_selesai: {
      type: DataTypes.DATEONLY,
      allowNull: true
    },
    masa_bakti: {
      type: DataTypes.STRING,
      allowNull: true
    },
    nama_unit: {
      type: DataTypes.STRING,
      allowNull: true
    },
    wilayah_pc: {
      type: DataTypes.STRING,
      allowNull: true
    },
    wilayah_pac: {
      type: DataTypes.STRING,
      allowNull: true
    },
    perihal_atau_maksud: {
      type: DataTypes.TEXT,
      allowNull: true
    },
    rujukan: {
      type: DataTypes.TEXT,
      allowNull: true
    },
    hari_pelaksanaan: {
      type: DataTypes.STRING,
      allowNull: true
    },
    waktu_pelaksanaan: {
      type: DataTypes.STRING,
      allowNull: true
    },
    tempat_pelaksanaan: {
      type: DataTypes.STRING,
      allowNull: true
    },
    pakaian: {
      type: DataTypes.STRING,
      allowNull: true
    },
    catatan: {
      type: DataTypes.TEXT,
      allowNull: true
    },
    isi_json: {
      type: DataTypes.JSON,
      allowNull: true
    },
    status: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'Terbit'
    },
    alasan_batal: {
      type: DataTypes.TEXT,
      allowNull: true
    }
  }, {
    sequelize,
    modelName: 'SuratDokumen',
    tableName: 'SuratDokumens'
  });

  SuratDokumen.getDefaultTemplateSk = getDefaultTemplateSk;

  return SuratDokumen;
};
