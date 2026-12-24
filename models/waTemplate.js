'use strict';
const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class WaTemplate extends Model {
    static associate(models) {}
  }

  WaTemplate.init({
    key: {
      type: DataTypes.STRING(80),
      primaryKey: true,
      allowNull: false
    },
    body: {
      type: DataTypes.TEXT,
      allowNull: false
    },
    updated_by: {
      type: DataTypes.STRING(100),
      allowNull: true
    }
  }, {
    sequelize,
    modelName: 'WaTemplate',
    tableName: 'wa_templates',
    timestamps: true
  });

  return WaTemplate;
};
