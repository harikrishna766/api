import { Op } from 'sequelize';
import { MstRevokedToken } from '../models';

export const revokedTokenRepository = {
  /** Idempotent: logging out the same token twice is not an error. */
  async revoke(jti: string, userId: number, expiresAt: Date): Promise<void> {
    await MstRevokedToken.upsert({ jti, user_id: userId, expires_at: expiresAt });
  },

  async isRevoked(jti: string): Promise<boolean> {
    return (await MstRevokedToken.count({ where: { jti } })) > 0;
  },

  /** Rows of tokens that have expired anyway are no longer needed. Returns how many were deleted. */
  deleteExpired(): Promise<number> {
    return MstRevokedToken.destroy({ where: { expires_at: { [Op.lt]: new Date() } } });
  },
};
