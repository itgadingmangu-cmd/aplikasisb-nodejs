'use strict';
const { Model } = require('sequelize');

const BULAN_ROMAWI = [
  '', 'I', 'II', 'III', 'IV', 'V', 'VI',
  'VII', 'VIII', 'IX', 'X', 'XI', 'XII'
];

function keAngkaRomawi(angka) {
  const n = Number(angka);
  if (!Number.isInteger(n) || n < 1 || n > 12) return '';
  return BULAN_ROMAWI[n];
}

function susunNomorSurat(polaFormat, nomorUrut, options = {}) {
  const urut = Math.max(1, Number(nomorUrut || 1));
  const tanggal = options.tanggal ? new Date(options.tanggal) : new Date();
  const validDate = Number.isNaN(tanggal.getTime()) ? new Date() : tanggal;

  const tahun = options.tahun || validDate.getFullYear();
  const bulan = options.bulan || (validDate.getMonth() + 1);
  const bulanRomawi = keAngkaRomawi(bulan);
  const kodeLembaga = String(options.kodeLembaga || 'ORG').trim();
  const kodeJenis = String(options.kodeJenis || 'SURAT').trim();
  const periode = String(options.periode || '').trim();

  const noStr = String(urut);
  const no2Str = String(urut).padStart(2, '0');
  const no3Str = String(urut).padStart(3, '0');
  const noRomawi = keAngkaRomawi(urut);

  const pola = String(polaFormat || '{NO}/{KODE_JENIS}/{KODE_LEMBAGA}/{BULAN_ROMAWI}/{TAHUN}').trim();

  return pola
    .replace(/\{NO_3DIGIT\}/gi, no3Str)
    .replace(/\{NO_2DIGIT\}/gi, no2Str)
    .replace(/\{NO_ROMAWI\}/gi, noRomawi)
    .replace(/\{NO\}/gi, noStr)
    .replace(/\{BULAN_ROMAWI\}/gi, bulanRomawi)
    .replace(/\{BULAN_2DIGIT\}/gi, String(bulan).padStart(2, '0'))
    .replace(/\{BULAN\}/gi, String(bulan))
    .replace(/\{TAHUN\}/gi, String(tahun))
    .replace(/\{KODE_LEMBAGA\}/gi, kodeLembaga)
    .replace(/\{KODE_JENIS\}/gi, kodeJenis)
    .replace(/\{PERIODE\}/gi, periode)
    .replace(/\/{2,}/g, '/')
    .replace(/^-+|-+$/g, '');
}

module.exports = (sequelize, DataTypes) => {
  class FormatNomorSurat extends Model {
    static associate(models) {
      if (models.Lembaga) {
        FormatNomorSurat.belongsTo(models.Lembaga, { foreignKey: 'lembagaId', as: 'Lembaga' });
      }
    }
  }

  FormatNomorSurat.init({
    lembagaId: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    kode_jenis: {
      type: DataTypes.STRING,
      allowNull: false
    },
    nama_jenis: {
      type: DataTypes.STRING,
      allowNull: false
    },
    kode_label: {
      type: DataTypes.STRING,
      allowNull: true
    },
    pola_format: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: '{NO}/{KODE_JENIS}/{KODE_LEMBAGA}/{BULAN_ROMAWI}/{TAHUN}'
    },
    nomor_terakhir: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0
    },
    tahun_counter: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: new Date().getFullYear()
    },
    reset_tahunan: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true
    },
    aktif: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true
    }
  }, {
    sequelize,
    modelName: 'FormatNomorSurat',
    tableName: 'FormatNomorSurats',
    indexes: [
      {
        unique: true,
        fields: ['lembagaId', 'kode_jenis']
      }
    ]
  });

  FormatNomorSurat.keAngkaRomawi = keAngkaRomawi;
  FormatNomorSurat.susunNomorSurat = susunNomorSurat;

  return FormatNomorSurat;
};
