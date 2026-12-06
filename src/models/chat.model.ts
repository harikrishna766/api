/**
 * School assistant (rule-based chatbot, no AI service):
 *  - trn_chat_unanswered: questions the bot could not match to anything, so the school can see what people ask and
 *    add words / intents. Only ever added to.
 */
import { DataTypes, Model, Optional, Sequelize } from 'sequelize';

export interface TrnChatUnansweredAttributes {
  log_id: number;
  school_id: number | null;
  user_id: number;
  role_name: string;
  message: string;
  /** The closest intent, when there was a partial match. */
  best_guess: string | null;
  created_on: Date;
}
export type TrnChatUnansweredCreationAttributes = Optional<TrnChatUnansweredAttributes, 'log_id' | 'school_id' | 'best_guess' | 'created_on'>;

export class TrnChatUnanswered
  extends Model<TrnChatUnansweredAttributes, TrnChatUnansweredCreationAttributes>
  implements TrnChatUnansweredAttributes
{
  declare log_id: number;
  declare school_id: number | null;
  declare user_id: number;
  declare role_name: string;
  declare message: string;
  declare best_guess: string | null;
  declare created_on: Date;

  static initModel(sequelize: Sequelize): typeof TrnChatUnanswered {
    TrnChatUnanswered.init(
      {
        log_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null, references: { model: 'mst_schools', key: 'school_id' }, onUpdate: 'CASCADE', onDelete: 'CASCADE' },
        user_id: { type: DataTypes.INTEGER, allowNull: false },
        role_name: { type: DataTypes.STRING(30), allowNull: false },
        message: { type: DataTypes.STRING(300), allowNull: false },
        best_guess: { type: DataTypes.STRING(40), allowNull: true, defaultValue: null },
        created_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'TrnChatUnanswered',
        tableName: 'trn_chat_unanswered',
        freezeTableName: true,
        timestamps: false,
        indexes: [{ name: 'idx_trn_chat_unanswered_school', fields: ['school_id', 'created_on'] }],
      },
    );
    return TrnChatUnanswered;
  }
}
