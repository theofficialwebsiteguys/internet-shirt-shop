import {
  DataTypes,
  Model,
  type CreationOptional,
  type ForeignKey,
  type InferAttributes,
  type InferCreationAttributes,
  type Sequelize,
} from 'sequelize';

export class AdminUser extends Model<InferAttributes<AdminUser>, InferCreationAttributes<AdminUser>> {
  declare id: CreationOptional<string>;
  declare email: string;
  declare name: string;
  declare passwordHash: string;
  declare role: CreationOptional<'owner' | 'admin'>;
  declare isActive: CreationOptional<boolean>;
  declare failedLoginCount: CreationOptional<number>;
  declare lockedUntil: Date | null;
  declare lastLoginAt: Date | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    AdminUser.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        email: { type: DataTypes.STRING(320), allowNull: false, unique: true, set(v: string) { this.setDataValue('email', v.trim().toLowerCase()); } },
        name: { type: DataTypes.STRING(200), allowNull: false },
        passwordHash: { type: DataTypes.TEXT, allowNull: false },
        role: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'owner' },
        isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
        failedLoginCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        lockedUntil: { type: DataTypes.DATE, allowNull: true },
        lastLoginAt: { type: DataTypes.DATE, allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'admin_users', modelName: 'AdminUser', defaultScope: { attributes: { exclude: ['passwordHash'] } }, scopes: { withPassword: {} } },
    );
  }
}

export class AdminSession extends Model<InferAttributes<AdminSession>, InferCreationAttributes<AdminSession>> {
  declare id: CreationOptional<string>;
  declare adminUserId: ForeignKey<AdminUser['id']>;
  declare tokenHash: string;
  declare csrfToken: string;
  declare ipAddress: string | null;
  declare userAgent: string | null;
  declare expiresAt: Date;
  declare absoluteExpiresAt: Date;
  declare lastSeenAt: CreationOptional<Date>;
  declare revokedAt: Date | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare adminUser?: AdminUser;

  static initModel(sequelize: Sequelize) {
    AdminSession.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
        csrfToken: { type: DataTypes.STRING(64), allowNull: false },
        ipAddress: { type: DataTypes.STRING(64), allowNull: true },
        userAgent: { type: DataTypes.STRING(500), allowNull: true },
        expiresAt: { type: DataTypes.DATE, allowNull: false },
        absoluteExpiresAt: { type: DataTypes.DATE, allowNull: false },
        lastSeenAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
        revokedAt: { type: DataTypes.DATE, allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'admin_sessions', modelName: 'AdminSession' },
    );
  }
}
