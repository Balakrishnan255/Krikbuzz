import bcrypt from 'bcryptjs';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { pool } from './pool.js';

export async function seedDatabase() {
  const passwordHash = await bcrypt.hash(config.adminPassword, 10);

  await pool.query(
    `INSERT INTO users (email, name, password_hash, role)
     VALUES ($1, $2, $3, 'admin')
     ON CONFLICT (email) DO UPDATE
       SET name = EXCLUDED.name,
           password_hash = EXCLUDED.password_hash,
           role = 'admin'`,
    [config.adminEmail, config.adminName, passwordHash]
  );

  await pool.query(
    `INSERT INTO matches (
       id, title, team_a, team_b, overs_per_innings,
       batting_team, bowling_team
     )
     VALUES ('demo', 'Krikbuzz Premier Demo', 'Mumbai Meteors', 'Bengaluru Blasters', $1,
             'Mumbai Meteors', 'Bengaluru Blasters')
     ON CONFLICT (id) DO NOTHING`,
    [config.simulatorOversPerInnings]
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  seedDatabase()
    .then(() => {
      console.log(`Seeded admin (${config.adminEmail}) and demo match.`);
      return pool.end();
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    });
}
