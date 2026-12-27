import pg from 'pg';
import { config } from '../config.js';

const { Pool } = pg;

const useSsl =
  /sslmode=require/i.test(config.databaseUrl) ||
  /\.render\.com/i.test(config.databaseUrl);

export const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 20,
  ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
});

export const query = (text, params) => pool.query(text, params);
