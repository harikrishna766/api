import { DataTypes, Model, Optional, Sequelize } from 'sequelize';

/**
 * Shape of a row in `mst_revoked_tokens`: a JWT that was logged out before it expired.
 * Kept only until `expires_at` (after that the token is rejected as expired anyway), then deleted.
 */
export interface MstRevokedTokenAttributes {
  /** The token's `jti` claim (a UUID). */
  jti: string;
  /** mst_users.id of the token's owner. */
  user_id: number;
  /** The token's own expiry (`exp` claim). */
  expires_at: Date;
  revoked_on: Date;
}

export type MstRevokedTokenCreationAttributes = Optional<MstRevokedTokenAttributes, 'revoked_on'>;

export class MstRevokedToken
  extends Model<MstRevokedTokenAttributes, MstRevokedTokenCreationAttributes>
  implements MstRevokedTokenAttributes
{
  declare jti: string;
  declare user_id: number;
  declare expires_at: Date;
  declare revoked_on: Date;

  static initModel(sequelize: Sequelize): typeof MstRevokedToken {
    MstRevokedToken.init(
      {
        jti: { type: DataTypes.CHAR(36), primaryKey: true, allowNull: false },
        user_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: 'mst_users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        expires_at: { type: DataTypes.DATE, allowNull: false },
        revoked_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'MstRevokedToken',
        tableName: 'mst_revoked_tokens',
        freezeTableName: true,
        timestamps: false,
        indexes: [{ name: 'ix_mst_revoked_tokens_expires_at', fields: ['expires_at'] }],
      },
    );
    return MstRevokedToken;
  }
}
