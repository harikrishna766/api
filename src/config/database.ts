import { readFileSync } from 'fs';
import { Sequelize } from 'sequelize';
import mysql2 from 'mysql2';
import { config } from './environment';
import { logger } from '../utils';

/** TLS options for mysql2 when DB_SSL=true (certificate checked against DB_SSL_CA or the system's CAs). */
export const dbSslOptions = () =>
  config.db.ssl ? { minVersion: 'TLSv1.2', rejectUnauthorized: true, ...(config.db.sslCa ? { ca: readFileSync(config.db.sslCa, 'utf8') } : {}) } : undefined;

export const sequelize = new Sequelize(config.db.name, config.db.user, config.db.password, {
  host: config.db.host,
  port: config.db.port,
  dialect: config.db.dialect,
  dialectModule: mysql2,
  ...(config.db.ssl ? { dialectOptions: { ssl: dbSslOptions() } } : {}),
  logging: config.isDevelopment ? (sql: string) => logger.debug(sql) : false,
  pool: {
    max: 10,
    min: 0,
    acquire: 30000,
    idle: 10000,
  },
  define: {
    freezeTableName: true,
    timestamps: false,
    underscored: true,
  },
  timezone: '+00:00',
});

export const connectDatabase = async (): Promise<void> => {
  try {
    await sequelize.authenticate();
    logger.info(
      `Database connected: ${config.db.user}@${config.db.host}:${config.db.port}/${config.db.name}`,
    );
  } catch (error) {
    logger.error('Unable to connect to the database', error);
    throw error;
  }
};

export const closeDatabase = async (): Promise<void> => {
  await sequelize.close();
  logger.info('Database connection closed');
};
